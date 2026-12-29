// Which list a card stands in, and so its one word on every page (`CARD_WORD`). `ai` has a living worker. `queued` (排队): a
// worker can be started on it as soon as a place is free. `ci`, `merge`, `deploy`, `ship`: written, and somewhere in the
// pipeline. `step` (等条件): another card, an event, or a machine that has to be well again first. `machine` has a time that is still
// to come. What has no next step of the machine stands in `stuck` (待协调), with why: the coordinator has it. A card that
// waits too long in `step`, `queued` or `stuck` is alerted: alerts/alarms.ts.
import type { Shown } from '@tiller/protocol';
import type { Cards } from './cards.ts';
import { refusedBy } from './decide.ts';
import type { Place } from './places.ts';

/** Refusals to start that are tried again by themselves. Any other needs a change to the settings or the worktree. */
const RETRIED = new Set(['tool_full', 'start_failed', 'not_ready', 'no_browser', 'machine_away']);
const PIPE: Partial<Record<string, Shown>> = { checks_on_head: 'ci', landing: 'ci', staging_batch: 'deploy', production: 'release', backmerge: 'release', release: 'release' };
/** Waiting on the machine's side: all of these are looked at when a card waits too long. */
export const WAITING: readonly Shown[] = ['queued', 'ci', 'merge', 'deploy', 'ship', 'step'];
export type Bucket = { list: Shown; waits?: Place['waits'] };

/** `refused`: the cards no worker can be started on, as decide.ts says it. `free`: places nobody has taken. */
export function bucketOf(p: Place, now: string, refused: ReadonlyMap<string, string>, free = 0): Bucket {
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
    // only another card is a condition; checks, a landing, the test site and a release come by themselves: 排队 (user, 2026-12-28)
    if (why === 'cards') return as('step');
    // the pipeline, one list for each place where a card can be stuck in it (user, 2026-12-28)
    if (why && why !== 'worker' && why !== 'verify') return as(PIPE[why] ?? 'step');
    const code = refused.get(p.key);
    // 排队 is waiting for a place (user, 2026-12-29): with one free for it, its worker is being started
    if (!code) return as((p.waits?.place ?? Infinity) <= free ? 'ai' : 'queued');
    return as(code === 'tool_full' || code === 'yields' ? 'queued' : RETRIED.has(code) ? 'step' : 'stuck', { ...p.waits, why: code });
  }
  // a time that has passed is the coordinator's to look at; without any time nobody ever looks
  if (shown === 'machine') return !p.waits?.at ? as('stuck', { for: 'no_time' }) : p.waits.at > now ? as('machine') : as('stuck', { for: 'wait_due', at: p.waits.at });
  if (shown === 'none' && (why === 'failed' || why === 'no_clauses')) return as('stuck');
  return as(shown);
}

/** The open cards with their lists. */
export const bucketsOf = (c: Cards): [Place, Bucket][] => {
  const refused = refusedBy(c.board);
  const free = c.board.room().places;
  return c.open().map((p) => [p, bucketOf(p, c.now, refused, free)]);
};

/** Every card that was not dropped, with its list: what a view says of a card comes from here and nowhere else. */
export const standsOf = (c: Cards): Map<string, Bucket> => {
  const refused = refusedBy(c.board);
  const free = c.board.room().places;
  return new Map(c.list().map((p) => [p.key, bucketOf(p, c.now, refused, free)]));
};
