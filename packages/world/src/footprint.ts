// why-long: the floor footprint of every thing that is drawn standing, and the one push that keeps them apart.
// Boxes are [x0, z0, x1, z1] in floor units, measured from the drawing code (stations.ts, campus.ts, world.ts) with
// the growth the world applies. The layout places with these; the layout test checks the result with the same ones.
import type { Layout, StationPlace } from './layout.ts';
import type { Model } from './stations.ts';

export type Box = [number, number, number, number];

/** Buildings and machines are drawn this much larger than their ground measures, about their own foot; people, their
 * desks and the parcels are not. */
export const GROW = 1.7;
/** Free floor between any two standing things. */
export const CLEAR = 5;
/** Free floor between a standing thing and a belt or road that is not its own. */
export const BELT_CLEAR = 2;

/** A box of ground measures as drawn: grown about its foot (default its middle). */
export function grown([x0, z0, x1, z1]: Box, fx = (x0 + x1) / 2, fz = (z0 + z1) / 2): Box {
  return [fx + GROW * (x0 - fx), fz + GROW * (z0 - fz), fx + GROW * (x1 - fx), fz + GROW * (z1 - fz)];
}
const around = (x: number, z: number, [a, b, c, d]: Box, k = 1): Box => [x + a * k, z + b * k, x + c * k, z + d * k];

/** What each station model covers, about its own point (ground measures; awnings, side belt and van included). */
const SHELL: Box = [-3, -3.1, 3, 2.6];
const MODEL: Partial<Record<Model, Box>> = { merge: [-9.5, -3.1, 3, 6.5], ship: [-8.4, -5.2, 3, 2.6], review: [-3, -3.1, 3, 3.2], yard: [-3, -3.1, 4.1, 2.6], gate: [-1.2, -3.2, 1.2, 2.6] };
export const stationBox = (m: Model | undefined, x: number, z: number): Box => around(x, z, (m && MODEL[m]) || SHELL, GROW);

/** A building on a yard lot, the gatehouse, the cage: the box and its plinth. */
export const houseFoot = ([x0, z0, x1, z1]: Box): Box => grown([x0 - 0.6, z0 - 0.6, x1 + 0.6, z1 + 0.6]);

/** A step of the release road: its building, the wing past the road and what waits in front, grown about the road. */
export function bigFoot(k: NonNullable<StationPlace['big']>['k'], [x0, z0, x1]: Box, road: number): Box {
  const front = k === 'yard' ? 4 : k === 'pad' ? 6 : 11.5;
  // the yard's flag flies past its east fence
  return grown([x0 - 1, z0 - 0.5, x1 + (k === 'yard' ? 2.5 : 1), road + front], (x0 + x1) / 2, road);
}

/** The glass room sprite's floor, at its scale. */
export const roomBox = (x: number, z: number, sc: number): Box => around(x, z, [-8.4, -5.3, 8.4, 5.3], sc * GROW);
export const tankBox = (x: number, z: number, r: number): Box => around(x, z, [-r, -r, r, r], 1.1 * GROW);
/** A chimney stands on a base block half as wide again. */
export const stackBox = (x: number, z: number, r: number): Box => around(x, z, [-r, -r, r, r], 1.5 * GROW);
/** A bench: its desk, its chair and the AI beside it (not grown). */
export const benchBox = (x: number, z: number): Box => around(x, z, [-3.2, -3.4, 3.6, 2.8]);

export const overlaps = (a: Box, b: Box, gap = 0): boolean => a[0] < b[2] + gap && b[0] < a[2] + gap && a[1] < b[3] + gap && b[1] < a[3] + gap;

export type Taken = { box: Box; gap: number };

/** How far `box` must go in the direction `(dx, dz)` (one of them ±1) to stand clear of everything taken: it is pushed
 * past whatever it would stand in, again and again. The floor has no edge, so there is always room. */
export function push(box: Box, taken: Taken[], dx: number, dz: number): number {
  let moved = 0;
  for (;;) {
    const at: Box = [box[0] + dx * moved, box[1] + dz * moved, box[2] + dx * moved, box[3] + dz * moved];
    const hit = taken.find((t) => overlaps(at, t.box, t.gap - 1e-6));
    if (!hit) return moved;
    const b = hit.box;
    moved += dx > 0 ? b[2] + hit.gap - at[0] : dx < 0 ? at[2] - (b[0] - hit.gap) : dz > 0 ? b[3] + hit.gap - at[1] : at[3] - (b[1] - hit.gap);
  }
}

/** The floor a belt or road covers, one box per straight stretch. */
export function runBoxes(pts: [number, number, number][], half: number): Box[] {
  return pts.slice(1).map((b, i) => {
    const a = pts[i] as [number, number, number];
    return [Math.min(a[0], b[0]) - half, Math.min(a[2], b[2]) - half, Math.max(a[0], b[0]) + half, Math.max(a[2], b[2]) + half] as Box;
  });
}

