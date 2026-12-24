// REQ-707: random events, then what the dispatcher starts from, what the pages draw and what the alerts judge by are held
// against each other. All three come from decide.ts; this keeps a second calculation from growing beside it.
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import type { Effects, Settings } from '../contract/ports.ts';
import { Dispatcher } from '../work/dispatch.ts';
import { bucketOf } from './buckets.ts';
import { boardOf, idleNow, type Machine } from './decide.ts';
import { EventLog } from './log.ts';
import { placesOf } from './places.ts';
import { event, one, START } from './testing/random.ts';

const NOW = '2026-02-01T00:00:00.000Z';

const shape = fc.record({
  events: fc.array(one, { minLength: 1, maxLength: 80, size: 'max' }),
  ceiling: fc.integer({ min: 0, max: 4 }),
  at_once: fc.integer({ min: 0, max: 4 }),
  mem_gb: fc.constantFrom(1, 64),
  disk_gb: fc.constantFrom(1, 500),
  only: fc.boolean(),
});

test('after any events the pages, the dispatch and the alerts say the same', () => {
  fc.assert(fc.property(shape, (x) => {
    const log = new EventLog(':memory:', { now: () => NOW });
    log.append(...[...START, ...x.events.map(event)]);
    const first = log.one('SELECT card FROM queue')?.card;
    const settings = { drive: { mode: 'drive', ceiling: x.ceiling, min_mem_gb: 4, min_disk_gb: 40, ...(x.only && first ? { only: [String(first)] } : {}) }, repos: [], tools: [{ id: 'claude-code', at_once: x.at_once }] } as unknown as Settings;
    const machine: Machine = { mem_gb: x.mem_gb, disk_gb: x.disk_gb };
    const effects = { mode: 'live' } as Effects;
    const workers = { lacking: () => () => undefined, refusals: new Map() } as never;
    const board = new Dispatcher({ log, effects, settings, workers, machine: () => machine, now: () => NOW, uptime: () => 0, rest_ms: 60_000, fault: () => undefined });
    const env = { log, settings, effects, attempts: { board, refusal: () => undefined } };

    const room = boardOf(env).room();
    const next = boardOf(env).next();
    const startable = next.filter((n) => !n.why);
    const starts = startable.slice(0, room.places);

    // what a page calls free, the dispatcher can fill; a block leaves no place free anywhere
    expect(room.free).toBeLessThanOrEqual(room.places);
    expect(room.free).toBeLessThanOrEqual(room.seats);
    if (room.blocks.length) expect([room.free, room.places]).toEqual([0, 0]);

    const idle = idleNow(env, { goingIsFree: true });
    expect(idle.free).toBe(room.empty);
    // an alert only where the dispatcher would start somebody now
    if (idle.idle) {
      expect(room.blocks).toEqual([]);
      expect(starts.length).toBeGreaterThan(0);
    } else if (!x.only && starts.length && room.seats > 0) expect.unreachable('a start is due and nothing calls the factory idle');

    // a card a page shows as queued is one the dispatcher has in its queue and does not refuse for another card's sake
    const queued = new Set(next.map((n) => n.card));
    for (const p of placesOf(log, settings).values()) {
      const list = bucketOf(p, NOW, env.attempts, settings.drive.only).list;
      if (list === 'queued') expect(queued).toContain(p.key);
      if (queued.has(p.key) && next.find((n) => n.card === p.key)?.why?.code === 'not_in_only') expect(list).not.toBe('queued');
    }
    void log.close();
  }), { seed: 707, numRuns: 100 });
});
