// One agent on one card, from the lease to its end. Tiller starts every agent itself, so nothing here is guessed: the
// lease is stored before the start, systemd says whether it lives, and a file says how it ended.
// why-long: the life of one agent is one chain, lease to end; cut in two, each half would have to know the other's stored steps.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NEVER_STARTED, type Attempts, type Clock, type Doer, type Effects, type End, type Log, type Observed, type Observer, type Outside, type RepoSettings, type Settings } from '../contract/ports.ts';
import { browserProblem } from '../effects/browser-check.ts';
import { unpassing, type Board } from '../state/decide.ts';
import { asWork } from '../effects/model-gate.ts';
import type { Host, RemoteTree } from '../effects/remote.ts';
import type { Run } from '../effects/run.ts';
import { makeTree, removeTree, treeSeen, type TreeOrder } from '../effects/tree.ts';
import { scrub } from '../effects/scrub.ts';
import { endOf, pathOf, writeCli, type Units, type UnitSpec } from '../effects/units.ts';
import { brief, commandsOf, untold } from './brief.ts';
import { blocked, claudeArgv, fullModel, noCode, outOfPlan, permissionProblem, RunOutput, sameModel, SESSION_ENV, type Role, PROD_FAULT } from './claude.ts';
import { Fleet, sentTo } from './fleet.ts';
import { ASK_MS, handedOver } from './hand-over.ts';
import { folders, leftBy, passed, placeOf, repoOf, reposOf, siteOfBrief, type Place, type Refusal } from './place.ts';
import { mergeProblem, scriptClauses } from './script.ts';
import { FIXED, Shops } from './shop.ts';
import { asWritten } from './verify.ts';

export type Lease = { card: string; attempt: string; role: Role; pos: string; at: string; repo: string; branch: string; worktree: string; tool: string; model: string; unit: string; /** Null: this computer. */ machine: string | null };
export type WorkDeps = {
  home: string; clock: Clock; log: Log; effects: Effects; outside: Outside; settings: Settings; units: Units; run: Run;
  /** Where the `tiller` of a session finds this Tiller. */
  url: string;
  fault(where: string, error: unknown): void;
  /** Milliseconds that only run forward, whatever is done to the clock of the machine. */
  uptime(): number;
};

const TELLS = 20;
/** What an agent says at its end is kept whole: an event holds 20,000 characters. */
const WORDS = 15_000;
/** Looks in a row, five seconds apart, that got no answer about a worker. */
const LOST_LOOKS = 6;
/** A start takes its lease within seconds. One that has none after this long counts as an empty place again. */
const START_MS = 60_000;
const BROWSER_MS = 5 * 60_000;// a browser that did not start is tried again this often, by itself
const PREPARE_AGAIN_MS = 10 * 60_000; // the same for a worktree that could not be made ready
export const SCRIPT = 'script'; // the tool of a check without an AI
const DISK_FULL = /No space left on device|\bENOSPC\b/;
/** Refusals that the next rounds take back by themselves. */

export class Workers implements Attempts {
  /** Why each card did not start when it was last tried. */
  readonly refusals = new Map<string, Refusal>();
  /** The dispatcher's own answer to who may start, for those who have only the workers. */
  board?: Board;
  /** Starts under way, and since when (uptime). */
  private readonly starting = new Map<string, number>();
  private readonly outputs = new Map<string, RunOutput>();
  private readonly trees = new Map<string, Promise<unknown>>();
  /** Repositories whose browser did not start, the tree it was tried in and when. */
  private readonly noBrowser = new Map<string, { why: string; path: string; at: number }>();
  /** Cards whose worktree could not be made ready, why and when. */
  private readonly notReady = new Map<string, { why: string; ended: string; at: number }>();
  /** The last sign of life of an attempt, and when it was seen. */
  private readonly unknown = new Map<string, number>();
  /** How often the workers were looked at: what a look found is not in the log. */
  looks = 0;
  private readonly signs = new Map<string, { heard: number; at: number }>();
  private readonly secret: string;
  private readonly fleet: Fleet;
  /** The temporary shops of the verifiers. */
  readonly shops: Shops;

  constructor(private readonly d: WorkDeps) {
    this.fleet = new Fleet(d);
    this.shops = new Shops({
      home: d.home, settings: d.settings, run: d.run, log: d.log, uptime: () => d.uptime(), fault: (w, e) => d.fault(w, e), env: (r) => this.env(r),
      leased: (a) => d.log.one('SELECT 1 AS yes FROM lease WHERE attempt = ? AND end_pos IS NULL', a) !== undefined,
      make: (o) => this.doers()['worktree.make'](o), remove: (o) => this.doers()['worktree.remove'](o),
    });
    mkdirSync(join(d.home, 'attempts'), { recursive: true, mode: 0o700 });
    const file = join(d.home, 'attempts', 'key');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
    this.secret = readFileSync(file, 'utf8');
  }

  private labelled(card: string, label: string): boolean {
    const v = this.d.log.one(`SELECT value FROM field WHERE card = ? AND name = 'labels'`, card)?.value;
    return String(v ?? '').includes(`"${label}"`);
  }

  // ---- what there is ----

