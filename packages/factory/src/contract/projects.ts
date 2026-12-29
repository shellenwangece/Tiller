// A project is a set of repositories under a name of its own. The factory stays one: one log, one row of card numbers, one set
// of benches, quotas, cleaning and coordinator. Which project a card is in is read off the card each time and stored nowhere,
// so taking a project out of the settings puts everything back. `settings.name` is the factory's name as people see it, and the
// name of the project that has every card no other one names.
import type { Log, RepoSettings, Settings } from './ports.ts';

/** The views of the stream that differ by project (`flow@Tiller`); everything else is of the whole factory. */
export const SCOPED_VIEWS = ['meta', 'flow', 'decisions', 'cockpit', 'ro', 'sessions', 'agents', 'patterns', 'health', 'services', 'machines', 'gateway', 'rulings', 'check'];

export const shownName = (s: { factory: string; name?: unknown }): string => (typeof s.name === 'string' && s.name.trim() ? s.name.trim() : s.factory);

export type Project = { name: string; repos: string[] };
/** The projects beside the first one. */
export const extraProjects = (s: Settings): Project[] =>
  (Array.isArray(s.projects) ? s.projects : []).filter((p) => typeof p?.name === 'string' && p.name !== '' && p.name !== shownName(s) && Array.isArray(p.repos));
/** All of them, the first one first; empty while the factory has only itself. */
export const projectNames = (s: Settings): string[] => (extraProjects(s).length ? [shownName(s), ...extraProjects(s).map((p) => p.name)] : []);

type RepoWords = { id: string; aliases?: string[] };
/** Why these projects may not be saved: two of them name one repository, by whatever word. The cards of one would move to the other. */
export function sharedRepo(projects: unknown, repos: RepoWords[]): string | undefined {
  const taken = new Map<string, string>();
  for (const p of Array.isArray(projects) ? (projects as Partial<Project>[]) : []) {
    if (typeof p?.name !== 'string' || !Array.isArray(p.repos)) continue;
    for (const word of p.repos) {
      const id = repos.find((r) => r.id === word || r.aliases?.includes(word))?.id ?? word;
      const other = taken.get(id);
      if (other !== undefined && other !== p.name) return `the repository ${word} is in ${other} and in ${p.name}: a repository has one project`;
      taken.set(id, p.name);
    }
  }
  return undefined;
}

/**
 * What belongs to a project beside its cards, read off its repositories. What has no repository at all (sites, monitors,
 * service balances, the coordinator) is of the first project.
 */
export type Membership = {
  first: boolean;
  repos: RepoSettings[];
  /** A repository by its id or an alias; a word that names none is of the first project. */
  has(word: string): boolean;
  /** Has one on GitHub. */
  github: boolean;
  test_site: boolean;
  production: boolean;
};
export function memberOf(s: Settings, project: string): Membership {
  const of = new Map<string, string>();
  for (const p of extraProjects(s)) {
    for (const word of p.repos) {
      const repo = s.repos.find((r) => r.id === word || r.aliases.includes(word));
      for (const w of repo ? [repo.id, ...repo.aliases] : [word]) of.set(w, p.name);
    }
  }
  const has = (word: string): boolean => (of.get(word) ?? shownName(s)) === project;
  const repos = s.repos.filter((r) => has(r.id));
  return { first: project === shownName(s), repos, has, github: repos.some((r) => !r.local), test_site: repos.some((r) => !!r.test_site), production: repos.some((r) => !!r.production) };
}

/** The project of a card:by the repository it names, else by that of its pull requests, else the first. */
export function projectFinder(log: Log, s: Settings): (card: string) => string {
  const others = extraProjects(s).map((p) => ({ name: p.name, has: memberOf(s, p.name).has }));
  const named = log.derived('repo of cards', ['field'], () => new Map(log.all(`SELECT card, value FROM field WHERE name = 'repo' AND value IS NOT NULL AND value <> ''`).map((r) => [String(r.card), String(r.value)])));
  const pulled = log.derived('repo of pulls', ['pull', 'link', 'review'], () => new Map(log.all('SELECT card, repo FROM card_pull ORDER BY at').map((r) => [String(r.card), String(r.repo)])));
  const first = shownName(s);
  return (card) => {
    const repo = named.get(card) ?? pulled.get(card);
    return (repo === undefined ? undefined : others.find((p) => p.has(repo))?.name) ?? first;
  };
}
