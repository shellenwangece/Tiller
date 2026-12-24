import { expect, test } from 'vitest';
import { settle, type Box } from './jobfx.ts';
import { MachineRoom } from './machine-room.ts';
import type { World, WorldInput } from './world.ts';

const over = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('a box that would cover another or a label moves up above it', () => {
  const label = { x: 0, y: 40, w: 50, h: 20 };
  const at = settle([{ x: 0, y: 100, w: 60, h: 40 }, { x: 30, y: 90, w: 60, h: 40 }, { x: 10, y: 45, w: 20, h: 10 }, { x: 200, y: 100, w: 60, h: 40 }], [label]);
  expect(at[0]?.y).toBe(100);
  expect(at[3]?.y).toBe(100);
  const all = [...at, label];
  expect(all.some((a, i) => all.some((b, j) => i !== j && over(a, b)))).toBe(false);
});

test('each thing of the machine room answers the pointer, and idle shows no badge', () => {
  // the drawing is not looked at here: every canvas call does nothing
  const ctx = new Proxy({ measureText: (s: string) => ({ width: s.length * 8 }) } as Record<string, unknown>, { get: (o, k) => o[k as string] ?? (() => undefined), set: () => true });
  const w = { ctx, K: 20, t: 0, reduce: false, SX: (x: number) => x * 20, SY: (_x: number, y: number, z: number) => (z - y) * 20 + 600, prism: () => undefined, ring: () => undefined, draw: () => true };
  const room = new MachineRoom(w as unknown as World);
  const heavy = (jobs: NonNullable<WorldInput['heavy']>['jobs']): WorldInput =>
    ({ stations: {}, items: [], beacons: [], heavy: { used: jobs?.length ?? 0, total: 2, label: '', queue: '', tips: ['slot 1', 'slot 2'], ...(jobs ? { jobs } : {}) } });
  const bays: [number, number, number][] = [[0, 0, 0], [20, 0, 0]];
  room.update(heavy(undefined), new Map(), new Map(), bays, () => undefined);
  room.draw();
  expect(room.shown()).toEqual([]);
  expect([room.tipAt(0, 570), room.tipAt(400, 570), room.tipAt(200, 0)]).toEqual(['slot 1', 'slot 2', undefined]);
  room.update(heavy([{ slot: 2, kind: 'unknown', tip: 'job in slot 2' }]), new Map(), new Map(), bays, () => undefined);
  room.draw();
  expect(room.shown()).toEqual(['unknown']);
  // its badge stands over the bay: at (20, 3.5, 1.9) of the plant
  expect(room.tipAt(400, 568)).toBe('job in slot 2');
  // each waiting parcel says its own call, left of the first bay; one not listed says the count
  const queue = heavy(undefined);
  Object.assign(queue.heavy as object, { queued: 3, queueTip: '3 wait', waiting: [{ kind: 'test', tip: 'first' }, { kind: 'build', tip: 'second' }] });
  room.update(queue, new Map(), new Map(), bays, () => undefined);
  room.draw();
  // parcel i stands at x = -1.6 - (i % 2) * 1.4, z = 0.6 - floor(i / 2) * 1.6
  const over = (i: number) => room.tipAt((-1.6 - (i % 2) * 1.4) * 20, (0.6 - Math.floor(i / 2) * 1.6 - 0.9) * 20 + 600);
  expect([0, 1, 2].map(over)).toEqual(['first', 'second', '3 wait']);
  // a runner that cannot be read wears its own picture, not an unknown job
  room.update({ stations: {}, items: [], beacons: [], racks: [{ id: 'r', host: 'h', state: 'unread', tip: 'GitHub cannot be read: budget' }] }, new Map(), new Map([['r', { x: 0, y: 0, z: 0 }]]), [], () => undefined);
  expect(room.shown()).toEqual(['unread']);
});
