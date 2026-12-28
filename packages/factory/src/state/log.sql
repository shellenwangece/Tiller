-- Everything that happened. Nothing is changed or removed.
CREATE TABLE IF NOT EXISTS event (
  seq  INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The order things happened in: time, then arrival. A reading that comes late still lands in its place.
  pos  TEXT NOT NULL UNIQUE,
  at   TEXT NOT NULL,
  kind TEXT NOT NULL,
  card TEXT NOT NULL,
  ref  TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  src  TEXT UNIQUE,
  -- Three orders, and none of them answers for the others: `seq` is the order it was written here, `at` when it happened,
  -- `source_rev` which version of the fact its source had. `cause`: the `seq` of the event it followed from. Null: not known.
  source_rev TEXT,
  cause INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS event_card ON event (card, kind, pos);
CREATE INDEX IF NOT EXISTS event_kind ON event (kind, ref, pos);
-- What the views ask of one kind and ref for one card. Without it each look reads every event of that kind and ref (all `hold`
-- words, all `title` fields), and the copies of states.sql took seconds.
CREATE INDEX IF NOT EXISTS event_ref_card ON event (kind, ref, card, at, pos);
CREATE TRIGGER IF NOT EXISTS event_no_update BEFORE UPDATE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS event_no_delete BEFORE DELETE ON event
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

-- When a source was asked and answered last. Not history: a lost row only means "not known" until the next answer.
CREATE TABLE IF NOT EXISTS seen (
  ref TEXT PRIMARY KEY, asked_at TEXT NOT NULL, answered_at TEXT, late_ms INTEGER NOT NULL, ok INTEGER NOT NULL,
  -- the time of the newest event that was in the log then
  log_at TEXT NOT NULL DEFAULT '',
  -- why the last read failed; null: it did not
  error TEXT
) STRICT;
