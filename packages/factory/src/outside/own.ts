// Whose commits a branch holds. A branch built on top of another holds that one's commits too, and they say nothing about its
// own card: a commit counts for the card its message names, else for the branch that had it first.
import { cardsIn } from '../contract/names.ts';
import { git } from './read.ts';

type Commit = { sha: string; at: number; names: string[] };
const all = (): boolean => true;
/** `REQ-1: text` and `text (REQ-1) (#12)` name the card a commit is for. One spoken of in the sentence is not named. */
export const namedIn = (subject: string): string[] => {
  const m = /^([^:]{1,60}):|\(([^()]*)\)(?: \(#\d+\))?$/.exec(subject);
  return m && !/[a-z]{2}/.test(m[1] ?? m[2] ?? '') ? cardsIn(m[1] ?? m[2] ?? '', all) : [];
};
const share = (a: string[], b: string[]): boolean => a.some((x) => b.includes(x));

/** When a branch was made here; undefined for one that is only on the server. */
async function born(path: string, branch: string): Promise<number | undefined> {
  const text = await git(path, 'reflog', 'show', '--format=%gd', '--date=unix', `refs/heads/${branch}`).catch(() => '');
  return Number(/@\{(\d+)\}\s*$/.exec(text)?.[1]) || undefined;
}

/**
 * Of `heads` (branch -> its commits here and on the server), the branches with commits of their own that no merge holds, and
 * when the newest of those was made. `merged` says which commits a squash took in.
 */
export async function ownWork(path: string, base: string, heads: ReadonlyMap<string, string[]>, merged: (commits: string[]) => Promise<ReadonlySet<string>> = async () => new Set()): Promise<Map<string, string>> {
  const list = await Promise.all([...heads].map(async ([branch, tips]) => {
    const text = await git(path, 'log', '--no-merges', '--format=%H%x09%ct%x09%s', ...tips, `^${base}`);
    const commits = text.split('\n').filter(Boolean).map((l): Commit => {
      const [sha, at, ...subject] = l.split('\t') as [string, string, ...string[]];
      return { sha, at: Number(at), names: namedIn(subject.join('\t')) };
    });
    return { branch, cards: cardsIn(branch, all), born: await born(path, branch), commits };
  }));
  const gone = await merged([...new Set(list.flatMap((b) => b.commits.map((c) => c.sha)))]);
  const open = list.map((b) => {
    const commits = b.commits.filter((c) => !gone.has(c.sha));
    return { ...b, commits, has: new Set(commits.map((c) => c.sha)) };
  });
  type Branch = (typeof open)[number];
  const first = (a: Branch, b: Branch): boolean => (a.born && b.born ? a.born < b.born : a.has.size < b.has.size && [...a.has].every((c) => b.has.has(c)));
  const counts = (b: Branch, c: Commit): boolean => {
    if (share(c.names, b.cards)) return true;
    const others = open.filter((o) => o !== b && o.has.has(c.sha) && !share(o.cards, b.cards));
    return !others.some((o) => share(c.names, o.cards) || first(o, b));
  };
  return new Map(open.flatMap((b) => {
    const at = Math.max(0, ...b.commits.filter((c) => counts(b, c)).map((c) => c.at));
    return at ? [[b.branch, new Date(at * 1000).toISOString()] as const] : [];
  }));
}
