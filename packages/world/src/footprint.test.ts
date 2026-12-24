import { describe, expect, test } from 'vitest';
import { Campus, type BigKind, type Pen } from './campus.ts';
import { bigFoot, BELT_CLEAR, CLEAR, benchBox, FAN, footprints, GROW, houseFoot, MACHINE, MACHINE_AT, multiLineLayout, overlaps, RACK, resolveLine, roomBox, runBoxes, sizeOf, slab, SLOT, stationBox, type Box, type Size } from './index.ts';
import { drawStation, MODEL_TOP, type Model } from './stations.ts';

/** A plant as busy as it gets: four lines, four CI machines with heavy slots, meetings, many services, AI benches. */
const busy = (o: { gate: boolean; prod?: boolean }) => {
  const work = [{ id: 'intake', kind: 'intake' }, { id: 'ready', kind: 'ready' }, { id: 'work', kind: 'work' }, { id: 'pr', kind: 'review' }, { id: 'merge', kind: 'merge' }, { id: 'staging', kind: 'deploy' }, { id: 'accept', kind: 'accept' }];
  const release = [{ id: 'gate', kind: 'gate', release: 'gate' }, { id: 'main', kind: 'main', release: 'base' }, { id: 'cloud', kind: 'cloud', release: 'none' }, { id: 'launch', kind: 'launch', release: 'none' }, { id: 'prod', kind: 'prod', release: 'probe' }, { id: 'done', kind: 'done' }];
  const stations = [...work, ...(o.gate ? release : [])];
  const phone = [...work.slice(0, 4), { id: 'p_cloud', kind: 'cloud' }, { id: 'p_internal', kind: 'build' }, { id: 'p_review', kind: 'accept' }];
  return multiLineLayout({
    lines: [{ id: 'web' }, { id: 'phone', stations: phone }, { id: 'fix' }, { id: 'tool', stations: work.slice(0, 4) }],
    stations,
    machines: [{ id: 'pc', runners: 6, heavy: 8 }, { id: 'ci-1', runners: 5, heavy: 2 }, { id: 'ci-2', runners: 2, heavy: 2 }, { id: 'ci-3', runners: 2 }],
    benches: 24,
    meetings: 6,
    services: 9,
    ...(o.prod ? { prod: true } : {}),
  });
};

/** A repeatable stream of plants of every size, small ones included. */
function plants(count: number) {
  let seed = 691;
  const int = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const some = <T>(a: T[]) => a.filter(() => int(3) > 0);
  const work = ['intake', 'ready', 'work', 'review', 'merge', 'deploy', 'accept'];
  const release = ['gate', 'main', 'cloud', 'launch', 'prod', 'done'];
  const step = (kind: string) => ({ id: kind, kind, ...(kind === 'gate' ? { release: 'gate' } : kind !== 'done' && release.includes(kind) ? { release: 'none' } : {}) });
  return Array.from({ length: count }, () => {
    const stations = [...(int(4) ? work : some(work)), ...(int(2) ? [] : int(2) ? release : some(release))].map(step);
    return {
      lines: Array.from({ length: 1 + int(5) }, (_, i) => ({ id: `l${i}`, ...(i && !int(3) ? { stations: some(work).map(step) } : {}) })),
      stations,
      machines: Array.from({ length: int(5) }, (_, i) => ({ id: `m${i}`, runners: int(7), heavy: int(10) })),
      benches: int(31),
      meetings: int(9),
      services: int(12),
      ...(int(2) ? { prod: true } : {}),
    };
  });
}

/** The pairs of footprints that are closer than they may be: a building apart, but for the desks of the bench floor
 * (side by side) and the tanks and chimneys of the intake corner (one cluster). */
function crowded(L: Parameters<typeof footprints>[0]) {
  const all = footprints(L);
  const cluster = (id: string) => id.startsWith('tank') || id.startsWith('stack');
  const gap = (a: string, b: string) => ((a.startsWith('bench') && b.startsWith('bench')) || (cluster(a) && cluster(b)) ? 0 : CLEAR);
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlaps(a.box, b.box, gap(a.id, b.id) - 0.01)).map((b) => `${a.id} / ${b.id}`));
}

