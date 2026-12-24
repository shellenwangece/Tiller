// The only way into main (REQ-474): merge the branch with main in a scratch worktree, run the full gate there, and
// fast-forward main to exactly the commit that was green. See docs/landing.md.
//
// Node built-ins only and nothing loaded late: the command runs without an install, and still ends well when the
// worktree it was started from, this file included, is the one it removes.
//
// State, in the repository's common git folder:  tiller-land/lock, holder.json (who lands now), green (the one commit
// the hook lets main move to), runs.jsonl (every run, red ones and flakes included), logs/
// Scratch: ~/.local/state/tiller-land/<repo>/run-<pid>-<n>, removed at the end and swept by the next landing.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { removeTree } from './remove-tree.ts';
import { publish } from './publish.ts';
import { stepEnv } from './env.ts';
import { killUnder, pidsUnder } from './procs.ts';
import { firstErrors } from './errors.ts';
import { takeLock, type Lock } from './lock.ts';

const MAIN = 'refs/heads/main';
const TRIES = 3;
/** Longest one command of the gate, waiting for a `heavy` slot included. It only catches a hang. */
const LIMIT_MS = 3 * 60 * 60_000;
const KEEP_LOGS = 60;

type Run = { at: string; branch: string; tip: string; main: string; merged?: string; tree?: string; verdict: 'green' | 'red' | 'conflict' | 'landed' | 'flake'; step?: string; errors?: string[]; log?: string; ms?: number; same_tree?: boolean; steps?: { name: string; ms: number }[] };
type Entry = { path: string; branch?: string; locked?: string };

/** An end that is not a landing: the message, and the exit code. */
class Refused extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

// What a git hook or an alias left in the environment would point git at another repository or name the merge for it.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(?!AUTHOR_|COMMITTER_|CONFIG)/.test(k)));

function tryGit(cwd: string, ...args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.error?.message ?? r.stderr ?? '').trim() };
}
function git(cwd: string, ...args: string[]): string {
  const r = tryGit(cwd, ...args);
  if (!r.ok) throw new Refused(`git ${args.join(' ')}: ${r.err || 'failed'}`);
  return r.out.trim();
}
const list = (nul: string): string[] => nul.split('\0').filter(Boolean);

function worktrees(repo: string): Entry[] {
  return git(repo, 'worktree', 'list', '--porcelain').split('\n\n').filter(Boolean).map((block) => {
    const field = (k: string) => new RegExp(`^${k}(?: (.*))?$`, 'm').exec(block);
    const [branch, locked] = [field('branch')?.[1], field('locked')];
    return { path: field('worktree')?.[1] ?? '', ...(branch ? { branch } : {}), ...(locked ? { locked: locked[1] ?? '' } : {}) };
  });
}

const present = (p: string) => lstatSync(p, { throwIfNoEntry: false });

/** Files in the main checkout that the move would overwrite: uncommitted changes, and untracked files, ignored ones too. */
function inTheWay(checkout: string, from: string, to: string): string[] {
  const changed = (filter: string) => list(git(checkout, 'diff', '--name-only', '--no-renames', '-z', `--diff-filter=${filter}`, from, to));
  const dirty = new Set(list(git(checkout, 'diff', '--name-only', '--no-renames', '-z', 'HEAD')));
  const untracked = changed('A').filter((p) => {
    if (present(join(checkout, p))) return true;
    // a file where the new path needs a folder
    for (let d = dirname(p); d !== '.'; d = dirname(d)) {
      const st = present(join(checkout, d));
      if (st) return !st.isDirectory() && !tryGit(checkout, 'ls-files', '--error-unmatch', '--', d).ok;
    }
    return false;
  });
  return [...new Set([...untracked, ...changed('a').filter((p) => dirty.has(p))])];
}

/**
 * Processes working in the folder, except the caller's own: its shells above us, the rest of its command line, and the
 * helper that pnpm runs, in a group of its own, beside every script.
 */
