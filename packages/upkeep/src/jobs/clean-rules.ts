// What may be cleaned away and what may not. Each rule gets what was read and answers go or stay, with the reason. What is
// not known keeps the thing, and nothing outside the folders of the settings is ever named.

export type Known = boolean | 'unknown';
/** `backup`: its commits are in no base, so a ref keeps them before it goes. */
export type Verdict = { go: boolean; why: string; backup?: true };
export type TempName = { name: string; only?: string[] | undefined };
export const LIMITS = { temp_min_age_min: 60, worktree_grace_min: 30, worktree_abandoned_days: 14, scratch_idle_days: 7, deps_idle_min: 10 };
export type Limits = typeof LIMITS;

const stay = (why: string): Verdict => ({ go: false, why });
const MIN = 60_000;

/** The parts of a clean absolute path; undefined for any other. */
export function segments(path: string): string[] | undefined {
  if (!path.startsWith('/')) return undefined;
  const parts = path.replace(/\/$/, '').split('/').slice(1);
  return parts.some((p) => ['', '.', '..'].includes(p)) ? undefined : parts;
}
/** `path` lies in `root`, or is it. The root of the file system is never a root. */
export function under(path: string, root: string): boolean {
  const [p, r] = [segments(path), segments(root)];
  return !!p && !!r && r.length > 0 && r.every((s, i) => s === p[i]);
}
/** `path` stands exactly so many levels below one of the roots. */
const below = (path: string, roots: string[], levels: number): boolean => roots.some((r) => under(path, r) && segments(path)?.length === (segments(r)?.length ?? 0) + levels);
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

// ---- temp folders ----

const SHAPE = /^([A-Za-z0-9._-]{2,})(\?{6,}|\*)$/;
const OWN: TempName = { name: 'tiller-*' };

/** Why a name cannot be used: a wide one (`t*`, `tmp*`) would reach what others made. */
export function nameProblem(n: TempName): string | undefined {
  const [, head = '', tail] = SHAPE.exec(n.name) ?? [];
  if (!tail) return 'a name is a literal start followed by six or more ? or one *';
  if (tail === '*' && !(head.length >= 6 && head.endsWith('-'))) return 'a name with * needs a start of six characters that ends in -';
  return !/[-.]$/.test(head) && !n.only ? 'a name without a separator needs `only`' : undefined;
}
/** The rule a name falls under. The random part holds a capital or a digit, so `route-review`, named by a person, never matches. */
export function ruleOf(name: string, more: TempName[]): TempName | undefined {
  return [OWN, ...more].find((r) => {
    const [, head = '', tail = ''] = SHAPE.exec(r.name) ?? [];
    if (!tail || nameProblem(r) || !name.startsWith(head)) return false;
    const rest = name.slice(head.length);
    return tail === '*' ? /^[A-Za-z0-9._-]+$/.test(rest) : rest.length === tail.length && /^[A-Za-z0-9_]+$/.test(rest) && (!!r.only || /[A-Z0-9]/.test(rest));
  });
}

/** `touched`: the last change of the folder or of what lies in it. `held`: a process works in it or has a file of it open. */
type Folder = { path: string; dir: boolean; own: boolean; touched: number; held: Known };
export type TempFolder = Folder & { /** The process its name tells of still runs. */ alive: boolean; children: string[] | 'unknown' };

export function tempVerdict(e: TempFolder, o: { roots: string[]; names: TempName[]; now: number; limits: Limits }): Verdict {
  if (!below(e.path, o.roots, 1)) return stay('outside the folders of the settings');
  const rule = ruleOf(nameOf(e.path), o.names);
  if (!rule) return stay('not a name of ours');
  if (/-shots$/.test(e.path)) return stay('screenshots are kept');
  if (!e.dir) return stay('a link or a file');
  if (!e.own) return stay('another user owns it');
  if (o.now - e.touched < o.limits.temp_min_age_min * MIN) return stay('too young');
  if (e.alive) return stay('its run is still alive');
  if (e.held !== false) return stay('held open, or not known');
  if (rule.only && (e.children === 'unknown' || !e.children.every((k) => rule.only?.includes(k)))) return stay('holds something our tools do not make');
  return { go: true, why: `older than ${o.limits.temp_min_age_min} min, nobody has it open` };
}

const SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isSession = (path: string, root: string): boolean => SESSION.test(nameOf(path)) && below(path, [root], 2);
export type SessionFolder = Folder & { runs: Known; /** A git checkout lies in it. */ repo: Known };
export function sessionVerdict(e: SessionFolder, o: { root: string; now: number; limits: Limits }): Verdict {
  if (!isSession(e.path, o.root)) return stay('not a session folder');
  if (!e.dir) return stay('a link or a file');
  if (!e.own) return stay('another user owns it');
  if (e.runs !== false) return stay('its session runs, or that is not known');
  if (o.now - e.touched < o.limits.scratch_idle_days * 1440 * MIN) return stay('too young');
  if (e.held !== false) return stay('held open, or not known');
  if (e.repo !== false) return stay('a git checkout lies in it');
  return { go: true, why: `its session ended, untouched for ${o.limits.scratch_idle_days} days` };
}

// ---- worktrees and branches ----

/** `contained`: the base holds the whole change, as after a squash merge. */
export type Done = { pr: 'open' | 'merged' | 'closed' | 'none' | 'unknown'; merged: Known; contained: Known; idle_min: number | 'unknown'; /** Every card it belongs to was dropped. */ dropped?: boolean };

/** Work that is not merged is finished only when somebody gave it up and it has rested: age alone never is. */
function doneVerdict(w: Done, l: Limits): Verdict {
  if (w.pr === 'open') return stay('its pull request is open');
  if (w.pr === 'unknown') return stay('pull requests are not known');
  const why = w.pr === 'merged' ? 'its pull request is merged' : w.merged === true ? 'merged' : w.contained === true ? 'the base holds all of it' : undefined;
  if (!why) {
    if (w.merged === 'unknown' || w.contained === 'unknown') return stay('not known whether it is merged');
    const rested = w.idle_min !== 'unknown' && w.idle_min >= l.worktree_abandoned_days * 1440;
    const given_up = w.dropped ? 'card dropped' : w.pr === 'closed' ? 'pull request closed' : undefined;
    if (given_up) return rested ? { go: true, why: `unmerged commits, ${given_up}`, backup: true } : stay(`unmerged commits, ${given_up}`);
    return stay(rested ? 'unmerged commits, abandoned' : 'unmerged commits');
  }
  if (w.idle_min === 'unknown' || w.idle_min < l.worktree_grace_min) return stay('touched lately');
  return { go: true, why };
}

export type Tree = { path: string; main: boolean; locked: boolean; /** An open lease names it or its branch. */ leased: boolean; held: Known; /** Nothing changed and nothing new in it. Read last: it is the costly one. */ clean: Known; done: Done };
export function treeVerdict(t: Tree, roots: string[], l: Limits): Verdict {
  if (t.main) return stay('the main checkout');
  if (!roots.some((r) => under(t.path, r) && !under(r, t.path))) return stay('outside the folders of the settings');
  if (t.leased) return stay('somebody has it');
  if (t.locked) return stay('locked');
  if (t.held !== false) return stay('a process is in it, or not known');
  const d = doneVerdict(t.done, l);
  return d.go && t.clean !== true ? stay('files that are not committed, or not known') : d;
}

/**
 * What a preparing put into a worktree of Tiller, and the next preparing puts there again. It goes long before the tree
 * does: a few trees of open pull requests fill a disk.
 */
export function depsVerdict(t: Tree, own: string[], l: Limits): Verdict {
  if (t.main || !own.some((r) => under(t.path, r) && !under(r, t.path))) return stay('outside the folders of Tiller');
  if (t.leased) return stay('somebody has it');
  if (t.locked) return stay('locked');
  if (t.held !== false) return stay('a process is in it, or not known');
  if (t.done.idle_min === 'unknown' || t.done.idle_min < l.deps_idle_min) return stay('touched lately');
  return { go: true, why: `nobody worked in it for ${l.deps_idle_min} min` };
}

export type Branch = { name: string; kept: boolean; out: boolean; leased: boolean; done: Done };
/** Only the local one. The remote is never touched. */
export function branchVerdict(b: Branch, l: Limits): Verdict {
  if (b.kept) return stay('a name that is kept');
  if (b.out) return stay('checked out');
  if (b.leased) return stay('somebody has it');
  return doneVerdict(b.done, l);
}

/** `37.2GB`, `512MB`, `0B` as docker writes them, in GB. */
export function sizeGb(text: string): number | undefined {
  const [, n, unit] = /^\s*([\d.]+)\s*([kKMGT]?)i?B\s*$/.exec(text) ?? [];
  return n === undefined ? undefined : Math.round(Number(n) * { '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[(unit ?? '').toUpperCase() as 'K'] / 1e8) / 10;
}

/** Reasons nobody has to look at: not ours, or in use. */
export const PLAIN = new Set(['the main checkout', 'outside the folders of the settings', 'a name that is kept', 'checked out', 'not a name of ours', 'too young', 'screenshots are kept', 'somebody has it']);
