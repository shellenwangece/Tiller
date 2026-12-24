// The clock of the main process. A machine's clock can be set wrong, set right again, or stand still while the machine sleeps, and
// nothing here can tell which it was. So a jump is not followed at once: time goes on at its own pace, and the machine's clock is
// taken over when it has said the same for a quarter of an hour. Until then no wait ends and no alert lights because of a jump; after
// a sleep waits end up to that much later. In which order things happened never rests on this clock alone: see EventLog.
import type { Clock } from '../contract/ports.ts';

/** Smaller steps are the usual setting right by the network. */
const STEP_MS = 5_000;
export const HOLD_MS = 15 * 60_000;

export class SteadyClock implements Clock {
  private base: number;
  private from: number;
  /** A jump that is not taken over yet: how far off the machine's clock is, and since when (steady). */
  private jump: { by: number; since: number } | undefined;

  /** `wall`: the machine's clock. `steady`: milliseconds that only run forward, at the right pace. */
  constructor(private readonly wall = (): number => Date.now(), private readonly steady = (): number => performance.now()) {
    [this.base, this.from] = [wall(), steady()];
  }
  now(): string {
    const at = this.steady();
    const own = this.base + (at - this.from);
    const off = this.wall() - own;
    if (Math.abs(off) <= STEP_MS) this.jump = undefined;
    else if (!this.jump || Math.abs(this.jump.by - off) > STEP_MS) this.jump = { by: off, since: at };
    if (this.jump && at - this.jump.since < HOLD_MS) return new Date(own).toISOString();
    this.jump = undefined;
    [this.base, this.from] = [own + off, at];
    return new Date(this.base).toISOString();
  }
  /** How far the machine's clock is from ours, while we do not follow it. */
  get off(): number {
    return this.jump?.by ?? 0;
  }
}
