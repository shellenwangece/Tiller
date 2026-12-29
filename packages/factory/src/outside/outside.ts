// The main-process side: keeps the reading process alive, puts what it says into the log, and answers "ask once more, now".
import { createInterface } from 'node:readline';
import { checked, type EventIn } from '../contract/events.ts';
import { cardsIn } from '../contract/names.ts';
import type { Log, Outside, Reading, Settings } from '../contract/ports.ts';
import type { EventLog } from '../state/log.ts';
import { loop } from './net.ts';
import { startReader } from './read.ts';
import type { Line, Question } from './reader.ts';
import { OutsideSettings, type Start } from './settings.ts';
import { leased } from './whose.ts';

const TICK_MS = 5_000;
/** Ticks of ours without a line from the reader, which writes one every 10 s: two minutes in which we ran ourselves. */
const SILENT_TICKS = 24;
/** Numbers that never stand still are kept in memory; the log gets one of them this often, and when it turns good or bad. */
const COARSE_MS = 300_000;
const KEEP_MS = 30 * 60_000;

export type Value = { ok: boolean; at: string; value: Record<string, unknown> };
type Of<K extends EventIn['kind']> = Extract<EventIn, { kind: K }>;
type Options = { log: Log & Partial<Pick<EventLog, 'notBefore'>>; clock: { now(): string }; settings: Settings; home: string; machine: string; fault: (where: string, e: unknown) => void; changed?: () => void; start?: typeof startReader; /** Effects are withheld: the reading process runs no script that writes. */ withheld?: boolean };

export class Reader implements Outside {
  /** The newest event that was in the log when the source of this line was looked at before. */
  private after = '';
  private child: ReturnType<typeof startReader> | undefined;
  private quiet = 0;
  private lineAt: string | undefined;
  private asked = 0;
  /** The settings the process that runs was given; a changed file makes a new object. */
  private used: unknown;
  private fails = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly waiting = new Map<number, { done: (r: Reading) => void; fail: (e: Error) => void }>();
  private readonly logged = new Map<string, number>();
  /** The newest version each pull request and run was read at (`source_rev`). */
  private readonly revs = new Map<string, string>();
  /** The newest value of each thing read, and the newest line of each source, also when it brought nothing. */
  readonly now = new Map<string, Value>();
  readonly last = new Map<string, Reading>();
  /** The last half hour of what moves all the time. */
  readonly recent = new Map<string, Value[]>();
  /** Usage of the last 45 minutes by session, model and minute. The log has it in steps of ten minutes, a little later. */
  readonly minutes = new Map<string, Of<'usage'>>();

  constructor(private readonly o: Options) {}

  open(): void {
    this.launch();
    this.timer = setInterval(() => {
      if (++this.quiet >= SILENT_TICKS) this.child?.kill('SIGKILL');
      else if (this.child && this.used !== this.o.settings.outside) this.again();
    }, TICK_MS);
  }
  close(): void {
    clearInterval(this.timer);
    this.stop();
  }
  private stop(): void {
    clearTimeout(this.retry);
    const c = this.child;
    this.child = undefined;
    c?.kill();
    this.drop('the reader stops');
  }
  /** The settings changed: a new process reads them. */
  private again(): void {
    this.stop();
    this.launch();
  }
  get machine(): string {
    return this.o.machine;
  }
  alive(): string | undefined {
    return this.child ? this.lineAt : undefined;
  }

  private drop(why: string): void {
    for (const w of this.waiting.values()) w.fail(new Error(why));
    this.waiting.clear();
  }

  private begin(): Start {
    const { log, settings } = this.o;
    const outside = OutsideSettings.parse(settings.outside);
    const seen = (ref: string): string | undefined => log.one('SELECT answered_at AS at FROM seen WHERE ref = ?', ref)?.at as string | undefined;
    const since = outside.github.repos.flatMap((r) => (seen(`github:${r}`) ? [[r, seen(`github:${r}`) as string]] : []));
    const usage = log.one(`SELECT max(at) AS at FROM event WHERE kind = 'usage'`)?.at as string | null;
    const dir = settings.work?.worktrees_dir;
    // the script that asks for the quota writes a file the live Tiller reads
    const own = this.o.withheld ? { ...outside, agents: { ...outside.agents, ask_quota: false } } : outside;
    return { settings: own, repos: settings.repos, home: this.o.home, machine: this.o.machine, usage_since: usage ?? '', pulls_since: Object.fromEntries(since), ...(typeof dir === 'string' && dir ? { worktrees_dir: dir } : {}) };
  }

