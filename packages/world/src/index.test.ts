import { describe, expect, test } from 'vitest';
import { altitude, Campus, type BigKind, type Pen } from './campus.ts';
import { frameAt, planReplay } from './replay.ts';
import { ONE_REPO_ONE_MACHINE, SPRITES_1X, SPRITES_2X, along, distAt, isSolo, multiLineLayout, oneMachineWithBays, resolveLine, spot } from './index.ts';

describe('a factory with no release gate (REQ-648)', () => {
  test('no barrier, gatehouse, tray or release view', () => {
    const lines = [{ id: 'a' }];
    const build = [{ id: 'work', kind: 'work' }, { id: 'merged', kind: 'review' }];
    const none = multiLineLayout({ lines, stations: build });
    const gated = multiLineLayout({ lines, stations: [...build, { id: 'gate', kind: 'gate' }] });
    expect([none.gatehouse, none.tray]).toEqual([undefined, undefined]);
    expect(none.views!.map((v) => v.id)).not.toContain('back');
    expect(gated.views!.map((v) => v.id)).toContain('back');
  });
});

describe('capacity follows concurrency (REQ-243)', () => {
  const st = [{ id: 'work', kind: 'work' }, { id: 'pr', kind: 'review' }, { id: 'gate', kind: 'gate' }];
  const L = (benches: number, meetings: number) => multiLineLayout({ lines: [{ id: 'a' }, { id: 'b' }], stations: st, benches, meetings });
  test('one bench per session, one room per meeting, a lean floor when idle, a cap above', () => {
    expect([0, 1, 5, 10, 40].map((n) => L(n, 0).benchSlots!.length)).toEqual([3, 3, 5, 10, 30]);
    expect([0, 1, 3, 12].map((n) => L(0, n).meetings!.length)).toEqual([1, 1, 3, 8]);
    expect(L(10, 3).benchSlots!.length).toBeGreaterThan(L(1, 1).benchSlots!.length);
  });
  test('no two benches or rooms share a spot', () => {
    const l = L(30, 8);
    expect(new Set(l.benchSlots!.map((v) => v.join())).size).toBe(30);
    expect(new Set(l.meetings!.map((v) => `${v[1]},${v[3]}`)).size).toBe(8);
  });
});

