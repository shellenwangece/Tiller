import { REPEATABLE, Unsure, type Doer, type EffectKind, type EffectResult, type Effects, type Log, type Observed, type Observer } from '../contract/ports.ts';
import type { Stored } from '../contract/events.ts';
import { loop } from '../outside/loop.ts';

const LOOK_LIMIT_MS = 10 * 60_000;
/** An effect at work so long is told, and again each time as long. A landing alone may take four hours (land.ts). */
const AT_WORK_MS = 60 * 60_000;
const LONG = new Set<EffectKind>(['branch.land', 'release.production', 'clean']);
const LONG_MS = 5 * 60 * 60_000;
/** So long not known; then the coordinator hears of it, once. */
const TELL_AFTER_MS = 30 * 60_000;
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 2000);

/** The only way out of Tiller. What is asked is stored before it is done, so after a crash nothing is done a second time. */
export class EffectPort implements Effects {
  private readonly running = new Map<string, Promise<EffectResult>>();
  private readonly doers = new Map<EffectKind, Doer>();
  private readonly observers = new Map<EffectKind, Observer>();

  constructor(private readonly log: Log, readonly mode: 'live' | 'withheld', private readonly now: () => string = () => new Date().toISOString(), private readonly lookMs = LOOK_LIMIT_MS, private readonly atWorkMs?: number) {}

  register(doers: Partial<Record<EffectKind, Doer>>, observers: Partial<Record<EffectKind, Observer>> = {}): void {
    for (const [kind, doer] of Object.entries(doers)) this.doers.set(kind as EffectKind, doer);
    for (const [kind, observer] of Object.entries(observers)) this.observers.set(kind as EffectKind, observer);
  }

  ask(kind: EffectKind, id: string, args: Record<string, unknown>, card = ''): Promise<EffectResult> {
    const going = this.running.get(id);
    if (going) return going;
    const last = this.log.latest('effect', { ref: id }) as Stored<'effect'> | undefined;
    const open = last?.data.phase === 'asked' || last?.data.phase === 'unsure';
    if (last && !open) return Promise.resolve({ id, phase: last.data.phase as EffectResult['phase'], result: last.data.result });
    const ended = (phase: EffectResult['phase'], result: Record<string, unknown>): EffectResult => {
      this.store(kind, id, card, phase, phase === 'withheld' ? args : {}, result);
      return { id, phase, result };
    };
    if (this.mode === 'withheld') {
      // the history of a copy: what the live Tiller left open is neither looked up nor done from here
      return Promise.resolve(open ? { id, phase: 'unsure', result: {} } : ended('withheld', {}));
    }
    // asked by a Tiller that ended before it saw the result, or sent without an answer: how far it came is looked up
    if (open && !REPEATABLE.has(kind)) return this.keep(kind, id, this.lookUp(kind, id, card, args));
    const unstored = !open && !this.store(kind, id, card, 'asked', args);
    const done = this.perform(kind, id, card, () => this.doing(kind, args));
    return this.keep(kind, id, unstored ? done.then((r) => ({ ...r, unstored })) : done);
  }

  /** What `settle` has to look at. */
  open(): Record<string, unknown>[] {
    if (this.mode !== 'live') return [];
    const open = this.log.all(`SELECT ref, card, data ->> 'kind' AS kind FROM (SELECT ref, card, data, max(pos) AS pos FROM event WHERE kind = 'effect' GROUP BY ref)
      WHERE data ->> 'phase' IN ('asked', 'unsure') ORDER BY pos`);
    return open.filter((r) => !this.running.has(String(r.ref)));
  }

  /** Every effect that has no end and is not at work here: looked up, or done when that does no harm. */
  settle(): Promise<EffectResult[]> {
    return Promise.all(this.open().map((r) => {
      const id = String(r.ref);
      const args = this.asked(id)?.data.args ?? {};
      return this.ask(String(r.kind) as EffectKind, id, args, r.card ? String(r.card) : '');
    }));
  }

  /**
   * One at work over its limit is told, not let go: beside the one that hangs a second would do it twice. It holds up no
   * other (`settle` passes it by); how far it came is looked up after the next start.
   */
  private keep(kind: EffectKind, id: string, work: Promise<EffectResult>): Promise<EffectResult> {
    const ms = this.atWorkMs ?? (LONG.has(kind) ? LONG_MS : AT_WORK_MS);
    let off = (): void => undefined;
    const watch = (n: number): void => {
      off = loop.limit(ms, () => {
        this.log.append({ kind: 'self', ref: 'stuck', data: { text: `effects/${kind}: ${id} is at work over ${(n * ms) / 1000} s; it is not done a second time` } });
        watch(n + 1);
      });
    };
    watch(1);
    const kept = work.finally(() => {
      off();
      this.running.delete(id);
    });
    this.running.set(id, kept);
    return kept;
  }

