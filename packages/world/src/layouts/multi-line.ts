// why-long: one floor plan (columns, rows, machine room, west block, release gate, scenery) placed from one set of numbers.
// A layout for a factory with several lines (c34 look): one row and one complete belt per line, stations of the
// same step stand in one column across the lines, the check gates side by side, a machine room on the route right
// after them with one platform per machine (its runners and heavy slots on it),the release gate as a barrier across every belt,
// and a west block with one bench per live AI session and one room per open meeting. Built from data (lines,
// stations, runners, sessions, meetings), so nothing here names a real project. Floors and belts are vectors (no
// baked plate), so the plant can take any number of lines, benches and rooms: the floor grows with them.
import { bigFoot, blockFoot, meetingFoot, PAD, push, stationFoot, tankFoot, type Foot } from '../footprint.ts';
import type { Layout, LinePlace, Scenery, StationPlace, Vec3, ZonePlace } from '../layout.ts';
import { modelOf } from '../stations.ts';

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
  build: ['staging', 'VPS 测试站', '#7fb6e8', 0.7],
  deploy: ['staging', 'VPS 测试站', '#7fb6e8', 0.7],
  accept: ['accept', '验收台', '#f0be55', 0.5],
  gate: ['release', '放行门', '#f59a23', 0.3],
  main: ['ship', '云端', '#e7a3c4', 0.55],
  cloud: ['ship', '云端', '#e7a3c4', 0.55],
  launch: ['ship', '云端', '#e7a3c4', 0.55],
  prod: ['prod', '生产', '#6cc7d8', 0.75],
  done: ['done', '完成', '#6fcf9a', 0.9],
};

