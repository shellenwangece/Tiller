// The efficiency page: every number with its target, a week of days against the week before, what moves it, and its five worst
// cases; the hours the agents worked, from their leases; the report of a day. A number nobody could take is not known, never 0.
import type { Shapes } from '../contract/shapes.ts';
import type { DailyReport } from '@tiller/protocol/views';
import { ceilingOf } from './decide.ts';
import { diskFloor } from './disk-floor.ts';
import { median, r1, type Day } from './days.ts';
import type { Cards } from './cards.ts';
import type { Place } from './places.ts';

type View = NonNullable<Shapes['cockpit.metrics']>;
type Tile = View['tiles'][number];
type Sample = { ref: string; label: string; at: string; v: number; show?: number };
type Agg = 'median' | 'pct' | 'sum';
const MIN = 60_000;
const HOUR = 60 * MIN;
const ENGINEER_DAY_H = 8;
const LOG_MAX = 400;
const ms = (t: unknown): number => Date.parse(String(t));

type Spec = { id: Tile['id']; unit: Tile['unit']; agg: Agg; op?: '<=' | '>='; v?: number; levers: Tile['levers'] };
const S = (code: string) => ({ kind: 'setting' as const, code });
const I = (code: string) => ({ kind: 'item' as const, code });
const SPECS: Spec[] = [
  { id: 'ci_duration', unit: 's', agg: 'median', op: '<=', v: 300, levers: [I('slow_checks'), S('second_runner')] },
  { id: 'deploy_duration', unit: 's', agg: 'median', op: '<=', v: 600, levers: [I('slow_deploys'), S('deploy_cache')] },
  { id: 'merge_to_live', unit: 'min', agg: 'median', op: '<=', v: 120, levers: [I('stuck_after_merge'), S('release_batch')] },
  { id: 'first_push_pass', unit: 'pct', agg: 'pct', op: '>=', v: 80, levers: [I('failing_first_push'), S('local_check_before_push')] },
  { id: 'rework', unit: 'pct', agg: 'pct', op: '<=', v: 25, levers: [I('sent_back'), S('acceptance_scenarios')] },
  { id: 'verify_first_pass', unit: 'pct', agg: 'pct', op: '>=', v: 80, levers: [I('sent_back'), S('acceptance_scenarios')] },
  { id: 'throughput', unit: 'per_day', agg: 'sum', levers: [S('ceiling'), I('backlog_ready')] },
  { id: 'lead_time', unit: 'min', agg: 'median', op: '<=', v: 20, levers: [I('longest_open'), S('ceiling')] },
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
  for (const r of c.log.all(`SELECT ref, at, data ->> 'repo' AS repo, data ->> 'workflow' AS workflow, data ->> 'branch' AS branch, data ->> 'state' AS state, data ->> 'what' AS what, data ->> 'seconds' AS seconds, max(pos) AS pos FROM event WHERE kind = 'run' GROUP BY ref ORDER BY pos`)) {
    if ((r.state !== 'green' && r.state !== 'red') || (member && !member.has(String(r.repo)))) continue;
    const s = { ref: String(r.ref), label: `${r.workflow} · ${r.branch}`, at: String(r.at), v: Number(r.seconds) };
    if (r.seconds !== null && r.what === 'check') put('ci_duration', s);
    if (r.seconds !== null && r.what === 'deploy') put('deploy_duration', s);
    if (r.what === 'check') branches.set(String(r.branch), [...(branches.get(String(r.branch)) ?? []), { state: r.state, at: s.at }]);
  }
  for (const [branch, runs] of branches) {
    const green = runs.findIndex((r) => r.state === 'green');
    put('first_push_pass', { ref: branch, label: branch, at: runs[0]?.at as string, v: green === 0 ? 1 : 0, show: green < 0 ? runs.length : green });
  }
  for (const p of c.over()) {
    const at = p.done_at as string;
    const s = { ref: p.key, label: `${p.key} ${p.title}`, at };
    put('throughput', { ...s, v: 1 });
    if (p.merged_at && p.merged_at <= at) put('merge_to_live', { ...s, v: r1((ms(at) - ms(p.merged_at)) / MIN) });
    if (p.first_work && p.first_work <= at) put('lead_time', { ...s, v: r1((ms(at) - ms(p.first_work)) / MIN) });
    put('rework', { ...s, v: p.rounds > 1 ? 1 : 0, show: p.rounds - 1 });
    put('verify_first_pass', { ...s, v: p.rounds > 1 ? 0 : 1, show: p.rounds - 1 });
  }
  return out;
}