describe('each machine has its own platform (REQ-657)', () => {
  const st = [{ id: 'work', kind: 'work' }, { id: 'pr', kind: 'review' }, { id: 'gate', kind: 'gate' }];
  const machines = [{ id: 'pc', runners: 5, heavy: 8 }, { id: 'vps', runners: 0 }, { id: 'ci-1', runners: 2 }, { id: 'ci-2', runners: 2 }, { id: 'a', runners: 1 }, { id: 'b', runners: 1 }, { id: 'c', runners: 1 }];
  test('every belt runs through every platform, no platform overlaps another, and what belongs to a machine stands on its own (REQ-679)', () => {
    for (const lines of [[{ id: 'x' }], [{ id: 'x' }, { id: 'y' }, { id: 'z' }]]) {
      const L = multiLineLayout({ lines, stations: st, machines });
      const bays = L.bays!;
      // 'vps' runs no CI and takes no heavy job: it is no part of the machine room
      const inRoom = machines.filter((m) => m.id !== 'vps');
      expect(bays.map((b) => b.id)).toEqual(inRoom.map((m) => m.id));
      expect(bays.map((b) => b.racks.length)).toEqual(inRoom.map((m) => m.runners));
      for (const [i, a] of bays.entries()) {
        for (const at of [a.machine, ...a.racks]) expect(at[0] > a.box[0] && at[0] < a.box[2] && at[2] > a.box[1] && at[2] < a.box[3], a.id).toBe(true);
        for (const b of bays.slice(i + 1)) expect(a.box[2] <= b.box[0] || b.box[2] <= a.box[0] || a.box[3] <= b.box[1] || b.box[3] <= a.box[1], `${a.id} ${b.id}`).toBe(true);
        const room = L.zones!.find((q) => q.id === 'room')!.box;
        expect(a.box[0] >= room[0] && a.box[1] >= room[1] && a.box[2] <= room[2] && a.box[3] <= room[3], a.id).toBe(true);
        for (const l of L.lines.filter((x) => !x.road).map(resolveLine)) {
          const [d0, d1] = [distAt(l, [a.box[0], 0, a.dock[2]]), distAt(l, [a.box[2], 0, a.dock[2]])];
          expect(d1! - d0!, a.id).toBeCloseTo(a.box[2] - a.box[0]);
        }
      }
      // nothing tall of a machine and no heavy bay stands on the belt
      for (const at of [...bays.flatMap((b) => [b.machine, ...b.racks]), ...L.heavySlots!]) expect(Math.abs(at[2] - bays[0]!.dock[2])).toBeGreaterThan(3);
    }
  });
  test('the waiting plot lies on the platform of the machine with the heavy slots, clear of its machine, racks and bays', () => {
    const L = multiLineLayout({ lines: [{ id: 'x' }], stations: st, machines });
    const [x0, z0, x1, z1] = L.waitBay!;
    const pc = L.bays![0]!;
    expect(x0 >= pc.box[0] && z0 >= pc.box[1] && x1 <= pc.box[2] && z1 <= pc.box[3]).toBe(true);
    for (const at of [pc.machine, ...pc.racks, ...L.heavySlots!]) expect(at[0] > x0 && at[0] < x1 && at[2] > z0 && at[2] < z1).toBe(false);
  });
  test('no two heavy bays stand close enough for their pictures to cover each other', () => {
    const h = multiLineLayout({ lines: [{ id: 'x' }], stations: st, machines }).heavySlots!;
    expect(h).toHaveLength(8);
    for (const [i, a] of h.entries()) for (const b of h.slice(i + 1)) expect(Math.hypot(a[0] - b[0], a[2] - b[2])).toBeGreaterThan(3);
  });
});

