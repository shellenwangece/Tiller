// A layout places a factory's stations in the world (data §5 lines, arranged): positions, the belt route,
// the baked ground plate. Layout and look only: what a station shows always comes from the views.
import type { Model } from './stations.ts';

export type Vec3 = [number, number, number];

export type StationPlace = {
  /** Station id of the factory definition (data §5), e.g. "intake", "work". */
  id: string;
  /** Building sprite kind (k-<kind>; g-<kind> when the station is not open yet). */
  kind: string;
  at: Vec3;
  /** Where parcels queue, relative to `at`. */
  slot: [number, number];
  /** Not open yet (a ghost station, e.g. a deploy target not connected). */
  ghost?: boolean;
  /** Drawn as this model, standing on its belt (stations.ts); without one, the sprite of `kind` beside the belt. */
  model?: Model;
  /** Its number on the route (the chip shows it); default: its index on the longest line plus one. */
  n?: number;
  /** A release step drawn big: a building in the place of its sprite (depot = main, hangar = cloud build, hall = production, yard = done) or a launch pad. `box` = [x0, z0, x1, z1]. */
  big?: { k: 'depot' | 'hangar' | 'pad' | 'hall' | 'yard'; road?: number; box: [number, number, number, number] };
};

export type LinePlace = {
  id: string;
  /** Line colour (chips, crates; the belt stripe when the floor is drawn as vectors). */
  css: string;
  /** Crate sprite of this line's parcels (default crate0). */
  crate?: string;
  sc: number;
  stations: StationPlace[];
  /** Belt route: station indexes and corner points. */
  path: (number | Vec3)[];
  /** The release road: it carries the verified batch, not items; its chips are numbered like the main line's. */
  road?: boolean;
  /** False: the line has no test station, so its AIs stay where they are while tests run. */
  testRoom?: boolean;
};

/**
 * A line's test site in the drawing: its deploy step is the one place. The acceptance steps are done there, so they
 * stand in no place of their own (`desks`), and `builds` make the image the site is deployed with. Undefined: the line
 * has no test site.
 */
/** A line that ends at an app store: it builds in the cloud and has no release gate. */
export const isStoreLine = (stations: readonly { kind: string }[]): boolean => stations.some((s) => s.kind === 'cloud') && !stations.some((s) => s.kind === 'gate');

export function testSteps(stations: readonly { id: string; kind: string; release?: unknown }[]): { test: string; desks: string[]; builds: string[] } | undefined {
  const own = stations.filter((s) => !s.release);
  const test = own.find((s) => s.kind === 'deploy')?.id;
  return test ? { test, desks: own.filter((s) => s.kind === 'accept').map((s) => s.id), builds: own.filter((s) => s.kind === 'build').map((s) => s.id) } : undefined;
}

export type Camera ={ tx: number; tz: number; zoom: number; sh: number };

/** A floor area of the plate: its sign and the box a view frames ([x0, z0, x1, z1]). */
export type ZonePlace = { id: string; label: string; box: [number, number, number, number]; sign?: Vec3; /** Floor colour when the floor is drawn as vectors (no plate); also the legend swatch. */ color?: string; /** Platform height when the floor is drawn as vectors (default 0.5). */ lift?: number };

/** Vector scenery of a layout drawn without a plate: raised blocks, tanks, posts, back walls. `ghost` = translucent (not connected). */
export type Scenery =
  | { k: 'box'; x0: number; z0: number; x1: number; z1: number; y0?: number; h: number; top: string; glow?: string; ghost?: boolean }
  | { k: 'tank'; x: number; z: number; r: number; h: number; top: string; band?: string; ghost?: boolean }
  | { k: 'stack'; x: number; z: number; r: number; h: number; /** Where its plume starts in its cycle. */ ph: number }
  | { k: 'pipe'; x0: number; x1: number; z: number }
  /** An empty glass room. */
  | { k: 'glass'; x: number; z: number; sc: number }
  | { k: 'post'; x: number; z: number; h: number; tip: string }
  | { k: 'wall'; x0: number; z0: number; x1: number; z1: number; h: number; inset: string };

/** A named camera view: the zones it frames ("all" frames the whole plate). */
export type ViewPlace = { id: string; label: string; zones: string[] | 'all'; /** Floors it does not frame, whose labels stay all the same where they are in the picture. */ keep?: string[]; /** Frame this floor box instead of what stands in the zones. */ box?: [number, number, number, number] };

