// why-long: one floor plan (columns, rows, machine room, west block, release gate, scenery) placed from one set of numbers.
// A layout for a factory with several lines (c34 look): one row and one complete belt per line, stations of the
// same step stand in one column across the lines, the check stations side by side, a machine room on the route right
// after them with one platform per machine on the belt (its runners and heavy slots on it), the release gate as a barrier across every belt,
// and a west block with one bench per live AI session and one room per open meeting. Built from data (lines,
// stations, runners, sessions, meetings), so nothing here names a real project. Floors and belts are vectors (no
// baked plate), so the plant can take any number of lines, benches and rooms: the floor grows with them.
// Nothing stands in anything else: the stations set the column and row pitch by their footprints, and every free
// thing is pushed until it is clear of all placed before it (footprint.ts).
import { isStoreLine, resolveLine, testSteps,type Layout, type LinePlace, type Scenery, type StationPlace, type Vec3, type ZonePlace } from '../layout.ts';
import { modelOf } from '../stations.ts';
import { bigFoot, BELT_CLEAR, benchBox, CLEAR, GROW, grown, houseFoot, grid, MACHINE, MACHINE_AT, need, overlaps, push, RACK, roomBox, sizeOf, SLOT, spread, runBoxes, stackBox, stationBox, tankBox, type Box, type Size, type Taken } from '../footprint.ts';

/** Line colours and the sprite colour variant of each (c34 bake: base blue, violet, mint, amber, red). */
export const LINE_COLORS: { css: string; variant: string; crate: string }[] = [
  { css: '#2f62e0', variant: '', crate: 'crate0' },
  { css: '#8a63e6', variant: '-8a63e6', crate: 'crate1' },
  { css: '#1fa77e', variant: '-35d0a2', crate: 'crate2' },
  { css: '#d9a520', variant: '-f2c94c', crate: 'crate0' },
  { css: '#e5484d', variant: '-e5484d', crate: 'crate1' },
];

/** Station kind (data §5) to building sprite (its name still sets the tag's height and tests' view of the kind). */
const SPRITE: Record<string, string> = { intake: 'desk', ready: 'desk', work: 'arm', review: 'gate', check: 'scan', merge: 'split', build: 'scan', deploy: 'chamber', accept: 'lens', gate: 'gate', main: 'split', cloud: 'scan', launch: 'chamber', prod: 'chamber', backmerge: 'split', done: 'finish' };
export const spriteOf = (kind: string) => SPRITE[kind] ?? 'scan';

/** Floor zone of a station kind after the machine room: id, label, colour, lift. */
const ZONE_OF: Record<string, [string, string, string, number]> = {
  merge: ['merged', '合并', '#a98fe0', 0.6],
  // the test site's floor has no name of its own: its station says it
  build: ['staging', '', '#7fb6e8', 0.7],
  deploy: ['staging', '', '#7fb6e8', 0.7],
  accept: ['accept', '验收台', '#f0be55', 0.5],
  gate: ['release', '放行门', '#f59a23', 0.3],
  main: ['ship', '云端', '#e7a3c4', 0.55],
  cloud: ['ship', '云端', '#e7a3c4', 0.55],
  launch: ['ship', '云端', '#e7a3c4', 0.55],
  prod: ['prod', '生产', '#6cc7d8', 0.75],
  done: ['done', '完成', '#6fcf9a', 0.9],
};

/** Floor left beside the widest station, and between rows: a tall building hides what stands close behind it. */
const COL_AIR = 9;
const ROW_AIR = 22;
/** Half the width of the PR check island: its station and floor round it. */
const GATES = 9;
/** Between two buildings of the release road: an island's edge can run half way and both keep floor to spare. */
const ROAD_GAP = CLEAR + 2;
/** The least width of a machine's platform: with heavy bays, and without. The platforms stand one after another along
 * the belt. */
const BAY_W = 30;
const BAY_W_PLAIN = 20;
/** Least floor between two things side by side on a platform. */
const SIDE_GAP = 2;
/** Clear floor between the rows on a platform, and round its edge. */
const BAY_GAP = 4;
/** Floor between the belt through a platform and what stands behind and in front of it, so no parcel is hidden. */
const BELT_AIR = 6;
/** The dock on the belt stands this far right of its cabinet: its arm stays clear of the fan left of it. */
const DOCK_ASIDE = 3;
/** Half the width of the belt. */
const BELT_HALF = 0.9;
/** Floor in front of a platform for the AIs that wait for CI. */
const WAIT_DEEP = 6;
const BENCH_DX = 13;
const BENCH_DZ = 13;
const MEET_DZ = 24;
/** Capacity follows real concurrency (D-U50): an idle plant keeps this many seats, a busy one grows to the cap; more shows as an overflow chip. */
export const BENCH_MIN = 3;
export const BENCH_CAP = 30;
export const MEET_MIN = 1;
export const MEET_CAP = 8;
/** Seats the plant draws for `n` real sessions or meetings. */
export const seats = (n: number, min: number, cap: number) => Math.min(cap, Math.max(min, Math.floor(n)));

