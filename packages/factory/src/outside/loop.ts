// Limits that count only the time this process was running, so a busy or sleeping machine makes nothing look late.
// Plain Node runs this file in the HTTP thread too: no TypeScript that has to be compiled.
const TICK = 250;
/** How far behind this process was. One timer, never stopped by the readings it judges. */
class Loop {
  private last = performance.now();
  private spent = 0;
  private readonly marks: { at: number; late: number }[] = [];
  private readonly waits = new Set<{ until: number; stop: () => void }>();
  constructor() {
    setInterval(() => this.tick(), TICK).unref();
  }
  tick(now = performance.now()): void {
    const late = now - this.last - TICK;
    if (late > 500) this.marks.push({ at: now, late });
    while (this.marks[0] && this.marks[0].at < now - 600_000) this.marks.shift();
    // a stall counts as one tick: the answers that came during it are read before the next one
    this.spent += Math.min(now - this.last, 2 * TICK);
    this.last = now;
    for (const w of this.waits) if (this.spent >= w.until) w.stop();
  }
  /** The longest stall since `start` (performance.now), in ms. */
  since(start: number): number {
    return Math.round(Math.max(0, performance.now() - this.last - TICK, ...this.marks.filter((m) => m.at >= start).map((m) => m.late)));
  }
  /** Calls `stop` after `ms` in which this process was running. Returns how to call it off. */
  limit(ms: number, stop: () => void): () => void {
    const w = { until: this.spent + ms, stop: () => (this.waits.delete(w), stop()) };
    this.waits.add(w);
    return () => void this.waits.delete(w);
  }
}
export const loop = new Loop();
