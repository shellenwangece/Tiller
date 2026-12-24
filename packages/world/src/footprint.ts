// The ground each building takes (REQ-691): what is drawn of it on the floor plus clear floor round it. No two may
// meet; the floor has no edge, so a layout pushes a building on until it is free.
import type { Layout, StationPlace } from './layout.ts';
import type { Model } from './stations.ts';

/** [x0, z0, x1, z1] on the floor. */
export type Foot = [number, number, number, number];

/** Buildings are drawn this much larger than their ground measures, about their own foot. */
export const GROW = 1.7;
/** Clear floor round a building; two neighbours keep twice this between them. */
export const PAD = 1;

const grow = ([x0, z0, x1, z1]: Foot, x: number, z: number): Foot => [x + (x0 - x) * GROW, z + (z0 - z) * GROW, x + (x1 - x) * GROW, z + (z1 - z) * GROW];
const pad = ([x0, z0, x1, z1]: Foot): Foot => [x0 - PAD, z0 - PAD, x1 + PAD, z1 + PAD];
const union = (a: Foot, b: Foot): Foot => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** A block that stands on a box (lot, gatehouse, cage): the box and its plinth. */
export const blockFoot = ([x0, z0, x1, z1]: Foot): Foot => pad(grow([x0 - 0.35, z0 - 0.35, x1 + 0.35, z1 + 0.35], (x0 + x1) / 2, (z0 + z1) / 2));

/** A big building of the release road: its house (with the crates and tanks in front of it) and its half over the road. */
export function bigFoot(k: NonNullable<StationPlace['big']>['k'], [x0, z0, x1, z1]: Foot, road: number): Foot {
  const x = (x0 + x1) / 2;
  const front = k === 'depot' || k === 'hangar' || k === 'hall' ? 11.7 : 0.35;
  const house = grow([x0 - 0.55, z0 - 0.45, x1 + 0.55, z1 + front], x, (z0 + z1) / 2);
  return pad(union(house, grow([x0 - 0.55, road - 9, x1 + 0.55, road + 5.2], x, road + 3.5)));
}

/** Station models that reach past the common house (stations.ts), from where they stand. */
const MODEL_FOOT: Partial<Record<Model, Foot>> = { gate: [-1.2, -3.2, 1.2, 2.6], ship: [-8.4, -5.2, 2.9, 2.35], review: [-2.9, -3.1, 2.9, 3.2] };
const HOUSE: Foot = [-2.9, -3.1, 2.9, 2.35];

export function stationFoot(s: StationPlace): Foot {
  const [x, z] = [s.at[0] + s.slot[0], s.at[2] + s.slot[1]];
  const [a, b, c, d] = (s.model && MODEL_FOOT[s.model]) || HOUSE;
  return pad(grow([x + a, z + b, x + c, z + d], x, z));
}

/** A meeting room (its sprite stands on 17 by 11 at scale 1). */
export const meetingFoot = (x: number, z: number, sc: number): Foot => pad(grow([x - 8.5 * sc, z - 5.5 * sc, x + 8.5 * sc, z + 5.5 * sc], x, z));

export const tankFoot = (x: number, z: number, r: number): Foot => pad(grow([x - r, z - r, x + r, z + r], x, z));

export const overlaps = (a: Foot, b: Foot): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** How far `f` has to go east (`axis` 0) or south (`axis` 1) to be clear of every taken footprint. */
export function push(f: Foot, taken: readonly Foot[], axis: 0 | 1): number {
  const at: Foot = [...f];
  let moved = 0;
  for (let hit = taken.find((t) => overlaps(at, t)); hit; hit = taken.find((t) => overlaps(at, t))) {
    const d = hit[axis + 2]! - at[axis]! + 0.01;
    at[axis] += d;
    at[axis + 2]! += d;
    moved += d;
  }
  return moved;
}

/** Every building of a layout drawn as vectors. A machine's platform is one: what stands on it belongs to it. */
export function footprints(L: Layout): { id: string; foot: Foot }[] {
  const out: { id: string; foot: Foot }[] = [];
  const add = (id: string, foot: Foot) => out.push({ id, foot });
  const big = new Set<string>();
  for (const l of L.lines)
    for (const s of l.stations) {
      if (s.big) big.add(s.big.box.join());
      add(`${l.id}/${s.id}`, s.big ? bigFoot(s.big.k, s.big.box, s.at[2]) : stationFoot(s));
    }
  // a lot that is a big building's own box is that building, not a second one
  L.lots?.forEach((l, i) => (big.has(l.box.join()) ? undefined : add(`${l.id}#${i}`, blockFoot(l.box))));
  for (const b of L.bays ?? []) add(`bay:${b.id}`, pad(b.box));
  if (L.gatehouse) add('gatehouse', blockFoot(L.gatehouse));
  if (L.cage) add('cage', blockFoot(L.cage));
  for (const [id, x, , z, sc] of L.meetings ?? []) add(id, meetingFoot(x, z, sc));
  L.scenery?.forEach((s, i) => (s.k === 'tank' ? add(`tank#${i}`, tankFoot(s.x, s.z, s.r)) : undefined));
  return out;
}
