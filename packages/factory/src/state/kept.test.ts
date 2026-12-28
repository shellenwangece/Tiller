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

// without the index each look at `hold` reads every `hold` word of every card: seconds on a record of some weeks
test('the words of a card are found by kind, ref and card', () => {
  const log = new EventLog(':memory:', { now: () => '2026-01-02T00:00:00.000Z' });
  const plan = log.all('EXPLAIN QUERY PLAN SELECT * FROM hold_word').map((r) => String(r.detail));
  expect(plan.filter((d) => d.includes('event_ref_card') && d.includes('card=?')).length).toBeGreaterThan(0);
});
