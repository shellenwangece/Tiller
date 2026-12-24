// Finds forgotten background work in /proc, the socket tables and docker, and ends it. Of an environment only the names of a
// few marks are looked at, and of a command line only `shortCommand` leaves this file: both can hold keys.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Observed } from '../../../factory/src/contract/ports.ts';
import { signal, stopContainer } from '../effects/clean.ts';
import { loop } from '../../../factory/src/outside/loop.ts';
import type { CleanDeps } from './clean.ts';
import { alive, got, openFiles, PROC, quiet, sessionsNow, uid, type Got } from './clean-read.ts';
import { under } from './clean-rules.ts';
import { containerVerdict, isPreview, procVerdicts, roleOf, shortCommand, waitsAs, type Container, type Proc } from './left-rules.ts';
import type { CleanSettings } from './settings.ts';

type Found = { what: 'process' | 'container'; name: string; go: boolean; why: string; args: Record<string, unknown> };

type Files = typeof PROC;

type Start = { ppid: number; tty: boolean; start: string };
/** `gone`: it ended, or only its end is still to be read. */
async function startOf(files: Files, pid: number): Promise<Got<Start>> {
  const text = await got(() => files.text(`/proc/${pid}/stat`));
  if (typeof text === 'string') return text;
  const f = text.v.replace(/^.*\) /s, '').split(' ');
  if (f[0] === 'Z' || f[0] === 'X') return 'gone';
  return f[19] ? { v: { ppid: Number(f[1]), tty: f[4] !== '0', start: f[19] } } : 'failed';
}
/** undefined: it is gone, or nobody can say. */
export async function procStart(pid: number): Promise<Start | undefined> {
  const s = await startOf(PROC, pid);
  return typeof s === 'string' ? undefined : s.v;
}
export async function ownPids(): Promise<number[]> {
  const out: number[] = [];
  for (const n of await readdir('/proc')) {
    if (!/^\d+$/.test(n)) continue;
    const st = await got(() => stat(`/proc/${n}`));
    if (st === 'failed') throw new Error(`/proc/${n} could not be read`);
    if (st !== 'gone' && st.v.uid === uid()) out.push(Number(n));
  }
  return out;
}

async function folderOf(files: Files, pid: number): Promise<Got<Pick<Proc, 'cwd' | 'gone' | 'path_back'>>> {
  const link = await got(() => files.link(`/proc/${pid}/cwd`));
  if (typeof link === 'string') return link;
  const raw = link.v;
  const cwd = raw.replace(/ \(deleted\)$/, '');
  // a sandboxed browser process sits in a removed folder of /proc on purpose; a folder that was removed has no link left
  if (cwd !== raw && !cwd.startsWith('/proc/')) return { v: { cwd, gone: (await quiet(() => stat(`/proc/${pid}/cwd`)))?.nlink === 0 ? true : 'unknown', path_back: (await got(() => stat(cwd))) !== 'gone' } };
  // the folder of a test run that ended: the next run removes it
  const run = /.*\/tiller-(?:test-run|vitest)-(\d+)-[^/]*/.exec(raw);
  return { v: { cwd: raw, gone: run !== null && !alive(Number(run[1])), path_back: false } };
}

/**
 * Our listening sockets, and the ports with a connection, also those closed within the last minute. undefined: not all could be read.
 * A closed one that `before` has is no news. It may be older than the server: the port of an earlier client, now listened on.
 */
async function sockets(files: Files, before: Set<string>): Promise<{ listening: Map<string, number>; busy: Set<number>; closed: Set<string> } | undefined> {
  const listening = new Map<string, number>();
  const busy = new Set<number>();
  const closed = new Set<string>();
  const port = (a = ''): number => parseInt(a.slice(a.lastIndexOf(':') + 1), 16);
  for (const t of ['tcp', 'tcp6']) {
    const text = await got(() => files.text(`/proc/net/${t}`));
    // a machine may do without IPv6
    if (text === 'failed' || (text === 'gone' && t === 'tcp')) return undefined;
    for (const f of (text === 'gone' ? '' : text.v).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((x) => x.length >= 10)) {
      if (f[3] === '0A') {
        if (Number(f[7]) === uid()) listening.set(f[9] as string, port(f[1]));
        continue;
      }
      // 01: established
      const gone = f[3] === '01' ? undefined : `${f[1]} ${f[2]}`;
      if (gone) closed.add(gone);
      if (!gone || !before.has(gone)) busy.add(port(f[1])).add(port(f[2]));
    }
  }
  return { listening, busy, closed };
}

