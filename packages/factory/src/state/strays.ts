// Leases of agents that Tiller did not start itself: they came over from the old log. There is no unit to look at, so Tiller never
// knows that one has ended. All it can see is when its session last wrote something, if it finds the session at all.
import type { Log } from '../contract/ports.ts';

/** Longer than any single command may take, so an agent that waits for a long check is not called quiet. */
const QUIET_MS = 2 * 60 * 60_000;
/** The transcripts are read every 15 seconds. Not read for this long: what they say is old. */
const READ_MS = 10 * 60_000;
/** A session is seen to begin a moment before or after the lease. */
const NEAR_MS = 60_000;
/**
 * `recent`: it wrote something within two hours, or the lease is younger than that. `quiet`: its session is known and wrote nothing
 * since `since`. `unknown`: no session is found for it, nothing of it was ever read, or the transcripts are not read: nothing can be said. None says that it ended.
 */
export type Stray = { card: string; attempt: string; since: string; state: 'recent' | 'quiet' | 'unknown' };

export function straysOf(log: Log, now: string, card?: string): Stray[] {
  const older = (at: string, by: number): boolean => Date.parse(now) - Date.parse(at) >= by;
  const open = log.all(
    `SELECT l.card, l.attempt, l.at FROM lease l JOIN event e ON e.pos = l.pos
     WHERE l.end_pos IS NULL AND l.role <> 'person' AND e.data ->> 'unit' IS NULL AND (?1 IS NULL OR l.card = ?1) ORDER BY l.pos`, card ?? null) as { card: string; attempt: string; at: string }[];
  if (!open.some((l) => older(l.at, QUIET_MS))) return open.map((l) => ({ card: l.card, attempt: l.attempt, since: l.at, state: 'recent' }));
  const sessions = log.all(`SELECT ref, min(at) AS began, max(iif(kind = 'usage', at, NULL)) AS wrote FROM event WHERE kind IN ('session', 'usage') GROUP BY ref`) as { ref: string; began: string; wrote: string | null }[];
  const read = log.one(`SELECT answered_at AS at FROM seen WHERE ref = 'usage'`)?.at;
  const fresh = typeof read === 'string' && !older(read, READ_MS);
  return open.map((l) => {
    const its = sessionsOf(log, l, sessions);
    // what its own agents write is a sign of life too
    const wrote = sessions.filter((s) => its.some((i) => s.ref === i || s.ref.startsWith(`${i}/`))).flatMap((s) => s.wrote ?? []);
    const since = [l.at, ...wrote].sort().at(-1) as string;
    return { card: l.card, attempt: l.attempt, since, state: !older(since, QUIET_MS) ? 'recent' : wrote.length && fresh ? 'quiet' : 'unknown' };
  });
}

/**
 * An agent of the coordinator has the name of its session in its lease. Of any other lease it is every session linked to the card that
 * began with the lease or after it: one too many only keeps the card longer, and the coordinator's own session began before.
 */
function sessionsOf(log: Log, l: { card: string; attempt: string; at: string }, sessions: { ref: string; began: string }[]): string[] {
  const id = /^(?:agent|legacy):(.+)$/.exec(l.attempt)?.[1];
  const named = id ? sessions.filter((s) => s.ref.endsWith(`/${id}`) || s.ref.endsWith(`:${id}`)) : [];
  if (named.length) return named.map((s) => s.ref);
  const from = Date.parse(l.at) - NEAR_MS;
  const linked = log.all(`SELECT ref, at, data ->> 'on' AS yes, max(pos) AS pos FROM event WHERE kind = 'link' AND card = ? AND data ->> 'what' = 'session' GROUP BY ref`, l.card);
  return linked.filter((k) => k.yes && Date.parse(sessions.find((s) => s.ref === k.ref)?.began ?? String(k.at)) >= from).map((k) => String(k.ref));
}
