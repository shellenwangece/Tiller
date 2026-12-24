// Is there a free place and ready work, and nobody starts? One rule for the alert, the efficiency page and the history of it.
import { needsLine } from './done-when.ts';
import { ROOM_REF, type Env, type Log, type RoomValue, type Settings } from '../contract/ports.ts';

const said = (log: Log, name: string): unknown => log.events('setting', { ref: name }).at(-1)?.data.value;
/** What a person set on the page wins over the file. */
export const ceilingOf = (log: Log, s: Settings): number => Number(said(log, 'ceiling') ?? s.drive.ceiling);

/** `lines`: nothing is ready, and so many cards lack only the line that says when they are done. No alert, but not a busy factory either. */
export type Idle = { idle: boolean; free: number; ready: number; lines?: number };
export function idleNow({ log, settings, effects }: Pick<Env, 'log' | 'settings' | 'effects'>): Idle {
  const running = Number(log.one(`SELECT count(*) AS n FROM lease WHERE end_pos IS NULL AND role <> 'person'`)?.n);
  const free = Math.max(0, ceilingOf(log, settings) - running);
  const ready = Number(log.one('SELECT count(*) AS n FROM queue')?.n);
  const drives = effects.mode === 'live' && (said(log, 'mode') ?? settings.drive.mode) === 'drive' && !settings.drive.only;
  // with a reason not to start (quota, memory, disk) a free place is no fault
  const room = log.events('reading', { ref: ROOM_REF }).at(-1)?.data.value as RoomValue | undefined;
  const open = drives && free > 0 && !room?.blocks?.length;
  const lines = open && !ready ? needsLine(log).length : 0;
  return { idle: open && ready > 0, free, ready, ...(lines ? { lines } : {}) };
}
