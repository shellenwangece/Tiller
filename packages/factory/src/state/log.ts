import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { checked, type EventIn, type Kind, type Stored } from '../contract/events.ts';
import type { Clock, Log, Row, Seen } from '../contract/ports.ts';
import { HOLD_MS } from './clock.ts';
import { Keeper, sizeOf, type Limit } from './keeper.ts';
import { EVENT_COLUMNS, EVENT_IN, SEEN_IN, upgrade, type EventRow, type SeenRow } from './writer.ts';

const LOOKS_MS = 5000;
/** The events of this alarm (its alert, its push, its question) have a share of the queue for the disk to themselves: they tell of it. */
const DISK_ALARM = 'tiller-sick@daemon:disk';
const LONG_AGO_MS = 10 * 60_000;

const sql = (name: string): string => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

/**
 * The tables of states.sql that are copies of a view, in the order in which they build on each other. While one is made again,
 * the cards whose rows in it changed are noted in `moved`.
 */
const COPIES = [['now_pull', 'own_pull'], ['now_merge', 'any_merge'], ['now_verdict', 'last_verdict'], ['now_lease', 'lease'], ['now_hold', 'hold'], ['now_unmerged', 'unmerged']]
  .map(([t, view]) => `CREATE TEMP TABLE was AS SELECT * FROM ${t}; DELETE FROM temp.${t}; INSERT INTO temp.${t} SELECT * FROM ${view};
    INSERT OR IGNORE INTO moved SELECT card FROM (SELECT * FROM ${t} EXCEPT SELECT * FROM was) UNION SELECT card FROM (SELECT * FROM was EXCEPT SELECT * FROM ${t}); DROP TABLE temp.was;`).join('\n');
/**
 * What a state rests on: events of the card itself, and the copies. The rule for a card reads nothing else, so judging the cards of
 * these events and those in `moved` is enough. copies.test.ts holds it against judging all of them.
 */
const OF_CARD: ReadonlySet<Kind> = new Set<Kind>(['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict']);
const OF_COPY: ReadonlySet<Kind> = new Set<Kind>(['pull', 'link', 'review', 'branch', 'arrived', 'build', 'setting']);
const COPIED = /\b(FROM|JOIN)\s+(card|label|still_held|queue|merged|now_\w+)\b/i;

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
 * The event log. It appends and reads; every state is a view (states.sql). One process writes to it. The service opens it with
 * `EventLog.open`: then it is in memory, and a thread of its own writes the file (writer.ts). With the constructor it is the file
 * itself, for scripts that do nothing else.
 *
 * Memory is ahead of the file by what waits for the disk. So pages, files and answers are made only when nothing does (`unsaved`),
 * and what waits has a limit. The copy in memory stays: measured with 100 000 events it is 33 MiB and the start reads it in under
 * a second, and without it every read of the main thread would wait for the disk that this is about.
 */
export class EventLog implements Log {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(kinds: ReadonlySet<Kind>) => void>();
  private depth = 0;
  private fresh = new Set<Kind>();
  private last = '';
  /** Cards with an event of their own since `card` was made; undefined: judge all of them. */
  private touched: Set<string> | undefined;
  private stale = true;
  private keeper: Keeper | undefined;
  /** What the running transaction added, for the writer. */
  private rows: EventRow[] = [];
  private looks = new Map<string, SeenRow>();
  private lookTimer: ReturnType<typeof setInterval> | undefined;

  /** Resolves when the file is read. The loop runs meanwhile. */
  static async open(file: string, clock: Clock, limit?: Limit): Promise<EventLog> {
    const log = new EventLog(':memory:', clock);
    const [event, seen] = [log.db.prepare(EVENT_IN), log.db.prepare(SEEN_IN)];
    log.keeper = await Keeper.open(file, (events, looks) => {
      log.db.exec('BEGIN');
      for (const e of events) event.run(...e);
      for (const s of looks) seen.run(...s);
      log.db.exec('COMMIT');
    }, limit);
    log.begin();
    const at = Date.parse(clock.now());
    if (log.last && at - Date.parse(log.last) > LONG_AGO_MS) log.started = { at, last: Date.parse(log.last) };
    log.lookTimer = setInterval(() => log.sendLooks(), LOOKS_MS);
    log.lookTimer.unref();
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
  /** Everything appended so far is on the disk. Rejects when it could not be written; the writer goes on trying. */
  stored(): Promise<void> {
    return this.keeper?.stored() ?? Promise.resolve();
  }
  unsaved(): boolean {
    return this.keeper?.unsaved() ?? false;
  }
  /** Why the file is behind; undefined: it is not. */
  trouble(): string | undefined {
    return this.keeper?.trouble();
  }
  private sendLooks(): void {
    // behind a disk that stands they wait here, one for a source, and not as ever more batches
    if (this.looks.size === 0 || !this.keeper?.idle()) return;
    this.keeper?.send([], [...this.looks.values()]);
    this.looks.clear();
  }

  /** `rules`: states.sql, or for a test of the self-check the same with a rule changed. */
  constructor(path: string, private readonly clock: Clock, rules = sql('states.sql')) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    this.db.function('now', () => this.due());
    this.db.exec(sql('log.sql'));
    upgrade(this.db);
    this.db.exec(rules);
    this.begin();
  }
  /** Rows of another log, as they are there, for a replay (replay.ts): nothing is checked anew and no time is made up. */
  restore(rows: readonly EventRow[]): void {
    this.alone(() => {
      const put = this.db.prepare(EVENT_IN);
      for (const row of rows) {
        put.run(...row);
        const [, , at, kind, card] = row;
        if (at > this.last) this.last = at;
        if (OF_CARD.has(kind as Kind)) this.touched?.add(card);
        if (OF_CARD.has(kind as Kind) || OF_COPY.has(kind as Kind)) this.stale = true;
        this.fresh.add(kind as Kind);
      }
    });
  }
  private begin(): void {
    [this.stale, this.touched] = [true, undefined];
    this.last = String(this.one('SELECT max(at) AS at FROM event')?.at ?? '');
  }

