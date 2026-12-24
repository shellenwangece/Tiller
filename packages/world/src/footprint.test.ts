import { describe, expect, test } from 'vitest';
import { footprints, overlaps, push } from './footprint.ts';
import { multiLineLayout, type MultiLineInput } from './layouts/multi-line.ts';

const gated = [
  { id: 'intake', kind: 'intake' },
  { id: 'work', kind: 'work' },
  { id: 'pr', kind: 'review' },
  { id: 'merge', kind: 'merge' },
  { id: 'staging', kind: 'deploy' },
  { id: 'accept', kind: 'accept' },
  { id: 'gate', kind: 'gate', release: 'gate' },
  { id: 'main', kind: 'main', release: 'base' },
  { id: 'cloud', kind: 'cloud', release: 'ci' },
  { id: 'launch', kind: 'launch', release: 'none' },
  { id: 'prod', kind: 'prod', release: 'probe' },
  { id: 'done', kind: 'done' },
];
const plain = gated.filter((s) => !s.release && s.kind !== 'gate');
const long = [...'abcdefghij'].map((id) => ({ id, kind: 'build' }));
const machines = [{ id: 'pc', runners: 5, heavy: 8 }, { id: 'ci-1', runners: 2 }, { id: 'ci-2', runners: 2 }];

const cases: Record<string, MultiLineInput> = {
  'one line, nothing connected': { lines: [{ id: 'a' }], stations: plain },
  'release road, a busy yard': { lines: [{ id: 'web' }, { id: 'phone' }], stations: gated, machines, benches: 30, meetings: 8, services: 12 },
  'production hall with no road': { lines: [{ id: 'web' }], stations: [...plain, { id: 'gate', kind: 'gate' }], machines, services: 3, prod: true },
  'longer lines beside the campus': { lines: [{ id: 'web' }, { id: 'x' }, { id: 'y' }, { id: 'l', stations: long }], stations: gated, services: 1 },
  'longer line first': { lines: [{ id: 'l', stations: long }, { id: 'web' }], stations: gated, machines, services: 5 },
};

describe('buildings never stand in each other (REQ-691)', () => {
  test.each(Object.entries(cases))('%s: no two footprints meet', (_, input) => {
    const all = footprints(multiLineLayout(input));
    expect(all.length).toBeGreaterThan(3);
    const hits = all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlaps(a.foot, b.foot)).map((b) => `${a.id} × ${b.id}`));
    expect(hits).toEqual([]);
  });

  test('every group of services has its building, however many', () => {
    const L = multiLineLayout({ lines: [{ id: 'a' }], stations: plain, services: 40 });
    expect(L.lots!.filter((l) => l.id === 'svc').length).toBeGreaterThanOrEqual(40);
  });

  test('a building is pushed past all that stand in its way', () => {
    expect(push([0, 0, 2, 2], [[1, 0, 5, 2], [5.5, 0, 8, 2]], 0)).toBeCloseTo(8.01);
    expect(push([0, 0, 2, 2], [[3, 0, 5, 2]], 0)).toBe(0);
  });
});
