// The stage of a drill: a home, two small repositories with stand-in agents, a stand-in GitHub, and one Tiller on it. Never
// the real home: everything lies in the run root of the tests, which goes when the drill ends.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Row, Settings } from '../../../packages/factory/src/contract/ports.ts';
import { send } from '../../../packages/factory/src/front/cli-words.ts';
import { alive, readServing } from '../../../packages/factory/src/front/home.ts';
import { EventLog } from '../../../packages/factory/src/state/log.ts';
import { ACCEPT, BUILD, PUSH, standRepos } from '../../../packages/factory/src/work/testing/factory.ts';
import { makeTemp } from '../../test-setup/temp-root.ts';

const file = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type Check = { what: string; ok: boolean; saw: string };

export class Bench {
  readonly root = realpathSync(makeTemp('drill-'));
  readonly checks: Check[] = [];
  private readonly repos = standRepos(this.root);
  private hub: Server | undefined;
  private port = 0;
  /** The same after every start: a verifier finds the next Tiller where the last one was. */
  private own = 0;
  private child: ChildProcess | undefined;
  private reading: EventLog | undefined;
  readonly unit = `drill-${process.pid}-${Date.now().toString(36)}`;

  at(...p: string[]): string {
    return join(this.root, ...p);
  }
  /** The home as this process sees it: on a disk of its own it lies in the namespace of that Tiller. */
  get home(): string {
    return this.small && this.child?.pid ? `/proc/${this.inside()}/root${this.at('home')}` : this.at('home');
  }

  constructor(readonly small?: { mb: number }) {
    const dir = this.at('home', 'factories', 'f1');
    mkdirSync(dir, { recursive: true });
    const settings: Settings = {
      factory: this.unit, timezone: 'UTC', drive: { mode: 'drive', ceiling: 4, min_mem_gb: 0, min_disk_gb: small ? 0.004 : 0 }, repos: this.repos.repos, tools: this.repos.tools, state: {}, work: {}, front: {},
      outside: { github: { repos: ['acme/web'] }, agents: { claude_code: false, codex: false, opencode: false, ask_quota: false } },
    };
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
    // `gh auth token` is asked by the reader; no other tool of the machine is reached
    writeFileSync(this.at('node', 'gh'), readFileSync(this.at('node', 'gh'), 'utf8').replace('#!/bin/bash\n', '#!/bin/bash\n[ "$1 $2" = "auth token" ] && { echo drill; exit; }\n'));
    this.plan('build', `echo "start $TILLER_ATTEMPT $(date +%s%N)" >> "$PLAN/who"; [ -e "$PLAN/hold" ] && while [ ! -e "$PLAN/go" ]; do sleep 0.1; done\nif [ "$(basename "$(git rev-parse --path-format=absolute --git-common-dir)")" = .git ] && git remote | grep -q origin; then ${BUILD.trim()}; ${PUSH.trim()}; else ${BUILD.trim()}; fi\necho "end $TILLER_ATTEMPT $(date +%s%N)" >> "$PLAN/who"\n`);
    this.plan('verify', ACCEPT);
  }

  plan(name: string, script: string): void {
    writeFileSync(this.at('plan', name), script);
  }
  unplan(name: string): void {
    rmSync(this.at('plan', name), { force: true });
  }

  // ---- GitHub ----

