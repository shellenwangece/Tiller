import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { checked, type EventIn, type Kind, type Stored } from '../contract/events.ts';
import type { Clock, Log, Row, Seen } from '../contract/ports.ts';
import { HOLD_MS } from './clock.ts';
import { again, COPIED, COPIES, differs, LABELLED, OF_CARD, OF_COPY, OF_LABEL, WAS } from './copies.ts';
import { EVENT_COLUMNS, EVENT_IN, SEEN_IN, type EventRow, type SeenRow } from './rows.ts';

const LONG_AGO_MS = 10 * 60_000;
/** While a write has failed, one is tried this often, so that `trouble` ends by itself. */
const PROBE_MS = 5000;
/** How long a write waits for a lock somebody else has on the file. The core thread stands meanwhile. */
const BUSY_MS = 2000;
/**
 * The page cache of the file, in KiB. The views read the same pages again after every event: with 2 MB they came through 50,000
 * reads a second, and that was most of the time of the core thread. A longer history takes no more than this.
 */
const CACHE_KIB = 24_000;
/** Queries that stay prepared, and answers of `derived` that stay. Most of the views are prepared again and again, and each time SQLite takes them apart anew. */
const PREPARED = 500;

/** An error of SQLite itself (full, locked, I/O), not one of what was to be stored. */
const ofTheDisk = (e: unknown): e is Error => (e as { code?: string } | null)?.code === 'ERR_SQLITE_ERROR';