  /** The leases of the agents Tiller started and that have not ended. */
  open(): Lease[] {
    return this.d.log.all(
      `SELECT l.card, l.attempt, l.role, l.pos, l.at, e.data ->> 'repo' AS repo, e.data ->> 'branch' AS branch, l.worktree, e.data ->> 'tool' AS tool, e.data ->> 'model' AS model, e.data ->> 'unit' AS unit, e.data ->> 'machine' AS machine
       FROM lease l JOIN event e ON e.pos = l.pos WHERE l.end_pos IS NULL AND l.role <> 'person' AND e.data ->> 'unit' IS NOT NULL ORDER BY l.pos`) as unknown as Lease[];
  }
  underWay(): string[] {
    const leased = new Set(this.d.log.all('SELECT card FROM lease WHERE end_pos IS NULL').map((l) => String(l.card)));
    const now = this.d.uptime();
    return [...this.starting].filter(([card, since]) => !leased.has(card) && now - since < START_MS).map(([card]) => card);
  }
  private leaseOf(attempt: string): Lease | undefined {
    return this.open().find((l) => l.attempt === attempt);
  }

  files(attempt: string, n = this.runs(attempt)): Record<'dir' | 'brief' | 'env' | 'out' | 'err' | 'exit' | 'temp', string> {
    return filesIn(join(this.d.home, 'attempts', attempt), n);
  }
  /** The machine of a lease; none here, and none for one that settings.json does not list any more. */
  private hostOf(l: Lease): Host | undefined {
    return l.machine ? this.fleet.host(l.machine) : undefined;
  }
  private unitsOf(machine: string | null): Units | undefined {
    if (!machine) return this.d.units;
    const h = this.fleet.host(machine);
    return h && this.fleet.remotes.units(h);
  }
  /** Processes of an attempt so far: the first, and one more for each time it was given words. */
  private runs(attempt: string): number {
    return Number(this.d.log.one(`SELECT count(DISTINCT ref) AS n FROM event WHERE kind = 'effect' AND data ->> 'phase' = 'asked' AND ref >= ?1 || ':' AND ref < ?1 || ';' AND (ref = ?1 || ':start' OR ref LIKE ?1 || ':tell:%')`, attempt)?.n);
  }

  output(attempt: string): RunOutput {
    const file = this.files(attempt).out;
    const o = this.outputs.get(file) ?? new RunOutput(file);
    this.outputs.set(file, o);
    return o;
  }

  token(attempt: string): string {
    return `${attempt}.${createHmac('sha256', this.secret).update(attempt).digest('hex')}`;
  }
  whoIs(token: string): { attempt: string; card: string; role: Role } | undefined {
    const attempt = token.slice(0, token.lastIndexOf('.'));
    const [a, b] = [Buffer.from(token), Buffer.from(this.token(attempt))];
    if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
    const l = this.leaseOf(attempt);
    return l && { attempt, card: l.card, role: l.role };
  }

  async alive(attempt: string): Promise<'yes' | 'no' | 'unknown'> {
    const l = this.leaseOf(attempt);
    if (l) return this.unitsOf(l.machine)?.alive(`${l.unit}-${this.runs(attempt)}`) ?? 'unknown';
    return this.d.log.one('SELECT 1 AS yes FROM lease WHERE attempt = ? AND end_pos IS NULL', attempt) ? 'unknown' : 'no';
  }

  // ---- the start ----

  /** What is missing in the settings, known before anything is tried: it is the fault of no card and costs no try. */
  lacks(card: string, role: Role): Refusal | undefined {
    return this.missing(card, role, repoOf(this.d, card), (tool) => this.loggedIn(tool));
  }

  /** `lacks` for a whole queue: what the cards share is read once, however long it is. It holds only until the next event. */
  lacking(): (card: string, role: Role) => Refusal | undefined {
    const repo = reposOf(this.d);
    let login: boolean | undefined;
    return (card, role) => this.missing(card, role, repo(card), (tool) => (login ??= this.loggedIn(tool)));
  }

  private loggedIn(tool: string): boolean {
    return this.d.log.latest('setting', { ref: `login:${tool}` })?.data.value === true;
  }

  private missing(card: string, role: Role, repo: RepoSettings | undefined, loggedIn: (tool: string) => boolean): Refusal | undefined {
    if (!repo) return { code: 'no_repository', step: `settings.json does not list the repository of ${card}` };
    const browser = this.noBrowser.get(repo.id);
    if (browser && this.d.uptime() - browser.at < BROWSER_MS) return { code: 'no_browser', step: noBrowserText(repo.id, browser.why) };
    const unready = this.notReady.get(card);
    if (unready && this.d.uptime() - unready.at < PREPARE_AGAIN_MS) return { code: 'not_ready', step: unready.why };
    if (role === 'build' && !repo.gate.trim()) return { code: 'no_gate', step: `${repo.id} has no check command (gate)` };
    if (!existsSync(join(repo.node_bin, 'node'))) return { code: 'no_node', step: `node_bin of ${repo.id} holds no node: ${repo.node_bin}` };
    const pass = passed(this.d.settings);
    if (typeof pass === 'string') return { code: 'bad_settings', step: pass };
    const tool = this.d.settings.tools[0];
    if (!tool) return { code: 'no_tool', step: 'settings.json lists no tool' };
    if (tool.driver !== 'claude-code') return undefined;
    if (!loggedIn(tool.id)) return { code: 'no_login', step: `the login of ${tool.id} is switched off (tiller drive login on)` };
    if (!fullModel(tool.model)) return { code: 'no_model', step: `tools[${tool.id}].model must be a full name like claude-opus-5-6, not "${tool.model ?? ''}"` };
    const no = permissionProblem(repo, role, commandsOf(repo, role));
    return no ? { code: 'no_permissions', step: no } : undefined;
  }

