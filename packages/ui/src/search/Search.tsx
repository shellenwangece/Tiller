// Ctrl K: find a work item by key or title, a goal by key or title, or a screen by name (waits, agents, goals,
// patterns, the lists). A display filter over the flow and cockpit views; a click opens the target.
import { useState } from 'react';
import type { CockpitView, FlowView, ListId } from '../views.ts';
import { LIST_WORD } from '../lists/Lists.tsx';
import { plainText } from '../format.ts';
import { Overlay, type T } from '../kit.tsx';

export type Target = { ticket: string } | { goal: string } | { screen: 'waits' | 'agents' | 'goals' | 'patterns' | 'rulings' } | { list: ListId };
type Hit = { data?: Record<`data-${string}`, string>; key: string; mark: string; text: string; kind: string; to: Target };
const LISTS: [ListId, string][] = [['you', 'needs you'], ['outside', 'outside'], ['none', 'nobody'], ['backlog', 'backlog'], ['done', 'done'], ['all', 'all']];
const SCREENS: { id: string; words: string; label: string; to: Target }[] = [
  { id: 'waits', words: 'waits', label: '等时间', to: { screen: 'waits' } },
  { id: 'agents', words: 'agents', label: 'AI 在跑', to: { screen: 'agents' } },
  { id: 'goals', words: 'goals', label: '目标列表', to: { screen: 'goals' } },
  { id: 'patterns', words: 'patterns', label: '做法', to: { screen: 'patterns' } },
  { id: 'rulings', words: 'decisions', label: '决定记录', to: { screen: 'rulings' } },
  ...LISTS.map(([l, words]) => ({ id: `list-${l}`, words, label: LIST_WORD[l], to: { list: l } })),
];

export function Search({ t, flow, ck, go, close }: { t: T; flow: FlowView | undefined; ck: CockpitView | undefined; go: (to: Target) => void; close: () => void }) {
  const [typed, setTyped] = useState('');
  const n = typed.trim().toLowerCase();
  const has = (...texts: string[]) => texts.some((x) => x.toLowerCase().includes(n));
  const screens = SCREENS.filter((s) => has(s.words, s.label, t(s.label))).slice(0, 6);
  const goals = (ck?.goals.rows ?? []).filter((g) => has(`${g.key} ${g.title}`)).slice(0, 6);
  const items = Object.values(flow?.items ?? {}).filter((it) => (n ? has(`${it.key} ${it.title}`) : !it.done && !it.dropped)).slice(0, 12);
  const named = (g: { key: string; title: string }) => ({ key: g.key, mark: g.key, text: plainText(g.title) });
  const found: Hit[] = [
    ...(n ? screens : []).map((s) => ({ data: { 'data-screen': s.id }, key: s.id, mark: '›', text: t(s.label), kind: t('页面'), to: s.to })),
    ...(n ? goals : []).map((g) => ({ data: { 'data-goal': g.key }, ...named(g), kind: t('目标'), to: { goal: g.key } })),
    ...items.map((it) => ({ ...named(it), kind: t(flow?.line?.stations.find((s) => s.id === it.stage.station)?.group ?? it.stage.station), to: { ticket: it.key } })),
  ];
  // Enter opens a goal before a screen, and a screen before a card
  const first = found.find((h) => 'goal' in h.to) ?? found[0];
  return (
    <Overlay t={t} cls="sr" testid="search-panel" close={close}>
      <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && first && go(first.to)} placeholder={t('工单号、目标或页面')} />
      <div className="sr-list">
        {found.map((h) => (
          <button key={h.key} {...h.data} onClick={() => go(h.to)}>
            <b>{h.mark}</b>
            <span>{h.text}</span>
            <small>{h.kind}</small>
          </button>
        ))}
        {found.length === 0 ? <div className="sr-none">{t('没有找到')}</div> : null}
      </div>
    </Overlay>
  );
}
