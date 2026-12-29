// why-long: the one place that turns the page's facts into the drawing's layout and input.
// The plant behind everything: which rows, benches and buildings it has (the layout), and what stands where (the input).
// The drawing is the world package's; station labels are the stage groups.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BENCH_CAP, HOLDER_COLOR, MEET_CAP, multiLineLayout, isSolo, oneMachineWithBays, SPRITES_1X, SPRITES_2X, testSteps, toolOf, World,type FigureSnapshot,type Layout, type WorldInput } from '@tiller/world';
import { BEACON, keyOf } from '../decisions/words.ts';
import { numbered } from '../decisions/Decisions.tsx';
import type { DemoState } from '../demo/Demo.tsx';
import { HOLDERS, HOLDER_WORD } from '../factory/Drawer.tsx';
import { ago, known, pct, since, ticketTitle } from '../format.ts';
import { stepText } from '../agents/Agents.tsx';
import { shortNames } from '../readonly/words.ts';
import { waitedFor } from '../release/Journey.tsx';
import { allHeavy, bayIds } from './bays.ts';
import { deskOf } from './desk.ts';
import { yardGroup } from '../services/yard.ts';
import type { FlowLine, HealthView, ListId, ServicesView } from '../views.ts';
import { bayTips, fanTip, fxLegend, fxWords, jobTip, queueTip, rackState, rackTip, slotHead, unreadWord, waitTips } from './jobs.ts';
import { lineLabel, lineName, machineTone, type Room } from './room.tsx';
import { deployTag, healthTags } from './test-site.ts';
import { aiName, aiOn, ROLE } from './who.ts';
import type { MachinesView } from '../views.ts';

type Equipment = NonNullable<WorldInput['equipment']>[number];
/** How many of what runs on a machine its sign names; the rest is a count. */
const RUNS_CAP = 6;
/** Compose project names a machine may report for an environment name. */
const ENV_GROUP: Record<string, string> = { production: 'prod', staging: 'test' };
/** What happens at a step, by the station's id, else its kind. */
const STEP_SAYS: Record<string, string> = {
  intake: '新卡先到这里登记、分诊',
  ready: '写清楚了，等空位开工',
  work: 'AI 工人在改代码',
  review: '每个 PR 合并前的检查：类型、测试、数据库测试',
  check: '自动检查',
  merge: '检查和审查都过了，合并进 dev',
  dev_ci: '合并以后，对整个 dev 再跑一轮检查',
  test_build: '用最新的绿色 dev 打测试版',
  test_room: '测试站：部署好的版本在这里验收',
  deploy: '部署到测试站',
  accept: '另一个 AI 在测试站上验收',
  gate: '验收过的版本在这里放行',
  main: '发版合进 main（生产分支）',
  cloud: '打生产版',
  cloud_build: '打生产版',
  launch: '部署到生产',
  prod: '客户在用的生产站',
  backmerge: 'main 合回 dev',
  done: '做完的卡',
};

/** The station of the one-line plate for a kind of station. */
const PLATE: Record<string, string> = { intake: 'intake', ready: 'intake', work: 'work', review: 'check', merge: 'check', deploy: 'staging', gate: 'accept', done: 'done' };
/** Cloud places in the legend (a machine is named by its host). */
const PLACE_WORD: Record<string, string> = { github: 'GitHub 云', expo: 'Expo 云', test_site: '测试站', production: '生产站', stores: '应用商店', people: '人' };
const PLACE_COLOR: Record<string, string> = { host: '#2f62e0', people: '#a98fe0' };
/** Kinds of stations an item has not started at (no lamp there). */
/** A service's group on the yard and its sprite. */
const svcGroup = (v: ServicesView['services'][number]) => yardGroup(v.rows[0]?.kind);

/** The readings under a site's tag (card 30): certificate days, backup age, error reporting, containers. Unknown ones show a dash. */
function siteDetails(e: HealthView['envs'][number], { machines, t }: Room): Equipment['details'] {
  const row = (k: string, v: string | undefined, bad: boolean, warn = false) => ({ k: t(k), v: v ?? '—', ...(v === undefined ? {} : { state: bad ? ('bad' as const) : warn ? ('warn' as const) : ('ok' as const) }) });
  const cert = e.cert_days && known(e.cert_days) ? e.cert_days.v : NaN;
  const back = e.backup_age_h && known(e.backup_age_h) ? e.backup_age_h.v : NaN;
  const err = e.lamps.find((l) => l.name === 'errors');
  const box = machines?.machines.flatMap((m) => m.containers ?? []).find((c) => c.group === e.name || c.group === ENV_GROUP[e.name]);
  const [up, total] = box && known(box.up) && known(box.total) ? [box.up.v, box.total.v] : [NaN, NaN];
  return [
    row('TLS', Number.isNaN(cert) ? undefined : `${cert} ${t('天')}`, cert < 7, cert < 21),
    row('备份', Number.isNaN(back) ? undefined : `${back} h`, back > 48, back > 26),
    row('报错', err && (err.ok ? '✓' : '!'), !err?.ok),
    row('容器', Number.isNaN(up) ? undefined : `${up}/${total}`, up < total),
  ];
}
/** A site's sign: its own label, else (a bare environment id) the name of its role, never a raw id. */
const siteLabel = (e: HealthView['envs'][number]) => (e.label && e.label !== e.name ? e.label : e.role === 'production' ? '生产' : e.role === 'staging' ? '测试站' : e.label || e.name);