  refusal(card: string, role: Role): string | undefined {
    return unpassing((this.lacks(card, role) ?? this.refusals.get(card))?.code);
  }

  /** The coordinator is told once for each reason, and again when it was well in between. */
  private browserSaid(repo: RepoSettings, why: string, path: string): Refusal | undefined {
    const had = this.noBrowser.get(repo.id);
    if (!why) return void this.noBrowser.delete(repo.id);
    this.noBrowser.set(repo.id, { why, path, at: this.d.uptime() });
    const step = noBrowserText(repo.id, why);
    if (had?.why !== why) this.d.log.append({ kind: 'message', ref: randomUUID(), data: { by: 'tiller', kind: 'message', text: step } });
    return { code: 'no_browser', step };
  }

  /** The coordinator is told once for each card, and again only when the command ends another way. */
  private unreadySaid(card: string, failed: string, log: string, what = 'its worktree could not be made ready'): Refusal {
    const why = scrub(`${card} did not start, ${what}: ${failed}`).text;
    const step = `${why}\n${log ? `The whole output is in ${log}. ` : ''}No failed try of the card; tried again every 10 minutes.`;
    // the output differs from run to run, how it ended does not
    const ended = /` ended with (\S+):/.exec(failed)?.[1] ?? '';
    if (this.notReady.get(card)?.ended !== ended) this.d.log.append({ kind: 'message', card, ref: randomUUID(), data: { by: 'tiller', kind: 'message', text: step } });
    this.notReady.set(card, { why: step, ended, at: this.d.uptime() });
    return { code: 'not_ready', step };
  }

  private queued(card: string, role: Role): boolean {
    return this.d.log.one('SELECT 1 AS yes FROM queue WHERE card = ? AND role = ?', card, role) !== undefined;
  }

  /** The pull request of a card may have been repaired by somebody else meanwhile: it is read again before anybody starts. */
  private async lookAgain(card: string): Promise<Refusal | undefined> {
    for (const p of this.d.log.all(`SELECT ref, repo FROM card_pull WHERE card = ? AND state IN ('open', 'draft')`, card)) {
      if (this.d.settings.repos.find((r) => r.id === p.repo)?.local) continue;
      const r = await this.d.outside.ask(`pull:${p.ref}`, ASK_MS).catch(() => undefined);
      if (!r?.ok || !r.answered_at) return { code: 'not_known', step: `${p.ref} could not be read again; the next round tries once more` };
    }
    // a log that begins with this start knows no branches yet: the card may have commits on one
    const repo = repoOf(this.d, card);
    if (!repo || repo.local || this.d.log.one('SELECT 1 AS yes FROM seen WHERE ref = ? AND answered_at IS NOT NULL', `branches:${repo.id}`)) return undefined;
    const r = await this.d.outside.ask(`branches:${repo.id}`, ASK_MS).catch(() => undefined);
    return r?.ok ? undefined : { code: 'not_known', step: `the branches of ${repo.id} were not read yet; the next round tries once more` };
  }

  async start(card: string, role: Role): Promise<boolean> {
    if (this.starting.has(card)) return false;
    this.starting.set(card, this.d.uptime());
    try {
      const why = await this.begin(card, role);
      if (why) this.refusals.set(card, why);
      else this.refusals.delete(card);
      return why === undefined;
    } finally {
      this.starting.delete(card);
    }
  }

  private async begin(card: string, role: Role): Promise<Refusal | undefined> {
    const { log, effects, settings } = this.d;
    const gone: Refusal = { code: 'not_queued', step: 'it is not in the queue any more' };
    if (!this.queued(card, role)) return gone;
    const lacks = this.lacks(card, role);
    if (lacks) return lacks;
    const behind = log.trouble();
    if (behind) return { code: 'log_behind', step: behind };
    const n = Number(log.one(`SELECT count(*) AS n FROM event WHERE kind = 'lease' AND card = ? AND data ->> 'unit' IS NOT NULL`, card)?.n) + 1;
    const attempt = `${card}.${n}`;
    // beside the old Tiller: what it would start is stored, and no lease, or the card would look as if somebody worked on it
    if (effects.mode === 'withheld') {
      await effects.ask('agent.start', `${attempt}:start`, { attempt, role }, card);
      return { code: 'withheld', step: 'the effects are switched off' };
    }
    const unknown = role === 'build' ? await this.lookAgain(card) : undefined;
    if (unknown) return unknown;
    const p = await placeOf(this.d, card, role, n);
    if ('code' in p) return p;
    const bad = this.noBrowser.get(p.repo.id);
    const still = bad && existsSync(bad.path) ? this.browserSaid(p.repo, await browserProblem(this.d.run, bad.path, this.env(p.repo)), bad.path) : undefined;
    if (still) return still;
    const chosen = role === 'build' ? await this.fleet.choose(card, p.repo, p.branch as string, p.path) : undefined;
    if (chosen && 'code' in chosen) return chosen;
    const host = chosen;
    const there = host && this.fleet.there(host, p.repo);
    const path = there ? there.tree(p.branch as string) : p.path;
    const byScript = role === 'verify' && (await this.scriptMay(card, p));
    const busy = this.open();
    // "another AI" on the page
    const wanted = log.latest('setting', { ref: `tool:${card}` })?.data.value;
    const tool = byScript ? { id: SCRIPT, model: undefined } : [...settings.tools].sort((a, b) => Number(b.id === wanted) - Number(a.id === wanted)).find((t) => busy.filter((l) => l.tool === t.id).length < t.at_once);
    if (!tool) return { code: 'tool_full', step: 'every tool has as many sessions as it may have' };
    // the card may name its own model, else it is the one of the tool
    const own = log.one(`SELECT value FROM field WHERE card = ? AND name = 'model'`, card)?.value;
    const model = !byScript && own ? String(own) : tool.model;
    const unit = `tiller-${settings.factory}-${attempt}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    // looked for before the lease: afterwards the newest build of the card is this one
    const session = role === 'build' ? this.refusedSession(card, { tool: tool.id, worktree: path, machine: host?.id ?? null }) : undefined;
    // looked at and taken in one step: whoever comes second finds the card gone from the queue
    let got: boolean;
    try {
      got = log.alone(() => {
        if (!this.queued(card, role) || log.one('SELECT 1 AS yes FROM lease WHERE card = ? AND end_pos IS NULL', card)) return false;
        return log.append({ kind: 'lease', card, ref: attempt, data: { role, by: 'tiller', repo: p.repo.id, worktree: path, tool: tool.id, unit, ...(p.branch ? { branch: p.branch } : {}), ...(model ? { model } : {}), ...(host ? { machine: host.id } : {}) } }) > 0;
      });
    } catch (e) {
      // a lease that is not on the disk is none: nothing was stored, and it is no try
      return { code: 'log_behind', step: `the lease could not be stored: ${String(e)}` };
    }
    const lease = got ? this.leaseOf(attempt) : undefined;
    if (!lease) return gone;
    const failed = (error: unknown): Refusal => {
      this.end(lease, { how: 'nothing', why: `no start: ${String(error)}` });
      return { code: 'start_failed', step: String(error) };
    };
    const f = this.files(attempt, 1);
    mkdirSync(f.temp, { recursive: true, mode: 0o700 });
    const prepare = p.repo.prepare ? { prepare: p.repo.prepare } : {};
    const tree: TreeOrder | (RemoteTree & { machine: string }) = host && there
      ? { machine: host.id, repo: there.repo.path, base: p.repo.base, branch: p.branch as string, path, env: there.env, log: join(f.dir, 'prepare.log'), ...prepare }
      : {
        repo: p.repo.path, base: p.repo.base, local: p.repo.local, path, own: folders(this.d).all, log: join(f.dir, 'prepare.log'), env: this.env(p.repo),
        ...(p.merge ? { merge: p.merge } : {}), ...(p.branch ? { branch: p.branch } : {}), ...prepare,
        browser: Array.isArray(settings.work.browser) && settings.work.browser.includes(p.repo.id),
      };
    const made = await effects.ask('worktree.make', `${attempt}:tree`, tree, card);
    const broke = String(made.phase === 'done' ? (made.result.not_ready ?? '') : made.result.error);
    if (!host && DISK_FULL.test(broke)) return this.diskFull(lease, `${card} did not start: ${broke}`);
    if (made.phase !== 'done') return host ? this.machineFailed(lease, host, broke) : failed(broke);
    if (made.result.not_ready) {
      const unready = this.unreadySaid(card, String(made.result.not_ready), tree.log);
      this.end(lease, { how: 'interrupted', why: unready.step });
      return unready;
    }
    const none = this.browserSaid(p.repo, String(made.result.no_browser ?? ''), p.path);
    if (none) {
      // the machine's fault: no failed try of the card
      this.end(lease, { how: 'interrupted', why: none.step });
      return none;
    }
    const noShop = byScript ? undefined : await this.ownShop(lease, p);
    if (noShop) return noShop;
    this.notReady.delete(card);
    const words = role === 'build' ? untold(log, card) : [];
    const shop = this.shops.of(attempt);
    writeFileSync(f.brief, brief(log, { card, role, repo: p.repo, worktree: path, temp: there ? join(there.dir(attempt), 'tmp') : f.temp, merges: p.merges, ...(p.branch ? { branch: p.branch } : {}), ...siteOfBrief(this.d, p.env), ...(shop ? { shop: shop.tree } : {}), ...(role === 'verify' ? { files: leftBy(this.d, card), vars: varsOf(this.d.settings) } : {}) }), { mode: 0o600 });
    const r = await effects.ask('agent.start', `${attempt}:start`, { attempt, role, ...(session ? { session } : {}) }, card);
    // over there it may run although no answer came: the lease stays while that is not ruled out, so no second one starts
    if (r.phase !== 'done' && (!host || (await this.alive(attempt)) === 'no')) return host ? this.machineFailed(lease, host, String(r.result.error)) : failed(r.result.error);
    this.gave(card, attempt, words);
    return undefined;
  }

