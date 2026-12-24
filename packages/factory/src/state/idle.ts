// Is there a free place and ready work, and nobody starts? One rule for the alert, the efficiency page and the history of it.
import { needsLine } from './done-when.ts';
import { NEVER_STARTED, ROOM_REF, type Attempts, type Env, type Log, type RoomValue, type Settings } from '../contract/ports.ts';

const said = (log: Log, name: string): unknown => log.latest('setting', { ref: name })?.data.value;
/** What a person set on the page wins over the file. */
export const ceilingOf = (log: Log, s: Settings): number => Number(said(log, 'ceiling') ?? s.drive.ceiling);

/** Sessions the tools can still take: a place under the ceiling that no tool has a session for is not a free one. */
export function seatsFree(log: Log, s: Settings): number {
  // settings that name no tool set no limit of their own: the ready cards then say what is missing
  if (!s.tools.length) return Number.POSITIVE_INFINITY;
  const busy = log.all(`SELECT e.data ->> 'tool' AS tool FROM lease l JOIN event e ON e.pos = l.pos WHERE l.end_pos IS NULL AND l.role <> 'person'`);
  return s.tools.reduce((n, t) => n + Math.max(0, t.at_once - busy.filter((b) => b.tool === t.id).length), 0);
}

/** `lines`: nothing is ready, and so many cards lack only the line that says when they are done. No alert, but not a busy factory either. */
export type Idle = { idle: boolean; free: number; ready: number; lines?: number };
/** With `attempts`, a place that a start is under way for is not an empty one: its lease is on the way (Attempts.underWay). */
export function idleNow({ log, settings, effects, attempts }: Pick<Env, 'log' | 'settings' | 'effects'> & { attempts?: Partial<Pick<Attempts, 'underWay'>> }): Idle {
  const running = Number(log.one(`SELECT count(*) AS n FROM lease WHERE end_pos IS NULL AND role <> 'person'`)?.n);
  const going = attempts?.underWay?.() ?? [];
  const free = Math.max(0, Math.min(ceilingOf(log, settings) - running, seatsFree(log, settings)) - going.length);
  // a card whose worker ended within the last minute rests (work/dispatch.ts): nobody could start it
  const ready = Number(log.one(`SELECT count(*) AS n FROM queue q WHERE q.card NOT IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM lease l JOIN event e ON e.pos = l.end_pos WHERE l.card = q.card
    AND coalesce(e.data ->> 'why', '') <> ? AND julianday(l.end_at) BETWEEN julianday(now()) - 60.0 / 86400 AND julianday(now()))`, JSON.stringify(going), NEVER_STARTED)?.n);
  const drives = effects.mode === 'live' && (said(log, 'mode') ?? settings.drive.mode) === 'drive' && !settings.drive.only;
  // with a reason not to start (quota, memory, disk) a free place is no fault
  const room = log.latest('reading', { ref: ROOM_REF })?.data.value as RoomValue | undefined;
  const open = drives && free > 0 && !room?.blocks?.length;
  const lines = open && !ready ? needsLine(log).length : 0;
  return { idle: open && ready > 0, free, ready, ...(lines ? { lines } : {}) };
}
