// One timer for all the rounds of the parts (REQ-710): a round runs when an event of its `on` is stored, when `next` says
// that something of it is due, and at the latest `every_ms` after its last run, which repairs what a lost notice left.
// That no round hangs for ever is watched apart from this timer (rounds.ts).
import type { Kind } from './contract/events.ts';
import type { Part } from './contract/ports.ts';
import type { Rounds } from './rounds.ts';

type Round = NonNullable<Part['rounds']>[number];
/** When a round runs next and why. `deadline`: by when it has ended, else it is told as overdue. Times are those of `now`. */
export type ScheduledTask = { key: string; dueAt: number; deadline: number; reason: 'start' | 'due' | 'sweep' };
type Deps = { rounds: Rounds; fault(key: string, e: unknown): void; now?(): number };

/** Tasks this close to the one that is due are run with it, so that one wake does for both. */
const SLACK_MS = 100;

export class Scheduler {
  private readonly all = new Map<string, Round>();
  /** Those that wait. A round at work is not here: it comes back when it has ended or was let go. */
  private readonly queue = new Map<string, ScheduledTask>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private armed = Infinity;
  private stopped = false;
  /** How often the timer fired. */
  wakes = 0;

  constructor(private readonly d: Deps) {}

  private now(): number {
    return this.d.now ? this.d.now() : performance.now();
  }

  tasks(): ScheduledTask[] {
    return [...this.queue.values()];
  }

  add(key: string, round: Round): void {
    this.all.set(key, round);
    this.put(key, this.now(), 'start');
    this.arm();
  }

  /** After events were stored: what they trigger runs now, and what they made due sooner is moved up. */
  changed(kinds: ReadonlySet<Kind>): void {
    for (const [key, round] of this.all) if (round.on?.some((k) => kinds.has(k))) this.run(key);
    this.review();
  }

  /** Asks every waiting round again when something of it is due; also for what changed without an event. */
  review(): void {
    const now = this.now();
    for (const { key, dueAt } of this.tasks()) {
      const ms = this.ahead(key);
      if (ms !== undefined && now + ms < dueAt) this.put(key, now + ms, 'due');
    }
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private ahead(key: string): number | undefined {
    try {
      const ms = this.all.get(key)!.next?.();
      return ms === undefined ? undefined : Math.max(ms, SLACK_MS);
    } catch (e) {
      this.d.fault(key, e);
      return undefined;
    }
  }

  private put(key: string, dueAt: number, reason: ScheduledTask['reason']): void {
    this.queue.set(key, { key, dueAt, deadline: dueAt + this.all.get(key)!.limit_ms, reason });
  }

  private run(key: string): void {
    this.queue.delete(key);
    this.d.rounds.run(key, this.all.get(key)!, () => {
      if (this.stopped) return;
      const sweep = this.all.get(key)!.every_ms;
      const ms = this.ahead(key);
      if (ms !== undefined && ms < sweep) this.put(key, this.now() + ms, 'due');
      else this.put(key, this.now() + sweep, 'sweep');
      this.arm();
    });
  }

  private arm(): void {
    if (this.stopped) return;
    const first = Math.min(Infinity, ...this.tasks().map((t) => t.dueAt));
    if (first === this.armed) return;
    clearTimeout(this.timer);
    this.armed = first;
    if (first === Infinity) return;
    this.timer = setTimeout(() => this.wake(), Math.max(0, first - this.now()));
    this.timer.unref();
  }

  private wake(): void {
    this.wakes++;
    this.armed = Infinity;
    const until = this.now() + SLACK_MS;
    for (const t of this.tasks()) if (t.dueAt <= until) this.run(t.key);
    this.arm();
  }
}