/** `release`: the step's source when it is a release step (it carries the batch, not items). */
export type MultiLineStation = { id: string; kind: string; release?: string; name?: string };
export type MultiLineInput = {
  /** Lines in floor order; a line without its own stations takes `stations`. */
  lines: { id: string; stations?: MultiLineStation[] }[];
  stations: MultiLineStation[];
  /** Physical machines, one platform each in the machine room, with its CI runners and heavy-job slots. */
  machines?: { id: string; runners: number; heavy?: number }[];
  /** Live AI sessions: one bench each. */
  benches?: number;
  /** Open meetings: one room each. */
  meetings?: number;
  /** Groups of connected services: one building each on the yard's strip. */
  services?: number;
  /** A production site is connected: the production hall stands in the launch corner even with no production step. */
  prod?: boolean;
  /** Accepted work goes on by itself: the barrier at the gate is not the amber one that waits for a person. */
  auto?: boolean;
};

export function multiLineLayout(o: MultiLineInput): Layout {
  const n = Math.max(1, o.lines.length);
  // on a line with a test site the acceptance steps are done at its test station: they stand in no place of their own
  const allOf = (l: MultiLineInput['lines'][number]) => {
    const all = l.stations ?? o.stations;
    const desks = testSteps(all)?.desks ?? [];
    return all.filter((s) => !desks.includes(s.id));
  };
  // release steps after a gate carry one batch for every line that runs through that gate: they stand once, on
  // the release road, not on each belt; the finished ones leave from the yard at its end (REQ-570)
  const gated = (l: MultiLineInput['lines'][number]) => allOf(l).some((s) => s.release === 'gate');
  const roads1 = (l: MultiLineInput['lines'][number]) => allOf(l).some((s) => !!s.release && s.release !== 'gate');
  // what a line does after its release (the check on production, the way back) stands on the road too, behind production
  const wayOn = (l: MultiLineInput['lines'][number]) => {
    const all = allOf(l);
    const i = all.findIndex((s) => !!s.release && s.release !== 'gate');
    return i < 0 ? [] : all.slice(i + 1).filter((s) => !s.release && s.kind !== 'done');
  };
  const shared = (l: MultiLineInput['lines'][number], s: MultiLineStation) => gated(l) && roads1(l) && ((!!s.release && s.release !== 'gate') || s.kind === 'done' || wayOn(l).includes(s));
  const stOf = (l: MultiLineInput['lines'][number]) => allOf(l).filter((s) => !shared(l, s));
  // columns: the longest line sets them; a station of another line stands in the column of the same step id,
  // a step only that line has takes the next free column after its predecessor
  const main = [...o.lines].sort((a, b) => Number(gated(b)) - Number(gated(a)) || allOf(b).length - allOf(a).length)[0];
  const mainAll = main ? allOf(main) : [];
  const mainIds = mainAll.map((s) => s.id);
  const roadSteps = main ? mainAll.filter((s) => shared(main, s)) : [];
  if (roadSteps.length) {
    const more = o.lines.filter((l) => l !== main && gated(l) && roads1(l)).flatMap(wayOn).filter((s, i, a) => !roadSteps.some((r) => r.id === s.id) && a.findIndex((x) => x.id === s.id) === i);
    const done = roadSteps.findIndex((s) => s.kind === 'done');
    roadSteps.splice(done < 0 ? roadSteps.length : done, 0, ...more);
  }
  // the test site is an island: the test build and the test station stand on it. A line with no test station (deploy
  // step) stands in a row north of it, so its belt never crosses the island. A build step alone (the phone's internal build) is no test site
  const onSite = (l: MultiLineInput['lines'][number]) => allOf(l).some((s) => !s.release && s.kind === 'deploy');
  const site = !!main && onSite(main);
  const rows = site ? [...o.lines].sort((a, b) => Number(onSite(a)) - Number(onSite(b))) : o.lines;
  const firstOnSite = site ? rows.findIndex(onSite) : -1;
  const colsOf = (l: MultiLineInput['lines'][number]) => {
    let prev = -1;
    return stOf(l).map((s) => {
      const c = roadSteps.some((r) => r.id === s.id) ? -1 : mainIds.indexOf(s.id);
      prev = c > prev ? c : prev + 1;
      return prev;
    });
  };
  const cols = rows.map(colsOf);
  // the pitch of the grid: the reach of the models these lines draw
  const reach = rows.flatMap((l) => stOf(l).map((s) => stationBox(modelOf(s.kind, `${s.id} ${s.name ?? ''}`), 0, 0)));
  const [west, north, east, south] = [0, 1, 2, 3].map((i) => Math.max(5, ...reach.map((b) => Math.abs(b[i] as number)))) as [number, number, number, number];
  const STEP = Math.ceil(west + east + COL_AIR);
  const ROW = Math.ceil(north + south + ROW_AIR);
  /** From a column's point to the island edge west of it, and east of it. */
  const left = STEP / 2 + (west - east) / 2;
  const right = STEP - left;
  const reviewCol = mainAll.findIndex((s) => s.kind === 'review' || s.kind === 'check');
  const gateCol = mainAll.findIndex((s) => s.kind === 'gate');
  // a server that neither runs CI nor takes heavy jobs (a site's own host) is no part of the machine room
  const inRoom = (o.machines ?? []).filter((m) => m.runners > 0 || (m.heavy ?? 0) > 0);
  const all = inRoom.length ? inRoom : (o.machines ?? []);
  const slotsOf = (m: (typeof all)[number]) => Math.min(8, Math.max(0, m.heavy ?? 0));
  // one platform (the heavy slots' machine, else the first) has the waiting plot along its front
  const waits = all.find((m) => slotsOf(m)) ?? all[0];
  // what stands on a platform, row by row: the unit with its racks behind the belt; in front of it the heavy bays,
  // four to a row. A platform is as wide as its longest row needs
  const unitRow = (m: (typeof all)[number]): Size[] => [MACHINE, ...Array.from({ length: m.runners }, () => RACK)];
  const slotRows = (m: (typeof all)[number]): Size[][] => Array.from({ length: Math.ceil(slotsOf(m) / 4) }, (_, r) => Array.from({ length: Math.min(4, slotsOf(m) - r * 4) }, () => SLOT));
  const widthOf = (m: (typeof all)[number]) => Math.max(slotsOf(m) ? BAY_W : BAY_W_PLAIN, need([unitRow(m), ...slotRows(m)], SIDE_GAP)[0]);
  // the machine room is a stretch of the line itself: the belts join one trunk that runs through every machine's
  // platform. Its rails stand CLEAR of the first and last platform
  const roomW = all.length ? 2 * CLEAR + all.reduce((w, m) => w + widthOf(m), 0) + (all.length - 1) * CLEAR : 29;
  const ROOM = roomW + 2;
  const xOf = (c: number) =>c * STEP + (reviewCol >= 0 && c > reviewCol ? ROOM : 0);
  const lastCol = Math.max(0, ...cols.flat());
  const lastX = xOf(lastCol);
  const z0 = 0;
  const zOf = (li: number) => z0 + li * ROW;
  const gx = reviewCol >= 0 ? xOf(reviewCol) : null;
  const room = gx === null ? null : { x0: gx + GATES + 1, x1: gx + GATES + 1 + roomW };
  const end = Math.max(lastX + 7, room && all.length ? room.x1 + 3 : 0);
  const trunkZ = (zOf(0) + zOf(n - 1)) / 2;
  // the release gate: an amber barrier across the belts that run through it (after the gate step, else just past the belts' end)
  const gateX = gateCol >= 0 ? xOf(gateCol) + STEP / 2 : end + 3;
  // the campus of the release stands east of the gate, beside the belts that end there: rows free of longer belts, else south of all of them
  const campus = roadSteps.length > 0 && gateCol >= 0;
  const longOnes = rows.map((l, li) => !gated(l) && xOf(Math.max(0, ...(cols[li] ?? []))) > gateX - 4);
  const first = Math.max(0, rows.findIndex(gated));
  const wall = longOnes.findIndex((x, li) => x && li >= first);
  const rowsFree = (wall < 0 ? n : wall) - first;
  const inRows = campus && !longOnes.slice(0, first).some(Boolean) && (wall < 0 || rowsFree >= 2);
  // the release road: its buildings reach this far behind it and in front of it
  const [behind, before] = [38, 20];
  const roadZ = !campus ? zOf(n - 1) : inRows ? zOf(first) + behind - 8 : zOf(n - 1) + south + CLEAR + behind;
  const campusEnd = roadZ + before + 1;
  const joinX = gateX + 5;
  /** z of each belt that goes through the machine room. */
  const through: number[] = [];
  // right angles only: every belt turns into the one trunk at the same place, and out of it at the same place
  const turns = (z: number): Vec3[] => {
    through.push(z);
    const r = room as NonNullable<typeof room>;
    return [[r.x0, 0, z], [r.x0, 0, trunkZ], [r.x1, 0, trunkZ], [r.x1, 0, z]];
  };
  // the test build and the test site are the buildings of the production build and of production, narrower (user, 2026-12-28)
  const TWIN: Record<string, [NonNullable<StationPlace['big']>['k'], number, number]> = { test_build: ['hangar', 14, 10], test_room: ['hall', 15, 11] };
  const twin = (id: string, x: number, z: number): { big?: NonNullable<StationPlace['big']> } => {
    const t = TWIN[id];
    // set back from its belt, so that what waits there stays in view
    const road = z - 7;
    return t ? { big: { k: t[0], road, box: [x - t[1] / 2, road - 3 - t[2] / 2, x + t[1] / 2, road - 2.3] } } : {};
  };
  const lines: LinePlace[] = rows.map((l, li) => {
    // a line keeps its colour whatever row it stands in
    const c = LINE_COLORS[o.lines.indexOf(l) % LINE_COLORS.length] as (typeof LINE_COLORS)[number];
    const z = zOf(li);
    const stations: StationPlace[] = stOf(l).map((s, si) => ({ id: s.id, kind: `${spriteOf(s.kind)}${c.variant}`, at: [xOf(cols[li]?.[si] ?? si), 0, z] as Vec3, slot: [0, 0], model: modelOf(s.kind, `${s.id} ${s.name ?? ''}`), ...(l === main ? { n: mainIds.indexOf(s.id) + 1 } : {}), ...twin(s.id, xOf(cols[li]?.[si] ?? si), z) }));
    const path: (number | Vec3)[] = [[-6, 0, z] as Vec3];
    stations.forEach((st, i) => {
      if (room && st.at[0] > room.x1 && (i === 0 || (stations[i - 1] as StationPlace).at[0] < room.x0)) path.push(...turns(z));
      path.push(i);
    });
    // a line that is checked and has no step after the machines still runs through them: that is where its tests run
    const lastAt = stations[stations.length - 1]?.at[0] ?? 0;
    const stops = !!room && all.length > 0 && lastAt < room.x0 && lastAt >= (gx as number);
    if (stops) path.push(...turns(z));
    // the belts of the gate end at the release road; any other just past its last step
    const at1 = stops ? end : lastAt + 7;
    if (campus && gated(l)) path.push([joinX, 0, z] as Vec3, [joinX, 0, roadZ] as Vec3);
    // one that ends before the machines stops there: running on, it would cross their platforms off the trunk
    else path.push([campus || (room && all.length > 0 && !stops && lastAt < room.x0) ? at1 : end, 0, z] as Vec3);
    return { id: l.id, css: c.css, crate: c.crate, sc: 0.85, stations, path, testRoom: allOf(l).some((s) => s.kind === 'deploy') };
  });
  const zMax = zOf(n - 1);
  // where belts lie on each other (the two cross pieces and the trunk) no one line's colour is true
  const crossed: Vec3[][] = [];
  if (room && through.length > 1) {
    const [a, b] = [Math.min(trunkZ, ...through) - 0.875, Math.max(trunkZ, ...through) + 0.875];
    for (const x of [room.x0, room.x1]) crossed.push([[x, 0, a], [x, 0, b]]);
    crossed.push([[room.x0, 0, trunkZ], [room.x1, 0, trunkZ]]);
  }
  // everything placed so far; what comes later is pushed until it stands clear of it
  const taken: Taken[] = [];
  const take = (box: Box, gap = CLEAR) => void taken.push({ box, gap });
  for (const l of lines) {
    for (const s of l.stations) take(stationBox(s.model, s.at[0], s.at[2]));
    for (const box of runBoxes(resolveLine(l).pts, 0.9)) take(box, BELT_CLEAR);
  }
  /** Where a box of ground measures comes to stand when it is pushed from where it is wanted. */
  const settle = (want: Box, foot: (b: Box) => Box, dx: number, dz: number): Box => {
    const d = push(foot(want), taken, dx, dz);
    const box: Box = [want[0] + dx * d, want[1] + dz * d, want[2] + dx * d, want[3] + dz * d];
    take(foot(box));
    return box;
  };
  // the release road runs east from the gate; its steps stand big behind it, each on its own stretch
  const BIG: Record<string, [NonNullable<StationPlace['big']>['k'], number, number]> = { main: ['depot', 18, 14], merge: ['depot', 18, 14], cloud: ['hangar', 20, 15], build: ['hangar', 20, 15], launch: ['pad', 18, 18], prod: ['hall', 25, 17], done: ['yard', 20, 18] };
  // the frame of what waits and the gatehouse stand at the start of the road, clear of the belts that join it
  if (campus) take([joinX, roadZ - 1.9, joinX + 16, roadZ + 1.9], BELT_CLEAR);
  const cage = campus ? settle([joinX + 2.4, roadZ - 22, joinX + 13, roadZ - 12.4], houseFoot, 1, 0) : undefined;
  const gateStep = gateCol >= 0;
  const gatehouse = !gateStep ? undefined : campus ? settle([joinX + 2.6, roadZ - 30, joinX + 9.4, roadZ - 24.4], houseFoot, 0, -1) : settle([gateX - 7, zOf(n - 1) + 4, gateX - 1.8, zOf(n - 1) + 8.6], houseFoot, 0, 1);
  const places: { s: MultiLineStation; x: number; w: number }[] = [];
  let run = Math.max(joinX + 16, ...(campus ? [houseFoot(cage as Box)[2] + CLEAR, houseFoot(gatehouse as Box)[2] + CLEAR] : []));
  if (campus) for (const s of roadSteps) {
    const w = BIG[s.kind]?.[1] ?? 10;
    const half = GROW * (w / 2 + (s.kind === 'done' ? 2.5 : 1));
    places.push({ s, x: run + half, w });
    run += 2 * half + ROAD_GAP;
  }
  // the launch corner east of the belts: a production hall with no road to it stands there
  const cx0 = campus ? Math.max(end + 2, run - ROAD_GAP / 2) : Math.max(end, gateX) + 2;
  const cx = cx0 + CLEAR + grown([0, 0, 16.2, 1])[2] / 2 - 4;
  const cx1 = campus ? cx0 : cx + 18;
  let hallBox: Box | null = null;
  if (campus) {
    const stations: StationPlace[] = places.map(({ s, x, w }) => {
      const b = BIG[s.kind];
      const d = b?.[2] ?? 0;
      // the road runs through the middle of each: the body behind it, the doorway and front over it (campus.through)
      const box: Box = [x - w / 2, roadZ - 4 - d, x + w / 2, roadZ - 2.3];
      if (b?.[0] === 'hall') hallBox = box;
      take(b ? bigFoot(b[0], box, roadZ) : stationBox(undefined, x, roadZ));
      return { id: s.id, kind: spriteOf(s.kind), at: [x, 0, roadZ] as Vec3, slot: [0, b ? -4 - d / 2 : -5], ...(mainIds.includes(s.id) ? { n: mainIds.indexOf(s.id) + 1 } : {}), ...(b ? { big: { k: b[0], box } } : {}) };
    });
    const last = places[places.length - 1] as (typeof places)[number];
    const path: (number | Vec3)[] = [[joinX, 0, roadZ] as Vec3, ...stations.map((_, i) => i), [last.x + last.w / 2 + 2, 0, roadZ] as Vec3];
    lines.push({ id: 'release', css: '#ff6a1f', crate: 'crate0', sc: 1.25, stations, path, road: true });
    for (const box of runBoxes(resolveLine(lines[lines.length - 1] as LinePlace).pts, 1.9)) take(box, BELT_CLEAR);
  }
  const southZ = campus && !inRows ? roadZ + before : zMax;
  // no production step on a road: the production hall stands alone in the corner, a plain road leads there from the gate
  const roads: Vec3[][] = [];
  if (!hallBox && o.prod) {
    const zm = (zOf(0) + zMax) / 2;
    hallBox = settle([cx - 7.5, zm - 8, cx + 7.5, zm + 4], houseFoot, 1, 0);
    const [mx, mz] = [(hallBox[0] + hallBox[2]) / 2, (hallBox[1] + hallBox[3]) / 2];
    const along = zMax + south + 4;
    roads.push([[gateX, 0, along], [mx, 0, along], [mx, 0, mz + 8.5]]);
    for (const box of runBoxes(roads[0] as Vec3[], 1.9)) if (!overlaps(box, houseFoot(hallBox))) take(box, BELT_CLEAR);
  }

  // the hall: belts in the north; AI benches (one per live session) on the floor south of the belts, so the
  // middle of the plant is busy when the factory is; meeting rooms (one per open meeting) in a west block
  const benches = seats(o.benches ?? 0, BENCH_MIN, BENCH_CAP);
  const meets = seats(o.meetings ?? 0, MEET_MIN, MEET_CAP);
  // with no check island the dev floor ends where the campus begins
  const hx1 = gx !== null ? gx - GATES : campus ? gateX + 1 : end;
  const hx0 = -20;
  const benchCols = Math.max(3, Math.floor((hx1 - 3 - (hx0 + 4)) / BENCH_DX) + 1);
  const benchZ0 = zMax + Math.ceil(south) + CLEAR + 8;
  const half = Math.ceil(sizeOf(roomBox(0, 0, 0.7))[0] / 2 + 2.2 + CLEAR);
  const mx1 = hx0 - 1;
  const mx = mx1 - half;
  const mx0 = mx - half;
  const benchSlots: Vec3[] = Array.from({ length: benches }, (_, i) => [hx0 + 4 + (i % benchCols) * BENCH_DX, 0, benchZ0 + Math.floor(i / benchCols) * BENCH_DZ] as Vec3);
  // machine room: one platform per machine, one after another on the trunk, so the belt runs through each. What stands
  // tall (the machine, its racks) is behind the belt, the low heavy bays and the waiting plot are in front of it. In
  // each row the things are spread evenly, and the floor behind the first row equals the floor before the last
  const bays: NonNullable<Layout['bays']> = [];
  const heavySlots: Vec3[] = [];
  let waitBay: Layout['waitBay'];
  let roomTop = z0 - 8;
  let roomBottom = trunkZ;
  if (room) {
    const zUnit = trunkZ - BELT_HALF - BELT_AIR - MACHINE[1];
    const zTop = zUnit - BAY_GAP;
    roomTop = Math.min(roomTop, zTop - 1.5);
    let x0 = room.x0 + CLEAR;
    for (const m of all) {
      const x1 = x0 + widthOf(m);
      const row = (z: number, things: Size[]) => spread([x0, z, x1, z + Math.max(...things.map((t) => t[1]))], [things])[0]!.map(([x, zm]) => [x, 0, zm] as Vec3);
      const [floor, ...racks] = row(zUnit, unitRow(m));
      const unit: Vec3 = [floor![0] + MACHINE_AT, 0, floor![2]];
      let front = trunkZ + BELT_HALF;
      slotRows(m).forEach((things, r) => {
        const z = front + (r ? BAY_GAP : BELT_AIR);
        heavySlots.push(...row(z, things));
        front = z + SLOT[1];
      });
      if (m === waits) {
        const z = front + (slotsOf(m) ? BAY_GAP : BELT_AIR);
        waitBay = [x0 + BAY_GAP, z, x1 - BAY_GAP, z + WAIT_DEEP];
        front = z + WAIT_DEEP;
      }
      const bottom = front + BAY_GAP;
      roomBottom = Math.max(roomBottom, bottom);
      bays.push({ id: m.id, box: [x0, zTop, x1, bottom], machine: unit, racks, dock: [unit[0] + DOCK_ASIDE, 0, trunkZ] });
      take([x0, zTop, x1, bottom]);
      x0 = x1 + CLEAR;
    }
  }
  // zones after the room: one per run of columns of the same zone (main line's kinds); the production step
  // moved into the launch corner, so its column joins the run before it
  const after: { kind: string; x: number }[] = [];
  if (main && gx !== null) mainAll.forEach((s, i) => (xOf(i) > gx && !(campus && roadSteps.includes(s)) ? after.push({ kind: s.kind, x: xOf(i) }) : undefined));
  const runs: { id: string; label: string; color: string; lift: number; x0: number; x1: number }[] = [];
  for (const p of after) {
    const z = ZONE_OF[p.kind];
    if (!z || z[0] === 'prod') continue;
    const prev = runs[runs.length - 1];
    if (prev && prev.id === z[0]) prev.x1 = p.x + right;
    else if (prev) {
      prev.x1 = Math.max(prev.x1, p.x - left);
      runs.push({ id: z[0], label: z[1], color: z[2], lift: z[3], x0: p.x - left, x1: p.x + right });
    } else runs.push({ id: z[0], label: z[1], color: z[2], lift: z[3], x0: p.x - left, x1: p.x + right });
  }
  // benches, then the rooms and scenery, then the rooms of the islands: each pushed clear of what is already there
  for (const b of benchSlots) take(benchBox(b[0], b[2]), 0.5);
  const meetSlots: Vec3[] = [];
  for (let i = 0; i < meets; i++) {
    const want = z0 + 4 + i * MEET_DZ;
    const d = push(roomBox(mx, want, 0.7), taken, 0, 1);
    take(roomBox(mx, want + d, 0.7));
    meetSlots.push([mx, 0, want + d]);
  }
  // the intake corner: tanks with a pipe and two chimneys behind the first line's start, pushed north until clear
  const sc: Scenery[] = [];
  const zb = zOf(0) - north - 4 * CLEAR;
  const tanks: [number, number, number][] = [[-12, 1.3, 5], [-7, 1.15, 4.2], [-2.4, 1, 3.6]];
  const stacks: [number, number, number][] = [[8, 0.8, 13], [15, 0.65, 10.5]];
  const corner = [...tanks.map(([x, r]) => tankBox(x, zb, r)), ...stacks.map(([x, r]) => stackBox(x, zb, r))];
  const zi = zb - Math.max(...corner.map((b) => push(b, taken, 0, -1)));
  for (const [x, r, h] of tanks) sc.push({ k: 'tank', x, z: zi, r, h, top: '#eef1f8', band: '#46d6f0' });
  sc.push({ k: 'pipe', x0: -12, x1: -2.4, z: zi });
  stacks.forEach(([x, r, h], i) => sc.push({ k: 'stack', x, z: zi, r, h, ph: i * 0.37 }));
  for (const [x, r] of tanks) take(tankBox(x, zi, r), 1);
  for (const [x, r] of stacks) take(stackBox(x, zi, r), 1);
  if (room) {
    // in the south-east corner, wholly on the room's floor (drawn 2.2 inside its zone) with floor to spare
    const x = room.x1 - 3.5 - sizeOf(tankBox(0, 0, 1.6))[0] / 2;
    const d = push(tankBox(x, roomBottom + 4, 1.6), taken, 0, 1);
    take(tankBox(x, roomBottom + 4 + d, 1.6));
    sc.push({ k: 'tank', x, z: roomBottom + 4 + d, r: 1.6, h: 4.2, top: '#eef1f8', band: '#46d6f0' });
    roomBottom = tankBox(x, roomBottom + 4 + d, 1.6)[3];
  }
  // glass rooms in the gaps between the first lines, between two station columns, where there is room
  const mainXs = (lines[0]?.stations ?? []).map((st) => st.at[0]).sort((a, b) => a - b);
  for (let gi = 0, made = 0; gi + 1 < rows.length && made < 6; gi++) {
    const rz = (zOf(gi) + zOf(gi + 1)) / 2;
    for (let ci = 0; ci + 1 < mainXs.length && made < 6; ci++) {
      const rx = ((mainXs[ci] as number) + (mainXs[ci + 1] as number)) / 2;
      const box = roomBox(rx, rz, 0.3);
      if (gi % 2 !== ci % 2 || rx + 9 > hx1 || push(box, taken, 0, 1)) continue;
      take(box);
      sc.push({ k: 'glass', x: rx, z: rz, sc: 0.3 });
      made++;
    }
  }
  // the platforms of the campus: GitHub's side (main, the build, the pad), production, the yard. Their east-west
  // reach is settled here, their depth once everything stands
  const lastRun = runs[runs.length - 1];
  if (campus && lastRun) lastRun.x1 = gateX + 1;
  else if (lastRun) lastRun.x1 = hallBox ? Math.max(lastRun.x1, cx0) : Math.max(lastRun.x1, end + 1.5, gateX + 2);
  const side: ZonePlace[] = [];
  if (campus) {
    for (const { s, x, w } of places) {
      const z = ZONE_OF[s.kind];
      if (!z) continue;
      const prev = side[side.length - 1];
      const east = x + GROW * (w / 2 + (s.kind === 'done' ? 2.5 : 1)) + ROAD_GAP / 2;
      if (prev && prev.id === z[0]) prev.box[2] = east;
      else side.push({ id: z[0], label: z[1], color: z[2], lift: z[3], box: [prev ? prev.box[2] : gateX + 1, 0, east, 0] });
    }
    if (side.length) (side[side.length - 1] as ZonePlace).box[2] = cx1;
  }
  // the yard: a test site with no test station on the floor has its house under the build step (row A, right under
  // the belts, or under the release road east of the gate); connected services on rows along the south edge,
  // one building per group, so none stands in front of the stations; nothing when no fact stands there
  const wanted: { id: string; x: number }[] = [];
  for (const p of after) {
    if (!site && p.kind === 'build' && !wanted.length) wanted.push({ id: 'site:staging', x: p.x });
  }
  // side by side over their island; where the island is too narrow for that, one is pushed behind the other
  for (const [x0, x1] of [...runs.map((r) => [r.x0, r.x1] as const), ...side.map((z) => [z.box[0], z.box[2]] as const)]) {
    const on = wanted.filter((l) => l.x > x0 && l.x < x1);
    if (on.length) spread([x0, 0, x1, 0], [on.map(() => sizeOf(houseFoot([0, 0, 9.6, 10])))])[0]!.forEach(([x], i) => (on[i]!.x = x));
  }
  const lotA = wanted.map(({ id, x }) => {
    const from = (x >= gateX - 1 ? southZ : zMax) + south + CLEAR;
    const foot = houseFoot([0, 0, 9.6, 10]);
    return { id, box: settle([x - 4.8, from - foot[1], x + 4.8, from - foot[1] + 10], houseFoot, 0, 1) };
  });
  // a test site with no place of its own on the floor takes a service lot
  const svcN = Math.max(0, o.services ?? 0) + (site || lotA.length ? 0 : 1);
  const rowB = (o.services ?? 0) > 0;
  const lowest = () => Math.max(...taken.map((t) => t.box[3]));
  // every floor is deep and wide enough for what is spread over it: the islands grow, nothing is squeezed
  const benchFloor: Box = [hx0, benchZ0 - 5, hx1, Math.max(lowest() + 3, benchZ0 + BENCH_DZ)];
  const benchRows = grid(benchFloor, benches, sizeOf(benchBox(0, 0)));
  const yZ = Math.max(lowest() + 3, roomBottom + 2, benchFloor[1] + need(benchRows, 1)[1]);
  const yardX1 = campus ? cx1 : lastRun ? lastRun.x1 : cx0;
  const lotSize = sizeOf(houseFoot([0, 0, 9.6, 10]));
  const perRow = Math.max(1, Math.floor((yardX1 - hx0 - CLEAR) / (lotSize[0] + CLEAR)));
  const lotB = rowB ? Array.from({ length: svcN }, () => ({ id: 'svc', box: [0, 0, 9.6, 10] as Box })) : [];
  const yardRows = Array.from({ length: Math.ceil(lotB.length / perRow) }, (_, r) => lotB.slice(r * perRow, (r + 1) * perRow).map(() => lotSize));
  // with services the lots stand on their own strip along the south edge
  const deep = rowB ? yZ + need(yardRows, CLEAR)[1] : yZ;
  const top = Math.min(z0 - 8, ...taken.map((t) => t.box[1] - 2));
  const zBox = (x0: number, x1: number, full = false): [number, number, number, number] => [x0, top, x1, full ? deep : yZ];
  const zones: ZonePlace[] = [];
  if (meets) zones.push({ id: 'meet', label: '会议室', box: zBox(mx0, mx1, true), sign: [(mx0 + mx1) / 2, 0, deep - 0.6], color: '#b99cf2', lift: 0.6 });
  // the hall's belt part and its bench floor are two platforms: the benches read as their own room
  zones.push({ id: 'hall', label: '开发间', box: [hx0, top, hx1, benchZ0 - 5], color: '#8fb0f0', lift: 0.5 });
  zones.push({ id: 'bench', label: 'AI 工位', box: [hx0, benchZ0 - 5, hx1, yZ], sign: [(hx0 + hx1) / 2, 0, yZ - 0.6], color: '#9fc2ee', lift: 0.55 });
  if (gx !== null && room) {
    zones.push({ id: 'gates', label: 'PR 检查', box: zBox(gx - GATES, gx + GATES), sign: [gx, 0, z0 - 7.4], color: '#a79ae8', lift: 0.8 });
    zones.push({ id: 'room', label: '机房', box: [room.x0, roomTop, room.x1, Math.min(yZ, roomBottom + 3)], sign: [(room.x0 + room.x1) / 2, 0, Math.min(yZ, roomBottom + 3) - 0.6], color: '#98a6c4', lift: 0.4 });
  }
  const cut = campus && yZ - campusEnd > 4;
  if (campus) {
    for (const z of side) [z.box[1], z.box[3]] = [top, Math.min(yZ, campusEnd)];
    const cloud = side[0];
    if (cloud) cloud.sign = [cloud.box[2] - 14, 0, campusEnd - 0.8];
    // what is south of the campus: the rows of longer belts
    if (cut) zones.push({ id: 'south', label: '', box: [lastRun?.x0 ?? gateX + 1, campusEnd, cx1, yZ], color: '#b9c3d8', lift: 0.4 });
  }
  // the platforms after the room are named by their stations' chips (no sign of their own: less to read)
  // the gate's own platform ends with the campus, so a close-up of the release frames the release
  for (const r of runs) {
    const box: [number, number, number, number] = cut && r === lastRun ? [r.x0, top, r.x1, campusEnd] : zBox(r.x0, r.x1);
    const zone: ZonePlace = { id: r.id, label: r.label, box, color: r.color, lift: r.lift };
    // the rows north of the island have a platform of their own under their belts, with floor between the two
    if (site && r.id === 'staging' && firstOnSite > 0) {
      box[1] = zOf(firstOnSite) - Math.ceil(north) - 6;
      zones.push({ id: 'pass', label: '', box: [r.x0, top, r.x1, box[1] - 1.5], color: '#b9c3d8', lift: 0.4 });
    }
    zones.push(zone);
  }
  const prodZ = ZONE_OF.prod as [string, string, string, number];
  zones.push(...side);
  if (rowB) zones.push({ id: 'yard', label: '外部服务', box: [hx0, yZ, yardX1, deep], color: '#aab6cc', lift: 0.35 });
  if (hallBox && !campus) {
    // east of the last island, and of the machine room when no step follows it
    const x0 = lastRun ? lastRun.x1 : Math.max(cx0, room?.x1 ?? cx0);
    zones.push({ id: prodZ[0], label: prodZ[1], box: zBox(x0, Math.max(cx1, x0 + sizeOf(houseFoot(hallBox))[0] + 14), true), color: prodZ[2], lift: prodZ[3] });
  }

  // building lots: rooms of row A, services of the strip, the production hall in the corner
  const lots: NonNullable<Layout['lots']> = [...lotA, ...lotB];
  if (hallBox) lots.push({ id: 'site:prod', box: hallBox });

  // now every floor has its size: what stands on it is spread evenly over it (footprint.ts `spread`)
  const zone = (id: string) => zones.find((z) => z.id === id);
  /** Boxes of ground measures, spread over a floor. */
  const even = (floor: Box, items: { box: Box }[], rows: Size[][] = items.map((it) => [sizeOf(houseFoot(it.box))])) => {
    const at = spread(floor, rows).flat();
    items.forEach(({ box }, i) => {
      const [x, z] = at[i] as [number, number];
      const [w, d] = sizeOf(box);
      box.splice(0, 4, x - w / 2, z - d / 2, x + w / 2, z + d / 2);
    });
  };
  spread(zone('bench')!.box, benchRows).flat().forEach(([x, z], i) => {
    const b = benchBox(0, 0);
    benchSlots[i] = [x - (b[0] + b[2]) / 2, 0, z - (b[1] + b[3]) / 2];
  });
  const meet = zone('meet');
  if (meet) spread(meet.box, meetSlots.map(() => [sizeOf(roomBox(0, 0, 0.7))])).forEach(([at], i) => (meetSlots[i] = [at![0], 0, at![1]]));
  const yard = zone('yard');
  if (yard) even(yard.box, lotB, yardRows);
  const prodFloor = zone('prod');
  if (prodFloor && hallBox && !campus) {
    even(prodFloor.box, [{ box: hallBox }]);
    const [mx2, mz] = [((hallBox as Box)[0] + (hallBox as Box)[2]) / 2, ((hallBox as Box)[1] + (hallBox as Box)[3]) / 2];
    const along = zMax + south + 4;
    roads[0] = [[gateX, 0, along], [mx2, 0, along], [mx2, 0, mz + 8.5]];
  }
  // What the app store lacks waits in a frame of its own past the end of that line's belt. It is placed last, when the
  // hall and its road stand where they stay
  const storeLine = lines[rows.findIndex((l) => isStoreLine(allOf(l)))];
  let phoneCage: Layout['phoneCage'];
  if (storeLine) {
    if (hallBox) take(houseFoot(hallBox));
    for (const r of roads) for (const box of runBoxes(r, 1.9)) take(box, BELT_CLEAR);
    const [x, , z] = resolveLine(storeLine).pts.at(-1) as Vec3;
    phoneCage = settle([x + 1, z - 4.8, x + 11.6, z + 4.8], houseFoot, 1, 0);
    // past every floor, or across the edge of one, it gets a floor of its own
    const [a, b, c, d] = houseFoot(phoneCage);
    if (!zones.some((f) => f.color && f.box[0] <= a - 2 && f.box[1] <= b - 2 && f.box[2] >= c + 2 && f.box[3] >= d + 2)) zones.push({ id: 'store', label: '', box: [a - 4, b - 4, c + 4, d + 4], color: '#b9c3d8', lift: 0.45 });
  }
  // the release gate is the model of the gate step itself (stations.ts): one barrier per belt that runs through it
  const barred = rows.map((_, li) => li).filter((li) => !campus || gated(rows[li] as MultiLineInput['lines'][number]));
  return {
    ...(o.auto ? { auto: true } : {}),
    plate: '',
    home: { tx: 0, tz: 0, zoom: 1, sh: 0 },
    lines,
    props: [],
    zones,
    views: [
      { id: 'all', label: '全景', zones: 'all' },
      { id: 'benches', label: 'AI 工位', zones: ['meet', 'bench'] },
      { id: 'front', label: '前段', zones: ['hall', 'gates'] },
      { id: 'room', label: '机房', zones: ['gates', 'room'], ...(bays.length ? { box: [Math.min(...bays.map((b) => b.box[0])) - 1, Math.min(...bays.map((b) => b.box[1])),Math.max(...bays.map((b) => b.box[2])) + 1, Math.max(...bays.map((b) => b.box[3])) + 1] as [number, number, number, number] } : {}) },
      ...(campus ? [{ id: 'test', label: '测试站', zones: runs.map((r) => r.id) }] : []),
      ...(gateStep || hallBox ? [{ id: 'back', label: '发布', zones: campus ? ['release', ...side.map((z) => z.id)] : [...runs.map((r) => r.id), 'prod'], ...(cut ? { keep: ['south'] } : {}) }] : []),
    ],
    meetings: meetSlots.map((at, i) => [`m${i}`, at[0], 0, at[2], 0.7] as [string, number, number, number, number]),
    benchSlots,
    bays,
    heavySlots,
    ...(waitBay ? { waitBay } : {}),
    machineScale: 0.62,
    rackScale: 0.72,
    scenery: sc,
    ...(crossed.length ? { shared: crossed } : {}),
    ...(gateStep ? { release: [xOf(gateCol), 0, zOf(barred[0] ?? 0)] as Vec3 } : {}),
    // the batch tray stands at the gatehouse, beside the start of the release road
    ...(cage ? { cage } : gateStep ? { tray: [gateX - 30, 0, deep + 4] as Vec3 } : {}),
    ...(phoneCage ? { phoneCage } : {}),
    // the entrance sign stands in front of the plant, below its near edge
    legend: [gateX - 40, 0, deep + (campus ? 104 : 88)],
    ...(gatehouse ? { gatehouse } : {}),
    // the name of a line stands at its start, and again after the machines and by the gate, so it is in view wherever one looks
    lineSigns: rows.flatMap((l, li) => [-10.5, ...(room ? [room.x1 + 4] : []), gateX - 6].map((x, i) => [l.id, x, 0, i ? zOf(li) + 5 : zOf(li)] as [string, number, number, number])),
    lots,
    roads,
    aisleZ: zMax + Math.ceil(south) + 2,
  };
}