function strangersIn(dir: string): number[] {
  const stat = (pid: number): { ppid: number; group: number } => {
    try {
      const f = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
      return { ppid: Number(f[1]), group: Number(f[2]) };
    } catch {
      return { ppid: 0, group: 0 };
    }
  };
  const mine = new Set<number>();
  for (let p = process.pid; p > 0 && !mine.has(p); p = stat(p).ppid) mine.add(p);
  const { group } = stat(process.pid);
  // pnpm sets this for what it runs, so the first process above us without it is that pnpm
  const inScript = (p: number) => {
    try {
      return /(?:^|\0)npm_lifecycle_event=/.test(readFileSync(`/proc/${p}/environ`, 'utf8'));
    } catch {
      return false;
    }
  };
  const pnpm = process.env.npm_lifecycle_event ? [...mine].slice(1).find((p) => !inScript(p)) : undefined;
  return pidsUnder(dir).filter((p) => !mine.has(p) && stat(p).group !== group && (pnpm === undefined || stat(p).ppid !== pnpm));
}

const command = (pid: number): string => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim().slice(0, 80);
  } catch {
    return 'ended';
  }
};

export async function land(branch: string, say: (line: string) => void): Promise<number> {
  let signal: number | undefined;
  const abort = new AbortController();
  for (const [name, n] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGTERM', 15]] as const) {
    process.on(name, () => {
      signal ??= n;
      abort.abort();
    });
  }
  let lock: Lock | undefined;
  try {
    const common = git(process.cwd(), 'rev-parse', '--path-format=absolute', '--git-common-dir');
    // the folder we were called from may be the one that goes
    process.chdir(common);
    const l = new Landing(common, branch, say, abort.signal);
    l.tip();
    lock = await takeLock(join(l.state, 'lock'), () => say(`waiting: ${l.holder()} is landing`), abort.signal);
    await l.run(lock);
    publish(common, l.state, say);
    return 0;
  } catch (e) {
    if (signal !== undefined) {
      say('stopped');
      return 128 + signal;
    }
    say(e instanceof Refused ? e.message : `failed: ${(e as Error).stack ?? String(e)}`);
    return e instanceof Refused ? e.code : 1;
  } finally {
    lock?.release();
  }
}

class Landing {
  readonly state: string;
  private readonly scratch: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly say: (line: string) => void;
  private readonly abort: AbortSignal;

  constructor(repo: string, branch: string, say: (line: string) => void, abort: AbortSignal) {
    this.repo = repo;
    this.branch = branch;
    this.say = say;
    this.abort = abort;
    this.state = join(repo, 'tiller-land');
    // not XDG_STATE_HOME: agents have one each, and the next landing must find what a killed one left
    this.scratch = join(homedir(), '.local/state/tiller-land', `${basename(dirname(repo))}-${createHash('sha256').update(repo).digest('hex').slice(0, 8)}`);
    mkdirSync(join(this.state, 'logs'), { recursive: true });
  }

  tip(): string {
    const r = tryGit(this.repo, 'rev-parse', '-q', '--verify', `refs/heads/${this.branch}^{commit}`);
    if (!r.ok) throw new Refused(`there is no local branch ${this.branch}`, 2);
    return r.out.trim();
  }
  private main(): string {
    return git(this.repo, 'rev-parse', '--verify', MAIN);
  }
  private inMain(sha: string): boolean {
    return tryGit(this.repo, 'merge-base', '--is-ancestor', sha, MAIN).ok;
  }
  holder(): string {
    try {
      const h = JSON.parse(readFileSync(join(this.state, 'holder.json'), 'utf8')) as { pid: number; branch: string; since: string };
      return `${h.branch} (pid ${h.pid}, since ${h.since})`;
    } catch {
      return 'another branch';
    }
  }

  private runs(): Run[] {
    const file = join(this.state, 'runs.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').flatMap((l) => {
      try {
        return [JSON.parse(l) as Run];
      } catch {
        return []; // cut off by a crash
      }
    });
  }
  private record(r: Omit<Run, 'at' | 'branch'>): void {
    // starts on a line of its own, also after a half-written one
    appendFileSync(join(this.state, 'runs.jsonl'), `\n${JSON.stringify({ at: new Date().toISOString(), branch: this.branch, ...r })}`);
  }

