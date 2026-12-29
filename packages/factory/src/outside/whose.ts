// Whose a session is, for the money: of a card by its lease, or a turn of the coordinator.
import type { Log } from '../contract/ports.ts';
import { cardOfSession, LEASES_SQL, type LeaseRow } from '../contract/whose.ts';

export const leased = (log: Log) => log.derived('leased', ['lease'], () => cardOfSession(log.all(LEASES_SQL) as LeaseRow[]));

/** The card of each session: the last link counts; without one the lease it worked under, unless somebody said that it is not its. */
export const cardsOfSessions = (log: Log): ReadonlyMap<string, string> => log.derived('cardsOfSessions', ['link', 'lease', 'session'], () => ownersIn(log));
function ownersIn(log: Log): Map<string, string> {
  const [linked, no, card] = [new Map<string, string>(), new Set<string>(), new Map<string, string>()];
  for (const l of log.all(`SELECT ref, card, data ->> 'on' AS yes, max(pos) AS pos FROM event WHERE kind = 'link' AND data ->> 'what' = 'session' GROUP BY ref, card ORDER BY pos`)) {
    if (l.yes) linked.set(String(l.ref), String(l.card));
    else no.add(`${l.ref} ${l.card}`);
  }
  const lease = leased(log);
  for (const s of log.all(`SELECT ref, at, data ->> 'cwd' AS cwd FROM event WHERE kind = 'session' ORDER BY pos`)) {
    const ref = String(s.ref);
    const its = lease(ref, String(s.cwd), String(s.at));
    if (its && !no.has(`${ref} ${its}`)) card.set(ref, its);
  }
  for (const [ref, c] of linked) card.set(ref, c);
  return card;
}

/** Dollars per session, added to as the log grows: the rows of a month are not read again for every look. */
const spent = new WeakMap<Log, { seq: number; usd: Map<string, number> }>();
/** Dollars per card, of all its sessions. */
export const spentOn = (log: Log): ReadonlyMap<string, number> => log.derived('spentOn', ['link', 'lease', 'session', 'usage'], () => addUp(log));
function addUp(log: Log): Map<string, number> {
  const s = spent.get(log) ?? { seq: 0, usd: new Map<string, number>() };
  spent.set(log, s);
  for (const u of log.each(`SELECT seq, ref, data ->> 'usd' AS usd FROM event WHERE seq > ? AND kind = 'usage' ORDER BY seq`, s.seq)) {
    s.seq = Number(u.seq);
    s.usd.set(String(u.ref), (s.usd.get(String(u.ref)) ?? 0) + Number(u.usd));
  }
  const out = new Map<string, number>();
  for (const [ref, card] of cardsOfSessions(log)) out.set(card, (out.get(card) ?? 0) + (s.usd.get(ref) ?? 0));
  return out;
}

/** The sessions that are turns of the coordinator: the first one that began in its folder while the turn ran. */
export function turnsOf(log: Log, folder: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!folder) return out;
  const ended = new Map(log.events('turn').filter((t) => t.data.phase === 'ended').map((t) => [t.ref, t.at]));
  const began = log.all(`SELECT ref, at FROM event WHERE kind = 'session' AND data ->> 'cwd' = ? AND instr(ref, '/') = 0 ORDER BY at`, folder).map((s) => [String(s.ref), String(s.at)] as const);
  for (const t of log.events('turn').filter((x) => x.data.phase === 'started')) {
    const its = began.find(([ref, at]) => at >= t.at && at <= (ended.get(t.ref) ?? '~') && !out.has(ref));
    if (its) out.add(its[0]);
  }
  return out;
}
