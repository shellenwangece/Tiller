// Two times when what speaks for an alert about the work is not yet to be believed: somebody has just dealt with its card, or
// Tiller has just begun anew and judges from what it read before. It only keeps an alert from being lit: a lit one stays.
import type { Evidence, Log } from '../contract/ports.ts';

/** As long as the coordinator has for an alert: what was done in this time has not shown its effect yet. */
const DEALT_MS = 30 * 60_000;
/** A source that does not answer after a start holds the alerts back no longer than this. */
const READ_MS = 10 * 60_000;
const ago = (now: string, by: number): string => new Date(Date.parse(now) - by).toISOString();

/** Whether the sources of the cards, branches and pull requests have not all answered since the last start. */
function reading(log: Log, now: string): boolean {
  const start = String(log.one(`SELECT max(at) AS at FROM event WHERE kind = 'self' AND ref = 'start'`)?.at ?? '');
  if (start <= ago(now, READ_MS)) return false;
  return !!log.one(`SELECT 1 AS x FROM seen WHERE (ref LIKE 'github:%' OR ref LIKE 'runs:%' OR ref LIKE 'branches:%' OR ref LIKE 'local:%') AND coalesce(answered_at, '') < ?`, start);
}

/**
 * Whether the coordinator or the person has just done something about the card. A delay, a hold or a note is not that: it
 * changes nothing (coordinator.ts). Nor is what was done before the trouble began, like the writing of the card itself.
 */
const dealtWith = (log: Log, card: string, since: string, now: string): boolean => !!log.one(`SELECT 1 AS x FROM event WHERE card = ?1 AND at > ?2 AND at >= ?3 AND data ->> 'by' IN ('coordinator', 'person')
  AND (kind IN ('sent_back', 'wait_end', 'told', 'answer') OR (kind = 'field' AND ref <> 'hold') OR (kind = 'message' AND data ->> 'kind' IN ('reply', 'done')))`, card, ago(now, DEALT_MS), since);

export function notYet(code: string, e: Evidence, log: Log, now: string): boolean {
  if (code !== 'card-stuck' && code !== 'line-stuck') return false;
  if (reading(log, now)) return true;
  const ref = e.on.slice(e.on.indexOf(':') + 1);
  const cards = e.on.startsWith('item:') ? [ref]
    : e.on.startsWith('branch:') ? e.facts.slice(0, 1)
    : e.on.startsWith('pr:') ? log.all('SELECT card FROM now_pull WHERE ref = ?', ref).map((r) => String(r.card))
    : [];
  return cards.some((c) => dealtWith(log, c, e.since, now));
}
