// REQ-710: one timer for all rounds. Each runs on its events or when it is due, the sweep repairs a lost notice.
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import type { Part } from './contract/ports.ts';
import { newHome } from './front/testing/stand.ts';
import { start, type Makers } from './main.ts';
import { partOf } from './outside/index.ts';
import { Reader } from './outside/outside.ts';
import { Rounds } from './rounds.ts';
import { Scheduler } from './schedule.ts';
import { EventLog } from './state/log.ts';
import { makeState } from './state/part.ts';
import { makeWork } from './work/index.ts';

type Round = NonNullable<Part['rounds']>[number];

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'performance'] }));
afterEach(() => void vi.useRealTimers());

const scheduler = (overdue: string[] = []): Scheduler =>
  new Scheduler({ rounds: new Rounds({ now: () => new Date().toISOString(), fault: (_, e) => { throw e; }, overdue: (k) => overdue.push(k), closing: () => false }), fault: (_, e) => { throw e; } });
const task = (more: Partial<Round>, ran: () => void): Round => ({ name: 't', every_ms: 600_000, limit_ms: 1_000, run: ran, ...more });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test('a task runs at the start, on its events and when it is due; a lost notice is repaired by the sweep', async () => {
  const s = scheduler();
  let ran = 0;
  let due: number | undefined;
  s.add('a', task({ on: ['pull'], next: () => due }, () => void ran++));
  await pass(1);
  expect(ran).toBe(1);

  s.changed(new Set(['card']));
  await pass(1_000);
  expect(ran).toBe(1);
  s.changed(new Set(['pull']));
  await pass(1);
  expect(ran).toBe(2);

  due = 5_000;
  s.review();
  expect(s.tasks()).toMatchObject([{ key: 'a', reason: 'due' }]);
  expect(s.tasks()[0]!.deadline - s.tasks()[0]!.dueAt).toBe(1_000);
  await pass(4_000);
  expect(ran).toBe(2);
  await pass(1_100);
  expect(ran).toBe(3);

  // nobody tells of anything any more
  due = undefined;
  await pass(5_000);
  expect([ran, s.tasks()[0]!.reason]).toEqual([4, 'sweep']);
  await pass(599_000);
  expect(ran).toBe(4);
  await pass(1_000);
  expect(ran).toBe(5);
  s.stop();
});

test('a run that never ends is told after its limit and the task comes again (REQ-701)', async () => {
  // the limit counts the ticks of outside/loop.ts, which run on the real clock
  vi.useRealTimers();
  const overdue: string[] = [];
  const s = scheduler(overdue);
  let ran = 0;
  s.add('a', task({ every_ms: 50, limit_ms: 100 }, () => (++ran === 1 ? (new Promise<never>(() => undefined) as never) : undefined)));
  await vi.waitFor(() => expect([overdue, ran > 1]).toEqual([['a'], true]), { timeout: 10_000 });
  s.stop();
});

test('the rounds of the parts wake an idle Tiller far less often than each on its own clock did', async () => {
  vi.useRealTimers();
  const home = newHome();
  const makers: Makers = { work: (o) => makeWork(o), state: (env) => makeState(env), outside: (env) => {
    const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: 'here' });
    return { outside: reader, part: partOf(env, reader) };
  } };
  const rounds = new Map<string, Round>();
  const running = await start({
    home, factory: { id: 'f1', name: 'demo', dir: join(home, 'factories/f1') }, port: 0, version: 'test', makers,
    tune: (key, r) => (rounds.set(key, r), { ...r, run: () => undefined }),
  });
  // nothing is in the log: no round has anything due
  const idle = [...rounds].map(([key, r]) => [key, r, r.next?.()] as const);
  await running.close();
  expect(idle.filter(([, , next]) => next !== undefined).map(([key]) => key)).toEqual([]);

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'performance'] });
  const s = scheduler();
  for (const [key, r] of rounds) s.add(key, { ...r, next: () => undefined, run: () => undefined });
  await pass(60 * 60_000);
  s.stop();
  // before, each round had a timer: files 15 s, dispatch 5 s, update 3 s and so on came to 3312 wakes in an hour
  expect(s.wakes).toBeLessThan(150);
});

test('what is due follows the log: a worker or a card in the queue, a wait, an effect without an end', async () => {
  const log = new EventLog(join(makeTemp('tiller-schedule-'), 'log.db'), { now: () => new Date().toISOString() });
  try {
    const { part } = makeWork({ home: makeTemp('tiller-schedule-'), clock: { now: () => new Date().toISOString() }, log, outside: { ask: () => Promise.reject(new Error('none')), alive: () => undefined }, settings: { timezone: 'UTC', repos: [], tools: [], drive: { mode: 'off', ceiling: 1 }, work: {} } as never, mode: 'live', url: '', fault: (_, e) => { throw e; } });
    const next = (name: string) => part.rounds!.find((r) => r.name === name)!.next!();
    expect([next('dispatch'), next('effects')]).toEqual([undefined, undefined]);
    log.append({ kind: 'effect', ref: 'x', data: { kind: 'phone.push', phase: 'asked', args: {} } });
    expect(next('effects')).toBe(30_000);
    log.append({ kind: 'card', card: 'A-1', data: { by: 'tiller', kind: 'card' } }, { kind: 'wait', card: 'A-1', data: { by: 'tiller', until: new Date(Date.now() + 3_600_000).toISOString(), note: '' } });
    expect(next('dispatch')).toBeGreaterThan(3_500_000);
    log.append({ kind: 'lease', card: 'A-1', ref: 'a1', data: { role: 'build', by: 'tiller' } });
    expect(next('dispatch')).toBe(5_000);
  } finally {
    log.close();
  }
});
