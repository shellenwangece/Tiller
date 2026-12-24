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

type Inside = { figures: Map<string, { carry?: string; bye?: unknown; e: { x: number; z: number } }>; crates: Map<string, unknown> };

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