describe('world layout', () => {
  test('every sprite the layout names was baked at level 1', () => {
    const names = [ONE_REPO_ONE_MACHINE.plate, ...ONE_REPO_ONE_MACHINE.lines.flatMap((l) => l.stations.map((s) => (s.ghost ? 'g-' : 'k-') + s.kind)), ...ONE_REPO_ONE_MACHINE.props.map((p) => p[0]), 'crate0', 'r-cobalt', 'r-green', 'r-gold'];
    for (const n of names) expect(SPRITES_1X.img[n], n).toBeDefined();
    for (const n of Object.keys(SPRITES_2X.img)) expect(SPRITES_1X.img[n]).toBeDefined();
  });

  test('the small plant has a bay for each heavy slot, all in its machine room and right of the machine', () => {
    expect(oneMachineWithBays(0)).toBe(ONE_REPO_ONE_MACHINE);
    const l = oneMachineWithBays(12);
    const [x0, z0, x1, z1] = l.zones!.find((z) => z.id === 'room')!.box;
    expect(isSolo(l)).toBe(true);
    expect(l.heavySlots).toHaveLength(8);
    for (const [x, , z] of l.heavySlots!) expect(x > l.machineSlots![0]![0] + 6 && x > x0 && x < x1 && z > z0 && z < z1).toBe(true);
  });

  test('the route passes every station in order', () => {
    const L = resolveLine(ONE_REPO_ONE_MACHINE.lines[0]!);
    const ds = L.stations.map((_, i) => L.sd[i] as number);
    expect(ds.slice(0, 5)).toEqual([...ds.slice(0, 5)].sort((a, b) => a - b));
    expect(along(L, L.sd[2]!)).toEqual(L.stations[2]!.at);
    expect(spot(L, 0)).toEqual([-40, 0, -16]);
    expect(L.len).toBeGreaterThan(100);
  });

  const steps = [
    { id: 'intake', kind: 'intake' },
    { id: 'work', kind: 'work' },
    { id: 'pr', kind: 'review' },
    { id: 'merge', kind: 'merge' },
    { id: 'staging', kind: 'deploy' },
    { id: 'accept', kind: 'accept' },
    { id: 'gate', kind: 'gate', release: 'gate' },
    { id: 'main', kind: 'main', release: 'base' },
    { id: 'launch', kind: 'launch', release: 'none' },
    { id: 'prod', kind: 'prod', release: 'probe' },
    { id: 'done', kind: 'done' },
  ];
  const lines = [{ id: 'web' }, { id: 'phone' }];

  test('the yard grows with real facts: one bench per session, one building per service group, nothing invented', () => {
    const idle = multiLineLayout({ lines, stations: steps, machines: [{ id: 'pc', runners: 2 }], benches: 1, services: 0 });
    const busy = multiLineLayout({ lines, stations: steps, machines: [{ id: 'pc', runners: 8, heavy: 8 }, { id: 'vps', runners: 0 }, { id: 'box', runners: 6 }], benches: 12, services: 4 });
    expect(idle.benchSlots).toHaveLength(3);
    expect(busy.benchSlots).toHaveLength(12);
    expect(idle.lots?.filter((l) => l.id === 'svc')).toHaveLength(0);
    expect(busy.lots?.filter((l) => l.id === 'svc')).toHaveLength(4);
    expect(idle.zones?.some((z) => z.id === 'yard')).toBe(false);
    // a busy day is a bigger plant
    const depth = (l: typeof idle) => Math.max(...(l.zones ?? []).map((z) => z.box[3]));
    expect(depth(busy)).toBeGreaterThan(depth(idle));
  });

  test('every belt station stands on its belt, not beside it', () => {
    const L = multiLineLayout({ lines, stations: steps });
    for (const l of L.lines.filter((x) => !x.road)) for (const s of l.stations) expect(s.slot, s.id).toEqual([0, 0]);
  });

  test('a line with a test site has one station for deploy and acceptance; other lines keep their acceptance steps (REQ-690)', () => {
    const phone = [...steps.slice(0, 4), { id: 'p_review', kind: 'accept' }, { id: 'done', kind: 'done' }];
    const L = multiLineLayout({ lines: [{ id: 'web' }, { id: 'phone', stations: phone }], stations: steps });
    const ids = (line: string) => L.lines.find((l) => l.id === line)!.stations.map((s) => s.id);
    expect(ids('web')).toEqual(['intake', 'work', 'pr', 'merge', 'staging', 'gate']);
    expect(ids('phone')).toContain('p_review');
    expect(L.lots?.map((l) => l.id)).not.toContain('accept');
    expect(L.lots?.map((l) => l.id)).not.toContain('site:staging');
  });

  test('the test site is one unnamed island, outside the gate and off the belts with no test step (REQ-688)', () => {
    const plain = steps.filter((s) => s.kind !== 'deploy');
    // the phone line builds for the store's internal test (a build step) and has no test room
    const phone = [...steps.slice(0, 4), { id: 'p_cloud', kind: 'cloud' }, { id: 'p_internal', kind: 'build' }, { id: 'p_review', kind: 'accept' }, { id: 'p_store', kind: 'launch' }, { id: 'done', kind: 'done' }];
    const all = [{ id: 'web' }, { id: 'phone', stations: phone }, { id: 'app' }, { id: 'factory', stations: plain }];
    const L = multiLineLayout({ lines: all, stations: steps });
    const island = L.zones!.find((z) => z.id === 'staging')!;
    const [x0, z0, x1, z1] = island.box;
    expect([island.label, island.sign, L.zones!.some((z) => z.id === 'accept')]).toEqual(['', undefined, false]);
    expect(L.release![0]).toBeGreaterThan(x1);
    // every stretch of a belt is axis-parallel: its box must miss the island
    const crosses = (p: number[][]) => p.slice(1).some((b, i) => { const a = p[i]!; return Math.max(a[0]!, b[0]!) > x0 && Math.min(a[0]!, b[0]!) < x1 && Math.max(a[2]!, b[2]!) >= z0 && Math.min(a[2]!, b[2]!) <= z1; });
    const through = L.lines.filter((l) => !l.road).map((l) => [l.id, crosses(resolveLine(l).pts)]);
    expect(through).toEqual([['phone', false], ['factory', false], ['web', true], ['app', true]]);
    // a line keeps its colour whatever row it stands in
    const before = multiLineLayout({ lines: all, stations: plain });
    for (const l of before.lines) expect(L.lines.find((x) => x.id === l.id)!.css).toBe(l.css);
  });

  test('the line that ends at an app store has a frame of its own at its end, clear of the web one (REQ-725)', () => {
    const phone = [...steps.slice(0, 4), { id: 'p_cloud', kind: 'cloud' }, { id: 'done', kind: 'done' }];
    const L = multiLineLayout({ lines: [{ id: 'web' }, { id: 'phone', stations: phone }], stations: steps });
    const [a, b] = [L.cage!, L.phoneCage!];
    expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false);
    expect(multiLineLayout({ lines, stations: steps }).phoneCage).toBeUndefined();
  });

  test('release steps stand big on the road past the belts, and the finished ones leave from the yard at its end', () => {
    const L = multiLineLayout({ lines, stations: steps });
    const road = L.lines.find((l) => l.road);
    expect(road?.stations.map((s) => s.big?.k)).toEqual(['depot', 'pad', 'hall', 'yard']);
    // the belts end at the gate, so no finished card stands on them
    expect(L.lines.filter((l) => !l.road).flatMap((l) => l.stations.map((s) => s.id))).not.toContain('done');
    // no two buildings of the release, nor the frame at the gate, stand in each other
    const boxes = [L.cage!, ...road!.stations.map((s) => s.big!.box)];
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]![0]).toBeGreaterThan(boxes[i - 1]![2]);
    const belts = L.lines.filter((l) => !l.road).flatMap((l) => l.stations.map((s) => s.at[0]));
    const prod = road?.stations.find((s) => s.id === 'prod');
    expect(prod?.at[0]).toBeGreaterThan(Math.max(...belts));
    expect(L.lots?.find((l) => l.id === 'site:prod')?.box).toEqual(prod?.big?.box);
  });

  test('no release road: a production site gets a hall and a plain road from the gate; without one, no corner', () => {
    const plain = steps.filter((s) => !s.release && s.kind !== 'gate');
    const withProd = multiLineLayout({ lines, stations: plain, prod: true });
    const none = multiLineLayout({ lines, stations: plain });
    expect(withProd.lots?.some((l) => l.id === 'site:prod')).toBe(true);
    expect(withProd.roads).toHaveLength(1);
    expect(none.lots?.some((l) => l.id === 'site:prod')).toBe(false);
    expect(none.roads).toHaveLength(0);
  });
});

