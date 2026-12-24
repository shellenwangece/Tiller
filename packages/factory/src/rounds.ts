// Runs the tasks that come again and again: never twice at the same time, and none for ever. One that runs longer than its
// limit is told and let go, so that the next one runs. A promise cannot be ended from outside: what hangs stays, and if it
// wakes after all it goes on beside the newer one, which the log and the ids of the effects have to bear.
import { loop } from './outside/loop.ts';

export type Task = { limit_ms: number; run(): Promise<void> | void };
export type Stand = { started_at?: string; ok_at?: string; overdue: number };
type Deps = { now(): string; fault(key: string, e: unknown): void; overdue(key: string, text: string): void; closing(): boolean };

/** One task on its own clock, where there are no parts. Returns how to stop it. */
export function every(key: string, every_ms: number, task: Task, overdue: (key: string, text: string) => void): () => void {
  let stopped = false;
  const rounds = new Rounds({ now: () => new Date().toISOString(), fault: (k, e) => console.error(`${k}: ${String(e)}`), overdue, closing: () => stopped });
  const timer = setInterval(() => rounds.run(key, task), every_ms);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export class Rounds {
  private readonly stands = new Map<string, Stand>();
  private readonly busy = new Map<string, symbol>();
  private readonly again = new Set<string>();
  // plain Node runs this file in the HTTP thread: no parameter properties
  private readonly d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  get running(): number {
    return this.busy.size;
  }
  stand(key: string): Stand | undefined {
    return this.stands.get(key);
  }

  /** `done`: called when this key is free again and no further run of it waits. */
  run(key: string, task: Task, done?: () => void): void {
    if (this.d.closing()) return;
    if (this.busy.has(key)) return void this.again.add(key);
    const mine = Symbol();
    this.busy.set(key, mine);
    const stand = this.stands.get(key) ?? { overdue: 0 };
    this.stands.set(key, stand);
    stand.started_at = this.d.now();
    const free = (): void => {
      this.busy.delete(key);
      if (this.again.delete(key)) setImmediate(() => this.run(key, task, done));
      else done?.();
    };
    // counts only the time this process ran: a machine that slept or stalls does not make a round late
    const off = loop.limit(task.limit_ms, () => {
      if (this.busy.get(key) !== mine || this.d.closing()) return;
      stand.overdue += 1;
      this.d.overdue(key, `started ${stand.started_at}, last success ${stand.ok_at ?? 'none since the start'}, over its limit of ${task.limit_ms / 1000} s (${stand.overdue} times since the start); it was let go`);
      free();
    });
    void (async () => task.run())()
      .then(() => {
        if (this.busy.get(key) === mine) stand.ok_at = this.d.now();
      })
      .catch((e: unknown) => void (this.d.closing() || this.d.fault(key, e)))
      .finally(() => {
        off();
        if (this.busy.get(key) === mine) free();
      });
  }
}
