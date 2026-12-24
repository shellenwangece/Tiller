// The check of every minute and the age of the sources, in words (REQ-573). The daemon counts; this only compares ages.
import type { CheckView } from '../views.ts';

type T = (zh: string) => string;
const NUMBER: Record<string, string> = { done_today: '今天完成', p0_open: '未结 P0', nobody: '没人管', ai_cards: 'AI 在做' };
const SOURCE: Record<string, string> = { github: 'GitHub', git: 'git', sessions: 'AI 会话' };
/** Without a check for this long nobody can say whether the page is right. */
/** The comparison with GitHub runs once a day (factory/src/state/check.ts): its answer holds until well after the next one. */
const CHECK_LATE_S = 26 * 3600;

const secondsSince = (at: string, now: number): number => Math.max(0, Math.round((now - Date.parse(at)) / 1000));
const span = (s: number, t: T): string => (s < 90 ? `${s} ${t('秒')}` : `${Math.round(s / 60)} ${t('分')}`);

export type CheckTile = { n: number | undefined; small: string; title: string; bad: boolean };
export function checkTile(c: CheckView | undefined, now: number, t: T): CheckTile | undefined {
  if (!c) return undefined;
  const age = c.at ? secondsSince(c.at, now) : undefined;
  if (age === undefined || age > CHECK_LATE_S) return { n: undefined, small: age === undefined ? '' : `${span(age, t)}${t('前')}`, title: '', bad: age !== undefined };
  const rows = [...(c.cards ?? []).map((x) => ({ from: x.from, text: `${x.card}: ${x.says}` })), ...(c.numbers ?? []).map((x) => ({ from: x.from, text: `${t(NUMBER[x.id] ?? x.id)}: ${x.shown} / ${x.counted}` }))];
  const longest = Math.max(0, ...rows.map((r) => secondsSince(r.from, now)));
  return { n: rows.length, small: rows.length ? span(longest, t) : `${span(age, t)}${t('前')}`, title: rows.map((r) => r.text).join('\n'), bad: rows.length > 0 };
}

/** The sources that are older than their limit, with their age; one never read is told too. */
export const lateSources = (c: CheckView | undefined, now: number, t: T): string[] =>
  (c?.sources ?? []).flatMap((s) => {
    const age = s.at ? secondsSince(s.at, now) : undefined;
    if (age !== undefined && age <= s.limit_s) return [];
    return [`${t(SOURCE[s.id] ?? s.id)} ${age === undefined ? t('还没读到') : `${span(age, t)}${t('前')}`}`];
  });
