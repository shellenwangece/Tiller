// The rows of log.sql and how they are stored.
/** seq, pos, at, kind, card, ref, data, src, source_rev, cause */
export type EventRow = [number, string, string, string, string, string, string, string | null, string | null, number | null];
export const EVENT_COLUMNS = 'seq, pos, at, kind, card, ref, data, src, source_rev, cause';
export const EVENT_IN = `INSERT INTO event (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
/** ref, asked_at, answered_at, late_ms, ok, log_at, error */
export type SeenRow = [string, string, string | null, number, number, string, string | null];
export const SEEN_IN =
  'INSERT INTO seen (ref, asked_at, answered_at, late_ms, ok, log_at, error) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ref) DO UPDATE SET asked_at = excluded.asked_at, answered_at = coalesce(excluded.answered_at, answered_at), late_ms = excluded.late_ms, ok = excluded.ok, log_at = CASE WHEN excluded.answered_at IS NULL THEN log_at ELSE excluded.log_at END, error = excluded.error';
