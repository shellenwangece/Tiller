// The main thread's side of the log file: sends every commit to the writer, and knows what is on the disk.
import { Worker } from 'node:worker_threads';
import type { EventRow, FromWriter, SeenRow, ToWriter } from './writer.ts';

type Batch = Exclude<ToWriter, { end: true }>;
/** Something that waits longer than this for the disk is told. */
const SLOW_MS = 60_000;
const AGAIN_MS = 1000;
const END_MS = 15_000;
/** How much may wait for the disk before new events are refused. */
export type Limit = { events: number; bytes: number };
const LIMIT: Limit = { events: 20_000, bytes: 32e6 };
/** The part of the limit that only the events of the disk alarm may use: its alert, a few pushes, its question. */
const alarmShare = (l: Limit): Limit => ({ events: Math.min(10, Math.ceil(l.events / 5)), bytes: Math.min(20_000, l.bytes / 5) });
export const sizeOf = (e: EventRow): number => e.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length : 8), 0);

export class Keeper {
  private worker: Worker;
  private n = 0;
  /** Sent and not on the disk yet, with when it was sent. They stay here so that a new thread can have them again. */
  private open: { batch: Batch; at: number; bytes: number }[] = [];
  private waiting: { n: number; done: () => void; fail: (e: Error) => void }[] = [];
  private failed: string | undefined;
  /** Writing has ended for good: the file has another writer. */
  private stopped: string | undefined;
  private ending = false;
  /** Events that came after writing had ended. They are in memory only, so they count too. */
  private lost = 0;
  /** An event was refused since the queue was last empty. */
  private refused = false;

  private limit = LIMIT;
  private constructor(private readonly file: string, take: (rows: EventRow[], seen: SeenRow[]) => void, ready: () => void, fail: (e: Error) => void) {
    this.worker = this.start(true, (m) => {
      if ('failed' in m) return fail(new Error(m.failed));
      if (!('events' in m)) return;
      take(m.events, m.seen);
      if (m.last) ready();
    }, fail);
  }
  /** Reads the whole file; `take` gets it in pieces, so that the page is served meanwhile. */
  static open(file: string, take: (rows: EventRow[], seen: SeenRow[]) => void, limit: Limit = LIMIT): Promise<Keeper> {
    return new Promise((resolve, reject) => {
      const k: Keeper = new Keeper(file, take, () => setImmediate(() => resolve(k)), reject);
      k.limit = limit;
    });
  }
  private held(): { events: number; bytes: number } {
    return this.open.reduce((a, o) => ({ events: a.events + o.batch.events.length, bytes: a.bytes + o.bytes }), { events: 0, bytes: 0 });
  }
  /** Are there events that the file does not have yet? */
  unsaved(): boolean {
    return this.stopped !== undefined || this.open.some((o) => o.batch.events.length > 0);
  }
  /** Is nothing at all on its way? */
  idle(): boolean {
    return this.open.length === 0;
  }
  /** What waits may grow to this with events that are not the disk alarm's. */
  private room(): Limit {
    const share = alarmShare(this.limit);
    return { events: this.limit.events - share.events, bytes: this.limit.bytes - share.bytes };
  }
  /**
   * May `events` more wait for the disk? `already`: those of the running transaction. `alarm`: they tell of the disk, and may
   * also use the share kept for that. Into an empty queue one batch goes whole, however large. With a writer that stopped,
   * nothing does but that share of the alarm's, once.
   */
  takes(already: EventRow[], events: number, bytes: number, alarm = false): boolean {
    if (this.stopped) return alarm && this.lost + already.length + events <= alarmShare(this.limit).events;
    const h = this.held();
    const n = h.events + already.length;
    const max = alarm ? this.limit : this.room();
    const yes = n === 0 || (n + events <= max.events && h.bytes + already.reduce((a, e) => a + sizeOf(e), 0) + bytes <= max.bytes);
    if (!yes && !alarm) this.refused = true;
    return yes;
  }