  async run(lock: Lock): Promise<void> {
    writeFileSync(join(this.state, 'holder.json'), JSON.stringify({ pid: process.pid, branch: this.branch, since: new Date().toISOString() }));
    await this.sweep();
    for (let n = 1; n <= TRIES; n++) {
      const tip = this.tip();
      const base = this.main();
      if (this.branch === 'main') return this.checkMain(base);
      if (this.inMain(tip)) {
        // a landing that was stopped before it cleaned up; any other branch may be one that has only just begun
        if (!this.runs().some((r) => r.branch === this.branch && r.tip === tip && r.verdict === 'green')) throw new Refused(`${this.branch} holds nothing that is not in main; left alone`);
        this.say(`${this.branch} is in main already`);
        this.cleanUp(tip);
        return;
      }
      const verdict = await this.gate(tip, base, n);
      if (typeof verdict !== 'string') {
        if (!lock.held()) throw new Refused('the lock was lost; main not moved');
        const why = this.forward(base, verdict.merged);
        if (this.main() === verdict.merged) {
          this.record({ verdict: 'landed', tip, main: base, ...verdict });
          this.say(`landed ${this.branch} as ${verdict.merged.slice(0, 9)}`);
          this.cleanUp(tip);
          return;
        }
        if (this.main() === base) throw new Refused(`green, but main did not move: ${why}`);
      } else if (this.main() === base) throw new Refused(`not landed: ${verdict}. main is unchanged at ${base.slice(0, 9)}`);
      this.say(`main moved from ${base.slice(0, 9)} to ${this.main().slice(0, 9)} meanwhile${n < TRIES ? ', starting again' : ''}`);
    }
    throw new Refused(`not landed: main moved during each of ${TRIES} tries`);
  }

  /** `pnpm land main`: the gate on a commit that came to main some other way. Nothing moves; its result is a line like any other. */
  private async checkMain(sha: string): Promise<void> {
    if (this.runs().some((r) => r.verdict === 'green' && r.merged === sha)) return this.say(`main ${sha.slice(0, 9)} was found green before`);
    const verdict = await this.gate(sha, sha, 1);
    if (typeof verdict === 'string') throw new Refused(`main ${sha.slice(0, 9)}: ${verdict}`);
    this.say(`main ${sha.slice(0, 9)} is green`);
  }

  /** What a killed landing left. The lock is ours, so nothing in the scratch folder is in use. */
  private async sweep(): Promise<void> {
    rmSync(join(this.state, 'green'), { force: true });
    if (!existsSync(this.scratch)) return;
    for (const name of readdirSync(this.scratch)) await this.drop(join(this.scratch, name));
  }
  private async drop(dir: string): Promise<void> {
    killUnder(dir);
    await removeTree(dir);
    // removes the entry of a folder that is gone
    tryGit(this.repo, 'worktree', 'remove', '--force', join(dir, 'tree'));
  }

  private checkout(): string | undefined {
    return worktrees(this.repo).find((w) => w.branch === MAIN)?.path;
  }
  private refuseInTheWay(from: string, to: string): void {
    const checkout = this.checkout();
    const files = checkout ? inTheWay(checkout, from, to) : [];
    if (files.length > 0) throw new Refused(`not landed: ${checkout} has uncommitted or untracked files that this branch changes too: ${files.slice(0, 10).join(', ')}`);
  }

