// Which list a card stands in, and so its one word on every page (`CARD_WORD`). `ai` has a living worker. `queued` (排队): a
// worker can be started on it as soon as a place is free. `step` (等条件): none can yet, and Tiller or the AI brings what it
// waits for (other cards, checks, a landing, the test site, a machine that is well again). `machine` has a time that is still
// to come. What has no next step of the machine stands in `stuck` (待协调), with why: the coordinator has it. A card that
// waits too long in `step`, `queued` or `stuck` is alerted: alerts/alarms.ts.
import type { Shown } from '@tiller/protocol';
import type { Attempts } from '../contract/ports.ts';
import type { Cards } from './cards.ts';
import type { Place } from './places.ts';

/** Refusals to start that are tried again by themselves. Any other needs a change to the settings or the worktree. */
const RETRIED = new Set(['tool_full', 'start_failed', 'not_ready', 'no_browser', 'machine_away']);
export type Bucket = { list: Shown; waits?: Place['waits'] };

export function bucketOf(p: Place, now: string, attempts: Partial<Pick<Attempts, 'refusal'>>, only?: readonly string[]): Bucket {
  const as = (list: Shown, waits = p.waits): Bucket => ({ list, ...(waits ? { waits } : {}) });
  if (p.done_at) return { list: p.state === 'to_release' ? 'release' : 'done' };
  if (p.holder === 'none' && !p.begun) return as('backlog');
  // 等时间 holds what goes on at a time only; whatever else the factory has on its side goes on by itself and stands in 排队
  const shown = p.holder === 'machine' && p.waits?.for !== 'wait' ? 'queued' : p.holder;
  const why = p.waits?.for;
  if (shown === 'queued') {
    // a pull request, a run or a deploy ends it by itself; past its time somebody has to look why it is not there
    if (why === 'event') return p.waits?.at && p.waits.at <= now ? as('stuck', { for: 'wait_due', at: p.waits.at }) : as('step');
    // a head is reviewed once: Tiller has no next step for one that did not pass
    if (why === 'awaits_parked') return as('stuck');
    if (why === 'coordinator') return p.review_failed ? as('stuck', { for: 'review_failed' }) : as('stuck');
    // only an open card holds another: a dropped or missing one is no wait (states.sql, 'after')
    if (why !== 'worker' && why !== 'verify') return as('step');
    const code = only && !only.includes(p.key) ? 'not_in_only' : attempts.refusal?.(p.key, why === 'verify' ? 'verify' : 'build');
    // a full tool is a full place: the card waits its turn like any other
    if (!code || code === 'tool_full') return as('queued');
    return as(RETRIED.has(code) ? 'step' : 'stuck', { ...p.waits, why: code });
  }
  // a time that has passed is the coordinator's to look at; without any time nobody ever looks
  if (shown === 'machine') return !p.waits?.at ? as('stuck', { for: 'no_time' }) : p.waits.at > now ? as('machine') : as('stuck', { for: 'wait_due', at: p.waits.at });
  if (shown === 'none' && (why === 'failed' || why === 'no_clauses')) return as('stuck');
  return as(shown);
}

/** The open cards with their lists. */
export const bucketsOf = (c: Cards): [Place, Bucket][] => c.open().map((p) => [p, bucketOf(p, c.now, c.attempts, c.settings.drive.only)]);

/** Every card that was not dropped, with its list: what a view says of a card comes from here and nowhere else. */
export const standsOf = (c: Cards): Map<string, Bucket> => new Map(c.list().map((p) => [p.key, bucketOf(p, c.now, c.attempts, c.settings.drive.only)]));
