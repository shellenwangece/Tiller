// The worktree of an attempt: made or found, brought up to date, and made ready by the repository's own command.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Observed } from '../contract/ports.ts';
import { browserProblem } from './browser-check.ts';
import { git, type Run } from './run.ts';

export type TreeOrder = {
  repo: string; base: string; local: boolean; path: string;
  /** Folders whose worktrees are Tiller's own. */
  own: string[];
  /** A verifier stands on the merge, without a branch; a builder on his branch. */
  merge?: string; branch?: string;
  prepare?: string; /** Its checks need a browser. */ browser?: boolean; env: Record<string, string>; log: string;
};
type Entry = { path: string; branch?: string; gone: boolean };

const PREPARE_MS = 10 * 60_000;
/** A worktree is ready as long as the command and these files are what it was made ready with. */
const DEPENDS_ON = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'uv.lock', 'poetry.lock', 'Cargo.lock', 'go.sum', 'prisma/schema', 'prisma.config.ts'];

async function worktrees(run: Run, repo: string): Promise<Entry[]> {
  const text = await git(run, repo, 'worktree', 'list', '--porcelain');
  return text.split('\n\n').filter(Boolean).map((block) => {
    const line = (key: string): string | undefined => block.split('\n').find((l) => l.startsWith(`${key} `))?.slice(key.length + 1);
    const path = line('worktree') ?? '';
    const branch = line('branch')?.replace('refs/heads/', '');
    return { path, ...(branch ? { branch } : {}), gone: !existsSync(path) };
  });
}

const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p);
const under = (path: string, folders: string[]): boolean => folders.some((f) => real(path).startsWith(`${real(f)}/`));

/** A process has its working folder in there. */
function busy(path: string): boolean {
  return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).some((pid) => {
    try {
      return `${readlinkSync(`/proc/${pid}/cwd`)}/`.startsWith(`${real(path)}/`);
    } catch {
      return false; // gone, or somebody else's
    }
  });
}

/** Where the branch is checked out now. A tree that is not Tiller's is used only when nobody is at work in it. */
export async function standing(run: Run, repo: string, branch: string, own: string[]): Promise<{ path?: string; taken?: string }> {
  const at = (await worktrees(run, repo)).find((w) => w.branch === branch && !w.gone);
  if (!at) return {};
  if (under(at.path, own)) return { path: at.path };
  if (real(at.path) === real(repo)) return { taken: `the main checkout ${repo} stands on ${branch}` };
  if (busy(at.path)) return { taken: `somebody works in ${at.path}` };
  return (await git(run, at.path, 'status', '--porcelain')) ? { taken: `${at.path} holds work that is not committed` } : { path: at.path };
}

function dependsOn(path: string, command: string): string {
  const h = createHash('sha256').update(command);
  const add = (rel: string): void => {
    const p = join(path, rel);
    if (!existsSync(p)) return;
    if (statSync(p).isDirectory()) for (const n of readdirSync(p).sort()) add(join(rel, n));
    else h.update(`\0${rel}\0`).update(readFileSync(p));
  };
  DEPENDS_ON.forEach(add);
  return h.digest('hex');
}