  append(...events: EventIn[]): number {
    // all are checked before the first is stored: a bad one also stops those before it inside a longer transaction
    const good = events.map((e) => ({ e, ...checked(e) }));
    return this.alone(() => {
      if (this.keeper) {
        const bytes = good.reduce((n, g) => n + sizeOf([0, '', '', g.e.kind, g.card, g.ref, JSON.stringify(g.data), g.e.src ?? null, g.e.source_rev ?? null, null]), 0);
        const alarm = good.every((g) => g.ref.includes(DISK_ALARM));
        if (!this.keeper.takes(this.rows, good.length, bytes, alarm)) throw new Error(`not stored: ${this.keeper.trouble() ?? 'too much waits for the disk'}`);
      }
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
        const r = this.db.prepare(`${EVENT_IN} ON CONFLICT (src) DO NOTHING`).run(...row);
        if (!r.changes) continue;
        n++;
        if (this.keeper) this.rows.push(row);
        if (OF_CARD.has(e.kind)) this.touched?.add(card);
        if (OF_CARD.has(e.kind) || OF_COPY.has(e.kind)) this.stale = true;
        this.fresh.add(e.kind);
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
    if (!this.stale || !COPIED.test(query)) return;
    this.db.exec(`DROP TABLE IF EXISTS temp.was; DELETE FROM moved; ${COPIES}`);
    if (!this.touched) this.db.exec('DELETE FROM temp.card; INSERT INTO temp.card SELECT * FROM card_rule;');
    else {
      this.db.prepare('INSERT OR IGNORE INTO moved SELECT value FROM json_each(?)').run(JSON.stringify([...this.touched]));
      this.db.exec('DELETE FROM temp.card WHERE card IN (SELECT card FROM moved); INSERT INTO temp.card SELECT * FROM card_rule WHERE card IN (SELECT card FROM moved);');
    }
    // last: an error on the way leaves the copies stale, and the next query tries again
    this.touched = new Set();
    this.stale = false;
  }

  /**
   * Judges every card anew and compares with what was shown. A difference means that an event moved a card and nobody noticed: a
   * fault of this file. What is shown afterwards is the new one.
   */
  judgeAll(): { card: string; column: string; was: unknown; is: unknown }[] {
    const cards = (): Map<string, Row> => new Map(this.all('SELECT * FROM card').map((r) => [String(r.card), r]));
    const was = cards();
    [this.stale, this.touched] = [true, undefined];
    const is = cards();
    return [...new Set([...was.keys(), ...is.keys()])].flatMap((card) => {
      const [a, b] = [was.get(card), is.get(card)];
      const column = Object.keys(b ?? a ?? {}).find((k) => a?.[k] !== b?.[k]);
      return column === undefined ? [] : [{ card, column, was: a?.[column] ?? null, is: b?.[column] ?? null }];
    });
  }

  all(query: string, ...values: SQLInputValue[]): Row[] {
    this.refresh(query);
    return this.db.prepare(query).all(...values) as Row[];
  }

  one(query: string, ...values: SQLInputValue[]): Row | undefined {
    this.refresh(query);
    return this.db.prepare(query).get(...values) as Row | undefined;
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
    this.db.prepare(SEEN_IN).run(...row);
    // when a source was read last is worth no write of its own
    if (this.keeper) {
      const had = this.looks.get(s.ref);
      this.looks.set(s.ref, [s.ref, s.asked_at, s.answered_at ?? had?.[2] ?? null, s.late_ms, s.ok ? 1 : 0, s.answered_at ? this.last : (had?.[5] ?? this.last), error]);
    }
  }

  /** Nobody else writes between the reads and the writes of `work`; an error undoes them all. */
  alone<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = work();
      this.db.exec('COMMIT');
      this.depth--;
      if (this.rows.length) this.keeper?.send(this.rows, []);
      this.rows = [];
      this.tell();
      return result;
    } catch (error) {
      if (this.depth > 0) {
        this.depth--;
        this.fresh.clear();
        this.rows = [];
        [this.stale, this.touched] = [true, undefined];
        this.db.exec('ROLLBACK');
      }
      throw error;
    }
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

  /** Waits until the file has everything. */
  async close(): Promise<void> {
    if (this.keeper) {
      clearInterval(this.lookTimer);
      this.sendLooks();
      await this.keeper.end();
    }
    this.db.close();
  }
}
