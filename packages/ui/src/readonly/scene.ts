// The factory drawing of the read-only page (REQ-550): Tiller's own plant (packages/world), fed from the read-only view.
// What stands where comes from the same facts as on the cockpit; this file only puts the page's words on it. Pure.
import { BENCH_CAP, HOLDER_COLOR, multiLineLayout, type HolderLamp, type Layout, type WorldInput } from '@tiller/world';
import { bayIds } from '../room/bays.ts';
import { fxWords } from '../room/jobs.ts';
import { yardGroup } from '../services/yard.ts';
import type { T } from './parts.tsx';
import type { RoView } from './view.ts';
import { shortNames, span } from './words.ts';

/** The number of benches grows in steps, so the plant is not built again for every AI that comes or goes. */
const seats = (n: number) => Math.min(BENCH_CAP, Math.max(6, Math.ceil(n / 6) * 6));
export function layoutOf(v: RoView): Layout | null {
  const main = v.lines.find((l) => l.id === v.main) ?? v.lines[0];
  if (!main) return null;
  const st = (l: RoView['lines'][number]) => l.stations.map((s) => ({ id: s.id, kind: s.kind, ...(s.release ? { release: s.release } : {}) }));
  return multiLineLayout({
    lines: v.lines.map((l) => ({ id: l.id, stations: st(l) })),
    stations: st(main),
    machines: baysOf(v).map((id) => {
      const heavy = v.machines.find((m) => m.name === id)?.heavy?.total;
      return { id, runners: v.runners.rows.filter((r) => r.host === id).length, ...(id === v.machines.find((m) => m.heavy)?.name && heavy ? { heavy } : {}) };
    }),
    benches: seats(v.workers.length),
    meetings: 0,
    services: new Set(v.lamps.map((l) => yardGroup(l.kind)[0])).size,
    prod: v.release.envs.some((e) => e.role === 'production'),
    auto: !!v.versions?.auto,
  });
}

const baysOf = (v: RoView): string[] => bayIds(v.machines.map((m) => m.name), v.runners.rows.map((r) => r.host));

/** What changes the building itself; the same key means the plant stands and only its things move. */
export const layoutKey = (v: RoView): string => JSON.stringify([v.main, v.lines.map((l) => [l.id, l.stations.map((s) => [s.id, s.kind, s.release])]), baysOf(v), v.runners.rows.map((r) => r.host).sort(), seats(v.workers.length), v.machines.find((m) => m.heavy)?.heavy?.total, v.lamps.map((l) => l.kind), v.release.envs.map((e) => e.role), !!v.versions?.auto]);

/** The sprites this plant can show: only these travel with the page. */
export function spritesOf(layout: Layout): string[] {
  const out = new Set(['crate0', 'crate1', 'crate2', 'machine', 'machine0', 'rk-on', 'rk-idle', 'rk-off', 'k-desk', 'r-cobalt', 'r-green', 'r-gold', ...layout.props.map((p) => p[0])]);
  if (layout.meetings?.length) out.add('meeting0');
  for (const l of layout.lines) for (const s of l.stations) out.add(`${s.ghost ? 'g' : 'k'}-${s.kind}`);
  return [...out];
}

