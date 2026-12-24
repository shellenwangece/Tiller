import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import { SteadyClock } from './clock.ts';
import { EventLog } from './log.ts';

const HOUR = 3_600_000;
const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 2, 9);
const REPO = 'acme/web';
const sha = (c: string): string => c.repeat(40);

/** A machine whose clock can be set, and a log on it. */
function machine(wrong = 0) {
  let ran = 0;
  let off = wrong;
  const clock = new SteadyClock(() => T0 + ran + off, () => ran);
  const log = new EventLog(':memory:', clock);
  const pull = (state: 'open' | 'merged', head = 'a', merge = 'b'): EventIn => ({ kind: 'pull', ref: `${REPO}#1`, data: { repo: REPO, state, head: sha(head), base: 'dev', branch: 'a-1-1', cards: ['A-1'], ...(state === 'merged' ? { merge: sha(merge) } : {}) } });
  log.append({ kind: 'setting', ref: `repo:${REPO}`, data: { by: 'tiller', value: { local: false, production: null, test_site: null } } }, { kind: 'card', card: 'A-1', data: { by: 'person' } }, { kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'works', by: 'person' } });
  return {
    clock, log,
    pass: (ms: number) => void (ran += ms),
    /** How far the machine's clock is off from now on. */
    set: (ms: number) => void (off = ms),
    now: () => (Date.parse(clock.now()) - T0) / MIN,
    /** What a look at GitHub does: it tells the true time of what happened, `ago` before now. */
    look: (e?: EventIn, ago = 5_000) => {
      const after = log.notBefore('github');
      const at = new Date(T0 + ran - ago).toISOString();
      log.seen({ ref: 'github', asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true });
      if (e) log.append({ ...e, at: [at, after].sort()[1] as string });
    },
    lease: (n: number) => void log.append({ kind: 'lease', card: 'A-1', ref: `w${n}`, data: { role: 'build', by: 'tiller' } }),
    end: (n: number) => void log.append({ kind: 'lease_end', card: 'A-1', ref: `w${n}`, data: { how: 'handed_over' } }),
    judge: (pass: boolean, merge = 'b') => void log.append({ kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: [sha(merge)], verify: 'works', pass, runner: 'agent', clauses: [] } }),
    state: () => log.one('SELECT state FROM card')?.state,
    queue: () => log.all('SELECT role FROM queue').map((r) => r.role),
    labels: () => log.all('SELECT label FROM label').map((r) => r.label),
    pull,
  };
}
type M = ReturnType<typeof machine>;

/** Built, merged, refused, built again, merged, accepted; `jump` happens at step `when`. */
function life(m: M, when: number, jump: (m: M) => unknown): unknown[] {
  const seen: unknown[] = [];
  const steps: (() => void)[] = [
    () => m.lease(1), () => m.look(m.pull('open')), () => m.end(1), () => m.look(m.pull('merged')), () => m.judge(false),
    () => m.lease(2), () => m.look(m.pull('open', 'c')), () => m.end(2), () => m.look(m.pull('merged', 'c', 'd')), () => m.judge(true, 'd'),
  ];
  steps.forEach((step, i) => {
    if (i === when) jump(m);
    m.pass(20_000);
    m.look();
    m.pass(20_000);
    step();
    seen.push(m.state());
  });
  return seen;
}
const RIGHT = ['working', 'working', 'to_merge', 'to_verify', 'to_start', 'working', 'working', 'to_merge', 'to_verify', 'done'];

const JUMPS: [string, (m: M) => unknown][] = [
  ['an hour ahead', (m: M) => m.set(HOUR)], ['an hour back', (m: M) => m.set(-HOUR)], ['ahead and back again', (m: M) => (m.set(HOUR), m.now(), m.pass(30_000), m.look(), m.set(0))],
  ['back and ahead again', (m: M) => (m.set(-HOUR), m.now(), m.pass(30_000), m.look(), m.set(0))], ['ahead for an hour, as after a sleep', (m: M) => (m.set(HOUR), m.pass(16 * MIN), m.now())],
];
test.each(JUMPS)('the clock goes %s at any step: the card goes the same way', (_name, jump) => {
  for (let when = 0; when < RIGHT.length; when++) expect([when, life(machine(), when, jump)]).toEqual([when, RIGHT]);
});
test.each([['ahead', HOUR], ['behind', -HOUR]])('started an hour %s, and put right at any step', (_name, wrong) => {
  for (let when = 0; when <= RIGHT.length; when++) expect([when, life(machine(wrong), when, (m) => m.set(0))]).toEqual([when, RIGHT]);
});

test('a wait ends when its time has passed, not when a clock is set', () => {
  const wait = (m: M): void => void m.log.append({ kind: 'wait', card: 'A-1', data: { by: 'person', until: new Date(T0 + 30 * MIN).toISOString() } });
  for (const jump of [HOUR, -HOUR]) {
    const m = machine();
    wait(m);
    expect(m.labels()).toEqual(['not_before']);
    m.pass(25 * MIN - 1);
    m.set(jump);
    expect([m.now() < 26, m.labels(), m.queue()]).toEqual([true, ['not_before'], []]);
    m.pass(4 * MIN);
    expect(m.labels()).toEqual(['not_before']);
    // due while the clock is still off: it ends then, neither at the jump nor an hour late
    m.pass(2 * MIN);
    expect([m.labels(), m.queue()]).toEqual([[], ['build']]);
    m.set(0);
    expect(m.labels()).toEqual([]);
  }
});

test('started with a clock that stands far from the last event: a wait does not end because of that', async () => {
  const file = join(makeTemp('clock-start'), 'log.db');
  const at = (min: number) => ({ now: () => new Date(T0 + min * MIN).toISOString() });
  const first = await EventLog.open(file, at(0));
  first.append({ kind: 'card', card: 'A-1', data: { by: 'person' } }, { kind: 'wait', card: 'A-1', data: { by: 'person', until: new Date(T0 + 30 * MIN).toISOString() } });
  await first.close();
  const labels = async (start: number, ...looks: number[]): Promise<number[]> => {
    let min = start;
    const log = await EventLog.open(file, { now: () => at(min).now() });
    const seen = looks.map((m) => ((min = m), log.all(`SELECT label FROM label WHERE label = 'not_before'`).length));
    await log.close();
    return seen;
  };
  // an hour ahead, put right after five minutes or not at all; and a start two minutes after the last event
  expect(await labels(60, 60, 65, 74, 76)).toEqual([1, 1, 1, 0]);
  expect(await labels(2, 2, 29, 31)).toEqual([1, 1, 0]);
});

test('a clock that goes on saying the same is followed after a quarter of an hour; small steps at once', () => {
  const m = machine();
  m.set(2_000);
  expect(m.now()).toBeCloseTo(2 / 60, 5);
  m.set(HOUR);
  for (let i = 0; i < 14; i++) {
    m.now();
    m.pass(MIN);
  }
  expect(m.now()).toBeLessThan(15);
  expect(m.clock.off).toBeGreaterThan(HOUR - 5_000);
  m.pass(2 * MIN);
  m.now();
  expect(m.now()).toBeGreaterThan(75);
  // and back: what we do ourselves still stands after all we did before
  m.lease(1);
  m.set(0);
  m.now();
  m.pass(16 * MIN);
  m.now();
  expect(m.now()).toBeLessThan(40);
  m.end(1);
  expect(m.state()).toBe('to_start');
});
