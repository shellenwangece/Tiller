// Words both halves of the read-only page use: the page drawn beside the daemon and the sheets drawn in the browser.
import { CARD_WORD } from '@tiller/protocol';
import { WAITS_WORD } from '../lists/waits.ts';
import type { T } from './parts.tsx';
import type { RoItem, RoView } from './view.ts';

export const NEED_WORD: Record<string, string> = { accept: '要你验收', only_you: '只有你能办', answer: '要你回答', playbook: '要你批做法', merge: '要你批合并', outside: '等外面的人', you: '等你' };
export const HOLDER_WORD: Record<string, string> = Object.fromEntries(Object.entries(CARD_WORD).map(([k, w]) => [k, w.zh]));
export const TYPE_WORD: Record<string, string> = { bug: '修错', feature: '功能', chore: '杂务', decision: '决定', debt: '还债', test: '测试' };

/** A station's word. Where accepted changes go on by themselves, the gate is no gate for a person (REQ-649, REQ-650). */
export const stationWord = (v: RoView, s: { name: string; release?: string | undefined }, t: T): string => (v.versions?.auto && s.release === 'gate' ? t('自动进 {branch}').replace('{branch}', v.versions.names.main) : t(s.name));

/** The word of the station a card stands at; it may be one that only another line names. */
export const placeWord = (v: RoView, line: string, id: string, t: T): string => {
  const s = [...v.lines].sort((a, b) => Number(b.id === line) - Number(a.id === line)).flatMap((l) => l.stations).find((x) => x.id === id);
  return s ? stationWord(v, s, t) : t(id);
};

/** A length of time: "12 分", "3 小时", "5 天". */
export function span(from: string | undefined, to: string, t: T): string {
  if (!from) return '';
  const m = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
  return m < 60 ? `${m} ${t('分')}` : m < 2880 ? `${Math.round(m / 60)} ${t('小时')}` : `${Math.round(m / 1440)} ${t('天')}`;
}
/** What a card waits for; its time stands apart. */
export function waitsWords(w: RoItem['waits'], t: T): string {
  if (!w) return '';
  return w.words ?? (w.for === 'cards' ? `${t('等卡')} ${(w.on ?? []).join(', ')}` : w.for && w.for !== 'time' && w.for !== 'wait' ? t(WAITS_WORD[w.for] ?? w.for) : '');
}
/** The runners' names without what most of them share: "acme-local-ci-1" beside "acme-local-ci-2" is "ci-1". */
export function shortNames(names: string[]): (name: string) => string {
  const heads = new Map<string, number>();
  for (const n of names) for (const m of n.matchAll(/-/g)) heads.set(n.slice(0, (m.index ?? 0) + 1), (heads.get(n.slice(0, (m.index ?? 0) + 1)) ?? 0) + 1);
  const shared = [...heads].filter(([, n]) => n > 1 && n >= names.length * 0.7).map(([h]) => h).sort((a, b) => b.length - a.length)[0] ?? '';
  return (name) => (shared && name.startsWith(shared) ? name.slice(shared.length) : name);
}