type Box = { x: number; y: number; w: number; h: number };
/** An element's box in stage pixels (the stage is scaled as a whole). */
function stageBox(el: Element): Box {
  const st = document.getElementById('stage') as HTMLElement;
  const s = st.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const k = st.offsetWidth ? s.width / st.offsetWidth : 1;
  return { x: (r.left - s.left) / k, y: (r.top - s.top) / k, w: r.width / k, h: r.height / k };
}
const boxOf = (sel: string) => {
  const el = document.querySelector(sel);
  return el ? stageBox(el) : undefined;
};
const under = (b: Box | undefined) => (b ? b.y + b.h + 6 : undefined);
/** The panels over the world, in stage pixels. */
const hudPanels = () => [...document.querySelectorAll('#top, #views, #pipe, #relban, .benches, #rail, #console, .ln')].map(stageBox);
/** The free part of the stage the world is framed into: under the strip (and the line about empty benches), left of the rail, above the control room. */
function worldFrame(sub?: boolean): Box {
  const st = document.getElementById('stage');
  const top = Math.max(under(boxOf('#relban') ?? boxOf('#pipe') ?? boxOf('#views')) ?? 130, under(boxOf('#bar2 .benches')) ?? 0);
  const right = (boxOf('#rail')?.x ?? (st?.offsetWidth ?? 1920) + 8) - 8;
  const bottom = (boxOf('#console')?.y ?? st?.offsetHeight ?? 1080) - (sub ? 8 : 16);
  const nav = boxOf('.ln');
  const x = nav ? nav.x + nav.w + 8 : 8;
  return { x, y: top, w: Math.max(200, right - x), h: Math.max(160, bottom - top) };
}

/** One row per line once the factory has more than one (c34 multi-line), else the one-line plate; benches, rooms, racks and buildings follow what is there. */
const heavyTotal = (h: MachinesView['machines'][number]['heavy']) => (h && known(h) && h.v.total ? { heavy: h.v.total } : {});

