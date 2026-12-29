import { expect, test } from 'vitest';
import { EventLog } from './log.ts';

test('kept: the same rows until an event is stored or a second is over', () => {
  let now = '2026-01-02T00:00:00.100Z';
  const log = new EventLog(':memory:', { now: () => now });
  const read = (): readonly unknown[] => log.kept('SELECT card FROM queue');
  log.append({ kind: 'card', card: 'A-1', data: { by: 'person' } });
  const first = read();
  expect(first).toEqual([]);
  now = '2026-01-02T00:00:00.900Z';
  expect(read()).toBe(first);
  log.append({ kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'works', by: 'person' } });
  expect(read()).toEqual([{ card: 'A-1' }]);
  const second = read();
  now = '2026-01-02T00:00:01.000Z';
  expect(read()).not.toBe(second);
});

test('derived: the same until an event of its kinds is stored or taken back, or what it was told differs', () => {
  const log = new EventLog(':memory:', { now: () => '2026-01-02T00:00:00.000Z' });
  let made = 0;
  const read = (also?: string): number => log.derived('cards', ['card'], () => ++made, also);
  const card = (key: string): number => log.append({ kind: 'card', card: key, data: { by: 'person' } });
  expect([read(), read()]).toEqual([1, 1]);
  log.append({ kind: 'field', card: 'A-1', ref: 'title', data: { value: 'x', by: 'person' } });
  expect(read()).toBe(1);
  card('A-1');
  expect([read(), read()]).toEqual([2, 2]);
  expect(() => log.alone(() => {
    card('A-2');
    expect(read()).toBe(3);
    throw new Error('taken back');
  })).toThrow();
  expect(read()).toBe(4);
  card('A-3');
  expect([read(), read('other'), read('other')]).toEqual([5, 6, 6]);
});

// without the index each look at `hold` reads every `hold` word of every card: seconds on a record of some weeks
test('the words of a card are found by kind, ref and card', () => {
  const log = new EventLog(':memory:', { now: () => '2026-01-02T00:00:00.000Z' });
  const plan = log.all('EXPLAIN QUERY PLAN SELECT * FROM hold_word').map((r) => String(r.detail));
  expect(plan.filter((d) => d.includes('event_ref_card') && d.includes('card=?')).length).toBeGreaterThan(0);
});