  /** A verifier that would get the fixed accounts gets a shop of its own instead. Not on production: there it only reads. */
  private async ownShop(lease: Lease, p: Place): Promise<Refusal | undefined> {
    const pass = this.d.settings.work.pass_env;
    if (lease.role !== 'verify' || (p.env && p.env === p.repo.production) || !(Array.isArray(pass) && pass.some((n) => FIXED.test(String(n))))) return undefined;
    const source = await this.shops.source();
    if (!source) return undefined;
    try {
      await this.shops.open(lease.attempt, source, join(folders(this.d).make, '.verify', `${lease.attempt.toLowerCase()}.shop`));
    } catch (e) {
      const unready = this.unreadySaid(lease.card, String(e), '', 'it got no temporary shop');
      this.end(lease, { how: 'interrupted', why: unready.step });
      return unready;
    }
    if (this.leaseOf(lease.attempt)) return undefined;
    void this.shops.closeDue();
    return { code: 'not_queued', step: 'it was ended while its shop was made' };
  }

  /**
   * A refused pull request goes back to the worker who wrote it: the session of the last build that ran, when it can be gone
   * on with here (same tool, folder and machine). One that ended with nothing is not tried again: the next starts fresh.
   */
  private refusedSession(card: string, here: { tool: string; worktree: string; machine: string | null }): string | undefined {
    const { log } = this.d;
    if (!log.one(`SELECT 1 AS yes FROM card_pull WHERE card = ? AND state = 'open' AND review_ok = 0`, card)) return undefined;
    const last = log.one(
      `SELECT l.attempt, l.how, l.worktree, e.data ->> 'tool' AS tool, e.data ->> 'machine' AS machine FROM lease l JOIN event e ON e.pos = l.pos
       WHERE l.card = ? AND l.role = 'build' AND EXISTS (SELECT 1 FROM event s WHERE s.kind = 'effect' AND s.ref = l.attempt || ':start') ORDER BY l.pos DESC`, card);
    if (!last || last.how === 'nothing' || last.tool !== here.tool || last.worktree !== here.worktree || last.machine !== here.machine) return undefined;
    return this.output(String(last.attempt)).read().session;
  }