export function useLayout({ flow, ck, meta, lines: defs, live, health, services, machines }: Room): Layout {
  // a release step keeps its source, so the layout puts the batch's steps on the release road
  const plain = (xs: FlowLine['stations'] = []) => xs.map((x) => ({ id: x.id, kind: x.kind, ...(x.name ? { name: x.name } : {}), ...(x.release ? { release: x.release.source } : {}) }));
  const stations = plain(flow?.line?.stations);
  const lines = (ck?.lines ?? []).map(({ id }) => {
    const def = defs.length > 1 ? defs.find((x) => x.id === id) : undefined;
    return { id, ...(def ? { stations: plain(def.stations) } : {}) };
  });
  const meetings = live.filter((r) => r.role === 'meeting').length;
  const runners = ck?.runners?.rows ?? [];
  const of = {
    lines, stations, meetings,
    machines: bayIds((machines?.machines ?? []).map((m) => m.name), runners.map((r) => r.host), machines?.local).map((id) => ({ id, runners: runners.filter((r) => r.host === id).length, ...heavyTotal(machines?.machines.find((m) => m.name === id)?.heavy) })),
    benches: live.length - meetings,
    services: new Set((services?.services ?? []).map((v) => svcGroup(v)[0])).size,
    prod: (health?.envs ?? []).some((e) => e.role === 'production'),
  };
  // the page of a project draws the plant of the whole factory with less in it, also when that is one line
  const many = lines.length > 1 || runners.length > 0 || of.machines.length > 1 || !!meta?.scope;
  const pool = allHeavy(machines);
  const slots = pool && known(pool) ? pool.v.total : 0;
  const key = JSON.stringify([of, many, slots]);
  const auto = !!ck?.release_journey?.versions?.auto;
  return useMemo(() => (many && stations.length ? multiLineLayout({ ...of, auto }) : oneMachineWithBays(slots)), [key, auto]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Everything that stands in the plant right now. */
export function inputOf(room: Room, layout: Layout, demo: DemoState | undefined): WorldInput {
  const { flow, ck, live, agents, lines: defs, machines, health, services, decisions, t, now, sh } = room;
  const multi = !isSolo(layout);
  const main = flow?.line;
  const at = (line: string, station: string) => (multi ? `${line}/${station}` : station);
  // the one-line plate has its own station names: a card stands at the one of the same kind
  const onPlate = (station: string) => {
    const kind = main?.stations.find((x) => x.id === station.replace(/^before:/, ''))?.kind;
    return (kind && PLATE[kind]) || station;
  };
  const j = ck?.release_journey;
  // 待放行: accepted and not in production, the list of that name; the drawing leaves what only the app store lacks to
  // the frame at the phone app's line (REQ-725)
  const web = j?.gate?.web ?? j?.gate;
  const toRelease = web?.waiting ?? ck?.lists?.release.length;
  // where accepted changes go by themselves there is no gate a person opens: the steps say so (REQ-650, REQ-649)
  const auto = j?.versions?.auto ? j.versions : undefined;
  // only a live release that failed waits for a person then
  const stuck = ck?.release_pipeline?.runs.find((r) => r.mode === 'live')?.outcome === 'failed';
  const gateWord = () => t('自动进 {branch}').replace('{branch}', auto?.names.main ?? '');

  const stations: WorldInput['stations'] = {};
  const gated = defs.filter((l) => l.stations.some((x) => x.release?.source === 'gate'));
  const countAt = (line: string, id: string) => ck?.line_station_counts[line]?.[id] ?? 0;
  // where the plant has platforms, a line with a test site has one station for its deploy and its acceptance
  const siteOf = (line: string) => (multi ? testSteps((defs.find((d) => d.id === line) ?? main)?.stations ?? []) : undefined);
  const mainSite = main && siteOf(main.id);
  const folded = (line: string, station: string) => {
    const site = siteOf(line);
    return site?.desks.includes(station) ? site.test : station;
  };
  // the test site of the health view stands at that station, not in a house of its own
  const testEnv = mainSite ? (health?.envs ?? []).find((e) => e.role === 'staging') : undefined;
  const next = ck?.release_pipeline?.test_site;
  const deploy = next && { ...next, ...(next.decision.action === 'hold' ? { reason: next.decision.reason } : {}), waiting: next.waiting.length };
  const testStation = (mine: boolean): Partial<WorldInput['stations'][string]> => {
    if (!mine) return {};
    const readings = testEnv ? siteDetails(testEnv, room) ?? [] : [];
    const health = testEnv ? healthTags({ ok: known(testEnv.ok) ? testEnv.ok.v : null, p95: known(testEnv.p95_ms) ? testEnv.p95_ms.v : null, tls: testEnv.cert_days && known(testEnv.cert_days) ? testEnv.cert_days.v : null }, t) : [];
    // the other readings are named only when one of them is wrong
    const wrong = readings.filter((d) => d.k !== 'TLS' && (d.state === 'bad' || d.state === 'warn')).map((d) => ({ text: `${d.k} ${d.v}`, state: d.state as 'bad' | 'warn' }));
    const state = deployTag(deploy, t);
    return { tags: [...(state ? [state] : []), ...health, ...wrong], ...(readings.length ? { title: readings.map((d) => `${d.k} ${d.v}`).join('\n') } : {}) };
  };
  for (const L of layout.lines) {
    // the release road shows the default line's release steps: the journey's state and the verified work on each
    const def = L.road ? main : defs.length > 1 ? defs.find((d) => d.id === L.id) : undefined;
    const site = L.road ? undefined : siteOf(L.id);
    const mine = L.id === main?.id;
    // the road also holds steps only another line has: its own list says what stands on it
    const listed = L.road ? L.stations.flatMap((p) => { const s = [main, ...defs].flatMap((d) => d?.stations ?? []).find((x) => x.id === p.id); return s ? [s] : []; }) : (def?.stations ?? main?.stations ?? []);
    for (const st of listed) {
      if (site?.desks.includes(st.id)) continue;
      if (site?.test === st.id) {
        const count = ck ? [st.id, ...site.desks].reduce((a, id) => a + countAt(L.id, id), 0) : flow ? [st.id, ...site.desks].reduce((a, id) => a + (flow.station_counts[id] ?? 0), 0) : null;
        const src = ck?.step_sources?.[L.id]?.[st.id];
        const off = src && !src.connected && src.setup && !count;
        stations[at(L.id, st.id)] = off ? { label: t('测试站'), count: null, off: t(src.setup as string) } : { label: t('测试站'), count, ...([st.id, ...site.desks].some((id) => ck?.stations?.[L.id]?.[id]?.bottleneck) ? { bottleneck: true } : {}), ...testStation(mine) };
        continue;
      }
      const label = auto && st.release?.source === 'gate' ? gateWord() : st.name ? t(st.name) : st.kind === 'review' && multi ? `${lineName(L.id, t)} ${t('PR 检查')}` : t(st.group ?? st.id);
      const daily = auto?.production_at && st.release?.source === 'env' ? { sub: t('每天 {time}').replace('{time}', auto.production_at) }
        // what a release took waits in main for the daily deploy
        : auto?.production_at && st.kind === 'main' ? { sub: t('{time} 上生产').replace('{time}', auto.production_at) } : {};
      const step = st.release && (L.road || L.id === main?.id) ? j?.stages.find((x) => x.id === st.id) : undefined;
      const src = ck?.step_sources?.[L.id]?.[st.id];
      const off = (why: string) => ({ label, count: null, off: t(why) });
      stations[at(L.id, st.id)] = step
        ? step.state === 'not_connected' ? off('未接上') : { label, ...daily, // the gate holds what is not in main yet: what a release took stands at its step, not at both
        count: step.source === 'gate' ? (j?.batch.filter((b) => b.verified && b.phone !== 'only' && (!b.step || b.step === step.id)).length ?? step.count) : step.count,...(step.state === 'running' || step.state === 'failed' || step.state === 'done' || step.state === 'unknown' ? { state: step.state } : {}) }
        : st.release ? { label, count: 0 } // a side line's own release step (e.g. the factory's push and restart): no source yet, so nothing to count
          : src && !src.connected && src.setup ? off(src.setup) // a step with no source yet (card 8): unlit, with the next setup hint
            : {
                label,
                // the yard at the end of the release road counts what every line of the gate finished
                count: L.road ? gated.reduce((a, l) => a + countAt(l.id, st.id), 0) : ck ? countAt(L.id, st.id) : flow ? (flow.station_counts[st.id] ?? 0) : null,
                ...(ck?.stations?.[L.id]?.[st.id]?.bottleneck ? { bottleneck: true } : {}),
              };
      // the machine that builds the test image moves only while one is really being built
      const made = stations[at(L.id, st.id)];
      if (made && site?.builds.includes(st.id)) {
        made.moves = mine && next?.building === true;
        // drawn as the big build hall: it smokes and its racks run while its step runs
        if (made.moves) made.state = 'running';
      }
    }
  }
  // the pointer over a building is told what that step is (user, 2026-12-28)
  for (const L of layout.lines) for (const st of L.stations) {
    const said = stations[at(L.id, st.id)];
    const kind = (main?.stations ?? []).find((x) => x.id === st.id)?.kind;
    const what = STEP_SAYS[st.id] ?? (kind ? STEP_SAYS[kind] : undefined);
    if (said && what) said.title = [`${said.label}：${t(what)}`, said.title].filter(Boolean).join('\n');
  }
  if (!multi) stations.staging = { label: t('测试站'), count: null, off: t('接上后开') };
  if (layout.release && !layout.tray && !layout.cage) stations.release = { label: auto ? gateWord() : t('放行门'), count: toRelease ?? null };

  // real concurrency: the count of seats in use; beyond the cap an overflow chip
  const seated = live.filter((r) => r.role !== 'meeting');
  const meeting = live.filter((r) => r.role === 'meeting');
  const capped = (n: number, cap: number) => (n ? (n > cap ? `${cap} +${n - cap}` : String(n)) : undefined);
  const dep = ck?.ci?.last.deploy;
  const sub: Record<string, string | undefined> = {
    bench: capped(seated.length, BENCH_CAP),
    meet: capped(meeting.length, MEET_CAP),
    hall: [...new Set(live.map((r) => r.tool))].join(' · ') || undefined,
    room: ck?.runners?.total ? `runner ${sh(ck.runners.busy, String).text} / ${ck.runners.total} ${t('在跑')}` : machines ? `${machines.machines.length} ${t('台')}` : '',
    staging: !mainSite && dep ? `${dep.workflow} · ${since(dep.at, now, t)}` : undefined,
  };
  const zones = Object.fromEntries((layout.zones ?? []).map((z) => [z.id, { label: t(z.label), ...(sub[z.id] === undefined ? {} : { sub: sub[z.id] as string }) }]));

  // where each open item stands: the cockpit view's place (line and station) when there is one
  const lamps = ck?.alerts?.lamps ?? {};
  const lit = (ref: string) => (lamps[ref] ? { alert: lamps[ref].color } : {});
  const items: WorldInput['items'] = ck
    ? Object.entries(ck.items).map(([id, w]) => ({ id, station: multi ? at(w.line, folded(w.line, w.station)) : onPlate(w.station), holder: w.holder, idle: w.holder === 'backlog', ...lit(`item:${id}`) }))
    : Object.values(flow?.items ?? {}).filter((it) => !it.done && !it.dropped && !it.draft).map((it) => ({ id: it.key, station: multi ? folded(main?.id ?? '', it.stage.station) : onPlate(it.stage.station), holder: it.holder }));
  const placeOf = new Map(items.map((x) => [x.id, x.station]));
  // what the pointer is told over a parcel: which card, where it stands, who holds it
  for (const x of items) {
    const title = ck?.items[x.id]?.title ?? flow?.items[x.id]?.title;
    x.tip = [title ? `${x.id} ${ticketTitle(title).slice(0, 48)}` : x.id, [stations[x.station]?.label, x.holder && t(HOLDER_WORD[x.holder as keyof typeof HOLDER_WORD])].filter(Boolean).join(' · ')].join('\n');
  }
  const shown = demo && stations[demo.station];
  if (shown) {
    const crate = { id: demo.route.key, station: demo.station, holder: 'ai' as const };
    Object.assign(shown, { sub: crate.id });
    const i = items.findIndex((x) => x.id === crate.id);
    items.splice(i < 0 ? items.length : i, 1, crate);
  }
  // a station wears the worst alert lit on an item standing at it
  const worst = { red: 0, yellow: 1, blue: 2 } as const;
  for (const it of items) {
    const st = stations[it.station];
    if (it.alert && st && (!st.alert || worst[it.alert] < worst[st.alert])) st.alert = it.alert;
  }

  const meetings: NonNullable<WorldInput['meetings']> = {};
  // one room per AI in a meeting, and one that says there is none; the one-line plate has one room for all of them
  const seats = meeting.length ? meeting.slice(0, MEET_CAP).map((r) => r.item ?? t('没挂卡')) : [t('没有会议')];
  if (layout.benchSlots) seats.forEach((sub, i) => (meetings[`m${i}`] = { label: t('会议室'), sub }));
  if (!multi) meetings.main = { label: t('会议室'), sub: meeting.length ? `AI ×${meeting.length}` : t('没有会议') };

  // one beacon per open decision about an item, at the item's station; a click opens its card
  const no = numbered(decisions);
  const beacons = (decisions?.open ?? []).flatMap((d) => {
    const release = d.kind === 'release';
    // nothing at the gate: the last release took it, and the next one has nothing to carry yet
    if (release && (toRelease === 0 || (auto && !stuck))) return [];
    const done = main?.stations.find((x) => x.kind === 'done')?.id ?? 'done';
    const station = release && layout.release ? 'release' : (placeOf.get(keyOf(d)) ?? (release && multi && main ? `${main.id}/${done}` : undefined));
    return station ? [{ key: d.id, station, n: no.get(d.id) ?? 0, text: release && toRelease !== undefined ? `${toRelease} ${t('项等你放行')}` : `${keyOf(d)} ${t(BEACON[d.kind])}` }] : [];
  });
  // each lamp is the number of the list it opens; an item not started has no lamp; 等你 opens the queue
  const held = new Map<string, number>();
  for (const w of Object.values(ck?.items ?? {})) held.set(w.holder, (held.get(w.holder) ?? 0) + 1);
  if (room.queue) held.set('you', room.queue.length);
  const pool = allHeavy(machines);
  const heavy = pool && known(pool) ? (pool.v as typeof pool.v & { hosts?: string[] }) : undefined;
  // a slot of another computer says which one
  const away = (slot: number, tip: string) => (heavy?.hosts && heavy.hosts[slot - 1] !== here ? `${heavy.hosts[slot - 1]} · ${tip}` : tip);
  const gateId = main?.stations.find((s) => s.release?.source === 'gate')?.id;
  const flown = j?.landed ? Date.parse(j.landed.at) : 0;
  const short = shortNames((ck?.runners?.rows ?? []).map((r) => r.name));

  // the heavy slots are this machine's, so are the AIs that run them
  const here = room.local?.name ?? '';
  const who = (card: string | undefined) => aiOn(t, live, here, card);

  // a verifier stands at the acceptance desk of its card's line, wherever the card waits for it
  const atDesk = (card: string, station: string): string => {
    const line = multi ? (station.split('/')[0] as string) : (main?.id ?? '');
    const desk = deskOf((defs.find((d) => d.id === line) ?? main)?.stations ?? []);
    return desk && placeOf.has(card) ? (multi ? at(line, folded(line, desk)) : onPlate(desk)) : station;
  };

  return {
    stations, items, beacons, zones, meetings,
    leaving: t('交活'),
    waitBay: t('等机器'),
    // one entry per physical machine: the plant with platforms also shows a host that is known only by its runners
    machines: bayIds((machines?.machines ?? []).map((m) => m.name), layout.bays ? (ck?.runners?.rows ?? []).map((r) => r.host) : [], machines?.local).map((id) => {
      const m = machines?.machines.find((x) => x.name === id);
      const own = (ck?.runners?.rows ?? []).filter((r) => r.host === id);
      const name = id === machines?.local ? (layout.bays ? `${t('这台电脑')} · ${id}` : t('这台电脑')) : id;
      const up = own.filter((r) => r.online).length;
      const lost = own.find((r) => r.unread)?.unread;
      const busy = [...own.filter((r) => r.busy).map((r) => short(r.name)),...live.filter((r) => r.machine === id && r.role !== 'meeting').map((r) => `${r.item ?? t('没挂卡')} ${t(ROLE[r.role] ?? r.role)}`)];
      // of runners that cannot be read, "idle" must not be said
      const known_runs = busy.length ? `${t('在跑')} ${busy.slice(0, RUNS_CAP).join(' · ')}${busy.length > RUNS_CAP ? ` +${busy.length - RUNS_CAP}` : ''}` : lost ? '' : t('空闲');
      const runs = [known_runs, lost ? unreadWord(t, lost) : ''].filter(Boolean).join(' · ');
      const working = live.filter((r) => r.machine === id && r.state === 'running');
      const ai = working.length;
      // under the pointer: the fan's load, who the AIs are, what is broken
      const label = id === machines?.local ? t('这台电脑') : id;
      const bad = m ? machineTone(m) === 'bad' : up === 0 && !lost;
      const tips = { fan: fanTip(t, label, m && known(m.cpu_pct) ? m.cpu_pct.v : null), ...(ai ? { ai: [`${label} · ${t('AI 干活')} ×${ai}`, ...working.map((r) => [aiName(t, r), r.item].filter(Boolean).join(' · '))].join('\n') } : {}), ...(bad ? { fault: `${label} · ${t('故障')}` } : {}) };
      const on = { ...(layout.bays ? { runs } : {}), ...(ai ? { ai } : {}), tips };
      if (!m) return { id, label: name, text: lost ? unreadWord(t, lost) : `runner ${up} / ${own.length} ${t('在线')}`, runnersOnly: true, state: lost ? ('warn' as const) : up === 0 ? ('bad' as const) : up < own.length ? ('warn' as const) : ('ok' as const), ...on };
      const o = { fresh: m.fresh ?? ('S10' as const) };
      const jobs = m.heavy && known(m.heavy) ? (m.heavy.v.jobs ?? []).map((j) => ({ kind: j.kind, ...(j.card ? { card: j.card } : {}), tip: jobTip(t, now, slotHead(t, j.slot), j, aiOn(t, live, id, j.card)) })) : [];
      const worst = known(m.worst_disk) ? m.disks.find((d) => d.mount === (m.worst_disk as { v: { mount: string } }).v.mount) : undefined;
      const free = layout.bays && worst && known(worst.free_gb) ? ` ${t('剩')} ${Math.round(worst.free_gb.v)}G` : '';
      const disk = `${t('磁盘')} ${sh(m.worst_disk, (v) => pct(v.used_pct), o).text}${known(m.worst_disk) ? ` ${m.worst_disk.v.mount}` : ''}${free}`;
      const cpu = `CPU ${sh(m.cpu_pct, pct, o).text}`;
      // a platform's sign carries every reading of its machine: the other disks, what is free, disk wait and when it was read
      const others = m.disks.filter((d) => d !== worst).map((d) => `${d.mount} ${sh(d.used_pct, pct, o).text}${known(d.free_gb) ? ` ${t('剩')} ${Math.round(d.free_gb.v)}G` : ''}`);
      const avail = known(m.mem_avail_gb) ? ` ${t('剩')} ${Math.round(m.mem_avail_gb.v)}G` : '';
      const readings = [disk, ...others, `${t('内存')} ${sh(m.mem_used_pct, pct, o).text}${avail}`, cpu, `${t('磁盘等待')} ${sh(m.iowait_pct, pct, o).text}`, ...(known(m.age_s) ? [ago(m.age_s.v, t)] : [])];
      return { id, label: name, text: layout.bays ? readings.join(' · ') : layout.benchSlots ? `${disk} · ${t('内存')} ${sh(m.mem_used_pct, pct, o).text}` : cpu,state: machineTone(m) || ('ok' as const), ...on, ...(known(m.cpu_pct) && m.freshness !== 'stale' ? { cpu: m.cpu_pct.v } : {}), ...(jobs.length ? { jobs } : {}), ...(m.heavy ? { bayed: true } : {}), ...lit(`machine:${id}`) };
    }),
    fxWords: fxWords(t),
    ...(j?.stages.some((s) => s.state === 'running' && s.source !== 'gate') ? { releasing: true } : {}),
    legend: {
      lampsLabel: t('灯'),
      lamps: HOLDERS.map((h) => ({ key: h, label: t(HOLDER_WORD[h]), color: HOLDER_COLOR[h], ...(ck ? { n: held.get(h) ?? 0 } : {}) })),
      racksLabel: t('机架'),
      // the colour key of the runner racks, only where there are racks
      racks: room.meta?.scope && !ck?.runners?.total ? [] : [{ label: t('空闲'), color: '#35d0a2' }, { label: t('在忙'), color: '#2f62e0', blink: true }, { label: t('离线'), color: '#8892a8' }],
      jobsLabel: t('机房'),
      jobs: fxLegend(t),
      placesLabel: t('地点'),
      places: (ck?.places ?? []).map((p) => ({ id: p.id, label: t(PLACE_WORD[p.id] ?? p.id), on: p.on, off: t('未开通'), color: p.on ? (PLACE_COLOR[p.kind] ?? '#7fb6e8') : '#8892a8' })),
    },
    // one person per live AI; the coordinator works beside the plant, not at a card's station
    workers: live.map((r) => {
      const role = t(ROLE[r.role] ?? r.role);
      const tool = toolOf(r.tool);
      // the same AI as the list of who does what knows it: with its card's title and the step it is on
      const row = agents?.rows?.find((a) => (a.session ?? a.attempt) === r.id);
      const head = r.item ? [r.item, row?.title ? ticketTitle(row.title).slice(0, 48) : ''].filter(Boolean).join(' ') : t('没挂卡');
      return {
        id: r.id,
        role,
        kind: r.role === 'coordinator' ? ('lead' as const) : r.role === 'review' ? ('review' as const) : ('build' as const),
        tool,
        state: r.state === 'running' ? ('work' as const) : r.state === 'stalled' ? ('stalled' as const) : r.state === 'unknown' ? ('lost' as const) : ('wait' as const),
        ...(r.item ? { card: r.item } : {}),
        ...(r.item && r.role !== 'coordinator' && r.role !== 'meeting' && placeOf.has(r.item) ? { station: r.role === 'review' ? atDesk(r.item, placeOf.get(r.item) as string) : (placeOf.get(r.item) as string) } : {}),
        ...(r.role === 'meeting' ? { meeting: true } : {}),
        ...(r.visits ? { visits: r.visits } : {}),
        ...(r.testing ? { testing: t('跑测试') } : {}),
        ...(r.state === 'waiting_machine' ? { waiting: t('等机器') } : {}),
        nocard: t('没挂卡'),
        // under the pointer: who it is, which card, and the step it is on
        title: [[role, r.tool, r.model].filter(Boolean).join(' · '), head, row ? stepText(t, row) : ''].filter((x) => x && x !== '—').join('\n'),
      };
    }),
    lineSigns: Object.fromEntries((ck?.lines ?? []).map((l) => [l.id, { label: lineLabel(l.id, room), sub: `${l.cards.length}` }])),
    ...(toRelease === undefined ? {} : { waiting: toRelease }),
    ...(layout.cage && j && web && web.waiting ? { cage: { waits: !auto && !!web.waiting, label: `${t('待进 main')} ${j.batch.filter((b) => b.verified && b.phone !== 'only' && (!b.step || b.step === gateId)).length}`, ...(web.since && j.batch.some((b) => b.verified && b.phone !== 'only' && (!b.step || b.step === gateId)) ? { since: `${t('最久等了')} ${waitedFor(web.since, now, t)}` } : {}), sub: `${t('未上测试站')} ${j.outside.length}` } } : {}),
    ...(layout.phoneCage && j?.gate?.phone?.waiting ? { phoneCage: { n: j.gate.phone.waiting, label: `${t('手机待上架')} ${j.gate.phone.waiting}`, ...(j.gate.phone.since ? { since: `${t('最久等了')} ${waitedFor(j.gate.phone.since, now, t)}` } : {}) } } : {}),
    ...(j?.landed ? { launch: { id: `${j.landed.sha}@${j.landed.at}`, ago_s: Math.max(0, (now - flown) / 1000) }, landed: now - flown < 3_600_000 ? j.landed.cards.length : 0 } : {}),
    ...(heavy ? { heavy: { used: heavy.used, total: heavy.total, ...(heavy.queued === undefined ? {} : { queued: heavy.queued, queueTip: queueTip(t, heavy.queued) }), ...(heavy.waiting ? { waiting: waitTips(t, now, heavy.waiting, who) } : {}),...(heavy.jobs ? { jobs: heavy.jobs.map((j) => ({ ...j, tip: away(j.slot, jobTip(t, now, slotHead(t, j.slot), j, who(j.card))) })) } : {}), tips: bayTips(t, now, heavy, who).map((tip, i) => away(i + 1, tip)), label: t('重任务位'), queue: `${t('排队')} ${heavy.queued ?? 0}` } } : {}),
    ...(j ? { tray: { title: t('这一批'), batch: j.batch.filter((b) => b.phone !== 'only' && b.verified && (!b.step || b.step === gateId)).map((b) => ({ key: b.key, ok: b.verified })), outside: j.outside.map((b) => ({ key: b.key })), outsideLabel: t('框外'), okLabel: t('已验收'), todoLabel: t('待验收') } } : {}),
    // real equipment of the right-hand platforms: the sites (test, production) and the connected services
    equipment: [
      ...(health?.envs ?? []).filter((e) => e !== testEnv).map((e): Equipment => ({ id: `site:${e.name}`, label: t(siteLabel(e)), text: known(e.p95_ms) ? `p95 ${e.p95_ms.v} ms` : '', details: siteDetails(e, room), state: known(e.ok) ? (e.ok.v ? 'ok' : 'bad') : 'idle', kind: 'site', model: 'k-chamber', zone: e.role === 'production' ? 'release' : 'staging' })),
      ...(services?.services ?? []).map((v): Equipment => {
        const [g, model] = svcGroup(v);
        return { id: `svc:${v.id}`, label: v.label, text: '', group: t(g), model, state: v.status === 'ok' || v.status === 'warn' ? v.status : v.status === 'unknown' ? 'idle' : 'bad', kind: 'service' };
      }),
    ],
    racks: (ck?.runners?.rows ?? []).map((r) => ({ id: r.name, host: r.host, name: short(r.name), state: rackState(r), ...(r.what ? { job: r.what } : {}), ...(r.card ? { card: r.card } : {}), tip: rackTip(t, now, r) })),
  };
}

export function Plant({ room, layout, view, demo }: { room: Room; layout: Layout; view: string; demo: DemoState | undefined }) {
  const host = useRef<HTMLDivElement>(null);
  const world = useRef<World | null>(null);
  const [gen, setGen] = useState(0);
  // the people of a plant that is built anew (a bench more or less) go on from where they were, not of another project
  const people = useRef<{ scope: string; figures: FigureSnapshot[] }>({ scope: '', figures: [] });
  const scope = JSON.stringify(room.meta?.scope ?? null);
  // the world keeps its callbacks: they read the newest page through this
  const latest = useRef(room);
  latest.current = room;
  useEffect(() => {
    if (!host.current) return;
    const { go } = { go: (o: Parameters<Room['go']>[0]) => latest.current.go(o) };
    const w = new World(host.current, { maxZoom: 8,
      layout,
      sprites: { 1: SPRITES_1X, 2: SPRITES_2X },
      assetBase: '/spr/',
      onBeacon: (card) => go({ card }),
      // the steps of the release have one drawer: the gate, main, the build, the pad and production
      onStation: (id, line) => {
        const main = latest.current.flow?.line;
        // the gate of another line is its own: a hotfix does not go through the main line's release
        const release = (line === 'release' && id !== 'done') || ((line === undefined || line === main?.id) && main?.stations.some((s) => s.id === id && s.release?.source === 'gate'));
        const yard = line === 'release' ? latest.current.lines.filter((l) => l.id !== main?.id && l.stations.some((s) => s.release?.source === 'gate')).map((l) => l.id) : [];
        go({ drawer: release ? { k: 'release' } : { k: 'station', id, line: line === 'release' ? (main?.id ?? '') : (line ?? layout.lines[0]?.id ?? ''), ...(yard.length ? { also: yard } : {}) } });
      },
      onLine: (id) => go({ drawer: { k: 'line', id } }),
      onRack: (h) => go({ drawer: { k: 'rack', host: h } }),
      onMachine: (id) => go({ drawer: { k: 'machine', id } }),
      onHeavy: () => go({ drawer: { k: 'heavy' } }),
      onTray: () => go({ drawer: { k: 'release' } }),
      onWorker: (id) => go({ drawer: { k: 'worker', id } }),
      onLegend: (l) => go({ list: l as ListId }),
      avoid: hudPanels,
      frame: worldFrame,
      ...(people.current.scope === JSON.stringify(latest.current.meta?.scope ?? null) ? { figures: people.current.figures } : {}),
    });
    world.current = w;
    setGen((n) => n + 1);
    (window as unknown as { TILLER_WORLD?: World }).TILLER_WORLD = w;
    const fit = () => {
      w.resize();
      // overlays stop above the Control room (REQ-308): their height limit and the scrim follow it
      const st = document.getElementById('stage');
      const top = boxOf('#console')?.y;
      if (!st || top === undefined) return;
      st.style.setProperty('--ov-max', `${Math.max(320, Math.round(top - 8 - 148))}px`);
      st.style.setProperty('--ov-bottom', `${Math.round(st.offsetHeight - top + 8)}px`);
    };
    // the stage, the control room and the rail change size with the window and with their content
    const ro = new ResizeObserver(fit);
    for (const el of document.querySelectorAll('#stage, #console, #rail, #bar2')) ro.observe(el);
    addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      removeEventListener('resize', fit);
      people.current = { ...people.current, figures: w.snapshot() };
      w.destroy();
    };
  }, [layout]);
  useEffect(() => world.current?.setView(view), [view, gen]);
  useEffect(() => {
    people.current.scope = scope;
    world.current?.update(inputOf(room, layout, demo));
  });
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} />;
}
