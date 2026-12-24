// What git on this machine knows: the branches and landings of a repository without a remote, and which merges a build holds.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventIn } from '../contract/events.ts';
import type { RepoSettings } from '../contract/ports.ts';
import { baseRuns } from '../jobs/landing.ts';
import { Refused } from './net.ts';
import { ownWork } from './own.ts';
import { git, run } from './read.ts';
import type { Job } from './reader.ts';

type Landing = { at: string; branch: string; tip: string; merged: string; verdict: 'landed' | 'green' | 'red' | 'conflict' | 'flake' | 'daily' };

/** The record `pnpm land` keeps in the common git folder. A line cut off half way is left out. */
async function landings(path: string): Promise<Landing[]> {
  const dir = (await git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim();
  const text = await readFile(join(dir, 'tiller-land', 'runs.jsonl'), 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return '';
    throw e;
  });
  return text.split('\n').flatMap((line) => {
    try {
      const r = JSON.parse(line) as Landing;
      return r.branch && /^[0-9a-f]{40}$/.test(r.tip) && Date.parse(r.at) ? [r] : [];
    } catch {
      return [];
    }
  });
}

const contents = new Map<string, boolean>();
/** Merging `head` would change nothing: the base has its content already, by whatever way. A conflict means that it has not. */
async function contentIn(path: string, base: string, head: string): Promise<boolean> {
  const [commit, tree] = (await git(path, 'rev-parse', `${base}^{commit}`, `${base}^{tree}`)).trim().split('\n') as [string, string];
  const key = `${commit} ${head}`;
  let same = contents.get(key);
  if (same === undefined) {
    const r = await run('git', ['merge-tree', '--write-tree', commit, head], { cwd: path });
    if (r.code !== 0 && r.code !== 1) throw new Refused('git merge-tree: no such commit');
    contents.set(key, (same = r.code === 0 && r.out.trim() === tree));
    if (contents.size > 2000) contents.delete(contents.keys().next().value as string);
  }
  return same;
}

/** Each branch that is ahead of the base as an open pull request, each landing as a merged one. */
export async function branches(repo: RepoSettings): Promise<EventIn[]> {
  const [refs, landed] = await Promise.all([git(repo.path, 'for-each-ref', `--format=%(refname:strip=2)%09%(objectname)%09%(ahead-behind:${repo.base})`, 'refs/heads'), landings(repo.path)]);
  const out: EventIn[] = [];
  const pull = (branch: string, head: string, more: object, at?: string): void =>
    void out.push({ kind: 'pull', ref: `${repo.id}:${branch}`, ...(at ? { at: new Date(at).toISOString() } : {}), data: { repo: repo.id, branch, head, base: repo.base, title: '', cards: [], state: 'open', ...more } });
  // only the newest landing of a branch: the log has the others from when they were new
  const last = new Map(landed.filter((l) => l.verdict === 'landed').map((l) => [l.branch, l]));
  for (const l of [...last.values()].slice(-100)) pull(l.branch, l.tip, { state: 'merged', merge: l.merged }, l.at);
  const verdict = new Map(landed.map((l) => [`${l.branch} ${l.tip}`, l.verdict]));
  const lines = refs.split('\n').filter(Boolean).map((l) => l.split('\t') as [string, string, string]).filter(([branch]) => branch !== repo.base);
  const waiting = new Map<string, string[]>();
  for (const [branch, head, ahead] of lines) if (Number(ahead.split(' ')[0]) > 0 && last.get(branch)?.tip !== head && !(await contentIn(repo.path, repo.base, head))) waiting.set(branch, [head]);
  const own = await ownWork(repo.path, repo.base, waiting);
  for (const [branch, head] of lines) {
    // `at` of commits that wait is when the newest was made
    const at = own.get(branch);
    out.push({ kind: 'branch', ref: `${repo.id}:${branch}`, ...(at ? { at } : {}), data: { repo: repo.id, head, unmerged: at !== undefined, cards: [] } });
    if (!at) continue;
    const v = verdict.get(`${branch} ${head}`);
    pull(branch, head, { checks: v === 'red' ? 'red' : v === 'green' ? 'green' : 'none', conflict: v === 'conflict' });
  }
  return out;
}

/** The branches of this checkout, with the worktrees of its workers: those with commits that `origin` does not have in its base. */
export type Heads = Map<string, { head: string; ahead: boolean }>;
export async function ownHeads(repo: RepoSettings): Promise<Heads> {
  const text = await git(repo.path, 'for-each-ref', `--format=%(refname:strip=2)%09%(objectname)%09%(ahead-behind:refs/remotes/origin/${repo.base})`, 'refs/heads');
  return new Map(text.split('\n').filter(Boolean).map((l) => {
    const [branch, head, ahead] = l.split('\t') as [string, string, string];
    return [branch, { head, ahead: !ahead.startsWith('0 ') }];
  }));
}
/** The branches on the server, asked in git's own way: that spends nothing of the API limit. */
export async function serverHeads(repo: RepoSettings): Promise<Map<string, string>> {
  const text = await git(repo.path, 'ls-remote', '--heads', 'origin');
  return new Map(text.split('\n').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 12), l.slice(0, l.indexOf('\t'))]));
}
/** Is the content of a head of `origin` or of this checkout in the base? What this checkout does not have is fetched once. */
export async function inOrigin(repo: RepoSettings, head: string): Promise<boolean> {
  const look = (): Promise<boolean> => contentIn(repo.path, `refs/remotes/origin/${repo.base}`, head);
  return look().catch(async () => {
    await git(repo.path, 'fetch', '--quiet', '--no-tags', 'origin');
    return look();
  });
}

/** Asks git which commits a build holds. A build this checkout does not have yet is fetched. */
export class Builds {
  private readonly lists = new Map<string, ReadonlySet<string>>();
  constructor(private readonly repos: RepoSettings[]) {}

  private async history(repo: RepoSettings, head: string): Promise<ReadonlySet<string>> {
    const key = `${repo.id} ${head}`;
    let list = this.lists.get(key);
    if (!list) {
      const read = async (): Promise<string> => git(repo.path, 'rev-list', head);
      const text = await read().catch(async () => {
        if (!repo.local) await git(repo.path, 'fetch', '--quiet', '--no-tags', 'origin');
        return read();
      });
      this.lists.set(key, (list = new Set(text.split('\n'))));
      if (this.lists.size > 12) this.lists.delete(this.lists.keys().next().value as string);
    }
    return list;
  }

  /** Of `merges`, those the build that runs in `env` holds. */
  async arrived(env: string, repoId: string, build: string, merges: string[]): Promise<EventIn[]> {
    const repo = this.repos.find((r) => r.id === repoId);
    if (!repo) throw new Refused(`no such repository: ${repoId}`);
    const held = await this.history(repo, build);
    return merges.filter((m) => held.has(m)).map((merge) => ({ kind: 'arrived', ref: env, src: `arrived:${env}:${merge}:${build}`, data: { repo: repoId, merge, build } }));
  }
}

export const localJobs = (repos: RepoSettings[]): Job[] => repos.filter((r) => r.local).map((r) => ({ source: `local:${r.id}`, every_ms: () => 30_000, read: async () => [...(await branches(r)), ...baseRuns(await landings(r.path), r)] }));
