// @vitest-environment happy-dom
import { SPRITES_1X, SPRITES_2X, World, multiLineLayout, type WorldInput } from '@tiller/world';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let frame: FrameRequestCallback | undefined;
let now = 0;
beforeEach(() => {
  // no drawing here: every call on the canvas answers with something that takes any further call
  const pen: unknown = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : pen), set: () => true, apply: () => pen });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => ((frame = f), 1));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const walk = (frames = 200) => {
  for (let i = 0; i < frames; i++) frame?.((now += 100));
};

type Inside = { figures: Map<string, { carry?: string; bye?: unknown; path: unknown[]; to: number[]; e: { x: number; z: number } }>; crates: Map<string, unknown> };

test('a verifier whose card is done while it still runs keeps the parcel at the desk, then takes it away (REQ-655)', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'accept', kind: 'lens' }, { id: 'done', kind: 'done' }] });
  const world = new World(document.body.appendChild(document.createElement('div')), { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  const inside = world as unknown as Inside;
  const verifier = { id: 'v', role: 'verifier', kind: 'review' as const, tool: 'claude' as const, state: 'work' as const, card: 'REQ-1', station: 'a/accept', nocard: '', title: '' };
  const input = (over: Partial<WorldInput>): WorldInput => ({ stations: {}, items: [], beacons: [], workers: [verifier], ...over });

  world.update(input({ items: [{ id: 'REQ-1', station: 'a/accept', holder: 'ai' }] }));
  walk();
  const desk = { ...inside.figures.get('v')!.e };

  // passed: the card left the plant, its AI has not ended
  const { station: _, ...still } = verifier;
  world.update(input({ workers: [still] }));
  walk();
  const f = inside.figures.get('v')!;
  expect([f.e.x, f.e.z]).toEqual([desk.x, desk.z]);
  expect(f.carry).toBe('REQ-1');
  expect(inside.crates.has('REQ-1')).toBe(true);

  // the AI ends: it walks to the end of the line with the parcel, then leaves; both are gone after that
  world.update(input({ workers: [] }));
  walk(1);
  expect(f.bye).toBeDefined();
  expect(f.carry).toBe('REQ-1');
  expect(inside.crates.has('REQ-1')).toBe(true);
  walk();
  expect(inside.figures.size).toBe(0);
  expect(inside.crates.size).toBe(0);
  world.destroy();
});

test('a worker whose tests hold a heavy slot goes with its parcel to the machine, not to the test room', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'check', kind: 'check' }, { id: 'accept', kind: 'lens' }, { id: 'staging', kind: 'deploy' }], machines: [{ id: 'pc', runners: 0, heavy: 4 }] });
  const world = new World(document.body.appendChild(document.createElement('div')), { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  const inside = world as unknown as Inside;
  const worker = { id: 'w', role: 'builder', kind: 'build' as const, tool: 'claude' as const, state: 'work' as const, card: 'REQ-1', station: 'a/work', testing: 'testing', nocard: '', title: '' };
  world.update({ stations: {}, items: [{ id: 'REQ-1', station: 'a/work', holder: 'ai' }], beacons: [], workers: [worker], heavy: { used: 1, total: 4, label: '', queue: '', jobs: [{ slot: 2, kind: 'test', card: 'REQ-1' }] } });
  walk();
  const { e, carry } = inside.figures.get('w')!;
  // the parcel rides to that machine, and the worker stands beside it there
  const parcel = (inside.crates.get('REQ-1') as { e: { x: number; z: number } }).e;
  expect(Math.hypot(e.x - parcel.x, e.z - parcel.z)).toBeLessThan(5);
  expect(carry).toBeUndefined();
  world.destroy();
});

