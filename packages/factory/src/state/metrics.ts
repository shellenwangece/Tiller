// The efficiency numbers: every one with its target, over the last seven days; the hours the agents worked, from their
// leases. A number nobody could take is not known, never 0.
import type { Shapes } from '../contract/shapes.ts';
import { ceilingOf, startable } from './decide.ts';
import { diskFloor } from './disk-floor.ts';
import { median, r1, type Day } from './days.ts';
import type { Cards } from './cards.ts';
import type { Place } from './places.ts';

type View = NonNullable<Shapes['cockpit.metrics']>;
type Tile = View['tiles'][number];
type Sample = { at: string; v: number };
type Agg = 'median' | 'pct' | 'sum';
const MIN = 60_000;
const HOUR = 60 * MIN;
const ENGINEER_DAY_H = 8;
const LOG_MAX = 400;
const ms = (t: unknown): number => Date.parse(String(t));

type Spec = { id: Tile['id']; unit: Tile['unit']; agg: Agg; op?: '<=' | '>='; v?: number };
const SPECS: Spec[] = [
  { id: 'ci_duration', unit: 's', agg: 'median', op: '<=', v: 300 },
  { id: 'deploy_duration', unit: 's', agg: 'median', op: '<=', v: 600 },
  { id: 'merge_to_live', unit: 'min', agg: 'median', op: '<=', v: 120 },
  { id: 'first_push_pass', unit: 'pct', agg: 'pct', op: '>=', v: 80 },
  { id: 'rework', unit: 'pct', agg: 'pct', op: '<=', v: 25 },
  { id: 'verify_first_pass', unit: 'pct', agg: 'pct', op: '>=', v: 80 },
  { id: 'throughput', unit: 'per_day', agg: 'sum' },
  { id: 'lead_time', unit: 'min', agg: 'median', op: '<=', v: 20 },
];
const add = (xs: number[]): number => xs.reduce((a, x) => a + x, 0);
const value = (a: Agg, xs: number[]): number | null => (xs.length === 0 ? null : a === 'median' ? r1(median(xs) as number) : a === 'pct' ? r1((100 * add(xs)) / xs.length) : add(xs));
const met = (t: Tile['target'], v: number | null): boolean | null => (v === null || !t ? null : t.op === '<=' ? v <= t.v : v >= t.v);

/** The time each agent worked: its leases. Two at once for an hour are two hours. */
type Work = { start: number; end: number; live: boolean };
function workOf(c: Cards): Work[] {
  const now = ms(c.now);
  const shown = c.shown();
  return c.log.all(`SELECT card, min(at) AS at, max(end_at) AS end_at, min(end_pos IS NOT NULL) AS over FROM lease WHERE role <> 'person' GROUP BY attempt`).filter((l) => shown(String(l.card))).map((l) => ({ start: ms(l.at), end: l.over ? ms(l.end_at) : now, live: !l.over }));
}
const hours = (w: Work[], from: number, to: number): number => add(w.map((x) => Math.max(0, Math.min(x.end, to) - Math.max(x.start, from)))) / HOUR;

function samples(c: Cards): Map<Tile['id'], Sample[]> {
  const out = new Map<Tile['id'], Sample[]>(SPECS.map((s) => [s.id, []]));
  const put = (id: Tile['id'], s: Sample): void => void out.get(id)?.push(s);
  const branches = new Map<string, { state: string; at: string }[]>();
  const member = c.member;
  for (const r of c.log.all(`SELECT ref, at, data ->> 'repo' AS repo, data ->> 'branch' AS branch, data ->> 'state' AS state, data ->> 'what' AS what, data ->> 'seconds' AS seconds, max(pos) AS pos FROM event WHERE kind = 'run' GROUP BY ref ORDER BY pos`)) {
    if ((r.state !== 'green' && r.state !== 'red') || (member && !member.has(String(r.repo)))) continue;
    const s = { at: String(r.at), v: Number(r.seconds) };
    if (r.seconds !== null && r.what === 'check') put('ci_duration', s);
    if (r.seconds !== null && r.what === 'deploy') put('deploy_duration', s);
    if (r.what === 'check') branches.set(String(r.branch), [...(branches.get(String(r.branch)) ?? []), { state: r.state, at: s.at }]);
  }
  for (const runs of branches.values()) put('first_push_pass', { at: runs[0]?.at as string, v: runs[0]?.state === 'green' ? 1 : 0 });
  for (const p of c.over()) {
    const at = p.done_at as string;
    put('throughput', { at, v: 1 });
    if (p.merged_at && p.merged_at <= at) put('merge_to_live', { at, v: r1((ms(at) - ms(p.merged_at)) / MIN) });
    if (p.first_work && p.first_work <= at) put('lead_time', { at, v: r1((ms(at) - ms(p.first_work)) / MIN) });
    put('rework', { at, v: p.rounds > 1 ? 1 : 0 });
    put('verify_first_pass', { at, v: p.rounds > 1 ? 0 : 1 });
  }
  return out;
}