  private launch(): void {
    let first: Start;
    this.used = this.o.settings.outside;
    try {
      first = this.begin();
    } catch (e) {
      // wrong settings: tried again, since the file can be put right without a restart
      this.o.fault('outside settings', e);
      this.retry = setTimeout(() => this.launch(), 30_000);
      return;
    }
    const c = (this.o.start ?? startReader)();
    this.child = c;
    this.quiet = 0;
    const gone = (why: string): void => {
      if (this.child !== c) return;
      this.child = undefined;
      this.drop('the reader ended');
      try {
        this.o.log.append({ kind: 'self', ref: 'reader', data: { text: why } });
      } catch (e) {
        this.o.fault('the reader ended', e);
      }
      this.retry = setTimeout(() => this.launch(), Math.min(60_000, 1000 * 2 ** this.fails++));
    };
    c.once('error', (e) => gone(e.message));
    c.once('exit', (code, signal) => gone(this.quiet >= SILENT_TICKS ? 'silent for two minutes' : `ended: ${signal ?? code}`));
    c.stdin?.on('error', () => undefined);
    if (c.stdout) createInterface({ input: c.stdout }).on('line', (l) => this.child === c && this.line(l));
    c.stdin?.write(`${JSON.stringify(first)}\n`);
  }

  private line(text: string): void {
    this.quiet = 0;
    this.lineAt = this.o.clock.now();
    let r: Line;
    try {
      r = JSON.parse(text) as Line;
      this.take(r);
    } catch (e) {
      this.o.fault('a line of the reader', e);
      return;
    }
    if (r.ok && r.source !== `machine:${this.o.machine}`) this.fails = 0;
    const w = r.ask === undefined ? undefined : this.waiting.get(r.ask);
    if (r.ask !== undefined) this.waiting.delete(r.ask);
    w?.done(r);
    this.o.changed?.();
  }