  /** The machine's fault: no failed try, and no long wait for the card, so that it starts soon after there is room again. */
  private diskFull(lease: Lease, words: string): Refusal {
    const why = scrub(words).text;
    this.d.fault('disk', why);
    this.end(lease, { how: 'interrupted', why });
    return { code: 'start_failed', step: why };
  }

  /** The machine's fault: no failed try of the card, and new work goes elsewhere for a while. */
  private machineFailed(lease: Lease, host: Host, why: string): Refusal {
    this.fleet.shun(host);
    this.d.fault(`machine:${host.id}`, why);
    this.end(lease, { how: 'interrupted', why: `${host.id}: ${why}` });
    return { code: 'start_failed', step: why };
  }

  /** Its clauses are commands, nobody changed them after the work began, and no script failed on this merge before. */
  private async scriptMay(card: string, p: Place): Promise<boolean> {
    const { log, run } = this.d;
    if (p.merges.length !== 1 || !p.merge || typeof scriptClauses(log, card, p.repo) === 'string') return false;
    const verify = String(log.one('SELECT verify FROM card WHERE card = ?', card)?.verify ?? '');
    const before = log.one(`SELECT 1 AS yes FROM event l JOIN pull m ON m.merge_sha = ?2 WHERE l.kind = 'lease' AND l.card = ?1 AND l.data ->> 'tool' = ?3 AND l.pos > m.pos`, card, p.merge, SCRIPT);
    return !before && asWritten(log, card, verify, p.merge) && (await mergeProblem(run, p.repo, p.merge)) === '';
  }

  private gave(card: string, attempt: string, words: { ref: string }[]): void {
    for (const w of words) this.d.log.append({ kind: 'told', card, ref: w.ref, data: { by: 'tiller', given: attempt } });
  }