export type Footprint = { id: string; box: Box };

/** Everything that stands on the floor of a plant drawn as vectors. */
export function footprints(L: Layout): Footprint[] {
  const out: Footprint[] = [];
  for (const l of L.lines) for (const s of l.stations) out.push({ id: `station ${l.id}/${s.id}`, box: s.big ? bigFoot(s.big.k, s.big.box, s.big.road ?? s.at[2]) : stationBox(s.model, s.at[0] + s.slot[0], s.at[2] + s.slot[1]) });
  const big = new Set(L.lines.flatMap((l) => l.stations.flatMap((s) => (s.big ? [s.big.box.join()] : []))));
  (L.lots ?? []).forEach((l, i) => big.has(l.box.join()) || out.push({ id: `lot ${l.id} ${i}`, box: houseFoot(l.box) }));
  if (L.cage) out.push({ id: 'cage', box: houseFoot(L.cage) });
  if (L.phoneCage) out.push({ id: 'phone cage', box: houseFoot(L.phoneCage) });
  if (L.gatehouse) out.push({ id: 'gatehouse', box: houseFoot(L.gatehouse) });
  for (const [id, x, , z, sc] of L.meetings ?? []) out.push({ id: `meeting ${id}`, box: roomBox(x, z, sc) });
  (L.benchSlots ?? []).forEach((b, i) => out.push({ id: `bench ${i}`, box: benchBox(b[0], b[2]) }));
  for (const b of L.bays ?? []) out.push({ id: `bay ${b.id}`, box: b.box });
  (L.scenery ?? []).forEach((s, i) => {
    if (s.k === 'tank') out.push({ id: `tank ${i}`, box: tankBox(s.x, s.z, s.r) });
    else if (s.k === 'stack') out.push({ id: `stack ${i}`, box: stackBox(s.x, s.z, s.r) });
    else if (s.k === 'glass') out.push({ id: `glass ${i}`, box: roomBox(s.x, s.z, s.sc) });
  });
  return out;
}

// ── inside an island, platform, room or yard: one rule for where its things stand ──
export type Size = [number, number];
/** A machine's fan on its platform, about as big as the cabinet (REQ-694): where it stands from the cabinet's middle,
 * the radius of its disc, and half the side of its base. */
export const FAN = { dx: -7, dz: 0.5, r: 2.8, half: 3, top: 3 };
/** The cabinet stands this far right of the middle of its floor; the fan has the left of it. */
export const MACHINE_AT = 3;
/** What stands on a machine's platform: the unit with its fan, a runner rack with its name, a heavy-job bay. */
export const MACHINE: Size = [14, 8];
export const RACK: Size = [6.4, 8];
/** Deep enough that the job's picture and its AI stay clear of the row behind. */
export const SLOT: Size = [7, 10];
export const sizeOf = ([x0, z0, x1, z1]: Box): Size => [x1 - x0, z1 - z0];

/** The least floor that holds these rows with `gap` between everything and round the edge. */
export const need = (rows: Size[][], gap: number): Size => [
  Math.max(0, ...rows.map((r) => r.reduce((a, s) => a + s[0] + gap, gap))),
  rows.reduce((a, r) => a + Math.max(...r.map((s) => s[1])) + gap, gap),
];

/** The middle of each thing when the rows are spread evenly over the whole floor: equal gaps between the rows and to
 * both edges, and in each row equal gaps between its things and to both sides. */
export function spread([x0, z0, x1, z1]: Box, rows: Size[][]): [number, number][][] {
  const deep = rows.map((r) => Math.max(...r.map((s) => s[1])));
  const gz = (z1 - z0 - deep.reduce((a, d) => a + d, 0)) / (rows.length + 1);
  let z = z0;
  return rows.map((r, i) => {
    const gx = (x1 - x0 - r.reduce((a, s) => a + s[0], 0)) / (r.length + 1);
    const mid = z + gz + (deep[i] as number) / 2;
    z += gz + (deep[i] as number);
    let x = x0;
    return r.map((s) => {
      const at: [number, number] = [x + gx + s[0] / 2, mid];
      x += gx + s[0];
      return at;
    });
  });
}

/** `n` things of one size as rows that suit the shape of the floor. */
export function grid(box: Box, n: number, size: Size): Size[][] {
  const [w, d] = sizeOf(box);
  const fit = (room: number, s: number) => Math.max(1, Math.floor(room / (s + 1)));
  const cols = Math.min(n, fit(w, size[0]), Math.max(Math.ceil(n / fit(d, size[1])), Math.round(Math.sqrt((n * w) / d))));
  return Array.from({ length: Math.ceil(n / cols) }, (_, i) => Array.from({ length: Math.min(cols, n - i * cols) }, () => size));
}

/** The floor a zone really has: its platform is drawn this far inside the zone's box. */
export const slab = ([x0, z0, x1, z1]: Box): Box => [x0 + 2.2, z0 + 0.45, x1 - 2.2, z1 - 0.45];
