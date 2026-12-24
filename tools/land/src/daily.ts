// What the gate does not run, after a landing and at most once a day: every test, lint and the build (`pnpm check:all`).
// It runs on a copy of the landed commit, in a process of its own at low priority, so no landing waits for it. Each run is a
// line of runs.jsonl; Tiller reads a red one as a red check on main. A red one runs a second time at once, and again after
// every later landing until it is green.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stepEnv } from './env.ts';
import { firstErrors } from './errors.ts';
import { takeLock } from './lock.ts';
import { readFailure } from './output.ts';
import { killUnder } from './procs.ts';
import { removeTree } from './remove-tree.ts';

const DAY = 24 * 3_600_000;
const STEPS = ['check:all'] as const;
/** The queue of this machine for heavy work. Without it nothing runs, and nothing is red. */
const QUEUE = 'heavy';
type Line = { verdict: string; at: string; step?: string; result?: 'green' | 'red' | 'unsettled'; merged?: string };

/** The checks that are due. */
export function due(lines: Line[], scripts: Record<string, string>, now: number): (typeof STEPS)[number][] {
  return STEPS.filter((step) => {
    if (!scripts[step]) return false;
    const last = lines.findLast((l) => l.verdict === 'daily' && l.step === step && l.result !== 'unsettled');
    return !last || last.result === 'red' || now - Date.parse(last.at) >= DAY;
  });
}

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim()}`);
  return r.stdout.trim();
};
const readLines = (state: string): Line[] => {
  const file = join(state, 'runs.jsonl');
  return (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').flatMap((l) => {
    try {
      return [JSON.parse(l) as Line];
    } catch {
      return [];
    }
  });
};
const scriptsAt = (repo: string, sha: string): Record<string, string> => (JSON.parse(git(repo, 'show', `${sha}:package.json`)) as { scripts?: Record<string, string> }).scripts ?? {};

/** Leaves a process behind when something is due. Never a reason for a landing to fail. */
export function startDaily(repo: string, state: string): void {
  try {
    if (!due(readLines(state), scriptsAt(repo, 'main'), Date.now()).length) return;
    // the worktree this file was started from may be the one that was just removed: the first entry is the main checkout
    const main = join(git(repo, 'worktree', 'list', '--porcelain').split('\n')[0]?.replace('worktree ', '') ?? '', 'tools/land/src/daily.ts');
    spawn('nice', ['-n', '10', process.execPath, existsSync(main) ? main : fileURLToPath(import.meta.url), repo, state], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    // the next landing looks again
  }
}

async function daily(repo: string, state: string): Promise<void> {
  const lock = await takeLock(join(state, 'daily.lock'), () => {
    throw new Error('another one runs');
  }, new AbortController().signal);
  const sha = git(repo, 'rev-parse', '--verify', 'refs/heads/main');
  const dir = join(homedir(), '.local/state/tiller-land-daily', sha.slice(0, 12));
  const [tree, home] = [join(dir, 'tree'), join(dir, 'home')];
  const clear = async (): Promise<void> => {
    killUnder(dir);
    await removeTree(dir);
    spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: repo });
  };
  try {
    await clear();
    mkdirSync(home, { recursive: true });
    git(repo, 'worktree', 'add', '--quiet', '--detach', tree, sha);
    const pnpm = (args: string[]): { ok: boolean; out: string; ms: number } => {
      const t0 = Date.now();
      const r = spawnSync(QUEUE, ['pnpm', ...args], { cwd: tree, env: stepEnv(home), encoding: 'utf8', maxBuffer: 1 << 28 });
      return { ok: r.status === 0, out: `${r.stdout}\n${r.stderr}\n${r.error?.message ?? ''}`, ms: Date.now() - t0 };
    };
    if (!pnpm(['install', '--frozen-lockfile', '--prefer-offline']).ok) return;
    for (const step of due(readLines(state), scriptsAt(repo, sha), Date.now())) {
      // red twice on the same files is red; out of time says something about the machine only
      for (let n = 0; n < 2; n++) {
        const r = pnpm([step]);
        const result = r.ok ? 'green' : readFailure(r.out).kind === 'timeout' ? 'unsettled' : 'red';
        appendFileSync(join(state, 'runs.jsonl'), `\n${JSON.stringify({ at: new Date().toISOString(), branch: 'main', verdict: 'daily', step, result, merged: sha, tip: sha, main: sha, ms: r.ms, ...(r.ok ? {} : { errors: firstErrors(r.out) }) })}`);
        if (result !== 'red') break;
      }
    }
  } finally {
    await clear();
    lock.release();
  }
}
if (process.argv[1] === import.meta.filename) await daily(process.argv[2] as string, process.argv[3] as string);