  private env(repo: RepoSettings): Record<string, string> {
    const keep = ['HOME', 'USER', 'LOGNAME', 'LANG', 'SHELL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : []));
    // the repository's node comes first, also before a PATH in its own settings
    return { ...Object.fromEntries(keep), ...repo.env, PATH: pathOf(repo.node_bin) };
  }

  /** Everything systemd needs for one process of an attempt. */
  private spec(l: Lease, n: number, session?: string): UnitSpec {
    const { settings, home } = this.d;
    const repo = settings.repos.find((r) => r.id === l.repo);
    const script = l.tool === SCRIPT;
    const tool = script ? ({ id: SCRIPT, driver: 'argv', argv: ['tiller', 'verify', 'script', l.card], at_once: 1 } as const) : settings.tools.find((t) => t.id === l.tool);
    if (!repo || !tool) throw new Error(`settings.json does not list ${l.repo} or ${l.tool} any more`);
    const host = this.hostOf(l);
    if (l.machine && !host) throw new Error(`settings.json does not list the machine ${l.machine} any more`);
    const there = host && this.fleet.there(host, repo);
    const f = there ? filesIn(there.dir(l.attempt), n) : this.files(l.attempt, n);
    // over there is no way back to this Tiller, and a builder needs none
    const own = { TMPDIR: there ? f.temp : shortOf(f.temp), TILLER_ATTEMPT: l.attempt, TILLER_CARD: l.card, ...(there ? {} : { TILLER_ATTEMPT_TOKEN: this.token(l.attempt), TILLER_URL: this.d.url }) };
    const bin = host?.claude ?? (typeof settings.work.claude === 'string' ? settings.work.claude : join(homedir(), '.local/bin/claude'));
    const fill: Record<string, string> = { '{brief}': f.brief, '{role}': l.role, '{worktree}': l.worktree };
    const argv = tool.driver === 'claude-code' ? claudeArgv({ bin, repo: there?.repo ?? repo, role: l.role, model: l.model, dirs: [f.temp], worktree: l.worktree, prodFault: this.labelled(l.card, PROD_FAULT), ...(session ? { session } : {}) }) : (tool.argv ?? []).map((a) => fill[a] ?? a);
    if (!argv.length) throw new Error(`tools[${tool.id}] has no argv`);
    // not in env(): that one is stored with the order for the worktree
    const all = script ? { env: {}, missing: [] } : passed(settings);
    if (typeof all === 'string') throw new Error(all);
    // another machine gets only what its own entry names
    const pass = host ? sentTo(host, all) : all;
    if (pass.missing.length) this.d.fault(`worker:${l.card}`, `${l.attempt} runs without ${pass.missing.join(', ')}: not in Tiller's environment`);
    const shop = this.shops.of(l.attempt);
    const given = shop ? Object.fromEntries(Object.entries(pass.env).filter(([name]) => !FIXED.test(name))) : pass.env;
    return { unit: `${l.unit}-${n}`, cwd: l.worktree, argv, env: { ...given, ...shop?.env, ...(there ? there.env : this.env(repo)), ...SESSION_ENV, ...own, ...(there ? {} : { PATH: pathOf(writeCli(join(home, 'bin')), repo.node_bin) }) }, env_file: f.env, stdin: f.brief, out: f.out, err: f.err, exit: f.exit };
  }

  // ---- while it runs ----

  tell(card: string, words: string, by: string): void {
    this.d.log.append({ kind: 'told', card, ref: randomUUID(), data: { by, text: words } });
  }

  /** Systemd did not say for half a minute whether it lives. Nothing is concluded from that: a person who knows can say that it stopped. */
  lost(attempt: string): boolean {
    return (this.unknown.get(attempt) ?? 0) >= LOST_LOOKS;
  }

  async stop(attempt: string, by: string): Promise<void> {
    const l = this.leaseOf(attempt);
    if (!l) return;
    const n = this.runs(attempt);
    // a machine that did not answer is asked again, under a new name: an effect that failed stays failed
    const id = `${attempt}:stop:${n}`;
    const failed = Number(this.d.log.one(`SELECT count(*) AS n FROM event WHERE kind = 'effect' AND ref LIKE ? || '%' AND data ->> 'phase' = 'failed'`, id)?.n);
    const r = await this.d.effects.ask('agent.stop', failed ? `${id}:${failed}` : id, { unit: `${l.unit}-${n}`, by, machine: l.machine }, l.card);
    if (r.phase === 'failed') this.d.fault(`stop:${attempt}`, r.result.error);
  }

  /** One look at every open attempt: its end is stored, and one that is silent or runs on another model is stopped. */
  async watch(): Promise<void> {
    // not waited for: removing a shop takes minutes
    void this.shops.closeDue();
    await Promise.all(this.open().filter((l) => !this.starting.has(l.card)).map((l) => this.look(l).catch((e: unknown) => this.d.fault(`worker:${l.card}`, e))));
    this.looks++;
  }

  private async look(l: Lease): Promise<void> {
    const n = this.runs(l.attempt);
    if (n === 0) return this.end(l, { how: 'interrupted', why: NEVER_STARTED });
    const alive = (await this.unitsOf(l.machine)?.alive(`${l.unit}-${n}`)) ?? 'unknown';
    // what is not known is never taken for an end: the lease stays, and the card is given to nobody else
    if (alive === 'unknown' || !(await this.copy(l, n, alive === 'no'))) {
      this.signs.delete(l.attempt); // the time without an answer is no silence of the worker
      return void this.unknown.set(l.attempt, (this.unknown.get(l.attempt) ?? 0) + 1);
    }
    this.unknown.delete(l.attempt);
    if (alive === 'no') return this.finish(l, n);
    const out = this.output(l.attempt);
    const { model } = out.read();
    if (l.model && model && !sameModel(l.model, model)) {
      this.d.fault(`model:${l.card}`, `${l.attempt} runs on ${model}, not on ${l.model}`);
      return this.stop(l.attempt, 'tiller, because of the model');
    }
    const limit = Number(this.d.settings.work.silent_min ?? 30) * 60_000;
    // counted while this process ran: neither a clock that jumps nor a machine that slept makes a worker silent
    const sign = this.signs.get(l.attempt);
    if (sign?.heard !== out.heard) return void this.signs.set(l.attempt, { heard: out.heard, at: this.d.uptime() });
    const silent = this.d.uptime() - sign.at;
    return limit > 0 && silent > limit ? this.stop(l.attempt, 'tiller, because it was silent') : undefined;
  }

  /** What an agent on another machine wrote, brought here; true also for one that runs here. */
  private async copy(l: Lease, n: number, ended: boolean): Promise<boolean> {
    const host = this.hostOf(l);
    const repo = this.d.settings.repos.find((r) => r.id === l.repo);
    if (!host || !repo) return !l.machine;
    const [from, to] = [filesIn(this.fleet.there(host, repo).dir(l.attempt), n), this.files(l.attempt, n)];
    for (const file of ended ? (['out', 'err', 'exit'] as const) : (['out'] as const)) if (!(await this.fleet.remotes.pull(host, from[file], to[file]))) return false;
    return true;
  }

  private async finish(l: Lease, n: number): Promise<void> {
    const f = this.files(l.attempt, n);
    const end = endOf(f.exit);
    if (!end) return this.end(l, { how: 'interrupted', why: 'the machine stopped, or it never ran' });
    const said = this.output(l.attempt).read();
    const ok = end.how === 'exited' && end.code === '0';
    const by = this.d.log.one(`SELECT data -> 'args' ->> 'by' AS by FROM event WHERE kind = 'effect' AND ref LIKE ? || ':stop:%' AND data ->> 'phase' = 'asked' ORDER BY pos DESC LIMIT 1`, l.attempt)?.by;
    if (ok && !by && said.session && (await this.giveWords(l, said.session, n))) return undefined;
    const host = this.hostOf(l);
    const handed = await handedOver(host ? { ...this.d, run: this.fleet.remotes.on(host) } : this.d, l, end, statSync(f.exit).mtimeMs);
    if (handed === 'wait') return undefined;
    const exit = end.how === 'exited' ? { exit: Number(end.code) } : {};
    // the next builder gets what a verifier found out. A builder's commits with a question are no hand-over: once merged, nobody would see it
    if (handed === true && (l.role === 'verify' || by || !ok || !blocked(said))) return this.end(l, { how: 'handed_over', ...exit, ...(l.role === 'verify' && said.last ? { why: said.last.trim() } : {}) });
    if (ok && !by && l.role === 'build' && handed === 'no commit' && noCode(said)) return this.end(l, { how: 'handed_over', no_code: true, exit: 0, why: (said.last ?? '').trim() });
    if (by) return this.end(l, { how: String(by).startsWith('tiller') ? 'nothing' : 'interrupted', why: `stopped by ${by}` });
    // no verdict of a script is a verifier's work, and no failed try
    if (l.tool === SCRIPT) return this.end(l, { how: 'interrupted', why: `script: ${tail(f.out) || tail(f.err)}` });
    // the coordinator sees which commands it lacked: a run of the same kind would lack them too
    const lacked = said.refused.length ? `\nRefused to it: ${said.refused.slice(0, 10).join(' | ')}` : '';
    const last = `${(said.last ?? '').trim().slice(0, WORDS)}${lacked}`.trim();
    if (outOfPlan(said)) return this.end(l, { how: 'interrupted', why: `limit: ${last}` });
    this.end(l, { how: 'nothing', ...exit, why: [ok ? '' : `${end.how} ${end.code}`, handed === true ? '' : handed, last || tail(f.err) || tail(f.out)].filter(Boolean).join('. ') });
    // it ended by itself: another run would find the same, so the coordinator reads first what it says
    const open = said.open.length ? `it ended while its own command still ran: ${said.open.join(', ')}` : '';
    if (ok && (blocked(said) || handed === 'no commit' || handed === 'no verdict')) this.asks(l, open || last || `${handed}, and it gave no reason`);
  }

  private asks(l: Lease, words: string): void {
    const why = scrub(words).text;
    this.d.log.append(
      { kind: 'wait', card: l.card, data: { by: l.attempt, person: 'coordinator', note: why } },
      { kind: 'message', card: l.card, ref: `${l.attempt}:blocked`, data: { by: l.attempt, kind: 'message', text: why } },
    );
  }

  /** Words that came while it worked: the same session goes on with them, under the same lease. */
  private async giveWords(l: Lease, session: string, n: number): Promise<boolean> {
    const words = l.role === 'build' ? untold(this.d.log, l.card) : [];
    if (!words.length || n >= TELLS) return false;
    writeFileSync(this.files(l.attempt, n + 1).brief, `${words.map((w) => w.text).join('\n\n')}\n\nThen finish as the first message says.`, { mode: 0o600 });
    const r = await this.d.effects.ask('agent.tell', `${l.attempt}:tell:${n + 1}`, { attempt: l.attempt, n: n + 1, session }, l.card);
    if (r.phase === 'done') this.gave(l.card, l.attempt, words);
    return true;
  }

  end(l: Lease, end: End): void {
    this.signs.delete(l.attempt);
    // they hold the token and what was passed on; every process of the attempt has ended
    for (let n = this.runs(l.attempt); n > 0; n--) rmSync(this.files(l.attempt, n).env, { force: true });
    if (!l.machine) rmSync(shortOf(this.files(l.attempt, 1).temp), { force: true });
    this.d.log.append({ kind: 'lease_end', card: l.card, ref: l.attempt, data: { how: end.how, no_code: end.no_code === true, ...(end.why ? { why: scrub(end.why).text.slice(0, WORDS) } : {}), ...(end.exit === undefined ? {} : { exit: end.exit }) } });
    this.cleanThere(l, end);
    if (l.role === 'verify') void this.shops.closeDue();
    // a verifier leaves nothing in his tree; git keeps one that is not clean, and the cleaning looks at it later
    const repo = this.d.settings.repos.find((r) => r.id === l.repo);
    if (l.role === 'verify') void this.d.effects.ask('worktree.remove', `${l.attempt}:gone`, { repo: repo?.path, path: l.worktree }, l.card);
    // the state of a branch without a remote depends on how its last worker ended: read now, not at the next look
    else if (repo?.local && l.branch) void this.d.outside.ask(`pull:${repo.id}:${l.branch}`, ASK_MS).catch(() => undefined);
  }

  /** Over there the environment files go too, and a tree that was handed over: the branch keeps its commits. */
  private cleanThere(l: Lease, end: End): void {
    const host = this.hostOf(l);
    const repo = this.d.settings.repos.find((r) => r.id === l.repo);
    const n = this.runs(l.attempt);
    if (!host || !repo || !host.repos[repo.id] || n === 0) return;
    const there = this.fleet.there(host, repo);
    const files = Array.from({ length: n }, (_, i) => filesIn(there.dir(l.attempt), i + 1).env);
    const tree = end.how === 'handed_over' ? { repo: there.repo.path, path: l.worktree } : {};
    void this.d.effects.ask('worktree.remove', `${l.attempt}:gone`, { machine: host.id, files, ...tree }, l.card);
  }

  // ---- the doers ----

  /** An agent ran when it left its end in a file or systemd knows it. A worktree nobody waits for any more is made again by the next start. */
  observers(): Record<'worktree.make' | 'worktree.remove' | 'agent.start' | 'agent.tell', Observer> {
    const ran = async (args: Record<string, unknown>): Promise<Observed> => {
      const attempt = String(args.attempt);
      const n = Number(args.n ?? 1);
      if (existsSync(this.files(attempt, n).exit)) return { is: 'done', result: {} };
      const l = this.leaseOf(attempt);
      if (!l) return { is: 'not_done' };
      const alive = (await this.unitsOf(l.machine)?.alive(`${l.unit}-${n}`)) ?? 'unknown';
      if (alive === 'unknown') return { is: 'unknown', why: `systemd does not say whether ${l.unit}-${n} runs` };
      return alive === 'yes' ? { is: 'done', result: { unit: `${l.unit}-${n}` } } : { is: 'not_done' };
    };
    return {
      'worktree.make': async (args) => {
        const o = args as TreeOrder & { machine?: string };
        const host = o.machine ? this.fleet.host(o.machine) : undefined;
        return treeSeen(this.d.run, o, host && this.fleet.remotes.on(host));
      },
      // a later run of the branch works in the same folder: then it stays
      'worktree.remove': async (args) => (this.open().some((l) => l.worktree === args.path) ? { is: 'not_done' } : { is: 'carry_on', run: () => this.doers()['worktree.remove'](args) }),
      'agent.start': ran,
      // words the run was given are not given a second time
      'agent.tell': async (args, at) => {
        const seen = await ran(args);
        const card = this.d.log.one('SELECT card FROM lease WHERE attempt = ?', String(args.attempt))?.card;
        if (seen.is === 'done' && card) {
          const before = new Set(this.d.log.events('told', { card: String(card) }).filter((t) => t.data.text && t.at <= at).map((t) => t.ref));
          this.gave(String(card), String(args.attempt), untold(this.d.log, String(card)).filter((w) => before.has(w.ref)));
        }
        return seen;
      },
    };
  }

  doers(): Record<'worktree.make' | 'worktree.remove' | 'agent.start' | 'agent.stop' | 'agent.tell', Doer> {
    const { run } = this.d;
    const there = (id: unknown): Host => {
      const h = this.fleet.host(String(id));
      if (!h) throw new Error(`settings.json does not list the machine ${String(id)} any more`);
      return h;
    };
    const launch = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const l = this.leaseOf(String(args.attempt));
      if (!l) throw new Error(`${String(args.attempt)} has no lease`);
      const n = Number(args.n ?? 1);
      const s = this.spec(l, n, args.session as string | undefined);
      if (l.machine) {
        const host = there(l.machine);
        const made = await this.fleet.remotes.on(host)('mkdir', ['-p', String(s.env.TMPDIR)]);
        if (made.exit !== 0) throw new Error(`${host.id}: ${made.err.trim().slice(-300)}`);
        await this.fleet.remotes.write(host, s.stdin, readFileSync(this.files(l.attempt, n).brief, 'utf8'));
      }
      else link(this.files(l.attempt, n).temp);
      await asWork(() => (this.unitsOf(l.machine) as Units).start(s));
      return { unit: s.unit };
    };
    return {
      // one at a time in a repository: git locks its own files
      'worktree.make': (args) => {
        const o = args as TreeOrder & { machine?: string };
        const at = `${o.machine ?? ''}:${o.repo}`;
        const next = (this.trees.get(at) ?? Promise.resolve()).then(() => (o.machine ? this.fleet.remotes.tree(there(o.machine), args as RemoteTree) : makeTree(run, o)));
        this.trees.set(at, next.catch(() => undefined));
        return next;
      },
      'worktree.remove': (args) => (args.machine ? this.fleet.remotes.clean(there(args.machine), args as { files: string[]; repo?: string; path?: string }) : removeTree(run, args as { repo: string; path: string })),
      'agent.start': launch,
      'agent.tell': launch,
      'agent.stop': async (args) => {
        const units = args.machine ? this.fleet.remotes.units(there(args.machine)) : this.d.units;
        await units.stop(String(args.unit));
        return {};
      },
    };
  }
}

