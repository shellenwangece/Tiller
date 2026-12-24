// Wait for a condition instead of a fixed time (REQ-418): a sleep that is long enough on a quiet machine is too short
// on a loaded one.
import { WAIT_TIMEOUT } from './timeouts.ts';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Resolves once `cond` holds. Throws with `what` after WAIT_TIMEOUT. */
export async function waitFor(cond: () => boolean | Promise<boolean>, what = String(cond)): Promise<void> {
  const end = Date.now() + WAIT_TIMEOUT;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`waited ${WAIT_TIMEOUT / 1000} s for: ${what}`);
    await sleep(20);
  }
}