/** A file made before a column was added gets it: `CREATE TABLE IF NOT EXISTS` leaves an old table as it is. */
function upgrade(db: DatabaseSync): void {
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('seen') WHERE name = 'error'`).get()) db.exec('ALTER TABLE seen ADD COLUMN error TEXT');
  const has = new Set(db.prepare(`SELECT name FROM pragma_table_info('event')`).all().map((r) => r.name));
  if (!has.has('source_rev')) db.exec('ALTER TABLE event ADD COLUMN source_rev TEXT');
  if (!has.has('cause')) db.exec('ALTER TABLE event ADD COLUMN cause INTEGER');
}

const sql = (name: string): string => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

/** Every event of a log file, in the order it was stored. The file is only read. */
export function recorded(file: string): EventRow[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // a file that no newer Tiller has opened yet lacks the last columns
    const has = new Set(db.prepare(`SELECT name FROM pragma_table_info('event')`).all().map((r) => r.name));
    const columns = EVENT_COLUMNS.split(', ').map((c) => (has.has(c) ? c : `NULL AS ${c}`));
    return db.prepare(`SELECT ${columns.join(', ')} FROM event ORDER BY seq`).all().map((r) => Object.values(r) as EventRow);
  } finally {
    db.close();
  }
}

/**
 * The event log. It appends and reads; every state is a view (states.sql). This is the file itself: one thread of one process
 * writes to it, and there is no copy of it anywhere. An `append` that returns is on the disk (WAL, synchronous = FULL; not what a source told and can tell again), also after
 * a power cut; one that cannot get there throws and nothing of it is stored. The service runs it on the core thread; the port, the
 * pages and the phone's alarm for a disk that fails or stands still live on the HTTP thread (front/thread.ts).
 */
export class EventLog implements Log {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(kinds: ReadonlySet<Kind>) => void>();
  private depth = 0;
  private fresh = new Set<Kind>();
  private last = '';
  /** Cards with an event of their own since `card` was made; undefined: judge all of them. */
  private touched: Set<string> | undefined;
  /** Kinds of events the copies rest on that came since they were made; undefined: make all of them. */
  private dirty: Set<Kind> | undefined;
  /** From when until when the labels hold, as long as nothing happens. */
  private labels: { from: string; until: string } | undefined;
  /** Goes up with every event stored here or taken back: what `kept` holds is of one of these. */
  private version = 0;
  private readonly statements = new Map<string, StatementSync>();
  private readonly held = new Map<string, { of: string; made: unknown }>();
  /** Events stored here by kind, and how often some were taken back: what `derived` holds is of these. */
  private readonly counts = new Map<Kind, number>();
  private undone = 0;
  /** Why the last write failed; undefined: it did not. */
  private failed: string | undefined;
  private probeTimer: ReturnType<typeof setInterval> | undefined;

  /** The log of a service: it also knows how long nothing happened, and finds out by itself that the disk is back. */
  static async open(file: string, clock: Clock): Promise<EventLog> {
    const log = new EventLog(file, clock);
    const at = Date.parse(clock.now());
    if (log.last && at - Date.parse(log.last) > LONG_AGO_MS) log.started = { at, last: Date.parse(log.last) };
    log.probeTimer = setInterval(() => log.probe(), PROBE_MS);
    log.probeTimer.unref();
    return log;
  }
  /**
   * The time by which waits end. Started long after the last event, this machine was off or its clock is wrong, and nobody can tell:
   * then waits go on from that event for a quarter of an hour, as long as a clock that jumps is not followed (clock.ts).
   */
  private started: { at: number; last: number } | undefined;
  private due(): string {
    const now = Date.parse(this.clock.now());
    const s = this.started;
    return new Date(s && now - s.at < HOLD_MS ? s.last + now - s.at : now).toISOString();
  }
  /** Why the disk takes nothing, in words; undefined: it does. */
  trouble(): string | undefined {
    return this.failed === undefined ? undefined : `the log is not written: ${this.failed}`;
  }
  /** After a failed write: does the disk take one again? Never waits for a lock. */
  probe(): void {
    if (this.failed === undefined || this.depth > 0) return;
    try {
      this.db.exec('PRAGMA busy_timeout = 0');
      this.db.prepare(SEEN_IN).run('log:probe', this.clock.now(), null, 0, 1, '', null);
      this.failed = undefined;
    } catch (e) {
      if (!ofTheDisk(e)) throw e;
      this.failed = e.message;
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    }
  }

  /** `rules`: states.sql, or for a test of the self-check the same with a rule changed. */
  constructor(path: string, private readonly clock: Clock, rules = sql('states.sql')) {
    this.db = new DatabaseSync(path);
    // the copies of states.sql are made again all the time: in memory, not in a file
    this.db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA cache_size = -${CACHE_KIB}; PRAGMA temp_store = MEMORY;`);
    this.db.function('now', () => this.due());
    this.db.exec(sql('log.sql'));
    upgrade(this.db);
    this.db.exec(rules);
    this.db.exec(WAS);
    // `pos` begins with `at`, and it has an index
    this.last = String(this.one('SELECT at FROM event ORDER BY pos DESC LIMIT 1')?.at ?? '');
  }
  /** Rows of another log, as they are there, for a replay (replay.ts): nothing is checked anew and no time is made up. */
  restore(rows: readonly EventRow[]): void {
    this.alone(() => {
      const put = this.db.prepare(EVENT_IN);
      for (const row of rows) {
        put.run(...row);
        const [, , at, kind, card] = row;
        if (at > this.last) this.last = at;
        this.note(kind as Kind, card);
      }
    });
  }
  /** An event was stored: what rests on it is made again when it is read next. */
  private note(kind: Kind, card: string): void {
    if (OF_CARD.has(kind)) this.touched?.add(card);
    if (OF_CARD.has(kind) || OF_COPY.has(kind)) this.dirty?.add(kind);
    if (OF_CARD.has(kind) || OF_COPY.has(kind) || OF_LABEL.has(kind)) this.labels = undefined;
    this.fresh.add(kind);
    this.version++;
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
  }
  /** Nothing that was made holds any more. */
  private forget(): void {
    [this.dirty, this.touched, this.labels] = [undefined, undefined, undefined];
    this.version++;
    this.undone++;
  }

  append(...events: EventIn[]): number {
    // all are checked before the first is stored: a bad one also stops those before it inside a longer transaction
    const good = events.map((e) => ({ e, ...checked(e) }));
    return this.alone(() => {
      let n = 0;
      for (const { e, card, ref, data } of good) {
        // read late, and its source had already said something newer: it says nothing about now
        if (e.source_rev != null &&this.one('SELECT 1 AS x FROM event WHERE kind = ? AND ref = ? AND card = ? AND source_rev > ? LIMIT 1', e.kind, ref, card, e.source_rev)) continue;
        let cause = e.cause ?? this.causeOf(e, card, ref);
        // what we do ourselves happens after everything we know, whatever the clocks say
        let at = e.at ?? ([this.clock.now(), this.last].sort()[1] as string);
        // Looks at a pull request and words on a hold are ordered by `at` alone (states.sql). Ours are in order: none shares one.
        if (e.at === undefined && (e.kind === 'pull' || (e.kind === 'field' && ref === 'hold'))) {
          const had = this.db.prepare('SELECT seq, at FROM event WHERE kind = ? AND card = ? AND ref = ? ORDER BY pos DESC LIMIT 1').get(e.kind, card, ref) as { seq: number; at: string } | undefined;
          if (had && had.at >= at) at = new Date(Date.parse(had.at) + 1).toISOString();
          // who writes a word on a hold here has the last one before them
          if (e.kind === 'field') cause ??= had?.seq ?? null;
        }
        if (at > this.last) this.last = at;
        const seq = Number(this.one('SELECT coalesce(max(seq), 0) + 1 AS n FROM event')?.n);
        const row: EventRow = [seq, `${at}#${String(seq).padStart(10, '0')}`, at, e.kind, card, ref, JSON.stringify(data), e.src ?? null, e.source_rev ?? null, cause];
        const r = this.prepared(`${EVENT_IN} ON CONFLICT (src) DO NOTHING`).run(...row);
        if (!r.changes) continue;
        n++;
        this.note(e.kind, card);
      }
      return n;
    });
  }

  /** The event this one follows from, where its kind alone tells; else null. */
  private causeOf(e: EventIn, card: string, ref: string): number | null {
    const before = e.kind === 'lease_end' ? 'lease' : e.kind === 'answer' ? 'question' : e.kind === 'effect' ? 'effect' : undefined;
    if (!before) return null;
    const found = this.one('SELECT seq FROM event WHERE kind = ? AND ref = ? AND (card = ? OR ? <> \'lease\') ORDER BY pos DESC LIMIT 1', before, ref, card, before);
    return found ? Number(found.seq) : null;
  }

  appendIfNew(e: EventIn): boolean {
    return this.alone(() => {
      const { card, ref, data } = checked(e);
      const last = this.one('SELECT data FROM event WHERE kind = ? AND card = ? AND ref = ? ORDER BY pos DESC LIMIT 1', e.kind, card, ref);
      return last?.data === JSON.stringify(data) ? false : this.append(e) > 0;
    });
  }

  /** Brings the copies up to date when a query needs them. */
  private refresh(query: string): void {
    if (!COPIED.test(query)) return;
    if (!this.dirty || this.dirty.size > 0) this.copy();
    if (LABELLED.test(query)) this.label();
  }
  private copy(): void {
    const [dirty, touched] = [this.dirty, this.touched];
    // an error on the way leaves nothing half made: the next query makes all of it again
    [this.dirty, this.touched] = [undefined, undefined];
    const some = dirty && touched ? JSON.stringify([...touched]) : undefined;
    this.db.exec('DELETE FROM moved');
    if (some === undefined) this.db.exec('DELETE FROM temp.now_field; INSERT INTO temp.now_field SELECT * FROM any_field;');
    else {
      this.prepared('INSERT OR IGNORE INTO moved SELECT value FROM json_each(?)').run(some);
      if (dirty?.has('field')) {
        this.prepared('DELETE FROM temp.now_field WHERE card IN (SELECT value FROM json_each(?))').run(some);
        // the rule `any_field` for these cards only
        this.prepared(`INSERT INTO temp.now_field SELECT card, ref, data ->> 'value', max(pos) FROM event WHERE kind = 'field' AND card IN (SELECT value FROM json_each(?)) GROUP BY card, ref`).run(some);
      }
    }
    const changed = new Set<string>();
    for (const c of COPIES) {
      if (dirty && !c.on.some((k) => dirty.has(k)) && !c.from?.some((t) => changed.has(t))) continue;
      this.db.exec(again(c));
      if (this.prepared(`${differs(c, '1')} LIMIT 1`).get()) changed.add(c.table);
      if (c.moves && changed.has(c.table)) this.prepared(`INSERT OR IGNORE INTO moved ${differs(c, 'card')}`).run();
    }
    if (some === undefined) this.db.exec('DELETE FROM temp.card; INSERT INTO temp.card SELECT * FROM card_rule;');
    else this.db.exec('DELETE FROM temp.card WHERE card IN (SELECT card FROM moved); INSERT INTO temp.card SELECT * FROM card_rule WHERE card IN (SELECT card FROM moved);');
    [this.dirty, this.touched] = [new Set(), new Set()];
  }
  private label(): void {
    const now = this.due();
    if (this.labels && this.labels.from <= now && now < this.labels.until) return;
    this.labels = undefined;
    this.db.exec('DELETE FROM temp.now_label; INSERT INTO temp.now_label SELECT * FROM any_label;');
    this.labels = { from: now, until: String(this.prepared(`SELECT min(until) AS at FROM wait WHERE kind = 'wait' AND until > ?`).get(now)?.at ?? '~') };
  }

  /**
   * Judges every card anew and compares with what was shown. A difference means that an event moved a card and nobody noticed: a
   * fault of this file. What is shown afterwards is the new one.
   */
  judgeAll(): { card: string; column: string; was: unknown; is: unknown }[] {
    const cards = (): Map<string, Row> => new Map(this.all('SELECT * FROM card').map((r) => [String(r.card), r]));
    const was = cards();
    this.forget();
    const is = cards();
    return [...new Set([...was.keys(), ...is.keys()])].flatMap((card) => {
      const [a, b] = [was.get(card), is.get(card)];
      const column = Object.keys(b ?? a ?? {}).find((k) => a?.[k] !== b?.[k]);
      return column === undefined ? [] : [{ card, column, was: a?.[column] ?? null, is: b?.[column] ?? null }];
    });
  }

  /** Not for `iterate`: whoever goes through rows one by one needs a statement of his own. */
  private prepared(query: string): StatementSync {
    const had = this.statements.get(query);
    if (had) return had;
    if (this.statements.size >= PREPARED) this.statements.clear();
    const made = this.db.prepare(query);
    this.statements.set(query, made);
    return made;
  }

  all(query: string, ...values: SQLInputValue[]): Row[] {
    this.refresh(query);
    return this.prepared(query).all(...values) as Row[];
  }

  /**
   * As `all`, worked out once for all who ask while nothing was stored and within one second (`now()` stands in these views).
   * For `queue` and `label`: tens of milliseconds each, and many pages, rounds and files read them after one event. The rows
   * are shared: do not write into them.
   */
  kept(query: string): readonly Row[] {
    return this.hold(query, `${this.version} ${this.due().slice(0, 19)}`, () => this.all(query));
  }

  derived<T>(name: string, on: readonly Kind[], make: () => T, also = ''): T {
    return this.hold(name, `${this.undone} ${on.reduce((n, k) => n + (this.counts.get(k) ?? 0), 0)} ${also}`, make);
  }
  private hold<T>(name: string, of: string, make: () => T): T {
    const had = this.held.get(name);
    if (had?.of === of) return had.made as T;
    const made = make();
    if (this.held.size >= PREPARED) this.held.clear();
    this.held.set(name, { of, made });
    return made;
  }

  /** As `all`, one row at a time: for what reads much of the history, which then is never in memory at once. Write nothing on the way. */
  each(query: string, ...values: SQLInputValue[]): Iterable<Row> {
    this.refresh(query);
    return this.db.prepare(query).iterate(...values) as Iterable<Row>;
  }

  one(query: string, ...values: SQLInputValue[]): Row | undefined {
    this.refresh(query);
    return this.prepared(query).get(...values) as Row | undefined;
  }

  events<K extends Kind>(kind: K, where: { card?: string; ref?: string; since?: string } = {}): Stored<K>[] {
    return this.select<K>(kind, where, 'ORDER BY pos');
  }

  latest<K extends Kind>(kind: K, where: { card?: string; ref?: string } = {}): Stored<K> | undefined {
    return this.select<K>(kind, where, 'ORDER BY pos DESC LIMIT 1')[0];
  }

  /** Only what is named stands in the query: a condition that may be left out keeps SQLite from using an index for it. */
  private select<K extends Kind>(kind: K, where: { card?: string; ref?: string; since?: string }, order: string): Stored<K>[] {
    const named = [['card = ?', where.card], ['ref = ?', where.ref], ['at >= ?', where.since]].filter((c): c is [string, string] => c[1] !== undefined);
    const rows = this.all(`SELECT * FROM event WHERE ${['kind = ?', ...named.map(([c]) => c)].join(' AND ')} ${order}`, kind, ...named.map(([, v]) => v));
    return rows.map((r) => ({ ...r, data: JSON.parse(String(r.data)) }) as unknown as Stored<K>);
  }

  /**
   * What a source tells now and did not tell the last time happened after that: no earlier than the newest event that was in the log
   * then. With clocks that are right this changes nothing; with one that was set wrong it keeps cause before effect.
   */
  notBefore(source: string): string {
    return String(this.one('SELECT log_at FROM seen WHERE ref = ?', source)?.log_at ?? '');
  }

  seen(s: Seen): void {
    const error = s.ok ? null : (s.error ?? 'failed');
    const row: SeenRow = [s.ref, s.asked_at, s.answered_at ?? null, s.late_ms, s.ok ? 1 : 0, this.last, error];
    const own = this.depth === 0;
    try {
      // when a source was read last is worth no wait for the disk: a lost row only means "not known"
      if (own) this.db.exec('PRAGMA synchronous = NORMAL');
      this.prepared(SEEN_IN).run(...row);
    } catch (e) {
      if (!own || !ofTheDisk(e)) throw e;
      this.failed = e.message;
    } finally {
      if (own) this.db.exec('PRAGMA synchronous = FULL');
    }
  }

  /**
   * Nobody else writes between the reads and the writes of `work`; an error undoes them all. `reread`: what `work` writes can be
   * read from its source again, so it is worth no wait for the disk (only a power cut loses it).
   */
  alone<T>(work: () => T, reread = false): T {
    if (this.depth > 0) return work();
    let result: T;
    try {
      // set outside the transaction, and put back before anybody else hears of it
      if (reread) this.db.exec('PRAGMA synchronous = NORMAL');
      this.db.exec('BEGIN IMMEDIATE');
      this.depth++;
      result = work();
      this.db.exec('COMMIT');
      this.depth--;
    } catch (error) {
      if (ofTheDisk(error)) this.failed = error.message;
      if (this.depth > 0) {
        this.depth--;
        this.fresh.clear();
        this.forget();
        // after some errors (a full disk) SQLite has rolled back already
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
      }
      throw ofTheDisk(error) ? new Error(`not stored: ${error.message}`, { cause: error }) : error;
    } finally {
      if (reread) this.db.exec('PRAGMA synchronous = FULL');
    }
    if (this.fresh.size > 0) this.failed = undefined;
    this.tell();
    return result;
  }

  private tell(): void {
    if (this.fresh.size === 0) return;
    const kinds = this.fresh;
    this.fresh = new Set();
    for (const l of this.listeners) l(kinds);
  }

  onChange(listener: (kinds: ReadonlySet<Kind>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    clearInterval(this.probeTimer);
    this.db.close();
  }
}
