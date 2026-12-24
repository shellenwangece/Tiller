// The words and facts of the machine room's pictures, the same on the desk and on the phone. It only names what the views say.
import type { FxKind, WorldInput } from '@tiller/world';

type T = (zh: string) => string;

const WORDS: Record<FxKind, string> = { test: '测试', typecheck: '类型检查', build: '构建', deploy: '部署', e2e: '端到端测试', lint: '代码检查', other: '其他任务', unknown: '看不出在做什么', ai: 'AI 干活', fault: '故障', unread: '读不到 GitHub' };

/** What stands where a runner's state would, when GitHub cannot be read: that, and why. */
export const unreadWord = (t: T, why: string): string => `${t('读不到 GitHub')}: ${why === 'stale' ? t('读数过期') : why}`;

export const rackState = (r: { online: boolean; busy: boolean; unread?: string }): 'unread' | 'off' | 'busy' | 'idle' => (r.unread ? 'unread' : !r.online ? 'off' : r.busy ? 'busy' : 'idle');

export const fxWords = (t: T): NonNullable<WorldInput['fxWords']> => Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, t(v)]));

export const fxLegend = (t: T): { kind: FxKind; label: string }[] => (Object.keys(WORDS) as FxKind[]).map((kind) => ({ kind, label: t(WORDS[kind]) }));

/** How long a job has run; "unknown" when its start is not known. */
export function ranFor(t: T, since: string | undefined, now: number): string {
  const ms = since ? now - Date.parse(since) : NaN;
  if (Number.isNaN(ms)) return t('已经多久：看不出');
  return ms < 60_000 ? t('已经不到 1 分钟') : t('已经 {n} 分钟').replace('{n}', String(Math.floor(ms / 60_000)));
}

/** A job that was read and names no card, and one no running AI holds: facts, not a failed reading. */
export const NO_CARD = '无（不属于某张卡）';
export const NO_AI = '没有在跑的';

/**
 * What the pointer is told over one job: where, what, for which card, how long, and which AI runs it. `who` null: the
 * job has an AI that cannot be told; left out: no AI is asked for (a CI job).
 */
export function jobTip(t: T, now: number, head: string, job: Call, who?: string | null, lasted = ranFor): string {
  return [`${head} · ${t(WORDS[job.kind])}`, `${t('卡')}: ${job.card ?? t(job.kind === 'unknown' ? '看不出' : NO_CARD)}`, ...(job.repo ? [`${t('仓库')}: ${job.repo}`] : []), lasted(t, job.since, now), ...(who === undefined ? [] : [`AI: ${who ?? t(NO_AI)}`])].join('\n');
}

export type Call = { kind: FxKind; card?: string; repo?: string; since?: string };

/** How long a call has waited for a slot. */
export function waitedFor(t: T, since: string | undefined, now: number): string {
  const ms = since ? now - Date.parse(since) : NaN;
  if (Number.isNaN(ms)) return t('等了多久：看不出');
  return ms < 60_000 ? t('已经等了不到 1 分钟') : t('已经等了 {n} 分钟').replace('{n}', String(Math.floor(ms / 60_000)));
}

/** One for each waiting call, in the order of the line: what the pointer is told over its parcel. */
export const waitTips = <C extends Call>(t: T, now: number, waiting: C[], who: (card: string | undefined) => string | null): { kind: C['kind']; card?: string; tip: string }[] =>
  waiting.map((w, i) => ({ kind: w.kind, ...(w.card ? { card: w.card } : {}), tip: jobTip(t, now, t('等重任务位第 {n} 个').replace('{n}', String(i + 1)), w, who(w.card), waitedFor) }));

export const slotHead = (t: T, slot: number): string => t('重任务位 {n}').replace('{n}', String(slot));

/** One line for each bay: what runs in it, or that it is empty, or that its job cannot be read. */
export function bayTips(t: T, now: number, heavy: { used: number; total: number; jobs?: (Call & { slot: number })[] }, who:(card: string | undefined) => string | null): string[] {
  return Array.from({ length: heavy.total }, (_, i) => {
    const job = heavy.jobs?.find((j) => j.slot === i + 1);
    if (job) return jobTip(t, now, slotHead(t, i + 1), job, who(job.card));
    // without a list of the slots, the first `used` are the ones drawn as taken
    return `${slotHead(t, i + 1)} · ${t(!heavy.jobs && i < heavy.used ? '看不出在做什么' : '空着')}`;
  });
}

export const queueTip = (t: T, n: number): string => t('{n} 个任务在等重任务位').replace('{n}', String(n));

export const fanTip = (t: T, name: string, cpu: number | null): string => `${name} · ${t('风扇')}\nCPU ${cpu === null ? t('看不出') : `${Math.round(cpu)}%`}`;

export function rackTip(t: T, now: number, r: { name: string; online: boolean; busy: boolean; what?: FxKind; card?: string; since?: string; unread?: string }): string {
  if (r.unread) return `${r.name} · ${unreadWord(t, r.unread)}`;
  if (r.online && r.busy) return jobTip(t, now, r.name, { kind: r.what ?? 'unknown', ...(r.card ? { card: r.card } : {}), ...(r.since ? { since: r.since } : {}) });
  return `${r.name} · ${t(r.online ? '空闲' : '离线')}`;
}