const AI = /(?:^|\0)(CLAUDECODE|CLAUDE_CODE_SESSION_ID|CODEX_[A-Z_]+|OPENCODE[A-Z_]*|TILLER_ATTEMPT)=/;
const SESSION = /(?:^|\0)CLAUDE_CODE_SESSION_ID=([^\0]+)/;
const CI =/(?:^|\0)(GITHUB_ACTIONS|RUNNER_TRACKING_ID|GITLAB_CI|BUILDKITE)=/;
/** The service a process runs in, not counting the systemd of the user. */
const serviceIn = (cgroup: string): string | undefined => cgroup.trim().split('/').findLast((x) => x.endsWith('.service') && !/^user@\d+\.service$/.test(x));

/** Since when: a removed folder was seen, a session was seen ended, a socket had its last connection, a database its last session. */
type Memory = { boot: string; at: number; gone: Record<string, number>; over?: Record<string, number>; used: Record<string, number>; dbs: Record<string, { sessions: number; used: number }> };
/** A longer hole than this between two looks may have hidden a connection: nothing is known to be idle. */
const HOLE_MS = 10 * 60_000;
const SAVE_MS = 5 * 60_000;
/** Under the limit of the round `idle`, so that the round after the one that was let go looks anew. */
const LOOK_LIMIT_MS = 5 * 60_000;
const USED = "select coalesce(sum(sessions),0)::bigint||' '||(select count(*) from pg_stat_activity where backend_type='client backend' and pid<>pg_backend_pid()) from pg_stat_database";
type Use = { sessions: number; connected: number };
type Box = Omit<Container, 'idle_min'> & { key: string; user: string };
/** Our own question is a session too, so one more is nobody. */
const nobody = (before: number, u: Use): boolean => u.connected === 0 && [0, 1].includes(u.sessions - before);

export class Leftovers {
  private readonly m: Memory;
  private readonly file: string;
  private saved = 0;
  private looking: Promise<void> | undefined;
  /** Which look is the newest. */
  private turn = 0;
  /** The closed connections of the last look. */
  private closed = new Set<string>();

  constructor(private readonly d: Omit<CleanDeps, 'files'> & { /** Stand-ins of a test. */ pids?: () => Promise<number[]>; files?: Partial<Files>; grace_ms?: number; look_ms?: number }) {
    this.file = join(d.home, 'clean-idle.json');
    let boot = '';
    let old: Memory | undefined;
    try {
      boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      old = JSON.parse(readFileSync(this.file, 'utf8')) as Memory;
    } catch {
      // the first start
    }
    this.m = old?.boot === boot && old.gone && old.used && old.dbs ? old : { boot, at: 0, gone: {}, used: {}, dbs: {} };
  }
  private get now(): number {
    return Date.parse(this.d.clock.now());
  }
  private get files(): Files {
    return { ...PROC, ...this.d.files };
  }
  private pids(): Promise<number[]> {
    return (this.d.pids ?? ownPids)();
  }