  /** Merge and check. The commit when it is green, else what was wrong. */
  private async gate(tip: string, base: string, n: number): Promise<{ merged: string; tree: string } | string> {
    const dir = join(this.scratch, `run-${process.pid}-${n}`);
    const tree = join(dir, 'tree');
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    try {
      git(this.repo, 'worktree', 'add', '--quiet', '--detach', tree, base);
      const m = tryGit(tree, 'merge', '--quiet', '--no-edit', '-m', `Merge branch '${this.branch}'`, tip);
      if (!m.ok) {
        const files = list(git(tree, 'diff', '--name-only', '--diff-filter=U', '-z'));
        const what = files.length > 0 ? `conflict with main in ${files.join(', ')}` : `git merge: ${m.err || m.out.trim()}`;
        this.record({ verdict: 'conflict', tip, main: base, errors: [what] });
        return what;
      }
      const at = { merged: git(tree, 'rev-parse', 'HEAD'), tree: git(tree, 'rev-parse', 'HEAD^{tree}') };
      this.say(`checking ${this.branch} ${tip.slice(0, 9)} with main ${base.slice(0, 9)}, as ${at.merged.slice(0, 9)}`);
      this.refuseInTheWay(base, at.merged);
      const scripts = (sha: string) => (JSON.parse(git(this.repo, 'show', `${sha}:package.json`)) as { scripts?: Record<string, string> }).scripts ?? {};
      const [before, after] = [scripts(base), scripts(at.merged)];
      for (const s of ['check:all', 'check:zero', 'lint']) if (before[s] && before[s] !== after[s]) this.say(`note: this branch changes the gate itself, ${s}: "${before[s]}" to "${after[s] ?? ''}"`);
      const env = stepEnv(home);
      const passed: { name: string; ms: number }[] = [];
      // what CI runs (.github/workflows/ci.yml), so that nothing lands which turns the published main red. It is heavy
      // work, so it waits in the queue of a machine that has one.
      const queue = (env.PATH ?? '').split(delimiter).some((p) => existsSync(join(p, 'heavy'))) ? ['heavy'] : [];
      for (const [step, cmd] of [
        ['install', ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline']],
        ['check:all', [...queue, 'pnpm', 'check:all']],
      ] as const) {
        const log = join(this.state, 'logs', `${new Date().toISOString().replace(/[:.]/g, '')}-${this.branch.replace(/[^\w.-]/g, '-')}-${step.replace(':', '-')}.log`);
        const t0 = Date.now();
        const exit = await this.command([...cmd], tree, env, log);
        const ms = Date.now() - t0;
        if (this.abort.aborted) throw new Refused('stopped');
        const moved = exit === 0 ? git(tree, 'status', '--porcelain', '--untracked-files=no') : '';
        const errors = exit === 124 ? [`no end after ${LIMIT_MS / 60_000} min`] : exit !== 0 ? firstErrors(readFileSync(log, 'utf8')) : moved || git(tree, 'rev-parse', 'HEAD') !== at.merged ? [`it changed the files it checked: ${moved.replaceAll('\n', ', ')}`] : [];
        if (errors.length === 0) {
          this.say(`${step} ok, ${Math.round(ms / 1000)} s`);
          passed.push({ name: step, ms });
          continue;
        }
        this.record({ verdict: 'red', tip, main: base, ...at, step, errors, log, ms });
        this.say(`${step} is red, exit ${exit}, ${Math.round(ms / 1000)} s:`);
        for (const e of errors) this.say(`  ${e}`);
        this.say(`  all of it: ${log}`);
        return `${step} is red`;
      }
      this.flakes(tip, base, at);
      // read by the daemon (`readGate`): once main is this commit, this is its check
      this.record({ verdict: 'green', tip, main: base, ...at, steps: passed });
      return at;
    } finally {
      await this.drop(dir);
      const logs = join(this.state, 'logs');
      for (const old of readdirSync(logs).toSorted().slice(0, -KEEP_LOGS)) rmSync(join(logs, old), { force: true });
    }
  }

  /** Earlier red runs of the same commit of the branch, now that it passed. */
  private flakes(tip: string, base: string, at: { merged: string; tree: string }): void {
    const runs = this.runs().filter((r) => r.branch === this.branch && r.tip === tip);
    const since = runs.findLastIndex((r) => r.verdict === 'green') + 1;
    for (const r of runs.slice(since).filter((x) => x.verdict === 'red')) {
      const same_tree = r.tree === at.tree;
      this.record({ verdict: 'flake', tip, main: base, ...at, same_tree, ...(r.step ? { step: r.step } : {}), ...(r.errors ? { errors: r.errors } : {}), ...(r.log ? { log: r.log } : {}) });
      this.say(`FLAKE: ${r.step} was red at ${r.at} and passed now, ${same_tree ? 'on the same files' : 'on a newer main'}: ${r.errors?.[0] ?? ''}`);
    }
  }

  private command(cmd: string[], cwd: string, env: Record<string, string>, log: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const fd = openSync(log, 'w');
      const c = spawn(cmd[0] as string, cmd.slice(1), { cwd, env, stdio: ['ignore', fd, fd], detached: true });
      closeSync(fd);
      let late = false;
      const kill = () => {
        try {
          process.kill(-(c.pid as number), 'SIGKILL');
        } catch {
          // it has ended
        }
        killUnder(cwd);
      };
      const timer = setTimeout(() => {
        late = true;
        kill();
      }, LIMIT_MS);
      this.abort.addEventListener('abort', kill);
      const done = () => {
        clearTimeout(timer);
        this.abort.removeEventListener('abort', kill);
      };
      c.once('error', (e) => {
        done();
        reject(new Refused(`cannot start ${cmd[0]}: ${e.message}`));
      });
      c.once('exit', (code) => {
        done();
        resolve(late ? 124 : (code ?? 128));
      });
      if (this.abort.aborted) kill();
    });
  }

  /** Move main to the green commit; what git said when it would not. */
  private forward(base: string, merged: string): string {
    if (this.main() !== base) return 'main moved';
    this.refuseInTheWay(base, merged);
    const checkout = this.checkout();
    const green = join(this.state, 'green');
    writeFileSync(`${green}.tmp`, merged);
    renameSync(`${green}.tmp`, green);
    try {
      return (checkout ? tryGit(checkout, 'merge', '--quiet', '--ff-only', '--no-overwrite-ignore', merged) : tryGit(this.repo, 'update-ref', '-m', `land ${this.branch}`, MAIN, merged, base)).err;
    } finally {
      rmSync(green, { force: true });
    }
  }

  /** Remove the worktree and the branch, unless something in them is not in main. Never a reason to fail: it has landed. */
  private cleanUp(tip: string): void {
    const kept = (what: string, why: string) => this.say(`kept ${what}: ${why}`);
    try {
      if (this.tip() !== tip) return kept(this.branch, 'it has newer commits');
      for (const w of worktrees(this.repo).filter((x) => x.branch === `refs/heads/${this.branch}`)) {
        const dirty = tryGit(w.path, 'status', '--porcelain', '--untracked-files=all');
        if (!dirty.ok || dirty.out) return kept(w.path, dirty.ok ? `uncommitted files: ${dirty.out.trim().split('\n').slice(0, 10).join(', ')}` : dirty.err);
        // An agent's lock names the long-lived process of all agents, so it says nothing about this one; landing the
        // branch says that the agent is done.
        if (w.locked !== undefined && !w.locked.startsWith('claude agent ')) return kept(w.path, `locked: ${w.locked || 'no reason given'}`);
        const users = strangersIn(w.path);
        if (users.length > 0) return kept(w.path, `in use by process ${users.map((p) => `${p} (${command(p)})`).join(', ')}`);
        if (w.locked !== undefined) git(this.repo, 'worktree', 'unlock', w.path);
        // without --force git looks once more for uncommitted files
        const r = tryGit(this.repo, 'worktree', 'remove', w.path);
        if (!r.ok) {
          if (w.locked !== undefined && existsSync(w.path)) tryGit(this.repo, 'worktree', 'lock', '--reason', w.locked, w.path);
          return kept(w.path, r.err);
        }
        this.say(`removed ${w.path}`);
      }
      // only while it still is the commit that landed
      const r = tryGit(this.repo, 'update-ref', '-d', `refs/heads/${this.branch}`, tip);
      if (!r.ok) return kept(this.branch, r.err);
      tryGit(this.repo, 'config', '--remove-section', `branch.${this.branch}`);
      this.say(`removed branch ${this.branch}`);
    } catch (e) {
      kept(this.branch, (e as Error).message);
    }
  }
}