describe('the campus keeps clear of other lines', () => {
  const gate = [{ id: 'work', kind: 'work' }, { id: 'pr', kind: 'review' }, { id: 'merged', kind: 'merge' }, { id: 'gate', kind: 'gate', release: 'gate' }, { id: 'main', kind: 'main', release: 'base' }, { id: 'prod', kind: 'prod', release: 'env' }, { id: 'done', kind: 'done' }];
  const long = [...'abcdefghij'].map((id) => ({ id, kind: 'build' }));
  const at = (lines: { id: string; stations?: { id: string; kind: string; release?: string }[] }[]) => {
    const L = multiLineLayout({ lines, stations: gate });
    const boxes = L.lines.find((l) => l.road)!.stations.map((s) => s.big!.box);
    const belts = L.lines.filter((l) => !l.road && l.stations.some((s) => s.id === 'j'));
    return { L, hit: belts.some((b) => boxes.some((x) => b.stations.some((s) => s.at[0] > x[0] && s.at[0] < x[2] && s.at[2] > x[1] && s.at[2] < x[3]))) };
  };
  test('a longer belt runs in front of it or behind it, never through it', () => {
    for (const lines of [[{ id: 'web' }, { id: 'l', stations: long }], [{ id: 'l', stations: long }, { id: 'web' }], [{ id: 'web' }, { id: 'x' }, { id: 'y' }, { id: 'l', stations: long }]]) expect(at(lines).hit).toBe(false);
  });
});

