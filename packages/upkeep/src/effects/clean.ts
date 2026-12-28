// The commands that remove something, each by the narrowest call there is: git itself refuses a worktree that is not clean
// and a branch that is checked out. Whether a thing may go is asked right before, in jobs/clean.ts.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { chmod, lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { git, must, type Run } from '../../../factory/src/effects/run.ts';

/** Never by force. `unlock`: the process that locked it is gone. */
export async function dropTree(run: Run, o: { repo: string; path: string; unlock: boolean }): Promise<void> {
  if (o.unlock) await run('git', ['-C', o.repo, 'worktree', 'unlock', o.path]);
  await must(run, 'nice', ['-n', '19', 'git', '-C', o.repo, 'worktree', 'remove', '--', o.path], { limit_ms: 600_000 });
}

/** A ref of our own holds commits that are in no base, so they can be brought back: `git branch NAME <ref>`. */
export async function keepCommits(run: Run, o: { repo: string; name: string; sha: string }): Promise<string> {
  const ref = `refs/tiller/backup/${o.name}/${o.sha}`;
  await git(run, o.repo, 'update-ref', ref, o.sha);
  return ref;
}

/** Only while the branch still is the commit that was looked at. */
export async function dropBranch(run: Run, o: { repo: string; branch: string; sha: string }): Promise<void> {
  if ((await git(run, o.repo, 'rev-parse', '--verify', `refs/heads/${o.branch}`)) !== o.sha) throw new Error('the branch moved since it was looked at');
  await git(run, o.repo, 'branch', '-D', '--', o.branch);
}

async function openUp(path: string): Promise<void> {
  const st = await lstat(path).catch(() => undefined);
  if (!st?.isDirectory()) return;
  await chmod(path, 0o700).catch(() => undefined);
  for (const n of await readdir(path).catch(() => [])) await openUp(join(path, n));
}
/** Copies of git objects are read-only, folders too. A link in it is removed, not followed. */
export async function dropFolder(path: string): Promise<boolean> {
  const gone = (): Promise<boolean> => rm(path, { recursive: true, force: true }).then(() => true, () => false);
  return (await gone()) || (await openUp(path), gone());
}

const BUILT = ['node_modules', '.next'];
const stampIn = (path: string): string | undefined => {
  try {
    const dir = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(path, '.git'), 'utf8'))?.[1]?.trim();
    return dir && join(dir, 'tiller-prepared');
  } catch {
    return undefined;
  }
};
/** What of a prepared tree can go. A tree that was never prepared has nothing that Tiller could put back. */
export function depsIn(path: string): string[] {
  const stamp = stampIn(path);
  if (!stamp || !existsSync(stamp)) return [];
  return BUILT.map((n) => join(path, n)).filter((p) => lstatSync(p, { throwIfNoEntry: false })?.isDirectory());
}
/** The stamp first: without it the next worker prepares the tree again, however far the removal came. */
export async function dropDeps(path: string): Promise<boolean> {
  const found = depsIn(path);
  const stamp = stampIn(path);
  if (!found.length || !stamp) return false;
  await rm(stamp, { force: true });
  let all = true;
  for (const p of found) all = (await dropFolder(p)) && all;
  return all;
}

export const pruneDocker = (run: Run, keep_gb: number): Promise<string> => must(run, 'docker', ['builder', 'prune', '--force', '--keep-storage', `${Math.floor(keep_gb)}GB`], { limit_ms: 30 * 60_000 });
/** Stopped, never removed: `docker start` brings it back with its data. */
export const stopContainer = (run: Run, id: string): Promise<string> => must(run, 'docker', ['stop', '--time', '30', id]);
/** False: it had ended already. */
export function signal(pid: number, name: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    return process.kill(pid, name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
}
