// The factory drawing of the read-only page (REQ-550): Tiller's own plant (packages/world), fed from the read-only view.
// What stands where comes from the same facts as on the cockpit; this file only puts the page's words on it. Pure.
import { BENCH_CAP, HOLDER_COLOR, KEEPS_SPRITE, multiLineLayout, testSteps, toolOf, type HolderLamp, type Layout, type WorldInput } from '@tiller/world';
import { bayIds, pooled } from '../room/bays.ts';
import { deskOf } from '../room/desk.ts';
import { deployTag, healthTags } from '../room/test-site.ts';
import { bayTips, fanTip, fxWords, jobTip, queueTip, rackState, rackTip, slotHead, unreadWord, waitTips } from '../room/jobs.ts';
import { yardGroup } from '../services/yard.ts';
import type { T } from './parts.tsx';
import type { RoView, RoWorker } from './view.ts';
import { HOLDER_WORD, shortNames, span, stationWord } from './words.ts';

/** The number of benches grows in steps, so the plant is not built again for every AI that comes or goes. */
const seats = (n: number) => Math.min(BENCH_CAP, Math.max(6, Math.ceil(n / 6) * 6));
export function layoutOf(v: RoView): Layout | null {
  const main = v.lines.find((l) => l.id === v.main) ?? v.lines[0];
  if (!main) return null;
  const st = (l: RoView['lines'][number]) => l.stations.map((s) => ({ id: s.id, kind: s.kind, name: s.name, ...(s.release ? { release: s.release } : {}) }));
  return multiLineLayout({
    lines: v.lines.map((l) => ({ id: l.id, stations: st(l) })),
    stations: st(main),
    machines: baysOf(v).map((id) => {
      const heavy = v.machines.find((m) => m.name === id)?.heavy?.total;
      return { id, runners: v.runners.rows.filter((r) => r.host === id).length, ...(heavy ? { heavy } : {}) };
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

/** A name for each AI that stays while others come and go: its first card and when it began, never its place in the list. */
export function workerIds(workers: RoWorker[]): [string, RoWorker][] {
  const seen = new Map<string, number>();
  return workers.map((w) => {
    const base = `${w.lead ? 'lead' : (w.cards[0] ?? 'free')}@${w.since ?? ''}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [n ? `${base}#${n}` : base, w];
  });
}
export const roleOf = (w: RoWorker): string => (w.lead ? '协调员' : w.review ? '复核' : '开发');

/** The sprites this plant can show: only these travel with the page. */
export function spritesOf(layout: Layout): string[] {
  const out = new Set(['crate0', 'crate1', 'crate2', 'machine', 'machine0', 'rk-on', 'rk-idle', 'rk-off', 'k-desk',...layout.props.map((p) => p[0])]);
  if (layout.meetings?.length) out.add('meeting0');
  for (const l of layout.lines) for (const s of l.stations) if (!s.model || KEEPS_SPRITE.has(s.model)) out.add(`${s.ghost ? 'g' : 'k'}-${s.kind}`);
  return [...out];
}

export function sceneOf(v: RoView, layout: Layout, t: T): WorldInput {
  const auto = v.versions?.auto ? v.versions : undefined;
  const stations: WorldInput['stations'] = {};
  const at = new Map(v.items.map((i) => [i.key, `${i.line}/${i.station}`]));
  // a line with a test site has one station for its deploy and its acceptance
  const siteOf = (line: string) => testSteps(v.lines.find((l) => l.id === line)?.stations ?? []);
  const folded = (line: string, station: string) => {
    const site = siteOf(line);
    return site?.desks.includes(station) ? site.test : station;
  };
  for (const [key, place] of at) {
    const [line, station] = place.split('/') as [string, string];
    at.set(key, `${line}/${folded(line, station)}`);
  }
  // the test site stands at the main line's test station, not in a house of its own
  const testEnv = siteOf(v.main) ? v.release.envs.find((e) => e.role === 'staging') : undefined;
  const testStation = () => {
    const state = deployTag(v.release.test, t);
    const tls = v.certs.find((c) => c.env === 'staging')?.days ?? null;
    return { tags: [...(state ? [state] : []), ...(testEnv ? healthTags({ ok: testEnv.status === 'ok' ? true : testEnv.status === 'error' ? false : null, p95: testEnv.ms, tls }, t) : [])] };
  };
  // a verifier stands at the acceptance desk of its card's line
  const atDesk = (station: string): string => {
    const line = station.split('/')[0] as string;
    const desk = deskOf(v.lines.find((l) => l.id === line)?.stations ?? []);
    return desk ? `${line}/${folded(line, desk)}` : station;
  };
  const waiting = new Map<string, number>();
  const gate = v.release.gate;
  // what only the app store lacks is in the frame at the phone app's line, not in the web one (REQ-725)
  const web = gate?.web ?? gate;
  for (const l of layout.lines) {
    // the release road carries the main line's release steps
    const def = v.lines.find((x) => x.id === (l.road ? v.main : l.id));
    const site = l.road ? undefined : siteOf(l.id);
    for (const s of def?.stations ?? []) {
      if (site?.desks.includes(s.id)) continue;
      if (site?.test === s.id) {
        const count = (def?.stations ?? []).filter((x) => x.id === s.id || site.desks.includes(x.id)).reduce((n, x) => n + x.count, 0);
        stations[`${l.id}/${s.id}`] = s.off && !count ? { label: t('测试站'), count: null, off: t('未接上') } : { label: t('测试站'), count, ...(l.id === v.main ? testStation() : {}) };
        continue;
      }
      const state = ['running', 'failed', 'done', 'unknown'].includes(s.state ?? '') ? { state: s.state as 'running' | 'failed' | 'done' | 'unknown' } : {};
      const only = l.id === v.main || l.road;
      const label = stationWord(v, s, t);
      const daily = auto?.production_at && s.release === 'env' ? { sub: t('每天 {time}').replace('{time}', auto.production_at) } : {};
      stations[`${l.id}/${s.id}`] = s.off ? { label, count: null, off: t('未接上') } : { label, ...daily,count: s.release && !only ? 0 : l.road && s.kind === 'done' ? v.lines.filter((x) => x.stations.some((y) => y.release === 'gate')).reduce((n, x) => n + (x.stations.find((y) => y.id === s.id)?.count ?? 0), 0) : s.release === 'gate' && l.id === v.main ? (gate?.web?.waiting ?? s.count) : s.count, ...(only ? state : {}) };
      // the machine that builds the test image moves only while one is really being built
      const made = stations[`${l.id}/${s.id}`];
      if (made && site?.builds.includes(s.id)) made.moves = l.id === v.main && v.release.test?.building === true;
    }
  }
  for (const n of v.needs) {
    const st = n.release ? 'release' : n.key ? at.get(n.key) : undefined;
    if (st) waiting.set(st, (waiting.get(st) ?? 0) + 1);
  }
  const lit = new Map(v.alerts.map((a) => [a.on, a.state === 'acked' ? ('blue' as const) : a.sev === 'err' ? ('red' as const) : ('yellow' as const)]));
  const short = shortNames(v.runners.rows.map((r) => r.name));
  const zone = (id: string) => layout.zones?.find((z) => z.id === id)?.label ?? id;
  const now = Date.parse(v.at);
  const who = (card: string | undefined) => {
    const w = card ? v.workers.find((x) => x.cards.includes(card)) : undefined;
    return w ? [w.lead ? t('协调员') : 'AI', w.model].filter(Boolean).join(' · ') : null;
  };
  const heavy = pooled(baysOf(v), (id) => v.machines.find((m) => m.name === id)?.heavy ?? undefined);
  // the steps after the gate: one of them running is a release under way
  const gates = new Set(v.lines.flatMap((l) => l.stations.filter((s) => s.release === 'gate').map((s) => s.id)));
  return {
    stations,
    items: v.items.map((i) => ({ id: i.key, station: at.get(i.key) as string, holder: (i.holder in HOLDER_COLOR ? i.holder : 'none') as HolderLamp, idle: i.holder === 'backlog', tip: [`${i.key} ${i.title.slice(0, 48)}`, [stations[at.get(i.key) as string]?.label, HOLDER_WORD[i.holder] && t(HOLDER_WORD[i.holder] as string)].filter(Boolean).join(' · ')].join('\n'),...(lit.has(i.key) ? { alert: lit.get(i.key) } : {}) })),
    beacons: [...waiting].map(([station, n]) => ({ key: station, station, n, text: t('等你') })),
    zones: Object.fromEntries((layout.zones ?? []).map((z) => [z.id, { label: t(zone(z.id)), ...(z.id === 'bench' ? { sub: String(v.workers.length) } : z.id === 'room' && v.runners.rows.length ? { sub: `${v.runners.rows.some((r) => r.unread) ? '—' : v.runners.rows.filter((r) => r.busy).length} / ${v.runners.rows.length}` } : {}) }])),
    machines: baysOf(v).map((id) => {
      const m = v.machines.find((x) => x.name === id);
      const jobs = m?.heavy?.jobs?.map((j) => ({ kind: j.kind, ...(j.card ? { card: j.card } : {}), tip: jobTip(t, now, slotHead(t, j.slot), j, who(j.card)) })) ?? [];
      const own = v.runners.rows.filter((r) => r.host === id);
      const busy = own.filter((r) => r.busy).map((r) => short(r.name));
      const lost = own.find((r) => r.unread)?.unread;
      const runs = [busy.length ? `${t('在跑')} ${busy.join(' · ')}` : lost ? '' : t('空闲'), lost ? unreadWord(t, lost) : ''].filter(Boolean).join(' · ');
      const bad = m ? m.fresh === 'stale' : !lost && !own.some((r) => r.online);
      const tips = { fan: fanTip(t, id, m?.cpu ?? null), ...(m?.ai ? { ai: `${id} · ${t('AI 干活')} ×${m.ai}` } : {}), ...(bad ? { fault: `${id} · ${t('故障')}` } : {}) };
      if (!m) return { id, label: id, text: lost ? unreadWord(t, lost) : `runner ${own.filter((r) => r.online).length} / ${own.length} ${t('在线')}`, runs, tips, state: lost ? ('warn' as const) : own.every((r) => r.online) ? ('ok' as const) : own.some((r) => r.online) ? ('warn' as const) : ('bad' as const) };
      const disk = m.disks.reduce<number | null>((a, d) => (d.pct === null ? a : Math.max(a ?? 0, d.pct)), null);
      const text = `${t('磁盘')} ${disk === null ? '—' : `${Math.round(disk)}%`} · ${t('内存')} ${m.mem === null ? '—' : `${Math.round(m.mem)}%`} · CPU ${m.cpu === null ? '—' : `${Math.round(m.cpu)}%`}`;
      // the machine that owns the heavy slots: its jobs with a slot are drawn at their bays
      return { id, label: id, text, runs, tips, ...(m.ai ? { ai: m.ai } : {}), ...(m.cpu !== null && m.fresh !== 'stale' ? { cpu: m.cpu } : {}), state: m.fresh === 'stale' ? ('bad' as const) : (disk ?? 0) >= 90 ? ('warn' as const) : ('ok' as const), ...(jobs.length ? { jobs } : {}), ...(m.heavy ? { bayed: true } : {}) };
    }),
    racks: v.runners.rows.map((r) => ({ id: r.name, host: r.host, name: short(r.name), state: rackState(r), ...(r.what ? { job: r.what } : {}), ...(r.card ? { card: r.card } : {}), tip: rackTip(t, now, r) })),
    ...(v.release.steps.some((s) => s.state === 'running' && !gates.has(s.id)) ? { releasing: true } : {}),
    fxWords: fxWords(t),
    leaving: t('交活'),
    waitBay: t('等机器'),
    workers: workerIds(v.workers).map(([id, w]) => {
      const role = t(roleOf(w));
      const card = w.lead ? t('在线') : w.cards.join(' ');
      return {
        id,
        role,
        kind: w.lead ? ('lead' as const) : w.review ? ('review' as const) : ('build' as const),
        tool: toolOf(w.tool ?? ''),
        state: w.state === 'running' ? ('work' as const) : w.state === 'stalled' ? ('stalled' as const) : w.state === 'lost' ? ('lost' as const) : ('wait' as const),
        ...(card ? { card } : {}),
        ...(!w.lead && w.cards[0] && at.has(w.cards[0]) ? { station: w.review ? atDesk(at.get(w.cards[0]) as string) : (at.get(w.cards[0]) as string) } : {}),
        ...(w.testing ? { testing: t('跑测试') } : {}),
        ...(w.state === 'waiting_machine' ? { waiting: t('等机器') } : {}),
        nocard: t('没挂卡'),
        title: [role, w.tool, w.model, card || t('没挂卡')].filter(Boolean).join(' · '),
      };
    }),
    lineSigns: Object.fromEntries(v.lines.map((l) => [l.id, { label: t(l.name), sub: String(l.cards.length) }])),
    equipment: [
      ...v.release.envs.filter((e) => e !== testEnv).map((e) => ({ id: e.name, label: t(e.label === 'production' ? '生产' : e.label), text: e.version ?? '', state: e.status === 'ok' ? ('ok' as const) : e.status === 'error' ? ('bad' as const) : ('idle' as const), kind: 'site' as const, zone: e.role === 'production' ? 'release' : 'staging' })),
      ...v.lamps.map((l) => ({ id: l.label, label: l.label, text: '', state: l.status === 'ok' ? ('ok' as const) : l.status === 'warn' ? ('warn' as const) : l.status === 'error' ? ('bad' as const) : ('idle' as const), kind: 'service' as const, group: t(yardGroup(l.kind)[0]), model: yardGroup(l.kind)[1] })),
    ],
    waiting: web?.waiting ?? 0,
    ...(gate && web ? { tray: { title: '', batch: [...Array.from({ length: web.waiting }, (_, i) => ({ key: `w${i}`, ok: true })), ...Array.from({ length: gate.held }, (_, i) => ({ key: `h${i}`, ok: false }))], outside: [], outsideLabel: '' }, ...(web.waiting ? { cage: { waits: !auto, label: `${t(auto ? '待上线' : '待放行')} ${web.waiting}`, ...(web.since ? { since: span(web.since, v.at, t) } : {}) } } : {}) } : {}),
    ...(gate?.phone?.waiting ? { phoneCage: { n: gate.phone.waiting, label: `${t('手机待放行')} ${gate.phone.waiting}`, ...(gate.phone.since ? { since: span(gate.phone.since, v.at, t) } : {}) } } : {}),
    ...(v.release.landed ? { launch: { id: `${v.release.landed.version}@${v.release.landed.at}`, ago_s: Math.max(0, (Date.parse(v.at) - Date.parse(v.release.landed.at)) / 1000) }, landed: Date.parse(v.at) - Date.parse(v.release.landed.at) < 3_600_000 ? v.release.landed.cards : 0 } : {}),
    ...(heavy ? { heavy: { used: heavy.used, total: heavy.total, ...(heavy.queued === undefined ? {} : { queued: heavy.queued, queueTip: queueTip(t, heavy.queued) }), ...(heavy.waiting ? { waiting: waitTips(t, now, heavy.waiting, who) } : {}),...(heavy.jobs ? { jobs: heavy.jobs.map((j) => ({ ...j, tip: jobTip(t, now, slotHead(t, j.slot), j, who(j.card)) })) } : {}), tips: bayTips(t, now, heavy, who).map((tip, i) => (i && heavy.hosts[i] !== heavy.hosts[0] ? `${heavy.hosts[i]} · ${tip}` : tip)), label: t('重任务位'), queue: heavy.queued ? `${t('排队')} ${heavy.queued}` : '' } } : {}),
  };
}
