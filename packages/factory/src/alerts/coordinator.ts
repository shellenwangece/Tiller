// Cards that wait for the coordinator, or stand in the `stuck` list (shown as 待协调), and since when. A note or a delay must not end such a wait, so what is true of a
// card now is not enough: its beginning and its end stand in the log, as readings.
import type { Log } from '../contract/ports.ts';
import { bucketsOf } from '../state/buckets.ts';
import type { Cards } from '../state/cards.ts';

const REF = 'waiting:';
/** What puts a card off without doing anything about it. */
const PUT_OFF = new Set(['not_before', 'on_hold', 'after', 'waits_for_person']);

export type Waiting = { card: string; state: string; since: string; why?: string };

export function coordinatorWaits(log: Log): Waiting[] {
  return log.all(`SELECT ref, data, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE ? || '%' GROUP BY ref`, REF).flatMap((r) => {
    const d = JSON.parse(String(r.data)) as { ok: boolean; value: { state: string; since: string; why?: string } };
    return d.ok ? [] : [{ card: String(r.ref).slice(REF.length), state: d.value.state, since: d.value.since, ...(d.value.why ? { why: d.value.why } : {}) }];
  });
}

/** Cards that an agent of the coordinator has now: sent to work, like a worker of Tiller. Their wait goes on, but nothing calls for them. */
export const agentHeld = (log: Log): Set<string> => new Set(log.all('SELECT card FROM card_agent').map((r) => String(r.card)));

/** When something last moved on the card. A wait begins there: the card can have been at its station for hours while it was worked on. */
export const movedAt = (log: Log, card: string, since: string): string => [since, String(log.one(`SELECT max(at) AS at FROM (
  SELECT max(at) AS at FROM event WHERE card = ?1 AND kind IN ('lease', 'lease_end')
  UNION ALL SELECT max(at) FROM now_pull WHERE card = ?1 AND state IN ('open', 'draft')
  UNION ALL SELECT max(substr(pos, 1, 24)) FROM now_unmerged WHERE card = ?1
  UNION ALL SELECT at FROM still_held WHERE card = ?1
  UNION ALL SELECT at FROM wait WHERE card = ?1 AND kind = 'wait' AND person = 'coordinator'
  UNION ALL SELECT max(a.at) FROM label s JOIN event a ON a.kind = 'answer' AND a.ref = s.about WHERE s.card = ?1 AND s.label = 'answered')`, card)?.at ?? '')].sort()[1] as string;

/**
 * Whether a delay was set on the card since its wait began, and nobody has cleared it. It counts also after it ran out, or after
 * Tiller ended it because what it named is there: nothing was done about the card by that.
 */
const delayed = (log: Log, card: string, since: string): boolean => !!log.one(`SELECT 1 AS yes FROM event d WHERE d.card = ?1 AND d.kind = 'wait' AND d.data ->> 'person' IS NULL AND d.at >= ?2
  AND NOT EXISTS (SELECT 1 FROM event e WHERE e.card = ?1 AND e.kind = 'wait_end' AND e.pos > d.pos AND e.data ->> 'by' <> 'tiller')`, card, since);

/**
 * Whether the card is held on the person's own word: a hold written after their latest answer on it. That is their choice to
 * let it lie (REQ-572), not the coordinator putting its own work off: nothing calls for the coordinator any more.
 */
export const parked = (log: Log, card: string): boolean => !!log.one(`SELECT 1 AS yes FROM (SELECT pos, data ->> 'value' AS value FROM event WHERE card = ?1 AND kind = 'field' AND ref = 'hold' ORDER BY pos DESC LIMIT 1) h
  WHERE coalesce(h.value, '') <> '' AND EXISTS (SELECT 1 FROM event a WHERE a.kind = 'answer' AND a.ref GLOB 'ask:' || ?1 || ':*' AND a.data ->> 'by' = 'person' AND a.pos < h.pos
    AND NOT EXISTS (SELECT 1 FROM event l WHERE l.card = ?1 AND l.kind IN ('lease', 'lease_end') AND l.pos > a.pos))`, card);

/** Writes down which waits began and which are over. One is over when the card moved on, not when it was only put off. */
export function trackCoordinator(cards: Cards): void {
  const { log } = cards;
  const labels = new Map<string, { label: string; about: string }[]>();
  for (const l of log.kept('SELECT card, label, about FROM label')) labels.set(String(l.card), [...(labels.get(String(l.card)) ?? []), { label: String(l.label), about: String(l.about) }]);
  const open = new Map(coordinatorWaits(log).map((w) => [w.card, w]));
  const mark = (card: string, ok: boolean, value: Record<string, unknown>): void => void log.append({ kind: 'reading', ref: `${REF}${card}`, data: { ok, value } });
  // in work is not done: the wait goes on, with its time, until the card itself moves
  const taken = new Set(log.all('SELECT card FROM taken').map((r) => String(r.card)));
  for (const [p, b] of bucketsOf(cards)) {
    const mine = labels.get(p.key) ?? [];
    // a worker that stopped with a question is one too, though the pages file it under waits for a person
    const owed = p.waits?.for === 'coordinator' || (p.holder === 'outside' && mine.some((l) => l.label === 'waits_for_person' && l.about === 'coordinator'));
    // what has no next step is the coordinator's too: why it stands there is kept for the alert
    const why = !owed && b.list === 'stuck' ? (b.waits?.why ?? b.waits?.for) : undefined;
    const rests = parked(log, p.key);
    const waits = !rests && (owed || b.list === 'stuck');
    const had = open.get(p.key);
    open.delete(p.key);
    if (had && taken.has(p.key) && p.state === had.state) continue;
    if (waits) {
      // a wait that ran out is the coordinator's from the time it named, not from when it was set or first looked at
      const since = why === 'wait_due' ? String(b.waits?.at) : why ? cards.now : movedAt(log, p.key, p.since);
      if (!had) mark(p.key, false, { state: p.state, since, ...(why ? { why } : {}) });
    } else if (had && (rests || !(p.state === had.state && p.holder !== 'you' && p.holder !== 'ai' && (mine.some((l) => PUT_OFF.has(l.label)) || delayed(log, p.key, had.since))))) mark(p.key, true, {});
  }
  // accepted, closed or dropped
  for (const card of open.keys()) mark(card, true, {});
}
