// Did a worker hand its card over? Read from its branch and from the source of its pull request, never from what it says.
import type { Clock, Log, Outside, Row, Settings } from '../contract/ports.ts';
import { git, type Run } from '../effects/run.ts';
import type { UnitEnd } from '../effects/units.ts';
import type { Lease } from './attempts.ts';

/** When the source of a pull request does not answer for this long after the end, the log decides. */
const ASK_FOR_MS = 10 * 60_000;
export const ASK_MS = 30_000;
type HandDeps = { log: Log; run: Run; outside: Outside; settings: Settings; clock: Clock };

/** True, or why it is no hand-over. A pull request is asked for at its source; until that answers nothing is concluded. */
export async function handedOver(d: HandDeps, l: Lease, end: UnitEnd, ended: number): Promise<true | string> {
  const { log, run } = d;
  if (l.role === 'verify') return log.one(`SELECT 1 AS yes FROM event WHERE kind = 'verdict' AND card = ? AND ref = ?`, l.card, l.attempt) ? true : 'no verdict';
  const repo = d.settings.repos.find((r) => r.id === l.repo);
  if (!repo) return 'its repository is not in settings.json any more';
  const base = repo.local ? repo.base : `origin/${repo.base}`;
  // only `outside` writes what stands on a branch, also in a repository without a remote; it may have read this one long ago
  const r = await d.outside.ask(`pull:${repo.id}:${l.branch}`, ASK_MS).catch(() => undefined);
  if (!(r?.ok && r.answered_at) && Date.parse(d.clock.now()) - ended < ASK_FOR_MS) return 'wait';
  const last = pullOf(log, l);
  // on a branch that was merged before this run began, that merge is not what it hands over
  const p = last?.state === 'merged' && String(last.merged_pos) < l.pos ? undefined : last;
  if (p?.state === 'merged') return true;
  const ahead = (await git(run, l.worktree, 'rev-list', '--count', `${base}..HEAD`)) !== '0';
  const isNew = p !== undefined && String(p.head_pos) > l.pos;
  if (repo.local) {
    if (!ahead || (!isNew && refused(log, l, p))) return 'no commit';
    if (end.how !== 'exited' || end.code !== '0') return 'it left commits and did not end well';
    // a draft here says only that the run before ended without a hand-over
    return (await git(run, l.worktree, 'status', '--porcelain', '--untracked-files=no')) ? 'it left changes that are not committed' : true;
  }
  if (p?.state === 'draft') return 'its pull request is a draft';
  if (p?.state === 'open') return isNew || !refused(log, l, p) ? true : p.head === (await git(run, l.worktree, 'rev-parse', 'HEAD')) ? 'no commit' : 'its commits are not pushed';
  return ahead ? 'no pull request' : 'no commit';
}

function pullOf(log: Log, l: Lease): Row | undefined {
  return log.one(`SELECT p.* FROM card_pull p JOIN event e ON e.pos = p.pos WHERE p.card = ? AND p.repo = ? AND e.data ->> 'branch' = ? ORDER BY p.pos DESC`, l.card, l.repo, l.branch);
}

/** What stands on the branch was refused already, by a check, a review, a conflict or the verdict that began this round. */
function refused(log: Log, l: Lease, p: Row | undefined): boolean {
  const start = String(log.one('SELECT start FROM card WHERE card = ?', l.card)?.start ?? '');
  return p !== undefined && (p.checks === 'red' || p.conflict === 1 || p.review_ok === 0 || String(p.head_pos) <= start);
}