export function metricsView(c: Cards, unacked: number | undefined): View {
  const now = ms(c.now);
  const days = c.days(14);
  const week = days.slice(7);
  const [from14, from7] = [days[0]?.start as number, week[0]?.start as number];
  const today = week[6] as Day;
  const inside = (xs: Sample[], a: number, b: number): Sample[] => xs.filter((x) => ms(x.at) >= a && ms(x.at) < b);
  const read = <T>(v: T | null | undefined) => c.read(v ?? undefined);
  const all = samples(c);
  const tile = (id: Tile['id'], unit: Tile['unit'], v: number | null, target: Tile['target']): Tile => ({ id, unit, value: read(v), ...(target ? { target } : {}), met: met(target, v) });

  const member = c.member;
  // a project with nowhere to deploy to has no deploy to time
  const tiles: Tile[] = SPECS.filter((s) => s.id !== 'deploy_duration' || !member || member.test_site || member.production).map((s) => {
    const last = inside(all.get(s.id) as Sample[], from7, now + 1);
    const v = s.agg !== 'sum' ? value(s.agg, last.map((x) => x.v)) : last.length ? r1(last.length / 7) : null;
    return tile(s.id, s.unit, v, s.op ? { op: s.op, v: s.v as number } : undefined);
  });

  const work = workOf(c);
  const any = work.length > 0;
  const live = work.filter((w) => w.live).length;
  const upTo = (d: { start: number; end: number }): number => hours(work, d.start, Math.min(d.end, now));
  const mean = (a: number, b: number): number | null => (any ? r1((hours(work, a, b) * HOUR) / Math.max(1, b - a)) : null);
  const ceiling = ceilingOf(c.log, c.settings);
  // free places and cards that could start, as the dispatcher has them (decide.ts)
  const board = c.board;
  const mine = c.shown();
  const ready = startable(board).filter((n) => mine(n.card)).length;
  const idle = Math.min(board.room().free, ready);
  const spans = idleSpans(c);
  const idleIn = (a: number, b: number): number | null => (spans && spans.first < b ? r1(add(spans.list.map((s) => Math.max(0, Math.min(s.to, b) - Math.max(s.from, a)))) / MIN) : null);
  const skipped = c.log.all(`SELECT at FROM event WHERE kind = 'verdict' AND data ->> 'env' = 'skipped'`).filter((s) => ms(s.at) >= from7 && ms(s.at) < now + 1).length;
  const disks = disksOf(c);
  const kept = c.log.all(`SELECT ref, data -> 'value' AS v, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'janitor:%' GROUP BY ref`).map((r) => JSON.parse(String(r.v)) as { docker_cache_gb?: number; docker_cap_gb?: number; stale_temp?: number });
  const most = (k: 'docker_cache_gb' | 'stale_temp'): number | null => (kept.some((x) => x[k] !== undefined) ? Math.max(...kept.map((x) => x[k] ?? 0)) : null);
  const cap = kept.find((x) => x.docker_cap_gb !== undefined)?.docker_cap_gb;
  tiles.unshift(
    tile('concurrency', 'count', any ? live : null, undefined),
    tile('idle_benches', 'count', idle, { op: '<=', v: 0 }),
    tile('idle_minutes', 'min', idleIn(now - 24 * HOUR, now), { op: '<=', v: 0 }),
    tile('unacked_alerts', 'count', unacked ?? null, { op: '<=', v: 0 }),
    tile('skipped_steps', 'count', skipped, { op: '<=', v: 0 }),
    tile('disk_free_gb', 'gb', disks[0]?.free ?? null, disks[0] ? { op: '>=', v: disks[0].floor } : undefined),
    tile('docker_cache_gb', 'gb', most('docker_cache_gb'), cap === undefined ? undefined : { op: '<=', v: cap }),
    tile('stale_temp_dirs', 'count', most('stale_temp'), { op: '<=', v: 0 }),
  );

  const dayHours = week.map((d) => ({ day: d.day, h: r1(upTo(d)) }));
  const best = dayHours.reduce((m, d) => (d.h > m.h ? d : m), { day: '', h: 0 });
  const h0 = Math.floor(now / HOUR) * HOUR;
  const turns = c.log.all(`SELECT s.at, e.at AS end_at FROM event s LEFT JOIN event e ON e.kind = 'turn' AND e.ref = s.ref AND e.data ->> 'phase' = 'ended' WHERE s.kind = 'turn' AND s.data ->> 'phase' = 'started' AND s.at >= ?`, new Date(today.start).toISOString());
  const coordinator = turns.map((t) => ({ start: ms(t.at), end: t.end_at ? ms(t.end_at) : now, live: !t.end_at }));
  const doneLog = doneRows(c, from14);
  return {
    tiles,
    concurrency: {
      now: read(any ? live : null), peak_today: read(any ? peak(work, today.start, now) : null), ceiling: read(ceiling), idle: read(idle), dispatchable: read(ready),
      hourly: Array.from({ length: 24 }, (_, i) => h0 - (23 - i) * HOUR).map((a) => read(now > a ? mean(a, Math.min(a + HOUR, now)) : null)),
    },
    throughput: week.map((d) => ({ day: d.day, v: inside(all.get('throughput') as Sample[], d.start, d.end).length })),
    ai_online: read(any ? { working: live, waiting: 0, coordinator: coordinator.filter((t) => t.live).length } : null),
    ai_hours: { today: read(any ? r1(upTo(today)) : null), days: dayHours, avg_concurrent: read(mean(from7, now) || null), best_day: read(best.h > 0 ? best : null), coordinator_h: read(any ? r1(hours(coordinator, today.start, now)) : null) },
    engineer_days: read(any ? r1(upTo(today) / ENGINEER_DAY_H) : null),
    done_log: doneLog.slice(0, LOG_MAX),
    routes: doneLog.flatMap(({ key }) => {
      const p = c.places.get(key) as Place;
      const steps = p.steps.filter((s) => !s.station.startsWith('before:')).filter((s, i, l) => s.station !== l[i - 1]?.station);
      return steps.length < 3 ? [] : [{ key, title: p.title, line: p.line, steps }];
    }).slice(0, 6),
  };
}