  private asked(id: string): Stored<'effect'> | undefined {
    return (this.log.events('effect', { ref: id }) as Stored<'effect'>[]).findLast((e) => e.data.phase === 'asked');
  }

  /**
   * False: the log refused it, and it is a push to the phone, which goes out all the same: it may be what tells that the log
   * refuses, and to ring twice does no harm. Everything else is not done unless it is stored.
   */
  private store(kind: EffectKind, id: string, card: string, phase: 'asked' | EffectResult['phase'], args: Record<string, unknown> = {}, result: Record<string, unknown> = {}): boolean {
    try {
      this.log.append({ kind: 'effect', card, ref: id, data: { kind, phase, args, result } });
      return true;
    } catch (e) {
      if (kind !== 'phone.push') throw e;
      console.error(`effects/${kind}: ${id} ${phase}; not stored: ${said(e)}`);
      return false;
    }
  }

  private async doing(kind: EffectKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const doer = this.doers.get(kind);
    if (!doer) throw new Error(`nobody does ${kind}`);
    // on the disk first: a Tiller that dies now must find that it was asked
    // the phone does not wait: a disk that is full or stands is what it has to tell, and to ring twice does no harm.
    // The others wait until nothing does: they read the log and may write files of it.
    if (kind !== 'phone.push') await this.onDisk();
    return doer(args);
  }

  private async onDisk(): Promise<void> {
    do await this.log.stored(); while (this.log.unsaved());
  }

  private async perform(kind: EffectKind, id: string, card: string, work: () => Promise<Record<string, unknown>>): Promise<EffectResult> {
    let phase: EffectResult['phase'] = 'done';
    let result: Record<string, unknown>;
    try {
      result = await work();
    } catch (e) {
      if (e instanceof Unsure) return this.unsure(kind, id, card, e.message);
      [phase, result] = ['failed', { error: said(e) }];
    }
    return this.store(kind, id, card, phase, {}, result) ? { id, phase, result } : { id, phase, result, unstored: true };
  }

  private async lookUp(kind: EffectKind, id: string, card: string, args: Record<string, unknown>): Promise<EffectResult> {
    const asked = this.asked(id);
    const observer = this.observers.get(kind);
    if (!observer) return this.unsure(kind, id, card, `nobody can look up ${kind}`);
    const seen = await this.look(kind, id, () => observer(asked?.data.args ?? args, asked?.at ?? this.now()));
    switch (seen.is) {
      case 'carry_on':
        // what is left reads the log: not before that is on the disk; while it cannot be, this stays open
        try {
          await this.onDisk();
        } catch {
          return { id, phase: 'unsure', result: {} };
        }
        return this.perform(kind, id, card, seen.run);
      case 'running':
        return this.unsure(kind, id, card, 'it is still at work');
      case 'unknown':
        return this.unsure(kind, id, card, seen.why);
      default: {
        const result = seen.is === 'done' ? seen.result : { error: seen.is === 'failed' ? seen.error : 'not done: Tiller ended before it happened' };
        this.store(kind, id, card, seen.is, {}, result);
        return { id, phase: seen.is, result };
      }
    }
  }

  /** A lookup only reads, so one that never returns can be let go: it is told, and the next round looks again. */
  private look(kind: EffectKind, id: string, read: () => Promise<Observed>): Promise<Observed> {
    return new Promise((resolve) => {
      const off = loop.limit(this.lookMs, () => {
        const why = `the lookup of ${id} ran over its limit of ${this.lookMs / 1000} s; it was let go`;
        resolve({ is: 'unknown', why });
        // refused by a full queue for the disk it must not end Tiller: this runs in a timer
        try {
          this.log.append({ kind: 'self', ref: 'stuck', data: { text: `effects/${kind}: ${why}` } });
        } catch (e) {
          console.error(`effects/${kind}: ${why}; not stored: ${said(e)}`);
        }
      });
      void read()
        .catch((e: unknown): Observed => ({ is: 'unknown', why: said(e) }))
        .then((seen) => {
          off();
          resolve(seen);
        });
    });
  }

  /** Written when it is new; who has to know hears of one that stays so. */
  private unsure(kind: EffectKind, id: string, card: string, why: string): EffectResult {
    const result = { why: why.slice(0, 2000) };
    if (this.log.latest('effect', { ref: id })?.data.phase !== 'unsure') this.store(kind, id, card, 'unsure', {}, result);
    const at = this.asked(id)?.at;
    if (at && Date.parse(this.now()) - Date.parse(at) > TELL_AFTER_MS) {
      const src = `unsure:${id}`;
      this.log.appendIfNew({ kind: 'message', card, ref: src, src, data: { by: 'tiller', kind: 'message', text: `${kind} (${id}), asked ${at}: not known whether it happened, ${why.slice(0, 300)}. It is not done again; look outside.` } });
    }
    return { id, phase: 'unsure', result };
  }
}