export function metricsView(c: Cards, unacked: { id: string; code: string; ref: string; owner: string; since: string }[] | undefined): View {
  const now = ms(c.now);
  const days = c.days(14);
  const [before, week] = [days.slice(0, 7), days.slice(7)] as [Day[], Day[]];
  const [from14, from7] = [before[0]?.start as number, week[0]?.start as number];
  const today = week[6] as Day;
  const inside = (xs: Sample[], a: number, b: number): Sample[] => xs.filter((x) => ms(x.at) >= a && ms(x.at) < b);
  const read = <T>(v: T | null | undefined) => c.read(v ?? undefined);
  const all = samples(c);

  const member = c.member;
  // a project with nowhere to deploy to has no deploy to time
  const tiles: Tile[] = SPECS.filter((s) => s.id !== 'deploy_duration' || !member || member.test_site || member.production).map((s) => {
    const xs = all.get(s.id) as Sample[];
    const [now7, then7] = [inside(xs, from7, now + 1), inside(xs, from14, from7)];
    const of = (l: Sample[]): number | null => (s.agg !== 'sum' ? value(s.agg, l.map((x) => x.v)) : l.length ? r1(l.length / 7) : null);
    const target = s.op ? { op: s.op, v: s.v as number } : undefined;
    const last7 = of(now7);
    const bad = s.agg === 'sum' ? [] : s.agg === 'pct' ? now7.filter((x) => x.v === (s.op === '<=' ? 1 : 0)) : now7;
    const worst = bad.sort((a, b) => (b.show ?? b.v) - (a.show ?? a.v) || (a.at < b.at ? 1 : -1)).slice(0, 5).map((x) => ({ ref: x.ref, label: x.label, show: s.agg === 'pct' ? (x.show ?? 1) : x.v, at: x.at }));
    return { id: s.id, unit: s.unit, value: read(last7), ...(target ? { target } : {}), met: met(target, last7), trend: { days: week.map((d) => ({ day: d.day, v: value(s.agg, inside(xs, d.start, d.end).map((x) => x.v)) })), last7, prev7: of(then7) }, levers: s.levers, worst };
  });
  const none = week.map((d) => ({ day: d.day, v: null as number | null }));
  const plain = (id: Tile['id'], unit: Tile['unit'], v: number | null, target: Tile['target'], levers: Tile['levers'], worst: Tile['worst'] = [], trend: Partial<Tile['trend']> = {}): Tile =>
    ({ id, unit, value: read(v), ...(target ? { target } : {}), met: met(target, v), trend: { days: none, last7: null, prev7: null, ...trend }, levers, worst });

  const work = workOf(c);
  const any = work.length > 0;
  const live = work.filter((w) => w.live).length;
  const upTo = (d: { start: number; end: number }): number => hours(work, d.start, Math.min(d.end, now));
  const mean = (a: number, b: number): number | null => (any ? r1((hours(work, a, b) * HOUR) / Math.max(1, b - a)) : null);
  const ceiling = ceilingOf(c.log, c.settings);
  const startable = c.open().filter((p) => p.can_start).length;
  const idle = Math.min(Math.max(0, ceiling - live), startable);
  const spans = idleSpans(c);
  const idleIn = (a: number, b: number): number | null => (spans && spans.first < b ? r1(add(spans.list.map((s) => Math.max(0, Math.min(s.to, b) - Math.max(s.from, a)))) / MIN) : null);
  const skips = c.log.all(`SELECT card, ref, at FROM event WHERE kind = 'verdict' AND data ->> 'env' = 'skipped' ORDER BY pos DESC`);
  const skipped = (a: number, b: number): number => skips.filter((s) => ms(s.at) >= a && ms(s.at) < b).length;
  const disks = disksOf(c);
  const kept = c.log.all(`SELECT ref, data -> 'value' AS v, at, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'janitor:%' GROUP BY ref`).map((r) => ({ ref: String(r.ref).slice(8), at: String(r.at), ...(JSON.parse(String(r.v)) as { docker_cache_gb?: number; docker_cap_gb?: number; stale_temp?: number }) }));
  const most = (k: 'docker_cache_gb' | 'stale_temp'): number | null => (kept.some((x) => x[k] !== undefined) ? Math.max(...kept.map((x) => x[k] ?? 0)) : null);
  const cap = kept.find((x) => x.docker_cap_gb !== undefined)?.docker_cap_gb;
  tiles.unshift(
    plain('concurrency', 'count', any ? live : null, undefined, [S('ceiling'), I('backlog_ready')], [], { days: week.map((d) => ({ day: d.day, v: any && d.start < now ? mean(d.start, Math.min(d.end, now)) : null })), last7: mean(from7, now), prev7: mean(from14, from7) }),
    plain('idle_benches', 'count', idle, { op: '<=', v: 0 }, [S('autofill'), I('needs_spec')]),
    plain('idle_minutes', 'min', idleIn(now - 24 * HOUR, now), { op: '<=', v: 0 }, [S('autofill'), I('done_when'), I('needs_spec')],
      (spans?.list ?? []).filter((s) => s.to > from7).sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 5).map((s) => ({ ref: new Date(s.from).toISOString(), label: `free ${s.free} · startable ${s.ready}`, show: r1((s.to - s.from) / MIN), at: new Date(s.from).toISOString() })),
      { days: week.map((d) => ({ day: d.day, v: idleIn(d.start, Math.min(d.end, now)) })), last7: idleIn(from7, now), prev7: idleIn(from14, from7) }),
    plain('unacked_alerts', 'count', unacked ? unacked.length : null, { op: '<=', v: 0 }, [I('alert_triage'), I('alert_owner')], (unacked ?? []).map((a) => ({ ref: a.id, label: `${a.code} ${a.ref} · ${a.owner}`, show: r1((now - ms(a.since)) / MIN), at: a.since })).sort((a, b) => b.show - a.show).slice(0, 5)),
    plain('skipped_steps', 'count', skipped(from7, now + 1), { op: '<=', v: 0 }, [I('skipped_step')], skips.filter((s) => ms(s.at) >= from7).slice(0, 5).map((s) => ({ ref: String(s.card), label: `${s.card} · ${s.ref}`, show: 1, at: String(s.at) })), { days: week.map((d) => ({ day: d.day, v: skipped(d.start, d.end) })), last7: skipped(from7, now + 1), prev7: skipped(from14, from7) }),
    plain('disk_free_gb', 'gb', disks[0]?.free ?? null, disks[0] ? { op: '>=', v: disks[0].floor } : undefined, [I('disk_cleanup'), S('janitor_min_free_gb')], disks.slice(0, 5).map((d) => ({ ref: `${d.machine}:${d.disk}`, label: `${d.machine} ${d.disk} · floor ${d.floor} GB`, show: d.free, at: d.at }))),
    plain('docker_cache_gb', 'gb', most('docker_cache_gb'), cap === undefined ? undefined : { op: '<=', v: cap }, [S('janitor_docker_cap'), I('docker_prune')], kept.flatMap((k) => (k.docker_cache_gb === undefined ? [] : [{ ref: k.ref, label: `${k.ref} docker build cache · cap ${cap ?? '—'} GB`, show: k.docker_cache_gb, at: k.at }]))),
    plain('stale_temp_dirs', 'count', most('stale_temp'), { op: '<=', v: 0 }, [S('janitor_dry_run'), I('temp_leftovers')], kept.flatMap((k) => (k.stale_temp ? [{ ref: k.ref, label: `${k.ref} stale temp folders`, show: k.stale_temp, at: k.at }] : []))),
  );
  const miss = (t: Tile): number => (t.target && 'v' in t.value ? (t.target.op === '<=' ? (t.target.v === 0 ? t.value.v : (t.value.v - t.target.v) / t.target.v) : (t.target.v - t.value.v) / t.target.v) : 0);

  const dayHours = week.map((d) => ({ day: d.day, h: r1(upTo(d)) }));
  const best = dayHours.reduce((m, d) => (d.h > m.h ? d : m), { day: '', h: 0 });
  const h0 = Math.floor(now / HOUR) * HOUR;
  const turns = c.log.all(`SELECT s.at, e.at AS end_at FROM event s LEFT JOIN event e ON e.kind = 'turn' AND e.ref = s.ref AND e.data ->> 'phase' = 'ended' WHERE s.kind = 'turn' AND s.data ->> 'phase' = 'started' AND s.at >= ?`, new Date(today.start).toISOString());
  const coordinator = turns.map((t) => ({ start: ms(t.at), end: t.end_at ? ms(t.end_at) : now, live: !t.end_at }));
  const doneLog = doneRows(c, from14);
  return {
    tiles, missing: tiles.filter((t) => t.met === false).sort((a, b) => miss(b) - miss(a)).slice(0, 5).map((t) => t.id),
    concurrency: {
      now: read(any ? live : null), peak_today: read(any ? peak(work, today.start, now) : null), ceiling: read(ceiling), idle: read(idle), dispatchable: read(startable),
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
function disksOf(c: Cards): { machine: string; disk: string; free: number; floor: number; at: string }[] {
  return c.log.all(`SELECT ref, data -> 'value' AS v, at, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'machine:%' GROUP BY ref`).flatMap((r) => {
    const v = JSON.parse(String(r.v)) as Record<string, number>;
    return Object.keys(v).flatMap((k) => {
      const disk = /^disk:(.+):used_pct$/.exec(k)?.[1];
      const size = v[`disk:${disk}:size_gb`];
      const machine = String(r.ref).slice(8);
      return disk && size ? [{ machine, disk, free: r1(size * (1 - (v[k] as number) / 100)), floor: diskFloor(c.settings, machine, disk) ?? Math.min(c.settings.drive.min_disk_gb, r1(size * 0.2)), at: String(r.at) }] : [];
    });
  }).sort((a, b) => a.free / (a.floor || 1) - b.free / (b.floor || 1));
}

/** The stretches with a free place, ready work and no start, as idleNow (decide.ts) wrote them down. */
function idleSpans(c: Cards): { first: number; list: { from: number; to: number; free: number; ready: number }[] } | undefined {
  const rows = c.log.events('reading', { ref: 'idle' });
  if (!rows[0]) return undefined;
  const list = rows.flatMap((r, i) => {
    const v = r.data.value as { idle?: boolean; free?: number; ready?: number; lines?: number };
    return v.idle || v.lines ? [{ from: ms(r.at), to: rows[i + 1] ? ms(rows[i + 1]?.at) : ms(c.now), free: v.free ?? 0, ready: v.ready ?? 0 }] : [];
  });
  return { first: ms(rows[0].at), list };
}

/** The report of one of the last 14 days: facts and numbers, no sentence. */
export function dailyReport(c: Cards, date: string): DailyReport | undefined {
  const day = c.days(14).find((d) => d.day === date);
  if (!day) return undefined;
  const now = ms(c.now);
  const inDay = (t: string | undefined): boolean => !!t && ms(t) >= day.start && ms(t) < day.end;
  const rows = doneRows(c, day.start).filter((r) => inDay(r.at)).reverse();
  const count = (k: (r: (typeof rows)[number]) => string): Record<string, number> => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [k(r)]: (m[k(r)] ?? 0) + 1 }), {});
  const kinds = new Map(c.lines.flatMap((l) => l.stations.map((s) => [`${l.id} ${s.id}`, s.kind])));
  const stay = new Map<string, { line: string; station: string; minutes: number }>();
  for (const p of c.list()) {
    const steps = p.steps.filter((s) => !s.station.startsWith('before:'));
    steps.forEach((s, i) => {
      const spent = Math.min(steps[i + 1] ? ms(steps[i + 1]?.at) : now, day.end) - Math.max(ms(s.at), day.start);
      const key = `${p.line} ${s.station}`;
      if (spent <= 0 || ['intake', 'ready', 'done'].includes(kinds.get(key) ?? '')) return;
      stay.set(key, { line: p.line, station: s.station, minutes: (stay.get(key)?.minutes ?? 0) + spent / MIN });
    });
  }
  const worst = c.lines.flatMap((l) => [...stay.values()].filter((s) => s.line === l.id).sort((a, b) => b.minutes - a.minutes).slice(0, 1));
  const work = workOf(c);
  const h = work.length ? r1(hours(work, day.start, Math.min(day.end, now))) : undefined;
  return {
    date, generated_at: c.now, done: { count: rows.length, items: rows, by_kind: count((r) => r.kind ?? 'other'), by_line: count((r) => r.line) }, sent_back: rows.filter((r) => r.rounds > 1).length,
    started: c.list().filter((p) => inDay(p.first_work)).length, ai_hours: c.read(h), engineer_days: c.read(h === undefined ? undefined : r1(h / ENGINEER_DAY_H)), bottleneck: worst.map((s) => ({ ...s, minutes: Math.round(s.minutes) })),
  };
}