const doneRows = (c: Cards, from: number): View['done_log'] =>
  c.over().filter((p) => ms(p.done_at) >= from).sort((a, b) => ((a.done_at as string) < (b.done_at as string) ? 1 : -1))
    .map((p) => ({ key: p.key, title: p.title, line: p.line, ...(p.type ? { kind: p.type } : {}), ...(p.priority ? { priority: p.priority } : {}), at: p.done_at as string, rounds: p.rounds }));

/** The most at once. */
function peak(work: Work[], from: number, now: number): number {
  const marks = work.filter((w) => w.end > from).flatMap((w): [number, number][] => [[Math.max(w.start, from), 1], [w.live ? now + 1 : w.end, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let [at, most] = [0, 0];
  for (const [, d] of marks) most = Math.max(most, (at += d));
  return most;
}

/** The disks with the least room against their floor first. A small disk (a 30 GB scratch disk) can never have the common
 *  floor free: without a floor of its own it is held to a fifth of its size. */
function disksOf(c: Cards): { free: number; floor: number }[] {
  return c.log.all(`SELECT ref, data -> 'value' AS v, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'machine:%' GROUP BY ref`).flatMap((r) => {
    const v = JSON.parse(String(r.v)) as Record<string, number>;
    return Object.keys(v).flatMap((k) => {
      const disk = /^disk:(.+):used_pct$/.exec(k)?.[1];
      const size = v[`disk:${disk}:size_gb`];
      const machine = String(r.ref).slice(8);
      return disk && size ? [{ free: r1(size * (1 - (v[k] as number) / 100)), floor: diskFloor(c.settings, machine, disk) ?? Math.min(c.settings.drive.min_disk_gb, r1(size * 0.2)) }] : [];
    });
  }).sort((a, b) => a.free / (a.floor || 1) - b.free / (b.floor || 1));
}

/** The stretches with a free place, ready work and no start, as idleNow (decide.ts) wrote them down. */
function idleSpans(c: Cards): { first: number; list: { from: number; to: number }[] } | undefined {
  const rows = c.log.events('reading', { ref: 'idle' });
  if (!rows[0]) return undefined;
  const list = rows.flatMap((r, i) => {
    const v = r.data.value as { idle?: boolean; lines?: number };
    return v.idle || v.lines ? [{ from: ms(r.at), to: rows[i + 1] ? ms(rows[i + 1]?.at) : ms(c.now) }] : [];
  });
  return { first: ms(rows[0].at), list };
}
