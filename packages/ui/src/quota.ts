// The quota readouts in words, the same for the control room, the rail and the phone page.
import type { Readout } from '@tiller/protocol';
import { since } from './format.ts';

type T = (zh: string) => string;
export type QuotaLeft = { remaining_pct: number; resets_at?: string; model?: string; unused_since?: string };

const LABEL: Record<string, string> = { claude_5h: 'Claude 5h', claude_week: 'Claude 周', codex_5h: 'Codex 5h', codex_week: 'Codex 周' };
export const quotaLabel = (key: string, model: string | undefined, t: T): string => (LABEL[key] ? t(LABEL[key]) : `${model ?? key.replace(/^claude_week_/, '')} ${t('周')}`);

/** The windows the plan has, in order. One the plan does not have, or that no source reports, is left out. */
export function quotaRows(quota: Record<string, Readout<QuotaLeft>>, t: T): { key: string; label: string; r: Readout<QuotaLeft> }[] {
  return Object.entries(quota)
    .filter(([, r]) => !('unknown' in r) || (r.unknown !== 'not_supported' && r.unknown !== 'not_connected'))
    .map(([key, r]) => ({ key, label: quotaLabel(key, 'v' in r ? r.v.model : undefined, t), r }));
}

const pad = (n: number) => String(n).padStart(2, '0');
const day = (iso: string) => `${new Date(iso).getMonth() + 1}/${new Date(iso).getDate()}`;
const clock = (iso: string) => `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}`;
/** The short line under a value (a dial has room for some ten letters): how long the tool was not used, the day the window resets (the clock time on the last day), or else the age of the reading. */
export function quotaNote(q: { at: string; resets_at?: string; unused_since?: string }, now: number, t: T): string {
  if (q.unused_since) {
    const h = Math.max(0, Math.floor((now - Date.parse(q.unused_since)) / 3_600_000));
    return h >= 24 ? `${Math.floor(h / 24)} ${t('天没用')}` : `${h} ${t('小时没用')}`;
  }
  if (!q.resets_at) return since(q.at, now, t);
  return `${t('重置')} ${Date.parse(q.resets_at) - now < 86_400_000 ? clock(q.resets_at) : day(q.resets_at)}`;
}

/** The tooltip: when it was read, and the full reset time. */
export const quotaTitle = (q: { at: string; resets_at?: string }, now: number, t: T): string => [`${t('读于')} ${since(q.at, now, t)}`, ...(q.resets_at ? [`${t('重置')} ${day(q.resets_at)} ${clock(q.resets_at)}`] : [])].join(' · ');