  private until_ms = 0;
  /** GitHub refuses everything for so long, as it does when the limit of the hour is used up. */
  spent(seconds: number): void {
    this.until_ms = Date.now() + seconds * 1000;
  }
  async github(on: boolean): Promise<void> {
    if (!on) return rmSync(this.at('github'), { force: true });
    if (!this.hub) {
      this.hub = createServer((q, a) => {
        let body = '';
        q.on('data', (d) => (body += d)).on('end', () => {
          if (Date.now() < this.until_ms) return void a.writeHead(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(Math.ceil(this.until_ms / 1000)) }).end('{"message":"API rate limit exceeded"}');
          a.setHeader('content-type', 'application/json').end(JSON.stringify(this.answer(String(q.url), body)));
        });
      });
      await new Promise<void>((done) => this.hub?.listen(0, '127.0.0.1', done));
      this.port = (this.hub.address() as AddressInfo).port;
    }
    writeFileSync(this.at('github'), String(this.port));
  }
  /** A pull request keeps its number. */
  private readonly numbers: string[] = [];
  private pulls(): { state: string; branch: string; [k: string]: unknown }[] {
    return readdirSync(this.at('pulls')).filter((f) => f.endsWith('.state')).sort().map((f) => {
      const branch = f.slice(0, -6);
      if (!this.numbers.includes(branch)) this.numbers.push(branch);
      const [state = '', merge, when] = readFileSync(this.at('pulls', f), 'utf8').trim().split(' ');
      const at = new Date().toISOString();
      const run = existsSync(this.at('pulls', `${branch}.checks`)) ? readFileSync(this.at('pulls', `${branch}.checks`), 'utf8').trim() : '';
      const contexts = run ? [{ __typename: 'CheckRun', name: 'CI', status: 'COMPLETED', conclusion: run, startedAt: at, completedAt: at, steps: { totalCount: 3 } }] : [];
      return {
        branch, number: this.numbers.indexOf(branch) + 1, title: readFileSync(this.at('pulls', `${branch}.title`), 'utf8').trim(), isDraft: false, state: state.toUpperCase(), headRefName: branch, headRefOid: this.git('origin.git', 'rev-parse', branch), baseRefName: 'main', createdAt: at, updatedAt: when ?? at,
        mergedAt: when ?? null, closedAt: null, mergeCommit: merge ? { oid: merge } : null, mergeable: 'MERGEABLE', labels: { nodes: [] }, comments: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: contexts } } } }] },
      };
    });
  }
  private answer(url: string, body: string): unknown {
    if (url.includes('/runners')) return { runners: [] };
    if (url.includes('/runs')) return { workflow_runs: [] };
    if (url.includes('/branches')) return this.git('origin.git', 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads').split('\n').filter(Boolean).map((l) => ({ name: l.split(' ')[0], commit: { sha: l.split(' ')[1] } }));
    // only whether it changed counts, and without an ETag it always did
    if (url.includes('/pulls?')) return [];
    if (!body) {
      appendFileSync(this.at('out.log'), `stand-in GitHub: nothing under ${url}\n`);
      return {};
    }
    const query = (JSON.parse(body) as { query: string }).query;
    const rateLimit = { cost: 1 };
    if (query.includes('nodes(ids:')) return { data: { repository: {}, nodes: [], rateLimit } };
    // which pull requests hold a commit
    const commits = [...query.matchAll(/(a\d+):object\(oid:"([0-9a-f]+)"\)/g)];
    if (commits.length) return { data: { repository: Object.fromEntries(commits.map((m) => [m[1], { associatedPullRequests: { nodes: this.pulls().filter((p) => this.holds(String(p.headRefOid), String(m[2]))).map((p) => ({ state: p.state })) } }])), rateLimit } };
    const all = this.pulls();
    const [n, branch] = [/one:pullRequest\(number:(\d+)/.exec(query)?.[1], /headRefName:"([^"]+)"/.exec(query)?.[1]];
    const repository = n ? { one: all.find((p) => p.number === Number(n)) } : branch ? { of: { nodes: all.filter((p) => p.branch === branch) } }
      : { open: { nodes: all.filter((p) => p.state === 'OPEN') }, done: { nodes: all.filter((p) => p.state !== 'OPEN'), pageInfo: { hasNextPage: false, endCursor: '' } } };
    return { data: { repository, rateLimit } };
  }
  private holds(head: string, commit: string): boolean {
    try {
      this.git('origin.git', 'merge-base', '--is-ancestor', commit, head);
      return true;
    } catch {
      return false;
    }
  }
  git(repo: string, ...args: string[]): string {
    return execFileSync('git', ['-C', this.at(repo), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  /** Merges a finished branch, as the landing or the merging script does. */
  merge(card: string): void {
    const p = this.one(`SELECT p.repo, p.ref, e.data ->> 'branch' AS branch, e.data ->> 'head' AS head FROM card_pull p JOIN event e ON e.pos = p.pos WHERE p.card = ? AND p.state = 'open'`, card);
    if (!p) return;
    const [branch, at] = [String(p.branch), new Date().toISOString()];
    if (p.repo === 'local/tool') {
      this.git('tool', 'merge', '-q', '--no-ff', '-X', 'theirs', '-m', `merge ${branch}`, branch);
      mkdirSync(this.at('tool', '.git', 'tiller-land'), { recursive: true });
      appendFileSync(this.at('tool', '.git', 'tiller-land', 'runs.jsonl'), `${JSON.stringify({ at, branch, tip: p.head, merged: this.git('tool', 'rev-parse', 'HEAD'), verdict: 'landed' })}\n`);
      return;
    }
    this.git('web', 'fetch', '-q', 'origin');
    this.git('web', 'checkout', '-q', '-B', 'main', 'origin/main');
    this.git('web', 'merge', '-q', '--no-ff', '-X', 'theirs', '-m', `merge ${branch}`, `origin/${branch}`);
    this.git('web', 'push', '-q', 'origin', 'main');
    writeFileSync(this.at('pulls', `${branch}.state`), `merged ${this.git('web', 'rev-parse', 'HEAD')} ${at}`);
  }

  // ---- Tiller ----

  /** In a namespace of its own when it gets a small disk; `inside` is the process that really is Tiller. */
  async up(): Promise<void> {
    if (!this.small) this.live();
    if (!this.own) this.own = await freePort();
    const node = [process.execPath, '--disable-warning=ExperimentalWarning', '--import', file('../../ts.mjs'), file('./serve.ts')];
    const env = { ...process.env, DRILL_ROOT: this.root, DRILL_PORT: String(this.own), NODE_OPTIONS: `--import=${file('./world.mjs')}`, PATH: `${this.at('node')}:/usr/bin:/bin`, TMPDIR: this.root, ...(this.small ? { DRILL_UNITS: 'processes' } : {}) };
    const out = openSync(this.at('out.log'), 'a');
    const mark = `up ${Date.now()}`;
    appendFileSync(this.at('out.log'), `${mark}\n`);
    if (this.small) writeFileSync(this.at('live.mjs'), LIVE);
    const script = `mkdir -p "$1.full" && cp -a "$1/." "$1.full/" && mount -t tmpfs -o size=$2m none "$1" && cp -a "$1.full/." "$1/" && NODE_OPTIONS= "$3" "$4" "$1" && shift 4 && exec "$@"`;
    const inside = ['unshare', '--user', '--map-root-user', '--mount', 'sh', '-c', script, 'sh', this.at('home'), String(this.small?.mb), process.execPath, this.at('live.mjs')];
    const [first, ...rest] = [...(this.small ? inside : []), ...node] as [string, ...string[]];
    this.child = spawn(first, rest, { env, stdio: ['ignore', out, out] });
    await this.until('Tiller answers', () => this.log().split(mark).at(-1)?.includes('\nready') === true);
  }
  private live(): void {
    writeFileSync(this.at('live.mjs'), LIVE);
    if (!existsSync(this.at('home', '.tiller-live'))) execFileSync(process.execPath, [this.at('live.mjs'), this.at('home')]);
  }
  private inside(): number {
    return this.child?.pid as number;
  }
  get pid(): number {
    return readServing(this.home)?.pid ?? 0;
  }
  get lives(): boolean {
    return this.child?.exitCode === null && this.child.signalCode === null && alive(readServing(this.home));
  }
  async kill(signal: NodeJS.Signals = 'SIGKILL'): Promise<void> {
    const c = this.child;
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const gone = new Promise((r) => c.once('exit', r));
    c.kill(signal);
    await gone;
  }
  log(): string {
    return readFileSync(this.at('out.log'), 'utf8');
  }
  effects(): { kind: string; args: Record<string, unknown> }[] {
    return existsSync(this.at('effects.jsonl')) ? readFileSync(this.at('effects.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; args: Record<string, unknown> }) : [];
  }
  /** Children of Tiller by a word of their command line. */
  children(word: string): number[] {
    return execFileSync('ps', ['-eo', 'pid,ppid,args'], { encoding: 'utf8' }).split('\n').flatMap((l) => {
      const [, pid, ppid, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l) ?? [];
      return Number(ppid) === this.child?.pid && args?.includes(word) ? [Number(pid)] : [];
    });
  }
  unitPid(unit: string): string {
    return execFileSync('systemctl', ['--user', 'show', '--property=MainPID', '--value', `${unit}.service`], { encoding: 'utf8' }).trim();
  }
  clock(ahead_ms: number): void {
    writeFileSync(this.at('clock'), String(ahead_ms));
  }
  count(): number {
    return Number(this.one('SELECT count(*) AS n FROM event')?.n);
  }
  checksOf(card: string, conclusion: 'FAILURE' | 'SUCCESS'): void {
    writeFileSync(this.at('pulls', `${card.toLowerCase()}-1.checks`), conclusion);
  }
  /** A card whose pull request was handed over and then turned red. */
  async redPull(title: string): Promise<string> {
    const card = await this.card('web', title);
    this.plan(`build.${card}`, `${BUILD.trim()}; ${PUSH.trim()}\n`);
    await this.until(`${card} is handed over`, () => this.state(card) === 'to_merge' && this.leases(card)[0] === `${card}.1 build handed_over`, 90_000);
    // the other worker holds the only place, so nobody takes it up at once
    await this.command('drive/ceiling', { workers: 1 });
    this.checksOf(card, 'FAILURE');
    return card;
  }
  async command(name: string, body: Record<string, unknown>, waitMs = 60_000): Promise<{ status: number; body: Record<string, unknown> }> {
    return send(this.home, `${name}?factory=f1`, body, waitMs);
  }
  async card(repo: 'tool' | 'web', title: string, request = title): Promise<string> {
    const r = await this.command('drive/new_item', { text: title, done_when: 'work.txt holds a line', intent: 'dispatch', request, repo });
    if (r.status !== 200) throw new Error(`no card: ${r.status} ${JSON.stringify(r.body)}`);
    return String(r.body.item);
  }

  // ---- looking ----

  private db(): EventLog {
    const file = join(this.home, 'factories', 'f1', 'log.db');
    if (!this.small) return (this.reading ??= new EventLog(file, { now: () => new Date().toISOString() }));
    // SQLite would follow the link of the namespace back to our own disk: it gets a copy
    for (const end of ['', '-wal']) {
      rmSync(this.at(`copy.db${end}`), { force: true });
      if (existsSync(`${file}${end}`)) copyFileSync(`${file}${end}`, this.at(`copy.db${end}`));
    }
    rmSync(this.at('copy.db-shm'), { force: true });
    return (this.reading ??= new EventLog(this.at('copy.db'), { now: () => new Date().toISOString() }));
  }
  /** Closed before the disk of the home goes, and opened again after a new start. */
  blind(): void {
    this.reading?.close();
    this.reading = undefined;
  }
  /** Read by this process: the copy of the states is made anew each time, since another process writes. */
  all(sql: string, ...v: string[]): Row[] {
    this.blind();
    return this.db().all(sql, ...v);
  }
  one(sql: string, ...v: string[]): Row | undefined {
    return this.all(sql, ...v)[0];
  }
  state(card: string): string {
    return String(this.one('SELECT state FROM card WHERE card = ?', card)?.state);
  }
  leases(card: string): string[] {
    return this.all('SELECT attempt, role, how FROM lease WHERE card = ? ORDER BY pos', card).map((l) => `${l.attempt} ${l.role} ${l.how ?? 'open'}`);
  }
  alerts(): string[] {
    return this.all(`SELECT ref, data ->> 'phase' AS phase, max(pos) AS pos FROM event WHERE kind = 'alert' GROUP BY ref`).filter((a) => a.phase !== 'cleared').map((a) => String(a.ref));
  }
  everLit(): string[] {
    return this.all(`SELECT DISTINCT ref FROM event WHERE kind = 'alert' AND data ->> 'phase' = 'lit'`).map((a) => String(a.ref));
  }
  /** Two builders of one card at the same time, by what the builders themselves wrote down. */
  together(): string[] {
    if (!existsSync(this.at('plan', 'who'))) return [];
    const open = new Map<string, string>();
    const out: string[] = [];
    for (const l of readFileSync(this.at('plan', 'who'), 'utf8').split('\n').filter(Boolean).sort((a, b) => (String(a.split(' ')[2]) < String(b.split(' ')[2]) ? -1 : 1))) {
      const [what, attempt = ''] = l.split(' ');
      const card = attempt.slice(0, attempt.lastIndexOf('.'));
      const other = open.get(card);
      if (what === 'start' && other && this.one('SELECT 1 AS x FROM lease a JOIN lease b ON a.card = b.card WHERE a.attempt = ? AND b.attempt = ? AND a.pos < coalesce(b.end_pos, ?)', attempt, other, '~')) out.push(`${other} and ${attempt}`);
      if (what === 'start') open.set(card, attempt);
      else open.delete(card);
    }
    return out;
  }

  // ---- judging ----

  async until(what: string, ready: () => boolean, ms = 60_000): Promise<boolean> {
    for (const end = performance.now() + ms; performance.now() < end; await sleep(250)) {
      try {
        if (ready()) return true;
      } catch {
        /* the log is busy or not there yet */
      }
    }
    this.checks.push({ what, ok: false, saw: `not within ${ms / 1000} s` });
    return false;
  }
  check(what: string, ok: boolean, saw: unknown = ''): void {
    this.checks.push({ what, ok, saw: typeof saw === 'string' ? saw : JSON.stringify(saw) });
  }
  /** What holds after every drill: all cards through, one agent at a time, a sound log, nobody left behind. */
  async wellAgain(cards: string[]): Promise<void> {
    for (const c of cards) {
      await this.until(`${c} is finished after the fault`, () => {
        if (this.state(c) === 'to_merge') this.merge(c);
        return this.state(c) === 'done' && !this.leases(c).some((l) => l.endsWith('open'));
      }, 120_000);
    }
    this.check('no card had two builders at once', this.together().length === 0, this.together());
    this.check('the log is sound', this.one('PRAGMA integrity_check')?.integrity_check === 'ok');
    const twice = this.all(`SELECT card, attempt, count(*) AS n FROM lease GROUP BY card, attempt HAVING n > 1`);
    this.check('every lease ended once', twice.length === 0, twice);
  }
  async close(): Promise<void> {
    this.blind();
    await this.kill('SIGTERM');
    for (const u of execFileSync('systemctl', ['--user', 'list-units', `tiller-${this.unit}*`, '--all', '--no-legend', '--plain'], { encoding: 'utf8' }).split('\n').filter(Boolean)) execFileSync('systemctl', ['--user', 'stop', u.split(' ')[0] as string]);
    this.hub?.close();
    this.hub?.closeAllConnections();
  }
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  const { port } = s.address() as AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
}

/** Marks this one folder as the live home of the drill, as the takeover does: by path, number and time of birth. */
const LIVE = `import{statSync,writeFileSync,realpathSync}from'node:fs';import{join}from'node:path';
const h=process.argv[2],f=join(h,'.tiller-live'),id=p=>{const s=statSync(p,{bigint:true});return{ino:String(s.ino),born:String(s.birthtimeNs)}};
writeFileSync(f,'');writeFileSync(f,JSON.stringify({v:1,home:realpathSync(h),dir:id(h),marker:id(f)}));`;
