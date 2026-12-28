// What the cleaning looks at: folders, /proc and git. Nothing here changes anything. It runs once for the plan and once
// more, for the one thing, in the moment before that is removed.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { LEFT_FILE } from '../../../factory/src/contract/names.ts';
import type { Log, RepoSettings } from '../../../factory/src/contract/ports.ts';
import type { Ran, Run } from '../../../factory/src/effects/run.ts';
import { isSession, ruleOf, treeVerdict, under, type Branch, type Done, type Known, type Limits, type SessionFolder, type TempFolder, type TempName, type Tree } from './clean-rules.ts';
import { roleOf } from './left-rules.ts';
import type { CleanSettings } from './settings.ts';

export const quiet = async <T>(f: () => Promise<T> | T): Promise<T | undefined> => {
  try {
    return await f();
  } catch {
    return undefined;
  }
};
/** What is not there is an answer. What could not be read is none, and whoever asked must then leave things as they are. */
export type Got<T> = { v: T } | 'gone' | 'failed';
export async function got<T>(f: () => Promise<T> | T): Promise<Got<T>> {
  try {
    return { v: await f() };
  } catch (e) {
    return ['ENOENT', 'ESRCH'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'failed';
  }
}
export const uid = (): number => process.getuid?.() ?? -1;
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The files of /proc as they are read; a test puts a slow or a failing one in their place. */
export const PROC = { text: (path: string): Promise<string> => readFile(path, 'utf8'), link: (path: string): Promise<string> => readlink(path), list: (path: string): string[] => readdirSync(path) };
/** What a process has open, a few links at a time: one had 65,536, and a link of /proc comes from memory. False: not all of it could be read. */
export async function openFiles(pid: string | number, each: (target: string) => void, files = PROC): Promise<boolean> {
  const all = await got(() => files.list(`/proc/${pid}/fd`));
  if (typeof all === 'string') return all === 'gone';
  const fds = all.v;
  let whole = true;
  for (const [i, fd] of fds.entries()) {
    if (i % 200 === 199) await new Promise((r) => setImmediate(r));
    try {
      each(readlinkSync(`/proc/${pid}/fd/${fd}`));
    } catch (e) {
      // closed meanwhile
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') whole = false;
    }
  }
  return whole;
}

/** So often a process of ours that could not be read is read again. */
const AGAIN = 3;
export type Held = (path: string) => Known;
/** Whether a process of ours works in a folder or has a file of it open. `unread` hears of one that could not be read, by number and name. */
export async function heldNow(files = PROC, unread?: (who: string) => void): Promise<Held> {
  const pids = ((await quiet(() => readdir('/proc'))) ?? []).filter((n) => /^\d+$/.test(n));
  if (!pids.length) return () => 'unknown';
  const folders = new Set<string>();
  let blind = false;
  const note = (p: string | undefined): void => {
    // every folder above it, so that a question is one look
    for (let at = p?.startsWith('/') ? p : ''; at && !folders.has(at); at = at.slice(0, at.lastIndexOf(sep))) folders.add(at);
  };
  /** False: it lives, it is ours, and nobody can say where it works. */
  const read = async (pid: string): Promise<boolean> => {
    const cwd = await got(() => files.link(`/proc/${pid}/cwd`));
    if (typeof cwd !== 'string') note(cwd.v);
    const whole = await openFiles(pid, note, files);
    if (cwd !== 'failed' && whole) return true;
    // of other people's processes nothing can be read, nor of the few of the system that run for us; neither works in a folder of
    // ours. One that ends has given its memory back, and from then on it says "not allowed" to everybody: it runs nothing any more
    const [of, status] = [await got(() => stat(`/proc/${pid}`)), await got(() => files.text(`/proc/${pid}/status`))];
    if (of === 'gone' || status === 'gone' || (of !== 'failed' && of.v.uid !== uid())) return true;
    const text = status === 'failed' ? '' : status.v;
    const ended = text !== '' && !/^VmSize:/m.test(text);
    return ended || roleOf([/^Name:\t(.*)/.exec(text)?.[1] ?? '']) === 'init';
  };
  for (const pid of pids) {
    // one that is just starting cannot be read for a moment either, and it may be about to work in one of our folders
    for (let i = 0; !blind && !(await read(pid)); i++) {
      if (i < AGAIN) await new Promise((r) => setTimeout(r, 20));
      else {
        blind = true;
        unread?.(`${pid} ${(await quiet(() => readFileSync(`/proc/${pid}/comm`, 'utf8')))?.trim() ?? '?'}`);
      }
    }
  }
  return (path) => folders.has(path) || (blind && 'unknown');
}

/** Also when nobody can say. A file has nothing below it. */
const isThere = async (path: string): Promise<boolean> => {
  try {
    return Boolean(await lstat(path));
  } catch (e) {
    return !['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
};
/** One that could not be looked at counts as touched now. */
async function touchedIn(dir: string, names: string[]): Promise<number> {
  let last = 0;
  for (const n of names) {
    const st = await got(() => lstat(join(dir, n)));
    last = Math.max(last, st === 'gone' ? 0 : st === 'failed' ? Date.now() : st.v.mtimeMs);
  }
  return last;
}

export async function tempFolder(path: string, names: TempName[], held: Held): Promise<TempFolder | undefined> {
  const st = await quiet(() => lstat(path));
  if (!st) return undefined;
  const name = path.slice(path.lastIndexOf(sep) + 1);
  const run = /^tiller-(?:test-run|vitest)-(\d+)-/.exec(name);
  const dir = st.isDirectory();
  const children = dir && ruleOf(name, names) ? ((await quiet(() => readdir(path))) ?? 'unknown') : 'unknown';
  return { path, dir, own: st.uid === uid(), // a folder of ours that could not be listed counts as touched now
    touched: Math.max(st.mtimeMs, children !== 'unknown' ? await touchedIn(path, children) : dir && ruleOf(name, names) ? Date.now() : 0), held: held(path), alive: run !== null && alive(Number(run[1])), children };
}
/** What of an attempt's temporary folder can go: all but the files at its top that a later run reads; the folder itself when it holds none. */
export async function attemptScraps(tmp: string): Promise<string[]> {
  if (!(await quiet(() => lstat(tmp)))?.isDirectory()) return [];
  const found = await quiet(() => readdir(tmp, { withFileTypes: true }));
  if (!found) return [];
  const scraps = found.filter((f) => !(f.isFile() && LEFT_FILE.test(f.name)));
  return scraps.length === found.length ? [tmp] : scraps.map((f) => join(tmp, f.name));
}
export async function tempFolders(s: CleanSettings, held: Held): Promise<TempFolder[]> {
  const out: TempFolder[] = [];
  for (const root of s.temp_roots) for (const n of (await quiet(() => readdir(root))) ?? []) if (ruleOf(n, s.temp_names)) out.push(...[await tempFolder(join(root, n), s.temp_names, held)].filter((x) => x !== undefined));
  return out;
}

/** The sessions the tool lists as running, by id and process. An entry that cannot be read may be the one that runs. */
export async function sessionsNow(dir: string): Promise<{ ids: Set<string>; pids: number[] } | 'unknown'> {
  const names = await quiet(() => readdir(dir));
  if (!names) return 'unknown';
  const out = { ids: new Set<string>(), pids: [] as number[] };
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    try {
      const s = JSON.parse(await readFile(join(dir, n), 'utf8')) as { pid?: unknown; sessionId?: unknown };
      if (typeof s.sessionId !== 'string') return 'unknown';
      if (typeof s.pid === 'number' && !alive(s.pid)) continue;
      out.ids.add(s.sessionId);
      if (typeof s.pid === 'number') out.pids.push(s.pid);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return 'unknown';
    }
  }
  return out;
}

type SessionQuery = { log: Log; held: Held; running: Awaited<ReturnType<typeof sessionsNow>>; /** Worktrees git knows of. */ trees: string[] };
export async function sessionFolder(path: string, q: SessionQuery): Promise<SessionFolder | undefined> {
  const st = await quiet(() => lstat(path));
  if (!st) return undefined;
  const id = path.slice(path.lastIndexOf(sep) + 1);
  const used = q.log.one(`SELECT max(at) AS at FROM event WHERE kind = 'usage' AND ref = ?`, id)?.at;
  let touched = Math.max(st.mtimeMs, used ? Date.parse(String(used)) : 0);
  let repo: Known = q.trees.some((t) => under(t, path));
  // two levels down: <session>/scratchpad/<entry>
  const top = await quiet(() => readdir(path, { withFileTypes: true }));
  if (!top) repo ||= 'unknown';
  for (const a of top ?? []) {
    touched = Math.max(touched, await touchedIn(path, [a.name]));
    if (!a.isDirectory()) continue;
    const inner = await quiet(() => readdir(join(path, a.name)));
    if (!inner) repo ||= 'unknown';
    touched = Math.max(touched, await touchedIn(join(path, a.name), inner ?? []));
    for (const b of inner ?? []) if (b === '.git' || (await isThere(join(path, a.name, b, '.git')))) repo = true;
  }
  return { path, dir: st.isDirectory(), own: st.uid === uid(), touched, held: q.held(path), runs: q.running === 'unknown' ? 'unknown' : q.running.ids.has(id), repo };
}
export async function sessionFolders(root: string, q: SessionQuery): Promise<SessionFolder[]> {
  const out: SessionFolder[] = [];
  for (const project of (await quiet(() => readdir(root))) ?? [])
    for (const s of (await quiet(() => readdir(join(root, project)))) ?? []) {
      const path = join(root, project, s);
      const f = isSession(path, root) ? await sessionFolder(path, q) : undefined;
      if (f) out.push(f);
    }
  return out;
}

/** The lock names a process and that is gone. A lock that names none always holds. */
function lockHolds(reason: string): boolean {
  const [, pid, start] = /\bpid (\d+)(?: start (\d+))?/.exec(reason) ?? [];
  if (!pid) return true;
  try {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
    return start === undefined || f[19] === start;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export type Entry = { path: string; head: string; branch?: string; lock?: string };
export type TreeRow = Entry & { tree: Tree };
export type BranchRow = Branch & { sha: string };
const KEEP = ['main', 'master', 'dev', 'develop'];
/** The answer about pull requests is good for this long. */
const PULLS_MS = 15 * 60_000;
/** A comparison writes trees, so not all of a big backlog in one round. */
const COMPARE = 150;

/** One repository: its worktrees and branches, with what git, the log and /proc say about each. */
export class RepoRead {
  private readonly answers = new Map<string, boolean>();
  constructor(private readonly o: { log: Log; run: Run; objects: string }) {}

  private git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<Ran> {
    // a read never makes the git of a worker wait
    return this.o.run('nice', ['-n', '19', 'git', '-C', cwd, '-c', 'core.quotepath=off', ...args], { limit_ms: 300_000, env: { ...(process.env as Record<string, string>), GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...env } });
  }
  private async text(cwd: string, ...args: string[]): Promise<string> {
    const r = await this.git(cwd, args);
    if (r.exit !== 0) throw new Error(`git ${args[0]}: ${r.err.trim().slice(-200)}`);
    return r.out.trim();
  }
  private async yes(cwd: string, ...args: string[]): Promise<Known> {
    const { exit } = await this.git(cwd, args);
    return exit === 0 ? true : exit === 1 ? false : 'unknown';
  }

  async entries(repo: string): Promise<Entry[]> {
    return (await this.text(repo, 'worktree', 'list', '--porcelain')).split('\n\n').filter(Boolean).map((block) => {
      const f = (k: string): string | undefined => new RegExp(`^${k}(?: (.*))?$`, 'm').exec(block)?.slice(1).map((x) => x ?? '')[0];
      const [branch, lock] = [f('branch')?.replace('refs/heads/', ''), f('locked')];
      return { path: f('worktree') ?? '', head: f('HEAD') ?? '', ...(branch ? { branch } : {}), ...(lock === undefined ? {} : { lock }) };
    });
  }

  private leased(what: { path?: string; branch?: string | undefined }): boolean {
    return this.o.log.all(`SELECT l.worktree, e.data ->> 'branch' AS branch FROM lease l JOIN event e ON e.pos = l.pos WHERE l.end_pos IS NULL`)
      .some((l) => (what.branch !== undefined && l.branch === what.branch) || (what.path !== undefined && typeof l.worktree === 'string' && (under(l.worktree, what.path) || under(what.path, l.worktree))));
  }

  private async pr(repo: RepoSettings | undefined, r: { path: string; keep: string[] }, sha: string, branch: string | undefined, now: number): Promise<Done['pr']> {
    if (!repo) return 'unknown';
    if (!repo.local) {
      const seen = this.o.log.one('SELECT answered_at AS at, ok FROM seen WHERE ref = ?', `github:${repo.id}`);
      if (!seen?.at || !seen.ok || now - Date.parse(String(seen.at)) > PULLS_MS) return 'unknown';
    }
    const mine = this.o.log.all(`SELECT p.state, p.head, e.data ->> 'base' AS base FROM pull p JOIN event e ON e.pos = p.pos WHERE p.repo = ?1 AND (p.head = ?2 OR e.data ->> 'branch' = ?3)`, repo.id, sha, branch ?? '');
    // without a remote a branch counts as open as soon as it has a commit: there only git says what is merged
    if (!repo.local && mine.some((p) => p.state === 'open' || p.state === 'draft')) return 'open';
    // merged into another feature is not merged yet, and the name alone proves nothing: the branch may have gone on
    for (const p of mine) if (p.state === 'merged' && r.keep.includes(String(p.base)) && (p.head === sha || (await this.yes(r.path, 'merge-base', '--is-ancestor', sha, String(p.head))) === true)) return 'merged';
    // as with a merge, the name alone proves nothing: what was committed after the close was not given up with it
    for (const p of repo.local ? [] : mine) if (p.state === 'closed' && (p.head === sha || (await this.yes(r.path, 'merge-base', '--is-ancestor', sha, String(p.head))) === true)) return 'closed';
    return 'none';
  }

  /** Whether each card this branch or folder belongs to was dropped. One that belongs to no card was not. */
  private dropped(repo: RepoSettings, branch: string | undefined, path: string | undefined): boolean {
    const rows = this.o.log.all(
      `WITH mine(card) AS (
        SELECT l.card FROM lease l JOIN event e ON e.pos = l.pos WHERE (e.data ->> 'repo' = ?1 AND e.data ->> 'branch' = ?2) OR l.worktree = ?3
        UNION SELECT p.card FROM card_pull p JOIN event e ON e.pos = p.pos WHERE p.repo = ?1 AND e.data ->> 'branch' = ?2
        UNION SELECT n.value FROM (SELECT data, max(pos) FROM event WHERE kind = 'branch' AND ref = ?1 || ':' || ?2) b, json_each(b.data, '$.cards') n
          WHERE NOT EXISTS (SELECT 1 FROM link l WHERE l.card = n.value AND l.ref = ?1 || ':' || ?2 AND l."on" = 0)
        UNION SELECT card FROM link WHERE ref = ?1 || ':' || ?2 AND "on" = 1)
      SELECT c.state FROM mine m LEFT JOIN card c ON c.card = m.card`, repo.id, branch ?? '', path ?? '');
    return rows.length > 0 && rows.every((x) => x.state === 'dropped');
  }

  /** Merging it would change nothing in the base: a squash merge. Work that was taken back again, or that changes nothing, is not that. */
  private async contained(repo: string, base: string, sha: string, budget: { n: number }): Promise<Known> {
    const key = `${base} ${sha}`;
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    if (budget.n-- <= 0) return 'unknown';
    const answer = await quiet(async () => {
      const common = await this.text(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
      const fork = await this.text(repo, 'merge-base', base, sha);
      if ((await this.yes(repo, 'diff', '--quiet', fork, sha)) !== false) return false;
      // the trees it makes go to a folder of ours, not into the repository
      const r = await this.git(repo, ['merge-tree', '--write-tree', base, sha], { GIT_OBJECT_DIRECTORY: this.o.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common, 'objects') });
      return r.exit > 1 ? undefined : r.exit === 0 && r.out.trim() === (await this.text(repo, 'rev-parse', `${base}^{tree}`));
    });
    if (answer === undefined) return 'unknown';
    if (this.answers.size > 20_000) this.answers.clear();
    this.answers.set(key, answer);
    return answer;
  }

  /** `only`: one worktree or branch, for the look before it goes. */
  async read(c: CleanSettings['repos'][number], repo: RepoSettings | undefined, o: { now: number; limits: Limits; held: Held; only?: { path?: string; branch?: string } }): Promise<{ trees: TreeRow[]; branches: BranchRow[]; paths: string[] }> {
    const keep = [...KEEP, c.base.replace(/^origin\//, ''), ...c.keep_branches];
    const base = await this.text(c.repo, 'rev-parse', '--verify', `${c.base}^{commit}`);
    const common = await this.text(c.repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const all = await this.entries(c.repo);
    const budget = { n: COMPARE };
    const idle = async (...files: string[]): Promise<number | 'unknown'> => {
      const all = await Promise.all(files.map((f) => got(() => stat(f))));
      if (all.includes('failed')) return 0;
      const times = all.flatMap((s) => (typeof s === 'string' ? [] : [s.v.mtimeMs]));
      return times.length ? Math.max(0, Math.round((o.now - Math.max(...times)) / 60_000)) : 'unknown';
    };
    const done = async (sha: string, branch: string | undefined, idle_min: Done['idle_min'], path?: string): Promise<Done> => {
      const pr = await this.pr(repo, { path: c.repo, keep }, sha, branch, o.now);
      const settled = pr === 'open' || pr === 'merged' || pr === 'unknown';
      const merged = settled ? false : await this.yes(c.repo, 'merge-base', '--is-ancestor', sha, base);
      return { pr, merged, contained: settled || merged === true ? false : await this.contained(c.repo, base, sha, budget), idle_min, dropped: repo !== undefined && this.dropped(repo, branch, path) };
    };

    const trees: TreeRow[] = [];
    for (const [i, w] of all.entries()) {
      if (o.only && o.only.path !== w.path) continue;
      const dir = /^gitdir:\s*(.+)$/m.exec((await quiet(() => readFile(join(w.path, '.git'), 'utf8'))) ?? '')?.[1]?.trim();
      const t: Tree = { path: w.path, main: i === 0, locked: w.lock !== undefined && lockHolds(w.lock), leased: this.leased(w), held: o.held(w.path), clean: true, done: { pr: 'unknown', merged: 'unknown', contained: 'unknown', idle_min: 'unknown' } };
      // not the log of HEAD: git rewrites it in every tree when it expires reflogs, after any fetch
      if (i > 0) t.done = await done(w.head, w.branch, dir ? await idle(w.path, ...['HEAD', 'index'].map((f) => join(dir, f))) : 'unknown', w.path);
      // it reads the whole tree, so only for one that nothing else keeps
      if (treeVerdict(t, c.worktree_roots, o.limits).go) {
        const s = await this.git(w.path, ['status', '--porcelain', '--untracked-files=all']);
        t.clean = s.exit === 0 ? s.out.trim() === '' : 'unknown';
      }
      trees.push({ ...w, tree: t });
    }
    const branches: BranchRow[] = [];
    for (const line of (await this.text(c.repo, 'for-each-ref', '--format=%(refname:strip=2)%09%(objectname)%09%(committerdate:unix)', 'refs/heads')).split('\n').filter(Boolean)) {
      const [name, sha, at] = line.split('\t') as [string, string, string];
      if (o.only && o.only.branch !== name) continue;
      const kept = keep.includes(name);
      const quietFor = await idle(join(common, 'logs/refs/heads', name));
      const since = Math.round((o.now - Number(at) * 1000) / 60_000);
      const none: Done = { pr: 'none', merged: false, contained: false, idle_min: 'unknown' };
      branches.push({ name, sha, kept, out: all.some((w) => w.branch === name), leased: this.leased({ branch: name }), done: kept ? none : await done(sha, name, quietFor === 'unknown' ? since : quietFor) });
    }
    return { trees, branches, paths: all.map((w) => w.path) };
  }
}