  /**
   * One look, every 30 s: the kernel remembers a closed connection for a minute, so none is missed. Who asks while one is
   * under way waits for that one, but not for ever: after its limit the next one looks anew. Telling is the round's (rounds.ts).
   */
  sample(): Promise<void> {
    if (this.looking) return this.looking;
    const turn = ++this.turn;
    const off = loop.limit(this.d.look_ms ?? LOOK_LIMIT_MS, () => (this.looking = undefined));
    return (this.looking = this.look(turn).finally(() => {
      off();
      if (turn === this.turn) this.looking = undefined;
    }));
  }
  /** One that was let go and wakes after all writes nothing: what it read is older than what a later one did. */
  private async look(turn: number): Promise<void> {
    const { m, now } = this;
    const s = await sockets(this.files, this.closed);
    if (turn !== this.turn) return;
    if (s) this.closed = s.closed;
    const hole = now - m.at > HOLE_MS || now < m.at;
    m.used = Object.fromEntries([...(s?.listening ?? [])].map(([inode, port]) => [inode, hole || s?.busy.has(port) ? now : (m.used[inode] ?? now)]));
    const gone: Memory['gone'] = {};
    for (const pid of await this.pids()) {
      const f = await folderOf(this.files, pid);
      const st = typeof f !== 'string' && f.v.gone ? await startOf(this.files, pid) : 'gone';
      // not read: it counts from the next look on
      if (typeof st !== 'string') gone[`${pid}:${st.v.start}`] = m.gone[`${pid}:${st.v.start}`] ?? now;
    }
    if (turn !== this.turn) return;
    const news = Object.keys(gone).some((k) => m.gone[k] === undefined);
    m.gone = gone;
    if (s) m.at = now;
    if (news || now - this.saved > SAVE_MS) this.save();
  }
  private save(): void {
    this.saved = this.now;
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.m), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /**
   * `fresh`: right before the end. How long it was idle is measured; whether somebody came since is read again.
   * What could not be read is said: of one process in `unread`, of the look as a whole in `blind`.
   */
  private async procs(s: CleanSettings, fresh: boolean): Promise<{ procs: Proc[]; blind?: string }> {
    const { m, now, files } = this;
    // without the settings' list of sessions nobody can say that one ended
    const running = s.scratch ? await sessionsNow(s.scratch.sessions) : { pids: [] as number[], ids: undefined };
    const over: Record<string, number> = {};
    const roots = [...s.repos.flatMap((r) => r.worktree_roots), ...(s.scratch ? [s.scratch.root] : [])];
    const net = await sockets(files, this.closed);
    const view = await got(() => files.link('/proc/self/ns/mnt'));
    if (running === 'unknown' || !net || typeof view === 'string') return { procs: [], blind: 'the sessions, the connections or our own view' };
    const out: Proc[] = [];
    for (const pid of await this.pids()) {
      const st = await startOf(files, pid);
      if (st === 'gone') continue;
      // it may be the parent of any other, or run below it
      if (st === 'failed') return { procs: out, blind: `process ${pid}` };
      const unread: string[] = [];
      const read = async (f: string): Promise<string> => {
        const x = await got(() => files.text(`/proc/${pid}/${f}`));
        if (typeof x === 'string') unread.push(f);
        return typeof x === 'string' ? '' : x.v;
      };
      const line = await read('cmdline');
      const argv = line.split('\0').filter(Boolean);
      // a process that is just becoming another program has no command line for a moment
      if (!argv.length) unread.push('cmdline');
      const comm = (await read('comm')).trim();
      const ns = await got(() => files.link(`/proc/${pid}/ns/mnt`));
      // in a container of its own: its folder says nothing here
      const f = typeof ns !== 'string' && ns.v === view.v ? await folderOf(files, pid) : { v: { cwd: '', gone: false as const, path_back: false } };
      if (typeof ns === 'string') unread.push('ns');
      if (typeof f === 'string') unread.push('cwd');
      const at: Pick<Proc, 'cwd' | 'gone' | 'path_back'> = typeof f === 'string' ? { cwd: '', gone: false, path_back: false } : f.v;
      const env = await read('environ');
      const role = running.pids.includes(pid) ? 'session' : (roleOf(argv) ?? roleOf([comm]));
      const ai = AI.test(env) || roots.some((r) => under(at.cwd, r));
      const listens: Proc['listens'] = [];
      const whole = role || (!ai && at.gone === false) || await openFiles(pid, (link) => {
        const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1] ?? '';
        const port = net.listening.get(inode);
        const since = m.used[inode];
        if (port !== undefined) listens.push({ port, idle_min: since === undefined || (fresh && net.busy.has(port)) ? 'unknown' : (now - since) / 60_000 });
      });
      if (!whole) unread.push('fd');
      const unit = serviceIn(await read('cgroup'));
      const since = m.gone[`${pid}:${st.v.start}`];
      // another program since the first line was read: what was read belongs to two of them
      if ((await read('cmdline')) !== line) unread.push('cmdline');
      const end = await startOf(files, pid);
      // it ended while we read: what was read of it is no answer
      if (end === 'gone' || (typeof end !== 'string' && end.v.start !== st.v.start)) continue;
      const session = SESSION.exec(env)?.[1];
      const key = `${pid}:${st.v.start}`;
      if (session && running.ids && !running.ids.has(session)) over[key] = m.over?.[key] ?? now;
      const waits = waitsAs(argv);
      out.push({ pid, ...st.v, ...at, ...(waits ? { waits } : {}), ...(over[key] === undefined ? {} : { over_min: (now - over[key]) / 60_000 }), command: argv.length ? shortCommand(argv) : comm, preview: isPreview(argv), ci: CI.test(env), ai, listens, ...(role ? { role } : {}), ...(unit ? { unit } : {}), ...(since === undefined ? {} : { gone_min: (now - since) / 60_000 }), ...(unread.length ? { unread: `${[...new Set(unread)].join(', ')} of ${pid}` } : {}) });
    }
    m.over = over;
    const have = new Set(out.map((p) => p.pid));
    for (const p of out) {
      if (p.ppid === 0 || have.has(p.ppid)) continue;
      // under a process of somebody else, or under one that ended since
      const over = await startOf(files, p.ppid);
      const comm = await got(() => files.text(`/proc/${p.ppid}/comm`));
      if (typeof over === 'string' || typeof comm === 'string') p.unread = `what ${p.pid} runs under`;
      else if (roleOf([comm.v.trim()]) === 'runner') p.ci = true;
    }
    return { procs: out };
  }
  private async judge(s: CleanSettings, fresh = false): Promise<ReturnType<typeof procVerdicts>> {
    const own = await got(() => this.files.text('/proc/self/cgroup'));
    const unit = typeof own === 'string' ? undefined : serviceIn(own.v);
    const live = this.d.log.all('SELECT worktree FROM lease WHERE end_pos IS NULL AND worktree IS NOT NULL').map((l) => String(l.worktree));
    const { procs, blind } = await this.procs(s, fresh);
    return procVerdicts(procs, { self: process.pid, live, ...(unit ? { unit } : {}), ...(blind ? { blind } : {}) });
  }

  async find(s: CleanSettings): Promise<Found[]> {
    // first of all: after a restart the clocks may be older than what happened meanwhile
    await this.sample();
    const kept = (name: string): boolean => (s.leftovers ? s.leftovers.keep : []).some((k) => name.includes(k));
    const out: Found[] = [];
    for (const { proc: p, v } of await this.judge(s)) {
      const name = `${p.pid} ${p.command} in ${p.cwd || '?'}`.slice(0, 200);
      if ((v.go || v.doubt) && !kept(name)) out.push({ what: 'process', name, go: v.go, why: v.why, args: { pid: p.pid, start: p.start, rule: v.rule } });
    }
    const boxes = s.docker ? await this.boxes() : [];
    if (!boxes) return out;
    for (const c of boxes) {
      // one that stays whatever it says is not asked at all
      if (kept(c.name) || containerVerdict({ ...c, idle_min: Infinity }).why === containerVerdict({ ...c, idle_min: 0 }).why) continue;
      const idle_min = this.idle(c.key, await this.use(c));
      const v = containerVerdict({ ...c, idle_min });
      if (v.go || v.doubt) out.push({ what: 'container', name: c.name, go: v.go, why: v.why, args: { id: c.id, key: c.key, sessions: this.m.dbs[c.key]?.sessions ?? -1 } });
    }
    this.m.dbs = Object.fromEntries(Object.entries(this.m.dbs).filter(([k]) => boxes.some((c) => c.key === k)));
    this.save();
    return out;
  }

  private idle(key: string, u: Use | undefined): number | 'unknown' {
    if (!u) return 'unknown';
    const old = this.m.dbs[key];
    const used = old && nobody(old.sessions, u) ? old.used : this.now;
    this.m.dbs[key] = { sessions: u.sessions, used };
    return (this.now - used) / 60_000;
  }
  private async docker(...args: string[]): Promise<string | undefined> {
    const r = await this.d.run('docker', args, { limit_ms: 20_000 });
    return r.exit === 0 ? r.out : undefined;
  }
  /** The running databases; undefined when docker does not answer. */
  private async boxes(id?: string): Promise<Box[] | undefined> {
    const ids = id ? [id] : (await this.docker('ps', '--no-trunc', '--quiet'))?.split('\n').filter(Boolean);
    const text = ids?.length ? await this.docker('inspect', '--type', 'container', ...ids) : ids && '[]';
    type Inspect = { Id: string; Name: string; State?: { Running?: boolean; StartedAt?: string }; Config?: { Image?: string; Env?: string[] | null; Labels?: object | null }; HostConfig?: { RestartPolicy?: { Name?: string }; AutoRemove?: boolean; Tmpfs?: object | null }; Mounts?: { Type?: string; Name?: string }[] | null };
    return text === undefined ? undefined : (JSON.parse(text) as Inspect[]).filter((c) => c.State?.Running && /(^|[/-])(postgres|postgis|pgvector|timescaledb)/.test(c.Config?.Image ?? '')).map((c) => ({
      id: c.Id, name: c.Name.replace(/^\//, ''), key: `${c.Id}:${c.State?.StartedAt ?? ''}`, user: c.Config?.Env?.find((e) => e.startsWith('POSTGRES_USER='))?.slice(14) || 'postgres',
      restart: c.HostConfig?.RestartPolicy?.Name ?? 'unknown', managed: Object.keys(c.Config?.Labels ?? {}).some((k) => /^(com\.docker\.compose|org\.testcontainers|com\.github|com\.gitlab)/.test(k)) || /^\/?[0-9a-f]{32}_/.test(c.Name),
      volatile: c.HostConfig?.AutoRemove === true || Object.keys(c.HostConfig?.Tmpfs ?? {}).length > 0 || (c.Mounts ?? []).some((x) => x.Type === 'tmpfs'), named_volume: (c.Mounts ?? []).some((x) => x.Type === 'volume' && !/^[0-9a-f]{64}$/.test(x.Name ?? '')),
    }));
  }
  private async use(c: Box): Promise<Use | undefined> {
    const [, sessions, connected] = /^(\d+) (\d+)\s*$/.exec((await this.docker('exec', c.id, 'psql', '-X', '-A', '-t', '-w', '-U', c.user, '-d', 'postgres', '-c', USED)) ?? '') ?? [];
    return sessions === undefined ? undefined : { sessions: Number(sessions), connected: Number(connected) };
  }

  /** After a restart: is the process that was to be ended still there? */
  async processSeen(pid: number, start: string): Promise<Observed> {
    const s = await startOf(this.files, pid);
    if (s === 'failed') return { is: 'unknown', why: `process ${pid} could not be read` };
    return s === 'gone' || s.v.start !== start ? { is: 'done', result: { n: 1 } } : { is: 'not_done' };
  }
  /** After a restart: does the container that was to be stopped still run as it did? */
  async containerSeen(id: string, key: string): Promise<Observed> {
    // the list first: `inspect` of one that was removed fails like a docker that does not answer
    const ids = await this.docker('ps', '--no-trunc', '--quiet');
    if (ids === undefined) return { is: 'unknown', why: 'docker does not answer' };
    if (!ids.split('\n').includes(id)) return { is: 'done', result: { n: 1 } };
    return (await this.boxes(id))?.[0]?.key === key ? { is: 'not_done' } : { is: 'unknown', why: `container ${id.slice(0, 12)} runs, but not as it did when it was to be stopped` };
  }

  async end(s: CleanSettings, what: 'process' | 'container', args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return what === 'process' ? this.endProcess(s, Number(args.pid), String(args.start), String(args.rule)) : this.stop(String(args.id), String(args.key), Number(args.sessions));
  }
  /** TERM, then KILL for one that is still there. Before each it is judged again, and must still be the same process. */
  private async endProcess(s: CleanSettings, pid: number, start: string, rule: string): Promise<Record<string, unknown>> {
    if (!Number.isInteger(pid) || pid <= 1) throw new Error(`not a process to end: ${pid}`);
    const same = async (): Promise<boolean> => (await procStart(pid))?.start === start;
    let sent = 0;
    for (const name of ['SIGTERM', 'SIGKILL'] as const) {
      if (!(await same())) break;
      const v = (await this.judge(s, true)).find((x) => x.proc.pid === pid && x.proc.start === start)?.v;
      if (!(await same())) break;
      if (!v?.go || v.rule !== rule) throw new Error(`process ${pid} stays: ${v?.why ?? 'no longer a leftover'}`);
      if (signal(pid, name)) sent++;
      for (const until = Date.now() + (this.d.grace_ms ?? 10_000); Date.now() < until && (await same()); ) await new Promise((r) => setTimeout(r, 100));
    }
    if (await same()) throw new Error(`process ${pid} is still there`);
    return { n: sent > 0 ? 1 : 0 };
  }
  private async stop(id: string, key: string, sessions: number): Promise<Record<string, unknown>> {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('a container is stopped by its full id only');
    const c = (await this.boxes(id))?.[0];
    if (c?.key !== key) throw new Error('the container was stopped or started again meanwhile');
    const u = await this.use(c);
    if (!u || !nobody(sessions, u)) throw new Error('somebody used the database meanwhile');
    const v = containerVerdict({ ...c, idle_min: Infinity });
    if (!v.go) throw new Error(`container ${c.name} stays: ${v.why}`);
    await stopContainer(this.d.run, id);
    return { n: 1 };
  }
}