describe('nothing stands in anything else (REQ-691)', () => {
  test('a small plant: two lines, one machine, three services, no release road', () => {
    const stations = ['intake', 'ready', 'work', 'review', 'merge', 'deploy', 'accept'].map((kind) => ({ id: kind, kind }));
    expect(crowded(multiLineLayout({ lines: [{ id: 'a' }, { id: 'b' }], stations, machines: [{ id: 'pc', runners: 2, heavy: 2 }], services: 3 }))).toEqual([]);
  });
  test('any two footprints keep their clearance on plants of every size', () => {
    const bad = plants(1500).flatMap((o) => {
      const L = multiLineLayout(o);
      // a box that is not a number would overlap nothing
      const lost = footprints(L).filter((f) => !f.box.every(Number.isFinite)).map((f) => f.id);
      const hits = [...lost, ...crowded(L)];
      return hits.length ? [{ hits, o: JSON.stringify(o) }] : [];
    });
    const kinds = new Map<string, number>();
    for (const b of bad) for (const h of b.hits) kinds.set(h.replace(/ [^ ]*\d+(?= |$)/g, ''), (kinds.get(h.replace(/ [^ ]*\d+(?= |$)/g, '')) ?? 0) + 1);
    expect({ count: bad.length, kinds: [...kinds], first: bad[0] }).toEqual({ count: 0, kinds: [], first: undefined });
  });

  for (const [name, o] of [['with a release road', { gate: true }], ['with a production hall alone', { gate: false, prod: true }], ['with neither', { gate: false }]] as const) {
    test(name, () => {
      const L = busy(o);
      const all = footprints(L);
      const kinds = new Set(all.map((f) => f.id.split(' ')[0]));
      for (const k of ['station', 'lot', 'meeting', 'bench', 'bay', 'tank', 'stack', 'glass']) expect([...kinds]).toContain(k);
      expect(crowded(L)).toEqual([]);
      // no belt or road runs through a free-standing thing
      const runs = [...L.lines.flatMap((l) => runBoxes(resolveLine(l).pts, l.road ? 1.8 : 0.9).map((box) => ({ id: l.id, box }))), ...(L.roads ?? []).flatMap((r) => runBoxes(r, 1.8).map((box) => ({ id: 'road', box })))];
      const free = all.filter((f) => !/^(station|bay|lot site:prod)/.test(f.id));
      expect(free.flatMap((f) => runs.filter((r) => overlaps(f.box, r.box, BELT_CLEAR - 0.01)).map((r) => `${f.id} / ${r.id}`))).toEqual([]);
      // every thing stands wholly on one island, with floor to spare round it
      const floors = L.zones!.filter((z) => z.color && z.id !== 'south').map((z) => slab(z.box));
      expect(all.filter((f) => !floors.some((s) => f.box[0] >= s[0] + 0.99 && f.box[1] >= s[1] + 0.99 && f.box[2] <= s[2] - 0.99 && f.box[3] <= s[3] - 0.99)).map((f) => `${f.id} ${f.box.map(Math.round)}`)).toEqual([]);
      // every thing stands on the floor of the plant
      const zones = L.zones!.map((z) => z.box);
      const [x0, z0, x1, z1] = [Math.min(...zones.map((z) => z[0])), Math.min(...zones.map((z) => z[1])), Math.max(...zones.map((z) => z[2])), Math.max(...zones.map((z) => z[3]))];
      expect(all.filter((f) => f.box[0] < x0 - 3 || f.box[1] < z0 - 1 || f.box[2] > x1 + 3 || f.box[3] > z1 + 1).map((f) => f.id)).toEqual([]);
    });
  }
});

/** A pen that keeps every floor point something was drawn at. */
function recorder() {
  const at: [number, number][] = [];
  const add = (x: number, z: number) => void at.push([x, z]);
  const ctx = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : () => ({ addColorStop: () => {} })) }) as unknown as CanvasRenderingContext2D;
  const pen: Pen = {
    ctx, K: 4, SIN: 0.42, COS: 0.906, t: 1.3, reduce: false,
    SX: (x, _y, z) => (add(x, z), x),
    SY: (_x, y) => y,
    poly: (p) => p.forEach(([x, , z]) => add(x, z)),
    prism: (x0, z0, x1, z1) => (add(x0, z0), add(x1, z1)),
    finish: () => {}, softShadow: () => {}, lamp: (x, _y, z) => add(x, z), ring: () => {}, mix: (h) => h,
    tank: (t) => (add(t.x - t.r, t.z - t.r), add(t.x + t.r, t.z + t.r)),
    house: ([x0, z0, x1, z1]) => (add(x0 - 0.35, z0 - 0.35), add(x1 + 0.35, z1 + 0.35)),
    gable: ([x0, z0, x1, z1]) => (add(x0, z0), add(x1, z1)),
  };
  const out = (b: Box) => at.filter(([x, z]) => x < b[0] - 0.01 || x > b[2] + 0.01 || z < b[1] - 0.01 || z > b[3] + 0.01);
  return { pen, at, out };
}
const ground = (b: Box, fx: number, fz: number): Box => [fx + (b[0] - fx) / GROW, fz + (b[1] - fz) / GROW, fx + (b[2] - fx) / GROW, fz + (b[3] - fz) / GROW];