const filesIn = (dir: string, n: number): Record<'dir' | 'brief' | 'env' | 'out' | 'err' | 'exit' | 'temp', string> => ({ dir, brief: join(dir, `brief.${n}.md`), env: join(dir, `env.${n}`), out: join(dir, `out.${n}.jsonl`), err: join(dir, `err.${n}.log`), exit: join(dir, `exit.${n}`), temp: join(dir, 'tmp') });

const noBrowserText = (repo: string, why: string): string => `no worker or verifier starts in ${repo}, its browser does not start: ${why}. Install what it lacks (npx playwright install --with-deps chromium), or name the folder of its libraries in LD_LIBRARY_PATH of its env. Tried again every 5 minutes.`;

function tail(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim().slice(-600);
  } catch {
    return '';
  }
}

/** A short name for an attempt's temporary folder: a socket path in it (tsx makes one) is cut off after 107 bytes. A link, so what is written there stays with the attempt. In /tmp itself: Tiller's own TMPDIR may be long too. */
export const shortOf = (temp: string): string => join('/tmp',`tla-${createHash('sha256').update(temp).digest('hex').slice(0, 10)}`);
function link(temp: string): void {
  rmSync(shortOf(temp), { force: true });
  symlinkSync(temp, shortOf(temp));
}

function varsOf(settings: Parameters<typeof passed>[0]): string[] {
  const pass = passed(settings);
  return typeof pass === 'string' ? [] : Object.keys(pass.env);
}
