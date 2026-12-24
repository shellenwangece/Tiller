// Readouts to text. `ui` formats; it never computes a number (contract §1). Unknown shows a dash and why.
import type { Readout } from '@tiller/protocol';
import type { AtWorkSplit } from './views.ts';

type T = (zh: string) => string;

/** What stands beside the number of AIs at work, so that it adds up: the cards of AI 在做 first, then each difference there is. */
export const splitWords = (s: AtWorkSplit, t: T): string[] =>
  [`${s.cards} ${t('张卡')}`, ...([[s.no_card, '个没挂卡'], [s.shared, '个同卡'], [s.unseen, '张卡没看到 AI'], [s.other, '个在别的卡上'], [s.lead ?? 0, '个协调员另算']] as const).flatMap(([n, word]) => (n ? [`${n} ${t(word)}`] : []))];

const REASON: Record<string, string> = { stale: '过时', not_connected: '未接上', no_data_yet: '还没有数据', not_supported: '不支持' };

export const known = <V,>(r: Readout<V> | undefined): r is { v: V; at: string } => !!r && 'v' in r;

/** Text of a readout: the formatted value, or "—" when unknown. */
export function show<V>(r: Readout<V> | undefined, fmt: (v: V) => string): string {
  return known(r) ? fmt(r.v) : '—';
}

/** The value to draw (needle, bar), or undefined when unknown. */
export function at<V>(r: Readout<V> | undefined): V | undefined {
  return known(r) ? r.v : undefined;
}

/** Why a readout is unknown, for a title or a small line. */
export function why<V>(r: Readout<V> | undefined, t: T): string {
  if (!r) return t('正在连接');
  if ('v' in r) return '';
  return t(REASON[r.unknown] ?? '未知') + (r.fix ? ` · ${r.fix.command ?? r.fix.label}` : '');
}

export const fixed = (d: number) => (x: number) => x.toFixed(d);
export const pct = (x: number) => `${Math.round(x)}%`;
export const gb = (x: number) => `${x.toFixed(x < 10 ? 1 : 0)} GB`;
export const usd = (x: number) => `$${x.toFixed(2)}`;
/** A big count, short: 1.2k, 3.4M. */
export const big = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(Math.round(x * 10) / 10));

/** "12 秒前" from an age in seconds. */
export function ago(sec: number, t: T): string {
  if (sec < 60) return `${Math.round(sec)} ${t('秒前')}`;
  if (sec < 3600) return `${Math.floor(sec / 60)} ${t('分钟前')}`;
  return `${Math.floor(sec / 3600)} ${t('小时前')}`;
}

/** A length of time: "45 秒", "12 分", "3 小时 5 分". */
export function took(sec: number, t: T): string {
  if (sec < 60) return `${sec} ${t('秒')}`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} ${t('分')}` : `${Math.floor(m / 60)} ${t('小时')}${m % 60 ? ` ${m % 60} ${t('分')}` : ''}`;
}

/** claude-sonnet-5-5 -> sonnet 5.5 (display only). */
export const shortModel = (m: string) => m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2');

/** Relative time of a timestamp against the page clock (formatting a time, not a readout). */
export function since(iso: string, nowMs: number, t: T): string {
  return ago(Math.max(0, (nowMs - Date.parse(iso)) / 1000), t);
}

/** A title or message as plain text: Markdown marks (bold, italic, code, links, headings) removed. */
export function plainText(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A ticket title for a row: plain text, and a nightly-failure title leads with the spec file name instead of the runner path ("cancel-issued.spec.ts · a paid invoice..."). */
export function ticketTitle(title: string): string {
  const s = plainText(title);
  const m = /^夜间\s*(?:E2E|test:db)\s*失败[：:]\s*(\S+)(?:\s*::\s*(.*))?$/.exec(s);
  if (!m) return s;
  const file = (m[1] as string).replace(/^.*\//, '');
  return m[2] ? `${file} · ${m[2]}` : file;
}