export function sceneOf(v: RoView, layout: Layout, t: T): WorldInput {
  const auto = v.versions?.auto ? v.versions : undefined;
  const stations: WorldInput['stations'] = {};
  const at = new Map(v.items.map((i) => [i.key, `${i.line}/${i.station}`]));
  const waiting = new Map<string, number>();
  for (const l of layout.lines) {
    // the release road carries the main line's release steps
    const def = v.lines.find((x) => x.id === (l.road ? v.main : l.id));
    for (const s of def?.stations ?? []) {
      const state = ['running', 'failed', 'done', 'unknown'].includes(s.state ?? '') ? { state: s.state as 'running' | 'failed' | 'done' | 'unknown' } : {};
      const only = l.id === v.main || l.road;
      const label = auto && s.release === 'gate' ? t('自动进 {branch}').replace('{branch}', auto.names.main) : t(s.name);
      const daily = auto?.production_at && s.release === 'env' ? { sub: t('每天 {time}').replace('{time}', auto.production_at) } : {};
      stations[`${l.id}/${s.id}`] = s.off ? { label, count: null, off: t('未接上') } : { label, ...daily,count: s.release && !only ? 0 : l.road && s.kind === 'done' ? v.lines.filter((x) => x.stations.some((y) => y.release === 'gate')).reduce((n, x) => n + (x.stations.find((y) => y.id === s.id)?.count ?? 0), 0) : s.count, ...(only ? state : {}) };
    }
  }
  for (const n of v.needs) {
    const st = n.release ? 'release' : n.key ? at.get(n.key) : undefined;
    if (st) waiting.set(st, (waiting.get(st) ?? 0) + 1);
  }
  const lit = new Map(v.alerts.map((a) => [a.on, a.state === 'acked' ? ('blue' as const) : a.sev === 'err' ? ('red' as const) : ('yellow' as const)]));
  const short = shortNames(v.runners.rows.map((r) => r.name));
  const gate = v.release.gate;
  const zone = (id: string) => layout.zones?.find((z) => z.id === id)?.label ?? id;
  return {
    stations,
    items: v.items.map((i) => ({ id: i.key, station: `${i.line}/${i.station}`, holder: (i.holder in HOLDER_COLOR ? i.holder : 'none') as HolderLamp, idle: i.holder === 'backlog',...(lit.has(i.key) ? { alert: lit.get(i.key) } : {}) })),
    sessions: [],
    beacons: [...waiting].map(([station, n]) => ({ key: station, station, n, text: t('等你') })),
    zones: Object.fromEntries((layout.zones ?? []).map((z) => [z.id, { label: t(zone(z.id)), ...(z.id === 'bench' ? { sub: String(v.workers.length) } : z.id === 'room' && v.runners.rows.length ? { sub: `${v.runners.rows.filter((r) => r.busy).length} / ${v.runners.rows.length}` } : {}) }])),
    machines: baysOf(v).map((id) => {
      const m = v.machines.find((x) => x.name === id);
      const jobs = m?.heavy?.jobs?.map((j) => ({ kind: j.kind, ...(j.card ? { card: j.card } : {}) })) ?? [];
      const own = v.runners.rows.filter((r) => r.host === id);
      const busy = own.filter((r) => r.busy).map((r) => short(r.name));
      const runs = busy.length ? `${t('在跑')} ${busy.join(' · ')}` : t('空闲');
      if (!m) return { id, label: id, text: `runner ${own.filter((r) => r.online).length} / ${own.length} ${t('在线')}`, runs, state: own.every((r) => r.online) ? ('ok' as const) : own.some((r) => r.online) ? ('warn' as const) : ('bad' as const) };
      const disk = m.disks.reduce<number | null>((a, d) => (d.pct === null ? a : Math.max(a ?? 0, d.pct)), null);
      const text = `${t('磁盘')} ${disk === null ? '—' : `${Math.round(disk)}%`} · ${t('内存')} ${m.mem === null ? '—' : `${Math.round(m.mem)}%`} · CPU ${m.cpu === null ? '—' : `${Math.round(m.cpu)}%`}`;
      // the machine that owns the heavy slots: its jobs with a slot are drawn at their bays
      return { id, label: id, text, runs, ...(m.cpu !== null && m.fresh !== 'stale' ? { cpu: m.cpu } : {}), state: m.fresh === 'stale' ? ('bad' as const) : (disk ?? 0) >= 90 ? ('warn' as const) : ('ok' as const), ...(jobs.length ? { jobs } : {}), ...(m === v.machines.find((x) => x.heavy) ? { bayed: true } : {}) };
    }),
    racks: v.runners.rows.map((r) => ({ id: r.name, host: r.host, name: short(r.name), state: !r.online ? 'off' : r.busy ? 'busy' : 'idle', ...(r.what ? { job: r.what } : {}), ...(r.card ? { card: r.card } : {}) })),
    fxWords: fxWords(t),
    benches: v.workers.map((w, i) => ({ id: w.cards[0] ?? `w${i}`, role: w.lead ? t('协调员') : 'AI', ...(w.lead ? { card: t('在线'), lead: true } : w.cards[0] ? { card: w.cards.join(' '), ...(at.has(w.cards[0]) ? { station: at.get(w.cards[0]) as string } : {}) } : {}), nocard: t('没挂卡'), state: w.state === 'stalled' ? 'warn' : 'ok' })),
    lineSigns: Object.fromEntries(v.lines.map((l) => [l.id, { label: t(l.name), sub: String(l.cards.length) }])),
    equipment: [
      ...v.release.envs.map((e) => ({ id: e.name, label: t(e.label === 'production' ? '生产' : e.label), text: e.version ?? '', state: e.status === 'ok' ? ('ok' as const) : e.status === 'error' ? ('bad' as const) : ('idle' as const), kind: 'site' as const, zone: e.role === 'production' ? 'release' : 'staging' })),
      ...v.lamps.map((l) => ({ id: l.label, label: l.label, text: '', state: l.status === 'ok' ? ('ok' as const) : l.status === 'warn' ? ('warn' as const) : l.status === 'error' ? ('bad' as const) : ('idle' as const), kind: 'service' as const, group: t(yardGroup(l.kind)[0]), model: yardGroup(l.kind)[1] })),
    ],
    waiting: gate?.waiting ?? 0,
    ...(gate ? { tray: { title: '', batch: [...Array.from({ length: gate.waiting }, (_, i) => ({ key: `w${i}`, ok: true })), ...Array.from({ length: gate.held }, (_, i) => ({ key: `h${i}`, ok: false }))], outside: [], outsideLabel: '' }, ...(gate.waiting ? { cage: { waits: !auto, label: `${t(auto ? '待上线' : '待放行')} ${gate.waiting}`, ...(gate.since ? { since: span(gate.since, v.at, t) } : {}) } } : {}) } : {}),
    ...(v.release.landed ? { launch: { id: `${v.release.landed.version}@${v.release.landed.at}`, ago_s: Math.max(0, (Date.parse(v.at) - Date.parse(v.release.landed.at)) / 1000) }, landed: Date.parse(v.at) - Date.parse(v.release.landed.at) < 3_600_000 ? v.release.landed.cards : 0 } : {}),
    ...(v.machines.find((m) => m.heavy)?.heavy ? { heavy: { ...(v.machines.find((m) => m.heavy)?.heavy as { used: number; total: number }), label: t('重任务位'), queue: '' } } : {}),
  };
}