export type Layout = {
  /** Name of the baked ground plate sprite (belts are part of it); empty: floors and belts are drawn as vectors. */
  plate: string;
  home: Camera;
  lines: LinePlace[];
  /** Extra props: [sprite, x, y, z, scale]. */
  props: [string, number, number, number, number][];
  zones?: ZonePlace[];
  views?: ViewPlace[];
  /** Machine room: where each connected machine stands (one machine per slot, in order). */
  machineSlots?: Vec3[];
  machineScale?: number;
  rackScale?: number;
  /** One meeting room per line: [line id, x, y, z, scale]. */
  meetings?: [string, number, number, number, number][];
  /** Machine room: one platform per physical machine; its unit and one rack per CI runner of it stand on it. */
  bays?: { id: string; box: [number, number, number, number]; machine: Vec3; racks: Vec3[]; /** Where on the belt the machine works on a parcel; the next ones stand after it. */ dock: Vec3 }[];
  scenery?: Scenery[];
  /** Accepted work goes on by itself: the gate's barrier is not the amber one that waits for a person. */
  auto?: boolean;
  /** Belt stretches that several lines share: drawn over them with no line's colour. */
  shared?: Vec3[][];
  /** The release gate: where its beacon points (a barrier across the belts stands there). */
  release?: Vec3;
  /** The west block: one bench per live AI session, in order. */
  benchSlots?: Vec3[];
  /** The plot beside a machine where the AIs that wait for CI stand, and where waiting heavy calls queue: x0, z0, x1, z1. */
  waitBay?: [number, number, number, number];
  /** Heavy-job bays of the machine room, one per slot. */
  heavySlots?: Vec3[];
  /** The frame of the accepted cards that wait for a release, beside the release road. */
  cage?: [number, number, number, number];
  /** The frame of what the app store lacks, at the end of the phone app's line (REQ-725). */
  phoneCage?: [number, number, number, number];
  /** Where the batch tray of the release gate stands. */
  tray?: Vec3;
  /** Where the entrance sign stands: the colour key of the lamps, racks and places (REQ-375). */
  legend?: Vec3;
  /** One sign per line at the head of its belt: [line id, x, y, z]. */
  lineSigns?: [string, number, number, number][];
  /** Where connected sites and services stand (the right-hand platforms): `zone` is the platform id, slots fill in order. */
  equipSlots?: { zone: string; at: Vec3 }[];
  /**
   * Building lots of the yard ([x0, z0, x1, z1]): `site:staging` (a test site with no test step on the floor),
   * `site:prod` (production hall), `svc` (one building per group of connected services, in order). A lot stays
   * empty floor until a fact fills it.
   */
  lots?: { id: string; box: [number, number, number, number] }[];
  /** Plain roads (no steps on them): from the release gate to the production hall. */
  roads?: Vec3[][];
  /** The gatehouse of the release gate (lit while a release waits for you). */
  gatehouse?: [number, number, number, number];
  /** Walkers leave their bench along this z (the aisle between the benches and the belts). */
  aisleZ?: number;
};

export type ResolvedLine = LinePlace & { pts: Vec3[]; cum: number[]; sd: number[]; len: number };

export function resolveLine(L: LinePlace): ResolvedLine {
  const pts = L.path.map((p) => (typeof p === 'number' ? ((L.stations[p] as StationPlace).at as Vec3) : p));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec3;
    const b = pts[i] as Vec3;
    cum.push((cum[i - 1] as number) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const sd: number[] = [];
  L.path.forEach((p, i) => {
    if (typeof p === 'number') sd[p] = cum[i] as number;
  });
  return { ...L, pts, cum, sd, len: cum[cum.length - 1] as number };
}

/** The point at distance `d` along a route. */
export function along(L: ResolvedLine, d: number): Vec3 {
  const { pts, cum } = L;
  d = Math.max(0, Math.min(cum[cum.length - 1] as number, d));
  let k = 1;
  while (k < cum.length - 1 && (cum[k] as number) < d) k++;
  const c0 = cum[k - 1] as number;
  const f = (d - c0) / ((cum[k] as number) - c0 || 1);
  const a = pts[k - 1] as Vec3;
  const b = pts[k] as Vec3;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** How far along a route a floor point lies; undefined: the route does not pass it. */
export function distAt(L: ResolvedLine, p: Vec3): number | undefined {
  for (let i = 1; i < L.pts.length; i++) {
    const a = L.pts[i - 1] as Vec3;
    const b = L.pts[i] as Vec3;
    const before = Math.hypot(p[0] - a[0], p[2] - a[2]);
    if (Math.abs(before + Math.hypot(b[0] - p[0], b[2] - p[2]) - Math.hypot(b[0] - a[0], b[2] - a[2])) < 1e-6) return (L.cum[i - 1] as number) + before;
  }
  return undefined;
}

/** Where a station's building stands (its position plus its slot offset). */
export function spot(L: LinePlace, s: number): Vec3 {
  const t = L.stations[s] as StationPlace;
  return [t.at[0] + t.slot[0], t.at[1], t.at[2] + t.slot[1]];
}