describe('the footprints cover what is drawn', () => {
  test("a machine's fan stands wholly on its machine's floor, left of the cabinet (REQ-694)", () => {
    // from the cabinet's middle: the fan's base, and the floor the machine has
    expect(FAN.dx - FAN.half).toBeGreaterThanOrEqual(-MACHINE_AT - MACHINE[0] / 2);
    expect(Math.abs(FAN.dz) + FAN.half).toBeLessThanOrEqual(MACHINE[1] / 2);
    expect(FAN.r).toBeLessThanOrEqual(FAN.half);
    expect(FAN.dx + FAN.half).toBeLessThan(-2.5);
  });
  test('every station model', () => {
    for (const m of Object.keys(MODEL_TOP) as Model[]) {
      const r = recorder();
      for (const front of [false, true]) drawStation(r.pen, m, front, 0, 0, { col: '#fff', live: true });
      expect(r.at.length, m).toBeGreaterThan(5);
      expect(r.out(ground(stationBox(m, 0, 0), 0, 0)), m).toEqual([]);
    }
  });
  test('every building of the release road', () => {
    const road = 0;
    for (const [k, w, d] of [['depot', 18, 14], ['hangar', 20, 15], ['pad', 18, 18], ['hall', 25, 17], ['yard', 20, 18]] as [BigKind, number, number][]) {
      const box: Box = [-w / 2, road - 4 - d, w / 2, road - 2.3];
      const r = recorder();
      const campus = new Campus(r.pen);
      if (k === 'pad') campus.pad(box, undefined, 4);
      else campus.house(k, box, undefined, { css: '#fff', glass: '#fff', landed: 16, done: 30, carried: 4 });
      campus.through(k, box, road, undefined, '#fff');
      expect(r.out(ground(bigFoot(k, box, road), 0, road)), k).toEqual([]);
    }
  });
  test('a lot keeps its building inside its footprint', () => {
    expect(houseFoot([0, 0, 10, 10])).toEqual([-4.52, -4.52, 14.52, 14.52].map((v) => expect.closeTo(v, 1)));
  });
});

describe('what stands in an island is spread evenly over it (REQ-691)', () => {
  type Item = { at: [number, number]; size: Size };
  /** Left margin less right margin of each row, and top less bottom. */
  const lean = ([x0, z0, x1, z1]: Box, items: Item[]) => {
    const rows = new Map<number, Item[]>();
    for (const it of items) rows.set(Math.round(it.at[1]), [...(rows.get(Math.round(it.at[1])) ?? []), it]);
    const x = [...rows.values()].map((r) => Math.min(...r.map((i) => i.at[0] - i.size[0] / 2)) - x0 - (x1 - Math.max(...r.map((i) => i.at[0] + i.size[0] / 2))));
    const z = Math.min(...items.map((i) => i.at[1] - i.size[1] / 2)) - z0 - (z1 - Math.max(...items.map((i) => i.at[1] + i.size[1] / 2)));
    return Math.max(...x.map(Math.abs), Math.abs(z));
  };
  const lot = (b: Box): Item => ({ at: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], size: sizeOf(houseFoot(b)) });
  const of = (v: [number, number, number], size: Size): Item => ({ at: [v[0], v[2]], size });
  for (const [name, o] of [['with a release road', { gate: true }], ['with a production hall alone', { gate: false, prod: true }]] as const) {
    test(name, () => {
      const L = busy(o);
      const zone = (id: string) => L.zones!.find((z) => z.id === id)!.box;
      for (const b of L.bays!) {
        const slots = L.heavySlots!.filter((h) => h[0] > b.box[0] && h[0] < b.box[2] && h[2] > b.box[1] && h[2] < b.box[3]);
        const w = L.waitBay!;
        const plot: Item[] = w[1] > b.box[1] && w[3] < b.box[3] ? [{ at: [(w[0] + w[2]) / 2, (w[1] + w[3]) / 2], size: sizeOf(w) }] : [];
        // the belt runs through the platform (REQ-679): it is one of the things on it
        const belt: Item = { at: [(b.box[0] + b.box[2]) / 2, b.dock![2]], size: [b.box[2] - b.box[0], 1.8] };
        expect(lean(b.box, [of([b.machine[0] - MACHINE_AT, 0, b.machine[2]], MACHINE),...b.racks.map((r) => of(r, RACK)), belt, ...slots.map((h) => of(h, SLOT)), ...plot]), b.id).toBeLessThan(0.01);
      }
      // the platforms, one after another on the belt, stand together in the middle of the machine room
      const room = zone('room');
      expect(Math.abs(Math.min(...L.bays!.map((b) => b.box[0])) - room[0] - (room[2] - Math.max(...L.bays!.map((b) => b.box[2]))))).toBeLessThan(0.01);
      expect(lean(zone('bench'), L.benchSlots!.map((v) => { const b = benchBox(v[0], v[2]); return { at: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], size: sizeOf(b) }; }))).toBeLessThan(0.01);
      expect(lean(zone('meet'), L.meetings!.map((m) => ({ at: [m[1], m[3]], size: sizeOf(roomBox(m[1], m[3], m[4])) })))).toBeLessThan(0.01);
      expect(lean(zone('yard'), L.lots!.filter((l) => l.id === 'svc').map((l) => lot(l.box)))).toBeLessThan(0.01);
      // the test room and acceptance: equal floor at their two sides
      const island = zone('staging');
      const lots = L.lots!.filter((l) => l.id === 'site:staging' || l.id === 'accept').map((l) => lot(l.box));
      expect(lean([island[0], lots[0]!.at[1] - lots[0]!.size[1], island[2], lots[0]!.at[1] + lots[0]!.size[1]], lots)).toBeLessThan(0.01);
    });
  }
});