test('a builder takes the parcel of its card to its desk and keeps it there while it works', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'done', kind: 'done' }] });
  const world = new World(document.body.appendChild(document.createElement('div')), { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  const inside = world as unknown as Inside;
  const builder = { id: 'w', role: 'builder', kind: 'build' as const, tool: 'claude' as const, state: 'work' as const, card: 'REQ-1', station: 'a/work', nocard: '', title: '' };
  const input = { stations: {}, items: [{ id: 'REQ-1', station: 'a/work', holder: 'ai' as const }], beacons: [], workers: [builder] };

  world.update(input);
  walk();
  world.update(input);
  walk();
  const { e, carry } = inside.figures.get('w')!;
  const parcel = (inside.crates.get('REQ-1') as { e: { x: number; z: number } }).e;
  const desk = layout.benchSlots![0]!;
  expect(Math.hypot(e.x - desk[0], e.z - desk[2])).toBeLessThan(3);
  expect(carry).toBe('REQ-1');
  expect(Math.hypot(parcel.x - e.x, parcel.z - e.z)).toBeLessThan(3);
  world.destroy();
});

test('a parcel under the pointer says which card it is', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'done', kind: 'done' }] });
  const host = document.body.appendChild(document.createElement('div'));
  const world = new World(host, { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  world.update({ stations: {}, items: [{ id: 'REQ-1', station: 'a/work', holder: 'ai', tip: 'REQ-1 a title' }], beacons: [], workers: [], heavy: { used: 1, total: 4, label: '', queue: '', jobs: [{ slot: 1, kind: 'test', card: 'REQ-1', tip: 'slot 1' }] } });
  walk();
  const inside = world as unknown as { crates: Map<string, { e: { x: number; y: number; z: number } }>; SX(x: number, y: number, z: number): number; SY(x: number, y: number, z: number): number; scale(): number };
  const { e } = inside.crates.get('REQ-1')!;
  const s = inside.scale();
  const at = { clientX: inside.SX(e.x, e.y, e.z) * s, clientY: inside.SY(e.x, e.y, e.z) * s, bubbles: true };
  host.querySelector('.tw-root')!.dispatchEvent(new MouseEvent('pointermove', at));
  const tip = host.querySelector<HTMLElement>('.tw-tip')!;
  expect([tip.hidden, tip.textContent]).toEqual([false, 'REQ-1 a title\nslot 1']);
  world.destroy();
});

test('whoever works on a card carries its parcel or stands beside it, also a verifier and a meeting', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'accept', kind: 'lens' }, { id: 'done', kind: 'done' }] });
  const world = new World(document.body.appendChild(document.createElement('div')), { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  const inside = world as unknown as Inside;
  const one = { role: 'verifier', tool: 'claude' as const, state: 'work' as const, card: 'REQ-1', nocard: '', title: '' };
  // the parcel waits at another station than the desk the verifier belongs to
  const workers = [{ ...one, id: 'v', kind: 'review' as const, station: 'a/accept' }, { ...one, id: 'm', kind: 'build' as const, meeting: true }];
  world.update({ stations: {}, items: [{ id: 'REQ-1', station: 'a/work', holder: 'ai' }], beacons: [], workers });
  walk();
  const parcel = (inside.crates.get('REQ-1') as { e: { x: number; z: number } }).e;
  for (const id of ['v', 'm']) {
    const { e } = inside.figures.get(id)!;
    expect(Math.hypot(e.x - parcel.x, e.z - parcel.z)).toBeLessThan(5);
  }
  world.destroy();
});

test('the coordinator stands beside the parcel of the card it acted on last', () => {
  const layout = multiLineLayout({ lines: [{ id: 'a' }], stations: [{ id: 'work', kind: 'work' }, { id: 'done', kind: 'done' }] });
  const world = new World(document.body.appendChild(document.createElement('div')), { layout, sprites: { 1: SPRITES_1X, 2: SPRITES_2X }, assetBase: '/' });
  const inside = world as unknown as Inside;
  const lead = { id: 'c', role: 'coordinator', kind: 'lead' as const, tool: 'claude' as const, state: 'work' as const, visits: 'REQ-1', nocard: '', title: '' };
  world.update({ stations: {}, items: [{ id: 'REQ-1', station: 'a/work', holder: 'ai' }], beacons: [], workers: [lead] });
  walk(400);
  const parcel = (inside.crates.get('REQ-1') as { e: { x: number; z: number } }).e;
  const { e, carry } = inside.figures.get('c')!;
  expect(Math.hypot(e.x - parcel.x, e.z - parcel.z)).toBeLessThan(5);
  expect(carry).toBeUndefined();
  world.destroy();
});
