// Where an agent works: the repository of its card, the branch it goes on with, and the folder.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { branchOf, LEFT_FILE } from '../contract/names.ts';
import type { Log, RepoSettings, Settings } from '../contract/ports.ts';
import type { Run } from '../effects/run.ts';
import type { Refusal } from '../state/decide.ts';
import { standing } from '../effects/tree.ts';
import type { Role } from './claude.ts';
import { freeGb } from './limits.ts';

export type Place = { repo: RepoSettings; path: string; branch?: string; merges: string[]; merge?: string; env?: string };
/** Why a card did not start: a short code for the page, and what to do about it. */
export type { Refusal };
type Deps = { home: string; log: Log; settings: Settings; run: Run };

/** The site a card is checked on: the test site, a hotfix production itself; undefined: the merge is enough. */
export function siteOf(log: Log, card: string, repo: RepoSettings): string | undefined {
  if (repo.production && log.one('SELECT 1 AS yes FROM merged WHERE card = ? AND repo = ? AND hot', card, repo.id)) return repo.production;
  const none = log.one(`SELECT 1 AS yes FROM field WHERE card = ? AND name = 'deploy' AND value = 'none'`, card);
  return none ? undefined : (repo.test_site ?? undefined);
}

export function repoOf(d: { log: Log; settings: Settings }, card: string): RepoSettings | undefined {
  return listed(d.settings, d.log.one(`SELECT value FROM field WHERE card = ? AND name = 'repo'`, card)?.value);
}

/** `repoOf` for many cards: all are read at once, so it holds only until the next event. */
export function reposOf(d: { log: Log; settings: Settings }): (card: string) => RepoSettings | undefined {
  const names = d.log.derived('repo fields', ['field'], () => new Map(d.log.all(`SELECT card, value FROM field WHERE name = 'repo'`).map((r) => [String(r.card), r.value])));
  return (card) => listed(d.settings, names.get(card));
}

function listed(settings: Settings, name: unknown): RepoSettings | undefined {
  return name ? settings.repos.find((r) => r.id === name || r.aliases.includes(String(name))) : settings.repos[0];
}

/** Folders for worktrees: the fast disk when it is there and has room, then the factory's own. */
export function folders(d: Deps): { make: string; all: string[] } {
  const own = join(d.home, 'worktrees');
  const fast = d.settings.work.worktrees_dir;
  if (typeof fast !== 'string' || !fast) return { make: own, all: [own] };
  // never made here: a folder that is missing means that its disk is not mounted
  return { make: freeGb(fast) >= Number(d.settings.work.worktrees_min_free_gb ?? 5) ? fast : own, all: [fast, own] };
}

