// The finished branches of a repository without a remote that Tiller can land itself (jobs/land.ts), and how often it has
// tried. What it does not land stands in the coordinator's inbox (front/rows.ts).
import type { Log } from '../contract/ports.ts';

/** So many landings of one commit; then the coordinator looks. */
export const LAND_TRIES = 3;
export type ToLand = { ref: string; repo: string; branch: string; head: string; card: string; tries: number; /** Effects are off: it was only written down. */ withheld: boolean; last: { id: string; phase: string; at: string } | undefined; output: string };

/** The id of an effect that lands this commit begins so. */
export const landId = (ref: string, head: string): string => `branch.land:${ref}:${head}:`;

/** What the command said the last time it ran on this commit. */
export function landOutput(log: Log, ref: string, head: string): string {
  const start = landId(ref, head);
  return String(log.one(`SELECT coalesce(data ->> '$.result.output', data ->> '$.result.error') AS o FROM event WHERE kind = 'effect' AND substr(ref, 1, ?) = ? AND data ->> 'phase' IN ('done', 'failed') ORDER BY pos DESC LIMIT 1`, start.length, start)?.o ?? '');
}

/**
 * Open pull requests of cards that wait for their merge, whose last builder handed the branch over, with nobody at work on
 * any of their cards and nothing that holds one.
 */
export function toLand(log: Log): ToLand[] {
  const rows = log.all(`SELECT p.ref, p.repo, p.head, c.card, e.data ->> 'branch' AS branch FROM card_pull p JOIN event e ON e.pos = p.pos
    JOIN card c ON c.card = p.card AND c.state = 'to_merge' JOIN repo r ON r.repo = p.repo AND r.local = 1 AND r.land = 1
    WHERE p.state = 'open' AND p.held = '[]'
      AND (SELECT l.how FROM lease l JOIN event g ON g.pos = l.pos WHERE l.card = p.card AND l.role = 'build' AND g.data ->> 'branch' = e.data ->> 'branch' ORDER BY l.pos DESC LIMIT 1) = 'handed_over'
      AND NOT EXISTS (SELECT 1 FROM json_each(p.cards) n JOIN card x ON x.card = n.value WHERE x.state <> 'to_merge'
        OR EXISTS (SELECT 1 FROM lease l WHERE l.card = x.card AND l.end_pos IS NULL)
        OR EXISTS (SELECT 1 FROM label h WHERE h.card = x.card AND h.label IN ('on_hold', 'asked_you', 'answered', 'not_before', 'waits_for_person', 'after')))
    ORDER BY p.pos`);
  return rows.map((r) => {
    const [ref, head] = [String(r.ref), String(r.head)];
    const start = landId(ref, head);
    const tried = log.all(`SELECT ref, at, data ->> 'phase' AS phase, max(pos) AS pos FROM event WHERE kind = 'effect' AND substr(ref, 1, ?) = ? GROUP BY ref ORDER BY pos`, start.length, start);
    const last = tried.at(-1);
    return {
      ref, head, repo: String(r.repo), branch: String(r.branch), card: String(r.card),
      tries: tried.filter((t) => t.phase === 'done' || t.phase === 'failed').length, withheld: tried.some((t) => t.phase === 'withheld'),
      last: last && { id: String(last.ref), phase: String(last.phase), at: String(last.at) }, output: landOutput(log, ref, head),
    };
  });
}
