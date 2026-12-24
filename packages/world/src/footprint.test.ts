import { describe, expect, test } from 'vitest';
import { Campus, type BigKind, type Pen } from './campus.ts';
import { bigFoot, BELT_CLEAR, CLEAR, footprints, GROW, houseFoot, multiLineLayout, overlaps, resolveLine, runBoxes, stationBox, type Box } from './index.ts';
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

describe('nothing stands in anything else (REQ-691)', () => {
  for (const [name, o] of [['with a release road', { gate: true }], ['with a production hall alone', { gate: false, prod: true }], ['with neither', { gate: false }]] as const) {
    test(name, () => {
      const L = busy(o);
      const all = footprints(L);
      const kinds = new Set(all.map((f) => f.id.split(' ')[0]));
      for (const k of ['station', 'lot', 'meeting', 'bench', 'bay', 'tank', 'stack', 'glass']) expect([...kinds]).toContain(k);
      // benches are desks side by side on one floor: they need not be a building apart
      const gap = (a: string, b: string) => (a.startsWith('bench') && b.startsWith('bench') ? 0 : a.startsWith('station') && b.startsWith('station') ? CLEAR : a.startsWith('tank') || a.startsWith('stack') ? 0 : CLEAR);
      const hits = all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlaps(a.box, b.box, gap(a.id, b.id) - 0.01)).map((b) => `${a.id} / ${b.id}`));
      expect(hits).toEqual([]);
      // no belt or road runs through a free-standing thing
      const runs = [...L.lines.flatMap((l) => runBoxes(resolveLine(l).pts, l.road ? 1.8 : 0.9).map((box) => ({ id: l.id, box }))), ...(L.roads ?? []).flatMap((r) => runBoxes(r, 1.8).map((box) => ({ id: 'road', box })))];
      const free = all.filter((f) => !/^(station|bay|lot site:prod)/.test(f.id));
      expect(free.flatMap((f) => runs.filter((r) => overlaps(f.box, r.box, BELT_CLEAR - 0.01)).map((r) => `${f.id} / ${r.id}`))).toEqual([]);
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