  ask(source: string, limit_ms: number, more: Omit<Question, 'ask' | 'source'> = {}): Promise<Reading> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin) return reject(new Error('the reader does not run'));
      const ask = ++this.asked;
      const off = loop.limit(limit_ms, () => {
        this.waiting.delete(ask);
        reject(new Error(`${source}: no answer in time`));
      });
      this.waiting.set(ask, { done: (r) => (off(), resolve(r)), fail: (e) => (off(), reject(e)) });
      this.child.stdin.write(`${JSON.stringify({ ask, source, ...more } satisfies Question)}\n`);
    });
  }

  /**
   * Puts a reading into the log. A failure says nothing, late or not. An answer that came is true however late we
   * were: only its absence means nothing then.
   */
  take(r: Line): void {
    // the reader's clock is the machine's, which may just have been set: its times count from now, by our clock
    const now = this.o.clock.now();
    const took = r.answered_at ? Math.min(Math.max(0, Date.parse(r.answered_at) - Date.parse(r.asked_at)), 60_000) : 0;
    r = { ...r, asked_at: new Date(Date.parse(now) - took).toISOString(), ...(r.answered_at ? { answered_at: now } : {}) };
    this.last.set(r.source, r);
    this.after = this.o.log.notBefore?.(r.source) ?? '';
    this.o.log.alone(() => {
      if (r.stuck) this.o.log.append({ kind: 'self', ref: 'stuck', data: { text: `reader/${r.source}: ${r.stuck}` } });
      this.o.log.seen({ ref: r.source, asked_at: r.asked_at, late_ms: r.late_ms, ok: r.ok, ...(r.answered_at ? { answered_at: r.answered_at } : {}), ...(r.error ? { error: r.error } : {}) });
      for (const e of r.ok ? r.events : []) {
        try {
          this.one(e, r.answered_at ?? r.asked_at);
        } catch (error) {
          this.o.fault(`${r.source} ${e.kind} ${e.ref ?? ''}`, error); // one bad event must not stop the others
        }
      }
      if (r.ok && r.ask === undefined && /^(branches|local):/.test(r.source)) this.goneBranches(r);
    }, true);
  }

  private one(e: EventIn, at: string): void {
    if (e.kind === 'reading') this.reading(e, at);
    else if (e.src) this.o.log.append(e);
    else if (e.kind === 'usage') this.minute(e);
    else if (e.kind === 'session') {
      // as it was first seen: a session that goes on in another folder is still the same one
      if (!this.o.log.one(`SELECT 1 AS x FROM event WHERE kind = 'session' AND ref = ?`, e.ref ?? '')) this.o.log.append(e);
    } else if (e.kind === 'link') this.byBranch(e);
    else if (e.kind === 'branch') {
      const { repo, head, unmerged } = e.data;
      // the log knows older merges than the reader
      const merged = unmerged === undefined && this.o.log.one(`SELECT 1 AS x FROM event WHERE kind = 'pull' AND ref >= ?1 || '#' AND ref < ?1 || '$' AND data ->> 'state' = 'merged' AND data ->> 'head' = ?2`, repo, head);
      this.newer({ ...e, data: { ...e.data, ...(merged ? { unmerged: false } : {}), cards: this.cards((e.ref ?? '').slice(e.data.repo.length + 1)) } }, at);
    } else this.newer(e.kind === 'pull' ? this.withCards(e) : e, at);
  }

  /** A session somebody started by hand in the folder of a card's branch. A lease and what was said before go first. */
  private byBranch(e: Of<'link'>): void {
    const { log } = this.o;
    const [ref, branch] = [e.ref ?? '', e.card ?? ''];
    const s = log.events('session', { ref })[0];
    if (!s || log.events('link', { ref }).length || leased(log)(ref, s.data.cwd, s.at)) return;
    const said = log.events('link').findLast((l) => l.data.what === 'branch' && l.ref.slice(l.ref.indexOf(':') + 1) === branch);
    // the reader may have the card itself, from an agent's task name
    const named = log.one(`SELECT 1 AS x FROM event WHERE kind = 'card' AND card = ?`, branch) ? branch : undefined;
    const card = named ?? (said?.data.on ? said.card : this.cards(branch).find((c) => c !== said?.card));
    if (card) log.append({ ...e, card });
  }

  /** A branch that is not in the whole list any more was deleted, and nothing of it can still be merged. */
  private goneBranches(r: Reading): void {
    const repo = r.source.slice(r.source.indexOf(':') + 1);
    // the branches only: a landing is read on after its branch was deleted
    const there = new Set(r.events.filter((e) => e.kind === 'branch').map((e) => e.ref));
    const latest = (kind: 'branch' | 'pull') => this.o.log.all(`SELECT ref, data, max(pos) AS pos FROM event WHERE kind = ?2 AND ref >= ?1 || ':' AND ref < ?1 || ';' GROUP BY ref`, repo, kind);
    // without a remote the branch is the pull request (`repo:branch`, not `repo#1`): nobody else closes it
    for (const row of latest('pull')) {
      const data = JSON.parse(String(row.data)) as Of<'pull'>['data'];
      if (there.has(String(row.ref)) || (data.state !== 'open' && data.state !== 'draft')) continue;
      this.newer({ kind: 'pull', ref: String(row.ref), data: { ...data, state: 'closed' } }, r.answered_at ?? r.asked_at);
    }
    for (const row of latest('branch')) {
      const data = JSON.parse(String(row.data)) as Of<'branch'>['data'];
      if (data.gone || there.has(String(row.ref))) continue;
      const { unmerged, ...rest } = data;
      // the card must not wait for it; of a branch without a card nothing is claimed
      const now = unmerged === false || (unmerged && data.cards.length) ? { unmerged: false } : {};
      this.newer({ kind: 'branch', ref: String(row.ref), data: { ...rest, ...now, gone: true } }, r.answered_at ?? r.asked_at);
    }
  }

  private cards(text: string): string[] {
    return cardsIn(text, (c) => this.o.log.one(`SELECT 1 AS x FROM event WHERE kind = 'card' AND card = ?`, c) !== undefined);
  }

  /** Stores it when it says something new. What is read later stands later, also when it happened before the last look. */
  private newer(e: EventIn, at: string): void {
    const { ref, data } = checked(e);
    if (e.source_rev != null) {
      // the log refuses what is older than it holds; a newer version that said the same is not stored, so it is kept here
      const key = `${e.kind} ${ref}`;
      if (e.source_rev < (this.revs.get(key) ?? '')) return;
      this.revs.set(key, e.source_rev);
    }
    const last =this.o.log.one(`SELECT data, at FROM event WHERE kind = ? AND card = '' AND ref = ? ORDER BY pos DESC LIMIT 1`, e.kind, ref);
    if (last?.data === JSON.stringify(data)) return;
    // it was not so at the last look: then it happened after what we knew then
    const when = [e.at ?? at, this.after].sort()[1] as string;
    this.o.log.append({ ...e, at: last && String(last.at) >= when ? new Date(Date.parse(String(last.at)) + 1).toISOString() : when });
  }

  private withCards(e: Of<'pull'>): EventIn {
    const { log, settings } = this.o;
    // a branch that a person gave to a card brings its pull requests along, also one opened later under another name
    const given = log.all(`SELECT card, data ->> 'on' AS yes, max(pos) AS pos FROM event WHERE kind = 'link' AND ref = ? AND data ->> 'what' = 'branch' GROUP BY card`, `${e.data.repo}:${e.data.branch}`).filter((l) => l.yes).map((l) => String(l.card));
    const cards = [...new Set([...this.cards(`${e.data.branch} ${e.data.title ?? ''}`), ...given])].sort();
    const data = { ...e.data, cards };
    // a branch without a remote is handed over when its worker says so, not when it has a commit
    if (data.state === 'open' && settings.repos.find((r) => r.id === data.repo)?.local) {
      // of the coordinator's own agents nobody saw how they ended: their commits are what they hand over
      const ends = cards.map((c) => log.one(`SELECT how, by FROM lease WHERE card = ? AND role = 'build' ORDER BY pos DESC LIMIT 1`, c));
      if (ends.some((l) => l?.how === 'nothing' || (l?.how === 'interrupted' && l.by === 'tiller'))) data.state = 'draft';
    }
    return { ...e, data };
  }

  private reading(e: Of<'reading'>, read: string): void {
    const ref = e.ref ?? '';
    const v: Value = { ok: e.data.ok, at: e.at ?? read, value: e.data.value };
    const had = this.now.get(ref);
    this.now.set(ref, v);
    if (/^(machine|site):/.test(ref) && had?.at !== v.at) this.recent.set(ref, [...(this.recent.get(ref) ?? []).filter((x) => Date.parse(x.at) > Date.parse(v.at) - KEEP_MS), v]);
    if (ref.startsWith('gateway:')) return;
    if (ref.startsWith('machine:')) {
      const t = Date.parse(v.at);
      if (had?.ok === v.ok && t - (this.logged.get(ref) ?? 0) < COARSE_MS) return;
      this.logged.set(ref, t);
    }
    const { ms: _, ...value } = e.data.value as { ms?: number };
    this.newer({ ...e, data: { ...e.data, value } }, read);
  }

  private minute(e: Of<'usage'>): void {
    const old = Date.parse(this.o.clock.now()) - 45 * 60_000;
    for (const [k, m] of this.minutes) if (Date.parse(m.at as string) < old) this.minutes.delete(k);
    this.minutes.set(`${e.ref} ${e.data.model} ${e.at}`, e);
  }

  /** For every build that runs somewhere: which merges it holds that were not seen there yet. */
  async arrivals(): Promise<void> {
    const builds = this.o.log.all(`SELECT ref AS env, data ->> 'repo' AS repo, data ->> 'sha' AS build, max(pos) AS pos FROM event WHERE kind = 'build' GROUP BY ref`);
    for (const { env, repo, build } of builds) {
      const there = this.o.log.all(`SELECT data ->> 'merge' AS m, data ->> 'build' AS build FROM event WHERE kind = 'arrived' AND ref = ?`, env as string);
      const seen = new Set(there.map((r) => String(r.m)));
      const held = new Set(there.filter((r) => r.build === build).map((r) => String(r.m)));
      // a test site counts by what runs on it now: each version is asked again for the merges of cards that are not done
      // and so does production for a hotfix, which is checked there
      const site = this.o.log.one(`SELECT 1 AS x FROM repo WHERE test_site = ?1 OR production = ?1 AND hot_branch IS NOT NULL`, env as string);
      const again = new Set(site ? this.o.log.all(`SELECT p.merge_sha AS m FROM card_pull p JOIN card c ON c.card = p.card WHERE p.merge_sha IS NOT NULL AND c.state NOT IN ('done', 'dropped')`).map((r) => String(r.m)) : []);
      const merged = this.o.log.all(`SELECT DISTINCT data ->> 'merge' AS m FROM event WHERE kind = 'pull' AND data ->> 'state' = 'merged' AND data ->> 'repo' = ? ORDER BY pos DESC`, repo as string);
      const open = merged.map((r) => String(r.m)).filter((m) => m !== 'null' && !held.has(m) && (!seen.has(m) || again.has(m))).slice(0, 500);
      if (open.length) await this.ask(`arrived:${env}`, 120_000, { repo: String(repo), build: String(build), merges: open });
    }
    // a hotfix that the branch of the work does not have back: the newest merge into that branch is asked whether it holds it
    for (const { repo, base } of this.o.log.all(`SELECT repo, hot_base AS base FROM repo WHERE hot_base IS NOT NULL`)) {
      const merges = this.o.log.all(`SELECT DISTINCT merge_sha AS m FROM merged WHERE repo = ? AND owes`, repo as string).map((r) => String(r.m));
      const head = merges.length ? this.o.log.one(`SELECT merge_sha AS sha, max(merged_at) AS at FROM pull WHERE repo = ? AND state = 'merged' AND base = ?`, repo as string, base as string)?.sha : undefined;
      if (head) await this.ask(`arrived:base:${String(repo)}`, 120_000, { repo: String(repo), build: String(head), merges });
    }
  }
}
