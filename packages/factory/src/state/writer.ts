// The thread that has the file of the log. It reads it once at the start, then writes what the main thread sends, in order; what
// waits meanwhile goes into one transaction. A disk that stands still makes the batches larger and stops nobody. Plain Node
// runs this file: no imports from TypeScript that needs more than its types taken off.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

/** seq, pos, at, kind, card, ref, data, src, source_rev, cause */
export type EventRow = [number, string, string, string, string, string, string, string | null, string | null, number | null];
export const EVENT_COLUMNS = 'seq, pos, at, kind, card, ref, data, src, source_rev, cause';
/** ref, asked_at, answered_at, late_ms, ok, log_at, error */
export type SeenRow = [string, string, string | null, number, number, string, string | null];
export type ToWriter = { n: number; events: EventRow[]; seen: SeenRow[] } | { end: true };
/** `failed`: it goes on trying. `conflict`: the file holds another event under a number of ours, and nothing more is written. */
export type FromWriter = { events: EventRow[]; seen: SeenRow[]; last: boolean } | { done: number } | { failed: string } | { conflict: string };

const CHUNK = 5000;
const RETRY_MS = 1000;
const say = (m: FromWriter): void => parentPort?.postMessage(m);

export const EVENT_IN = `INSERT INTO event (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
export const SEEN_IN =
  'INSERT INTO seen (ref, asked_at, answered_at, late_ms, ok, log_at, error) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ref) DO UPDATE SET asked_at = excluded.asked_at, answered_at = coalesce(excluded.answered_at, answered_at), late_ms = excluded.late_ms, ok = excluded.ok, log_at = CASE WHEN excluded.answered_at IS NULL THEN log_at ELSE excluded.log_at END, error = excluded.error';

/** A file made before a column was added gets it: `CREATE TABLE IF NOT EXISTS` leaves an old table as it is. */
export function upgrade(db: DatabaseSync): void {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('seen') WHERE name = 'error'`).get()) db.exec('ALTER TABLE seen ADD COLUMN error TEXT');
  // old events keep null in both: nothing is made up about them
  for (const column of ['source_rev TEXT', 'cause INTEGER']) {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('event') WHERE name = ?`).get(column.split(' ')[0] as string)) db.exec(`ALTER TABLE event ADD COLUMN ${column}`);
  }
}

function main({ file, read }: { file: string; read: boolean }): void {
  const db = new DatabaseSync(file);
  // FULL: what was confirmed survives a power cut
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  db.exec(readFileSync(new URL('./log.sql', import.meta.url), 'utf8'));
  upgrade(db);
  if (read) {
    const seen = db.prepare('SELECT ref, asked_at, answered_at, late_ms, ok, log_at, error FROM seen').all().map((r) => Object.values(r) as SeenRow);
    const next = db.prepare(`SELECT ${EVENT_COLUMNS} FROM event WHERE seq > ? ORDER BY seq LIMIT ?`);
    for (let from = 0, last = false; !last; ) {
      const events = next.all(from, CHUNK).map((r) => Object.values(r) as EventRow);
      last = events.length < CHUNK;
      from = events.at(-1)?.[0] ?? from;
      say({ events, seen: last ? seen : [], last });
    }
  }
  // a batch that is sent again after a failure or a new start of this thread is there already
  const event = db.prepare(`${EVENT_IN} ON CONFLICT (seq) DO NOTHING`);
  const there = db.prepare(`SELECT ${EVENT_COLUMNS} FROM event WHERE seq = ?`);
  const look = db.prepare(SEEN_IN);
  let conflict: string | undefined;
  /** A number that is taken is fine only when it holds the very same event. */
  const put = (e: EventRow): void => {
    if (event.run(...e).changes) return;
    const had = Object.values(there.get(e[0]) ?? {});
    if (e.every((v, i) => v === had[i])) return;
    conflict = `number ${e[0]} holds another event in the file: a second writer. Nothing more is written until Tiller starts again`;
    throw new Error(conflict);
  };
  let waiting: Exclude<ToWriter, { end: true }>[] = [];
  let ends = false;
  let planned = false;
  const write = (): void => {
    planned = false;
    const batch = conflict ? [] : waiting;
    try {
      if (batch.length) {
        db.exec('BEGIN IMMEDIATE');
        for (const b of batch) {
          for (const e of b.events) put(e);
          for (const s of b.seen) look.run(...s);
        }
        db.exec('COMMIT');
      }
      waiting = waiting.slice(batch.length);
      if (batch.length) say({ done: batch.at(-1)?.n ?? 0 });
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      if (conflict) say({ conflict });
      else {
        say({ failed: e instanceof Error ? e.message : String(e) });
        if (!ends) setTimeout(plan, RETRY_MS);
      }
    }
    if (ends) {
      db.close();
      parentPort?.close();
    }
  };
  // after all messages that lie there
  const plan = (): void => {
    if (!planned) setImmediate(write);
    planned = true;
  };
  parentPort?.on('message', (m: ToWriter) => {
    if ('end' in m) ends = true;
    else waiting.push(m);
    plan();
  });
}
if (parentPort && workerData?.file) main(workerData as { file: string; read: boolean });