export async function placeOf(d: Deps, card: string, role: Role, n: number): Promise<Place | Refusal> {
  const { log, settings } = d;
  const { make, all } = folders(d);
  const mine = repoOf(d, card) as RepoSettings;
  if (role === 'verify') {
    const merged = log.all('SELECT repo, merge_sha FROM merged WHERE card = ? ORDER BY at', card);
    const at = merged.filter((m) => m.repo === mine.id).at(-1) ?? merged.at(-1);
    // a card without code has no merge: what is checked is what the base holds now
    const repo = at ? settings.repos.find((r) => r.id === at.repo) : mine;
    if (!repo) return { code: 'no_merge', step: `the merge of ${card} is in no repository that settings.json lists` };
    const env = at && siteOf(log, card, repo);
    return { repo, path: join(make, '.verify', `${card.toLowerCase()}-${n}`), merges: merged.map((m) => String(m.merge_sha)), merge: at ? String(at.merge_sha) : repo.local ? repo.base : `origin/${repo.base}`, ...(env ? { env } : {}) };
  }
  // the branch of the open pull request, else the one an earlier run left; a branch that was merged or closed is done with.
  // Else the newest that holds commits of the card in no merge, whoever made them: a run of the old Tiller, a person, or one that was
  // cancelled. Commits after a merge of the same branch count; those of a closed pull request, or taken from the card, do not.
  const open = log.one(`SELECT e.data ->> 'branch' AS branch FROM card_pull p JOIN event e ON e.pos = p.pos WHERE p.card = ? AND p.repo = ? AND p.state IN ('open', 'draft') ORDER BY p.pos DESC`, card, mine.id);
  const last = log.one(
    `SELECT e.data ->> 'branch' AS branch FROM lease l JOIN event e ON e.pos = l.pos WHERE l.card = ?1 AND l.role = 'build' AND e.data ->> 'unit' IS NOT NULL AND e.data ->> 'repo' = ?2
     AND NOT EXISTS (SELECT 1 FROM card_pull p JOIN event x ON x.pos = p.pos WHERE p.card = ?1 AND p.state IN ('merged', 'closed') AND x.data ->> 'branch' = e.data ->> 'branch') ORDER BY l.pos DESC`, card, mine.id);
  const left = log.one(
    `SELECT substr(u.ref, length(?2) + 2) AS branch FROM unmerged u JOIN event e ON e.pos = u.pos WHERE u.card = ?1 AND u.ref LIKE ?2 || ':%'
     AND NOT EXISTS (SELECT 1 FROM link l WHERE l.card = ?1 AND l.ref = u.ref AND l."on" = 0)
     AND NOT EXISTS (SELECT 1 FROM pull p JOIN event x ON x.pos = p.pos WHERE p.repo = ?2 AND p.state = 'closed' AND x.data ->> 'branch' = substr(u.ref, length(?2) + 2) AND p.head = e.data ->> 'head') ORDER BY u.pos DESC`, card, mine.id);
  const branch = String(open?.branch ?? last?.branch ?? left?.branch ?? branchOf(card, n));
  const s = await standing(d.run, mine.path, branch, all);
  if (s.taken) return { code: 'branch_taken', step: s.taken };
  return { repo: mine, branch, path: s.path ?? join(make, branch.replaceAll('/', '-')), merges: [] };
}

/** The test site in the brief: a verifier may not ask it which build it runs. */
export function siteOfBrief(d: Deps, env: string | undefined): { env?: string; site?: string; build?: string } {
  if (!env) return {};
  const url = (d.settings.outside.probes as { env: string; url: string }[] | undefined)?.find((p) => p.env === env)?.url;
  const build = d.log.latest('build', { ref: env })?.data.sha;
  return { env, ...(url ? { site: new URL(url).origin } : {}), ...(build ? { build } : {}) };
}

/** Pictures, logs and notes of the card's earlier runs, the newest first. A session may read them and not list a folder. */
export function leftBy(d: Deps, card: string): string[] {
  const attempts = d.log.all('SELECT attempt FROM lease WHERE card = ? ORDER BY pos DESC', card).map((l) => String(l.attempt));
  return attempts.flatMap((a) => [join(d.home, 'evidence', a), join(d.home, 'attempts', a, 'tmp')]).filter((f) => existsSync(f))
    .flatMap((dir) => readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && LEFT_FILE.test(f.name)).map((f) => join(dir, f.name))).slice(0, 40);
}

/**
 * The variables of Tiller's own environment that an agent gets as well: `work.pass_env` lists their names, and nothing else is
 * passed on. The values go into the environment file of the attempt only.
 */
export function passed(settings: Settings): { env: Record<string, string>; missing: string[] } | string {
  const names = settings.work.pass_env ?? [];
  // what is wrong is not repeated: somebody may have put a value there
  if (!Array.isArray(names) || !names.every((n): n is string => /^[A-Za-z_]\w*$/.test(String(n)))) return 'work.pass_env in settings.json must be a list of variable names';
  return { env: Object.fromEntries(names.flatMap((n) => (process.env[n] ? [[n, process.env[n]]] : []))), missing: names.filter((n) => !process.env[n]) };
}