  private start(read: boolean, first?: (m: FromWriter) => void, fail?: (e: Error) => void): Worker {
    const w = new Worker(new URL('./writer.ts', import.meta.url), { workerData: { file: this.file, read } });
    let up = !read;
    w.on('message', (m: FromWriter) => {
      if (!up) {
        if ('events' in m && m.last) {
          up = true;
          w.unref(); // from now on it holds the process only while something waits
        }
        first?.(m);
      } else this.hear(m);
    });
    w.once('error', (e) => {
      if (!up) fail?.(e instanceof Error ? e : new Error(String(e)));
      this.down(e instanceof Error ? e.message : String(e));
    });
    w.once('exit', () => {
      if (this.ending || this.stopped || !up || w !== this.worker) return;
      // it died: a new one gets everything that was not confirmed
      this.down(this.failed ?? 'the writer ended');
      setTimeout(() => {
        if (this.ending) return;
        this.worker = this.start(false);
        if (this.open.length) this.worker.ref();
        for (const o of this.open) this.worker.postMessage(o.batch);
      }, AGAIN_MS).unref();
    });
    if (!read) w.unref();
    return w;
  }
  private down(why: string): void {
    this.failed = why;
    const all = this.waiting;
    this.waiting = [];
    for (const w of all) w.fail(new Error(`not on the disk: ${why}`));
  }
  /** What will never be in the file goes to the journal in full, so that none of it is lost without a word. */
  private refuse(events: EventRow[]): void {
    for (const e of events) console.error(`event not written: ${JSON.stringify(e)}`);
  }
  private hear(m: FromWriter): void {
    if ('conflict' in m) {
      this.stopped = m.conflict;
      console.error(`the log has stopped: ${m.conflict}`);
      for (const o of this.open) this.refuse(o.batch.events);
      this.open = [];
      this.down(m.conflict);
      return void this.worker.unref();
    }
    if ('failed' in m) return this.down(m.failed);
    if (!('done' in m)) return;
    this.failed = undefined;
    this.open = this.open.filter((o) => o.batch.n > m.done);
    if (!this.open.length) this.refused = false;
    const now = this.waiting.filter((w) => w.n <= m.done);
    this.waiting = this.waiting.filter((w) => w.n > m.done);
    for (const w of now) w.done();
    if (!this.open.length && !this.ending) this.worker.unref();
  }

  send(events: EventRow[], seen: SeenRow[]): void {
    if (this.stopped) {
      this.lost += events.length;
      return this.refuse(events);
    }
    const batch = { n: ++this.n, events, seen };
    this.open.push({ batch, at: Date.now(), bytes: events.reduce((n, e) => n + sizeOf(e), 0) });
    this.worker.ref();
    this.worker.postMessage(batch);
  }
  stored(): Promise<void> {
    const n = this.n;
    if (this.stopped) return Promise.reject(new Error(`not on the disk: ${this.stopped}`));
    if (!this.open.length) return Promise.resolve();
    return new Promise((done, fail) => void this.waiting.push({ n, done, fail }));
  }
  trouble(): string | undefined {
    if (this.stopped) return `the log is not written: ${this.stopped}. New entries are refused`;
    const h = this.held();
    const full = this.refused || h.events >= this.room().events || h.bytes >= this.room().bytes;
    if (full) return `the log is not written and new entries are refused: ${h.events} wait for the disk${this.failed ? ` (${this.failed})` : ''}`;
    if (this.failed) return `the log is not written: ${this.failed}`;
    const s = this.open[0] ? Math.round((Date.now() - this.open[0].at) / 1000) : 0;
    return s * 1000 > SLOW_MS ? `the log waits for the disk for ${s} s` : undefined;
  }
  /** Writes what waits and closes the file. */
  async end(): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    const gone = new Promise<void>((resolve) => void this.worker.once('exit', () => resolve()));
    this.worker.ref();
    this.worker.postMessage({ end: true } satisfies ToWriter);
    const limit = setTimeout(() => void this.worker.terminate(), END_MS);
    await gone;
    clearTimeout(limit);
  }
}