const ROW = 34;
const STEP = 26;
/** A machine's platform is this wide, with the gap to the next; the machine room holds two or three side by side. */
const BAY_DX = 30;
/** The first runner rack from its platform's west edge, and from one rack to the next: clear floor between them. */
const RACK_X0 = 10;
const RACK_DX = 8.5;
/** Between the two rows of heavy bays: the front row's pictures stay under the back row's card keys. */
const ROW_GAP = 9;
/** Floor in front of a platform for the AIs that wait for CI. */
const WAIT_DEEP = 6;
/** Floor between two machine platforms, and between a platform and the trunk. */
const AISLE = 15;
const BENCH_DX = 13;
const BENCH_DZ = 13;
const MEET_DZ = 18;
const MEET_SC = 0.7;
const TANK_R = 1.6;
/** From one service building to the next: its ground (10 by 10, drawn larger) and clear floor. */
const SVC_PITCH = 21;
const blockOf = ([x0, z0, x1, z1]: Foot): Foot => [x0 - PAD, z0 - PAD, x1 + PAD, z1 + PAD];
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
  const allOf = (l: MultiLineInput['lines'][number]) => l.stations ?? o.stations;
  // release steps after a gate carry one batch for every line that runs through that gate: they stand once, on
  // the release road, not on each belt; the finished ones leave from the yard at its end (REQ-570)
  const gated = (l: MultiLineInput['lines'][number]) => allOf(l).some((s) => s.release === 'gate');
  const roads1 = (l: MultiLineInput['lines'][number]) => allOf(l).some((s) => !!s.release && s.release !== 'gate');
  const shared = (l: MultiLineInput['lines'][number], s: MultiLineStation) => gated(l) && roads1(l) && ((!!s.release && s.release !== 'gate') || s.kind === 'done');
  const stOf = (l: MultiLineInput['lines'][number]) => allOf(l).filter((s) => !shared(l, s));
  // columns: the longest line sets them; a station of another line stands in the column of the same step id,
  // a step only that line has takes the next free column after its predecessor
  const main = [...o.lines].sort((a, b) => Number(gated(b)) - Number(gated(a)) || allOf(b).length - allOf(a).length)[0];
  const mainAll = main ? allOf(main) : [];
  const mainIds = mainAll.map((s) => s.id);
  const roadSteps = main ? mainAll.filter((s) => shared(main, s)) : [];
  // the test site is an island: the test room and acceptance stand on it. A line with no test room (deploy step) stands
  // in a row north of it, so its belt never crosses the island. A build step alone (the phone's internal build) is no test site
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
  const reviewCol = mainAll.findIndex((s) => s.kind === 'review' || s.kind === 'check');
  const gateCol = mainAll.findIndex((s) => s.kind === 'gate');
  // the machine room is its own district across the lines: platforms one behind the other, a rail on each side
  // a server that neither runs CI nor takes heavy jobs (a site's own host) is no part of the machine room
  const inRoom = (o.machines ?? []).filter((m) => m.runners > 0 || (m.heavy ?? 0) > 0);
  const all = inRoom.length ? inRoom : (o.machines ?? []);
  // a machine's runner racks stand in one row, so the platforms are as wide as the longest row
  const bayW = Math.max(BAY_DX, RACK_X0 + (Math.max(1, ...all.map((m) => m.runners)) - 1) * RACK_DX + 3.2);
  const ROOM = bayW + 12;
  const xOf = (c: number) =>c * STEP + (reviewCol >= 0 && c > reviewCol ? ROOM : 0);
  const lastCol = Math.max(0, ...cols.flat());
  const lastX = xOf(lastCol);
  const end = lastX + 7;
  const z0 = 0;
  const zOf = (li: number) => z0 + li * ROW;
  const gx = reviewCol >= 0 ? xOf(reviewCol) : null;
  const room = gx === null ? null : { x0: gx + 6, x1: gx + ROOM + 4 };
  const slotsOf = (m: (typeof all)[number]) => Math.min(8, Math.max(0, m.heavy ?? 0));
  // one platform (the heavy slots' machine, else the first) has the waiting plot along its front and stands north of the trunk
  const waits = all.find((m) => slotsOf(m)) ?? all[0];
  const deepOf = (m: (typeof all)[number]) => 13 + (slotsOf(m) ? 15 + ROW_GAP * (Math.ceil(slotsOf(m) / 4) - 1) : 0) + (m === waits ? WAIT_DEEP : 0);
  const trunkZ = Math.max((zOf(0) + zOf(n - 1)) / 2, waits ? z0 - 6 + deepOf(waits) + AISLE : 0);
  const bendOf = (li: number) => (room ? trunkZ - zOf(li) : 0);
  const beltZ = (li: number) => zOf(li) + bendOf(li);
  // the release gate: an amber barrier across the belts that run through it (after the gate step, else just past the belts' end)
  const gateX = gateCol >= 0 ? xOf(gateCol) + STEP / 2 : end + 3;
  // the campus of the release stands east of the gate, beside the belts that end there: rows free of longer belts, else south of all of them
  const campus = roadSteps.length > 0 && gateCol >= 0;
  const longOnes = rows.map((l, li) => !gated(l) && xOf(Math.max(0, ...(cols[li] ?? []))) > gateX - 4);
  const first = Math.max(0, rows.findIndex(gated));
  const wall = longOnes.findIndex((x, li) => x && li >= first);
  const rowsFree = (wall < 0 ? n : wall) - first;
  const inRows = campus && !longOnes.slice(0, first).some(Boolean) && (wall < 0 || rowsFree >= 3);
  const campusZ = inRows ? zOf(first) - 6 : zOf(n - 1) + 9;
  const roadZ = campus ? campusZ + 28 : zOf(n - 1);
  const campusEnd = roadZ + 9;
  const joinX = gateX + 5;
  /** z of each belt that goes through the machine room. */
  const through: number[] = [];
  const lines: LinePlace[] = rows.map((l, li) => {
    // a line keeps its colour whatever row it stands in
    const c = LINE_COLORS[o.lines.indexOf(l) % LINE_COLORS.length] as (typeof LINE_COLORS)[number];
    const z = zOf(li);
    const stations: StationPlace[] = stOf(l).map((s, si) => ({ id: s.id, kind: `${spriteOf(s.kind)}${c.variant}`, at: [xOf(cols[li]?.[si] ?? si), 0, z] as Vec3, slot: [0, 0], model: modelOf(s.kind, `${s.id} ${s.name ?? ''}`), ...(l === main ? { n: mainIds.indexOf(s.id) + 1 } : {}) }));
    const path: (number | Vec3)[] = [[-6, 0, z] as Vec3];
    stations.forEach((st, i) => {
      if (room && st.at[0] > room.x1 && (i === 0 || (stations[i - 1] as StationPlace).at[0] < room.x0)) {
        // right angles only: every belt turns into the one trunk at the same place, and out of it at the same place
        through.push(z);
        path.push([room.x0, 0, z] as Vec3, [room.x0, 0, beltZ(li)] as Vec3, [room.x1, 0, beltZ(li)] as Vec3, [room.x1, 0, z] as Vec3);
      }
      path.push(i);
    });
    // the belts of the gate end at the release road; any other just past its last step
    const at1 = (stations[stations.length - 1]?.at[0] ?? 0) + 7;
    if (campus && gated(l)) path.push([joinX, 0, z] as Vec3, [joinX, 0, roadZ] as Vec3);
    else path.push([campus ? at1 : end, 0, z] as Vec3);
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
  // the hall: belts in the north; AI benches (one per live session) on the floor south of the belts, so the
  // middle of the plant is busy when the factory is; meeting rooms (one per open meeting) in a west block
  const benches = seats(o.benches ?? 0, BENCH_MIN, BENCH_CAP);
  const meets = seats(o.meetings ?? 0, MEET_MIN, MEET_CAP);
  const hx1 = gx === null ? end : gx - 5;
  const hx0 = -15;
  const benchCols = Math.max(3, Math.floor((hx1 - 3 - (hx0 + 4)) / BENCH_DX) + 1);
  const benchRows = Math.max(1, Math.ceil(benches / benchCols));
  const benchZ0 = zMax + 14;
  const mx1 = hx0 - 1;
  const mx0 = mx1 - 13;
  const benchSlots: Vec3[] = Array.from({ length: benches }, (_, i) => [hx0 + 4 + (i % benchCols) * BENCH_DX, 0, benchZ0 + Math.floor(i / benchCols) * BENCH_DZ] as Vec3);
  const meetSlots: Vec3[] = Array.from({ length: meets }, (_, i) => [(mx0 + mx1) / 2, 0, z0 - 1 + i * MEET_DZ] as Vec3);
  const westDeep = Math.max(benchZ0 + benchRows * BENCH_DZ - 2, z0 - 1 + meets * MEET_DZ);

  // machine room: one walled platform per machine with floor between them; no belt crosses one. Feeder belts
  // leave the trunk and run along one side of the platforms
  const bays: NonNullable<Layout['bays']> = [];
  const heavySlots: Vec3[] = [];
  const branches: Vec3[][] = [];
  let roomBottom = trunkZ;
  let waitBay: Layout['waitBay'];
  if (room) {
    const x0 = room.x0 + 5.6;
    const x1 = x0 + bayW - 1.2;
    const rail = room.x0; // the feeders go on from the side where the belts join the trunk
    for (const m of all) {
      const d = deepOf(m);
      const north = m === waits;
      const zTop = north ? trunkZ - AISLE - d : roomBottom + AISLE;
      if (!north) roomBottom = zTop + d;
      const racks = Array.from({ length: m.runners }, (_, r) => [x0 + RACK_X0 + r * RACK_DX, 0, zTop + 6] as Vec3);
      bays.push({ id: m.id, box: [x0, zTop, x1, zTop + d], machine: [x0 + 2.4, 0, zTop + 6], racks });
      const mid = zTop + d / 2;
      branches.push([[rail, 0, trunkZ], [rail, 0, mid], [x0, 0, mid]]);
      // four bays to a row, in even cells over the whole floor between the racks and the waiting plot
      const rows = Math.ceil(slotsOf(m) / 4);
      const plot = north ? WAIT_DEEP : 0;
      const [top, bottom] = [zTop + 11, zTop + d - plot - 1];
      for (let h = 0; h < slotsOf(m); h++) heavySlots.push([x0 + (((h % 4) + 0.5) * (x1 - x0)) / 4, 0, top + ((Math.floor(h / 4) + 0.5) * (bottom - top)) / rows]);
      if (north) waitBay = [x0 + 0.8, zTop + d - WAIT_DEEP, x1 - 0.8, zTop + d - 0.6];
    }
  }
  // from here on every building takes its ground (footprint.ts): each new one is pushed on until it is clear of all
  // that stand already. The stations on the belts and the machines' platforms stand first and do not move
  const taken: Foot[] = [
    ...lines.flatMap((l) => l.stations.map(stationFoot)),
    ...bays.map((b) => blockOf(b.box)),
    ...meetSlots.map((at) => meetingFoot(at[0], at[2], MEET_SC)),
  ];
  const place = (box: Foot, axis: 0 | 1, foot: Foot = blockFoot(box)): Foot => {
    const d = push(foot, taken, axis);
    const to = (f: Foot): Foot => (axis ? [f[0], f[1] + d, f[2], f[3] + d] : [f[0] + d, f[1], f[2] + d, f[3]]);
    taken.push(to(foot));
    return to(box);
  };
  const gatehouse = gateCol >= 0 ? place(campus ? [joinX + 2.6, campusZ + 0.6, joinX + 9.4, campusZ + 6.2] : [gateX - 7, zMax + 4, gateX - 1.8, zMax + 8.6], campus ? 0 : 1) : undefined;
  const cage = campus ? place([joinX + 2.4, roadZ - 14, joinX + 13, roadZ - 4.4], 0) : undefined;
  // the release road runs east from the gate; its steps stand big behind it, each on its own stretch
  const BIG: Record<string, [NonNullable<StationPlace['big']>['k'], number, number]> = { main: ['depot', 18, 14], merge: ['depot', 18, 14], cloud: ['hangar', 20, 15], build: ['hangar', 20, 15], launch: ['pad', 18, 18], prod: ['hall', 25, 17], done: ['yard', 20, 18] };
  const places: { s: MultiLineStation; x: number; w: number }[] = [];
  let run = joinX + 16;
  let hallBox: Foot | null = null;
  if (campus) {
    const stations: StationPlace[] = roadSteps.map((s) => {
      const b = BIG[s.kind];
      const w = b?.[1] ?? 10;
      const d = b?.[2] ?? 0;
      const make = (x: number): StationPlace => {
        // the road runs through the middle of each: the body behind it, the doorway and front over it (campus.through)
        const box: Foot = [x - w / 2, roadZ - 4 - d, x + w / 2, roadZ - 2.3];
        return { id: s.id, kind: spriteOf(s.kind), at: [x, 0, roadZ] as Vec3, slot: [0, b ? -4 - d / 2 : -5], n: mainIds.indexOf(s.id) + 1, ...(b ? { big: { k: b[0], box } } : {}) };
      };
      const first = make(run + w / 2);
      const foot = first.big ? bigFoot(first.big.k, first.big.box, roadZ) : stationFoot(first);
      const x = run + w / 2 + push(foot, taken, 0);
      const st = make(x);
      taken.push(st.big ? bigFoot(st.big.k, st.big.box, roadZ) : stationFoot(st));
      if (st.big?.k === 'hall') hallBox = st.big.box;
      places.push({ s, x, w });
      run = x + w / 2 + 5;
      return st;
    });
    const last = places[places.length - 1] as (typeof places)[number];
    const path: (number | Vec3)[] = [[joinX, 0, roadZ] as Vec3, ...stations.map((_, i) => i), [last.x + last.w / 2 + 2, 0, roadZ] as Vec3];
    lines.push({ id: 'release', css: '#ff6a1f', crate: 'crate0', sc: 1.25, stations, path, road: true });
  }
  // the launch corner east of the belts (and of all that stands on the road): a production hall with no road to it stands there
  const cx0 = Math.max(end, campus ? Math.max(run, ...taken.map((f) => f[2])) : gateX) + 2;
  const cx1 = campus ? cx0 : cx0 + 22;
  const southZ = campus && !inRows ? roadZ + 6 : zMax;
  const tank = room ? place([room.x1 - 3.6, roomBottom - 0.6, room.x1 - 0.4, roomBottom + 2.6], 1, tankFoot(room.x1 - 2, roomBottom + 1, TANK_R)) : undefined;
  // no production step on a road: the production hall stands alone in the corner, a plain road leads there from the gate
  const roads: Vec3[][] = [];
  if (!hallBox && o.prod) {
    const zm = (zOf(0) + zMax) / 2;
    hallBox = place([cx0 + 3.5, zm - 8, cx0 + 18.5, zm + 4], 0);
    const cx = (hallBox[0] + hallBox[2]) / 2;
    roads.push([[gateX, 0, zMax + 5], [cx, 0, zMax + 5], [cx, 0, zm + 6.5]]);
  }

  // zones after the room: one per run of columns of the same zone (main line's kinds); the production step
  // moved into the launch corner, so its column joins the run before it
  const after: { kind: string; x: number }[] = [];
  if (main && gx !== null) mainAll.forEach((s, i) => (xOf(i) > gx && !(campus && roadSteps.includes(s)) ? after.push({ kind: s.kind, x: xOf(i) }) : undefined));
  const runs: { id: string; label: string; color: string; lift: number; x0: number; x1: number }[] = [];
  for (const p of after) {
    const z = ZONE_OF[site && p.kind === 'accept' ? 'deploy' : p.kind];
    if (!z || z[0] === 'prod') continue;
    const prev = runs[runs.length - 1];
    if (prev && prev.id === z[0]) prev.x1 = p.x + STEP / 2;
    else if (prev) {
      prev.x1 = Math.max(prev.x1, p.x - STEP / 2);
      runs.push({ id: z[0], label: z[1], color: z[2], lift: z[3], x0: p.x - STEP / 2, x1: p.x + STEP / 2 });
    } else runs.push({ id: z[0], label: z[1], color: z[2], lift: z[3], x0: p.x - STEP / 2, x1: p.x + STEP / 2 });
  }
  // the yard: the test room under the test station and the acceptance room under acceptance (row A, right under
  // the belts, or under the release road east of the gate); connected services on a strip along the south edge,
  // one building per group, from its west end so none stands in front of the stations and test rooms; nothing when no fact stands there
  const zA = (x0: number) => (x0 >= gateX - 1 ? southZ : zMax) + 7;
  const lotA: { id: string; box: [number, number, number, number] }[] = [];
  for (const p of after) {
    const id = p.kind === 'deploy' || p.kind === 'build' ? 'site:staging' : p.kind === 'accept' ? 'accept' : '';
    if (!id || lotA.some((l) => l.id === id)) continue;
    const x0 = p.x - STEP / 2;
    lotA.push({ id, box: place([x0 + 1.2, zA(x0), x0 + 10.8, zA(x0) + 10], 1) });
  }
  // a test site with no test room on the floor takes a service lot
  const svcN = Math.max(0, o.services ?? 0) + (lotA.some((l) => l.id === 'site:staging') ? 0 : 1);
  const rowB = (o.services ?? 0) > 0;
  const zB0 = Math.max(lotA.length ? Math.max(...lotA.map((l) => l.box[3])) + 2 : zMax + 5, roomBottom + 1, benchZ0 + benchRows * BENCH_DZ - 2.5);
  const yX1 = cx0 - 1;
  // every group has its building: a strip too short for them takes another row
  const perRow = Math.max(1, Math.floor((yX1 - hx0) / SVC_PITCH));
  const lotB = rowB ? Array.from({ length: svcN }, (_, j) => {
    const [x, z] = [hx0 + (j % perRow) * SVC_PITCH + (SVC_PITCH - 10) / 2, zB0 + Math.floor(j / perRow) * SVC_PITCH];
    return { id: 'svc', box: place([x, z, x + 10, z + 10], 1) };
  }) : [];
  // the floor reaches under everything that stands on it
  const south = Math.max(...taken.map((f) => f[3]));
  const deep = Math.max(rowB || lotA.length ? south + 1 : southZ + 6, south + 1, roomBottom + 2, westDeep + 3, (hallBox?.[3] ?? 0) + 3);
  // with a second row the lots stand on their own strip along the south edge (external services)
  const yZ = lotB.length ? Math.min(...lotB.map((l) => blockFoot(l.box)[1])) : deep;
  const zBox = (x0: number, x1: number, full = false): [number, number, number, number] => [x0, z0 - 8, x1, full ? deep : yZ];
  const zones: ZonePlace[] = [];
  if (meets) zones.push({ id: 'meet', label: '会议室', box: zBox(mx0, mx1, true), sign: [(mx0 + mx1) / 2, 0, deep - 0.6], color: '#b99cf2', lift: 0.6 });
  // the hall's belt part and its bench floor are two platforms: the benches read as their own room
  zones.push({ id: 'hall', label: '开发间', box: [hx0, z0 - 8, hx1, benchZ0 - 5], color: '#8fb0f0', lift: 0.5 });
  zones.push({ id: 'bench', label: 'AI 工位', box: [hx0, benchZ0 - 5, hx1, yZ], sign: [(hx0 + hx1) / 2, 0, yZ - 0.6], color: '#9fc2ee', lift: 0.55 });
  if (gx !== null && room) {
    zones.push({ id: 'gates', label: 'PR 检查', box: zBox(gx - 5, gx + 5), sign: [gx, 0, z0 - 7.4], color: '#a79ae8', lift: 0.8 });
    zones.push({ id: 'room', label: '机房', box: zBox(room.x0, room.x1), sign: [(room.x0 + room.x1) / 2, 0, yZ - 0.6], color: '#98a6c4', lift: 0.4 });
  }
  const lastRun = runs[runs.length - 1];
  // the platforms of the campus: GitHub's side (main, the build, the pad), production, the yard
  if (campus && lastRun) lastRun.x1 = gateX + 1;
  const side: ZonePlace[] = [];
  const cut = campus && yZ - campusEnd > 4;
  if (campus) {
    for (const { s, x, w } of places) {
      const z = ZONE_OF[s.kind];
      if (!z) continue;
      const prev = side[side.length - 1];
      if (prev && prev.id === z[0]) prev.box[2] = x + w / 2 + 2.5;
      else side.push({ id: z[0], label: z[1], color: z[2], lift: z[3], box: [prev ? prev.box[2] : gateX + 1, z0 - 8, x + w / 2 + 2.5, Math.min(yZ, campusEnd)] });
    }
    if (side.length) (side[side.length - 1] as ZonePlace).box[2] = cx1;
    const cloud = side[0];
    if (cloud) cloud.sign = [cloud.box[2] - 14, 0, campusEnd - 0.8];
    // what is south of the campus: the rows of longer belts
    if (cut) zones.push({ id: 'south', label: '', box: [lastRun?.x0 ?? gateX + 1, campusEnd, cx1, yZ], color: '#b9c3d8', lift: 0.4 });
  } else if (lastRun) lastRun.x1 = hallBox ? Math.max(lastRun.x1, cx0) : Math.max(lastRun.x1, end + 1.5, gateX + 2);
  // the platforms after the room are named by their stations' chips (no sign of their own: less to read)
  // the gate's own platform ends with the campus, so a close-up of the release frames the release
  for (const r of runs) {
    const box: [number, number, number, number] = cut && r === lastRun ? [r.x0, z0 - 8, r.x1, campusEnd] : zBox(r.x0, r.x1);
    const zone: ZonePlace = { id: r.id, label: r.label, box, color: r.color, lift: r.lift };
    if (site && r.id === 'staging') {
      zone.sign = [(r.x0 + r.x1) / 2, 0, yZ - 0.6];
      // the rows north of the island have a platform of their own under their belts, with floor between the two
      if (firstOnSite > 0) {
        box[1] = zOf(firstOnSite) - 11;
        zones.push({ id: 'pass', label: '', box: [r.x0, z0 - 8, r.x1, box[1] - 1.5], color: '#b9c3d8', lift: 0.4 });
      }
    }
    zones.push(zone);
  }
  const prodZ = ZONE_OF.prod as [string, string, string, number];
  zones.push(...side);
  if (rowB) zones.push({ id: 'yard', label: '外部服务', box: [hx0, yZ, campus ? cx1 : lastRun ? lastRun.x1 : cx0, deep], color: '#aab6cc', lift: 0.35 });
  if (hallBox && !campus) zones.push({ id: prodZ[0], label: prodZ[1], box: zBox(lastRun ? lastRun.x1 : cx0, cx1, true), color: prodZ[2], lift: prodZ[3] });

  // building lots: rooms of row A, services of the strip, the production hall in the corner
  const lots: NonNullable<Layout['lots']> = [...lotA, ...lotB];
  if (hallBox) lots.push({ id: 'site:prod', box: hallBox });

  // scenery: utilities in the south yard, the release barrier (no wall round the whole: each zone is an island)
  const sc: Scenery[] = [];
  if (tank) sc.push({ k: 'tank', x: (tank[0] + tank[2]) / 2, z: (tank[1] + tank[3]) / 2, r: TANK_R, h: 4.2, top: '#eef1f8', band: '#46d6f0' });
  // the release gate is the model of the gate step itself (stations.ts): one barrier per belt that runs through it
  const barred = rows.map((_, li) => li).filter((li) => !campus || gated(rows[li] as MultiLineInput['lines'][number]));
  const gateStep = gateCol >= 0;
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
    meetings: meetSlots.map((at, i) => [`m${i}`, at[0], 0, at[2], MEET_SC] as [string, number, number, number, number]),
    benchSlots,
    bays,
    heavySlots,
    ...(waitBay ? { waitBay } : {}),
    machineScale: 0.62,
    rackScale: 0.72,
    scenery: sc,
    branches,
    ...(crossed.length ? { shared: crossed } : {}),
    ...(gateStep ? { release: [xOf(gateCol), 0, zOf(barred[0] ?? 0)] as Vec3 } : {}),
    // the batch tray stands at the gatehouse, beside the start of the release road
    ...(cage ? { cage } : gateStep ? { tray: [gateX - 30, 0, deep + 4] as Vec3 } : {}),
    // the entrance sign stands in front of the plant, below its near edge
    legend: [gateX - 40, 0, deep + (campus ? 104 : 88)],
    ...(gatehouse ? { gatehouse } : {}),
    lineSigns: rows.map((l, li) => [l.id, -10.5, 0, zOf(li)] as [string, number, number, number]),
    lots,
    roads,
    aisleZ: zMax + 5,
  };
}