async function place(run: Run, o: TreeOrder): Promise<void> {
  const all = await worktrees(run, o.repo);
  const known = async (ref: string): Promise<boolean> => (await run('git', ['-C', o.repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).exit === 0;
  // git keeps the entry of a folder that was deleted by hand and refuses its path and branch
  for (const w of all) if (w.gone && (w.path === o.path || (w.branch === o.branch && under(w.path, o.own)))) await run('git', ['-C', o.repo, 'worktree', 'remove', w.path]);
  const there = all.some((w) => !w.gone && real(w.path) === real(o.path));
  if (!there && existsSync(o.path) && readdirSync(o.path).length) throw new Error(`${o.path} exists and is no worktree of the repository`);
  mkdirSync(dirname(o.path), { recursive: true });
  if (o.merge) {
    if (there) return;
    if (!(await known(o.merge)) && !o.local) await git(run, o.repo, 'fetch', '--quiet', 'origin', o.base);
    return void (await git(run, o.repo, 'worktree', 'add', '--detach', o.path, o.merge));
  }
  const branch = o.branch as string;
  const theirs = `refs/remotes/origin/${branch}`;
  // new work stands on what the remote has now, and a branch may have moved there since
  if (!o.local) {
    await git(run, o.repo, 'fetch', '--quiet', 'origin', o.base);
    await run('git', ['-C', o.repo, 'fetch', '--quiet', 'origin', `+refs/heads/${branch}:${theirs}`]);
  }
  const remote = !o.local && (await known(theirs));
  if (!there) {
    const from = remote ? theirs : o.local ? o.base : `origin/${o.base}`;
    const add = (await known(`refs/heads/${branch}`)) ? [o.path, branch] : ['--no-track', '-b', branch, o.path, from];
    await git(run, o.repo, 'worktree', 'add', ...add);
  }
  // refused by git when the two went apart or files are changed: the worker sees that himself
  if (remote) await run('git', ['-C', o.path, 'merge', '--quiet', '--ff-only', theirs]);
}

export async function makeTree(run: Run, o: TreeOrder): Promise<Record<string, unknown>> {
  await place(run, o);
  const { prepared, not_ready } = await makeReady(run, o);
  if (not_ready) return { path: o.path, prepared, not_ready };
  const no_browser = o.browser ? await browserProblem(run, o.path, o.env) : '';
  // the commit a verifier was put on: its verdict is taken only from there
  const head = o.merge ? await git(run, o.path, 'rev-parse', 'HEAD') : undefined;
  return { path: o.path, prepared, no_browser, ...(head ? { head } : {}) };
}

/**
 * After a Tiller that ended before it saw how the making went: what is on the disk says it. `there`: runs on the machine
 * of the tree, when that is another one.
 */
export async function treeSeen(run: Run, o: TreeOrder & { machine?: string }, there?: Run): Promise<Observed> {
  if (!o.path) return { is: 'not_done' };
  const made: Observed = { is: 'done', result: { path: o.path } };
  if (o.machine) {
    const exit = there ? (await there('test', ['-e', o.path])).exit : undefined;
    if (exit === 1) return { is: 'not_done' };
    // nothing over there says whether the preparing came to its end
    return exit === 0 && !o.prepare ? made : { is: 'unknown', why: `${o.machine} does not say how far ${o.path} was made` };
  }
  if (!existsSync(o.path)) return { is: 'not_done' };
  const dir = await git(run, o.path, 'rev-parse', '--absolute-git-dir');
  const stamp = join(dir, 'tiller-prepared');
  const ready = !o.prepare || (existsSync(stamp) && readFileSync(stamp, 'utf8') === dependsOn(o.path, o.prepare));
  return ready ? made : { is: 'failed', error: `${o.path} is there, but Tiller ended before its preparing did` };
}

/** A command that fails is told as `not_ready`, not thrown: no agent began, so it is no failed try of the card. */
async function makeReady(run: Run, o: TreeOrder): Promise<{ prepared: boolean; not_ready?: string }> {
  if (!o.prepare) return { prepared: false };
  const stamp = join(await git(run, o.path, 'rev-parse', '--absolute-git-dir'), 'tiller-prepared');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === dependsOn(o.path, o.prepare)) return { prepared: false };
  const r = await run('bash', ['-c', o.prepare], { cwd: o.path, env: o.env, limit_ms: PREPARE_MS });
  writeFileSync(o.log, r.out + r.err, { mode: 0o600 });
  if (r.exit !== 0) return { prepared: false, not_ready: `\`${o.prepare.slice(0, 80)}\` ended with ${r.exit}: ${(r.err || r.out).trim().slice(-300)}` };
  writeFileSync(stamp, dependsOn(o.path, o.prepare));
  return { prepared: true };
}

/**
 * The copy one review reads: a commit of a pull request, without a branch. Fetched by its branch: a pull request from a
 * fork is not there, so nothing of a stranger is ever run here.
 */
export async function reviewTree(run: Run, o: { repo: string; path: string; base: string; branch: string; head: string }): Promise<void> {
  await git(run, o.repo, 'fetch', '--quiet', 'origin', o.base, `refs/heads/${o.branch}`);
  // a restart can leave the copy of the run before: git then refuses every later try
  await dropReviewTree(run, o);
  await git(run, o.repo, 'worktree', 'add', '--detach', o.path, o.head);
}

/** By force: what a review left in its copy is worth nothing. */
export async function dropReviewTree(run: Run, o: { repo: string; path: string }): Promise<void> {
  if (existsSync(o.path)) await git(run, o.repo, 'worktree', 'remove', '--force', o.path);
}

/** Never by force: git keeps a tree that is not clean, and the cleaning looks at it later. */
export async function removeTree(run: Run, o: { repo: string; path: string }): Promise<Record<string, unknown>> {
  if (existsSync(o.path)) await git(run, o.repo, 'worktree', 'remove', o.path);
  return {};
}
