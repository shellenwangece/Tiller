// What every part of the main page reads: the views of the stream under one name, the clock, the language, and `go`, which
// opens one thing over the plant and closes the rest.
import type { ReactNode } from 'react';
import type { Readout as R } from '@tiller/protocol';
import type { DrawerOf } from '../factory/Drawer.tsx';
import { queueOf } from '../decisions/Decisions.tsx';
import { known } from '../format.ts';
import type { T } from '../kit.tsx';
import type { Lang } from '../i18n.ts';
import { Readout, shown, type Shown } from '../readout/Readout.tsx';
import type { Fresh } from '../readout/readout.ts';
import type { AgentsView, CheckView, CockpitView, CostView, DecisionsView, FlowLine, FlowView, GatewayView, HealthView, ListId, MachineCard, MachinesView, MetaView, PatternsView, QueueRow, ServicesView, SessionRow, SessionsView, TalkView } from '../views.ts';

/** The one thing that is open over the plant. */
export type Open = { card?: string; queue?: 'open' | 'deferred'; nw?: true; drawer?: DrawerOf; efficiency?: true; report?: true; talk?: true; alerts?: true; waits?: true; agents?: true; patterns?: true; rulings?: true; versions?: true; search?: true; ticket?: string; from?: 'agents'; sheet?: 'goals'; goal?: string; list?: ListId };
type Seen = Partial<{ meta: MetaView; flow: FlowView; sessions: SessionsView; cost: CostView; health: HealthView; machines: MachinesView; gateway: GatewayView; decisions: DecisionsView; cockpit: CockpitView; talk: TalkView; check: CheckView; services: ServicesView; agents: AgentsView; patterns: PatternsView }>;
type Show = <V>(r: R<V> | undefined, fmt: (v: V) => string, o?: { fresh?: Fresh; draw?: (v: V) => number }) => Shown;
export type Room = Omit<Seen, 'cockpit'> & {
  ck: CockpitView | undefined;
  t: T; now: number; lang: Lang; connected: boolean;
  go: (o?: Open) => void;
  /** Every line of the flow (old daemons send only the default line). */
  lines: FlowLine[];
  live: SessionRow[];
  /** The AIs at work, the coordinator not counted (REQ-551). */
  atWork: R<number> | undefined;
  /** What waits for the person; undefined before the page has the views. */
  queue: QueueRow[] | undefined;
  /** The daemon's own machine. */
  local: MachineCard | undefined;
  /** A readout in text, and as strings for an instrument. */
  ro: <V>(r: R<V> | undefined, fmt: (v: V) => string, fresh?: Fresh) => ReactNode;
  sh: Show;
  /** A plain number of a view the page has: known as of now. */
  as: <V>(v: V | undefined) => R<V> | undefined;
};

/** Readouts the page has no source for yet, with the step that opens them. */
export const NODE_MISSING: R<never> = { unknown: 'not_connected', fix: { label: '在这台电脑上运行 tiller node', command: 'tiller node add --name <machine> --factory <factory>' } };
export const NO_SOURCE: R<never> = { unknown: 'not_connected', fix: { label: '还没有来源' } };
const LIVE = new Set<SessionRow['state']>(['running', 'waiting_machine', 'waiting_you', 'stalled']);

export function roomOf(views: Record<string, unknown>, o: Pick<Room, 't' | 'now' | 'lang' | 'connected' | 'go'>): Room {
  const { cockpit: ck, ...v } = views as Seen;
  const { t, now } = o;
  const { sessions, machines, flow } = v;
  const running = sessions?.running;
  return {
    ...v, ...o, ck,
    lines: flow?.lines ?? (flow?.line ? [flow.line] : []),
    live: (sessions?.sessions ?? []).filter((r) => LIVE.has(r.state)),
    atWork: running && known(running) && v.agents?.at_work !== undefined ? { v: v.agents.at_work, at: running.at } : running,
    queue: queueOf(ck, v.decisions),
    local: machines?.machines.find((m) => m.name === machines.local) ?? machines?.machines[0],
    ro: (r, fmt, fresh) => <Readout r={r} fmt={fmt} t={t} now={now} {...(fresh ? { fresh } : {})} />,
    sh: (r, fmt, x) => shown(r, { fmt, t, now, ...x }),
    as: (x) => (x === undefined ? undefined : { v: x, at: new Date(now).toISOString() }),
  };
}

/** Display names of the usual line ids (the items' repo field); any other id shows as it is. */
const LINE_NAME: Record<string, string> = { web: '网页主线', mobile: '手机线', board: '看板', tiller: 'Tiller 自身', main: '主线', emergency: '紧急修复线', factory: '我们的工厂线', phone: '手机版产线' };
export const lineName = (id: string, t: T) => t(LINE_NAME[id] ?? id);
/** A line's display name: its definition's name, else the usual names of repo ids. */
export const lineLabel = (id: string, { lines, t }: Room) => t(lines.find((l) => l.id === id)?.name ?? LINE_NAME[id] ?? id);
/** Health row names the daemon sends as ids, in words. */
export const ROW_LABEL: Record<string, string> = { staging_ready: '测试站就绪', production: '生产', staging: '测试站' };

/** The tone of a machine: too old or its fullest disk full is bad; the thresholds of the disk alerts (85% low, 95% full). */
export function machineTone(m: MachineCard): '' | 'warn' | 'bad' {
  const used = known(m.worst_disk) ? m.worst_disk.v.used_pct : 0;
  return m.freshness === 'stale' || used >= 95 ? 'bad' : m.freshness === 'aged' || used >= 85 ? 'warn' : '';
}