test('a step without a source is faint by transparency alone: no canvas filter, and nothing after it stays faint', () => {
  const filters: string[] = [];
  const alphas: number[] = [];
  const own: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(own, {
    get: (o, k) => (k in o ? o[k as string] : () => {}),
    set: (o, k, v) => ((k === 'filter' ? filters : []).push(v as string), (o[k as string] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  const seen = () => void alphas.push(ctx.globalAlpha);
  const pen: Pen = { ctx, K: 4, SIN: 0.6, COS: 0.8, t: 1, reduce: false, SX: (x) => x, SY: (_x, y) => y, poly: seen, prism: seen, finish: () => {}, softShadow: () => {}, tank: seen, house: seen, gable: seen, lamp: () => void (ctx.globalAlpha = 1), ring: () => void (ctx.globalAlpha = 1), mix: (h) => h };
  const campus = new Campus(pen);
  const box = [0, 0, 18, 14] as [number, number, number, number];
  for (const k of ['depot', 'hangar', 'hall', 'pad'] as BigKind[]) {
    alphas.length = 0;
    if (k === 'pad') campus.pad(box, { off: true }, 0);
    else {
      campus.house(k, box, { off: true }, { css: '#fff', glass: '#fff', landed: 0, done: 0, carried: 0 });
      campus.through(k, box, 16, { off: true }, '#fff');
    }
    expect(alphas.length, k).toBeGreaterThan(5);
    expect(Math.max(...alphas), k).toBeLessThanOrEqual(0.45);
    expect(ctx.globalAlpha, k).toBe(1);
  }
  expect(filters).toEqual([]);
});

describe('a launch', () => {
  test('climbs, is away, and comes back down onto the pad', () => {
    const h = [0, 2, 4, 4.9].map((s) => altitude(s) as number);
    expect(h).toEqual([...h].sort((a, b) => a - b));
    expect(h[0]).toBe(0);
    expect(altitude(10)).toBeUndefined();
    expect(altitude(25)).toBeGreaterThan(altitude(29) as number);
    expect(altitude(31)).toBe(0);
  });
});

describe('worker route replay', () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 17, 12, m)).toISOString();
  test('plan follows the steps, longer stay lasts longer, unknown stations are skipped', () => {
    const p = planReplay([{ station: 'work', at: at(0) }, { station: 'x', at: at(5) }, { station: 'pr', at: at(10) }, { station: 'done', at: at(130) }], (s) => s !== 'x');
    expect(p.frames.map((f) => f.station)).toEqual(['work', 'pr', 'done']);
    expect(p.frames[1]!.to_ms - p.frames[1]!.from_ms).toBeGreaterThan(p.frames[0]!.to_ms - p.frames[0]!.from_ms);
    expect(frameAt(p, 0).frame?.station).toBe('work');
    expect(frameAt(p, p.frames[1]!.from_ms + 1).index).toBe(1);
    expect(frameAt(p, p.total_ms + 5).done).toBe(true);
  });
});

describe('running tests are watched in a test room only by a line that has one (REQ-655)', () => {
  test('a line without a deploy step is marked', () => {
    const stations = [{ id: 'work', kind: 'work' }, { id: 'room', kind: 'deploy' }];
    const L = multiLineLayout({ lines: [{ id: 'web' }, { id: 'tool', stations: [{ id: 'work', kind: 'work' }] }], stations });
    expect(Object.fromEntries(L.lines.map((l) => [l.id, l.testRoom]))).toEqual({ web: true, tool: false });
  });
});
