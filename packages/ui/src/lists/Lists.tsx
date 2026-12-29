// Work lists behind the factory lamps (card 22): one tab per holder plus backlog, done and all; filters by priority
// and type; 20 to a page. The lists and their counts are the daemon's (`ck.lists`); the page filters and pages them.
import { useState } from 'react';
import { cardWhere, placeNames } from '@tiller/protocol';
import { HOLDER_COLOR } from '@tiller/world';
import { HOLDERS, HOLDER_WORD } from '../factory/Drawer.tsx';
import { plainText, ticketTitle } from '../format.ts';
import { Overlay, type T } from '../kit.tsx';
import type { CockpitView, ListId, Holder, ListRow } from '../views.ts';
import { Reasons } from './Reasons.tsx';
import { waitsText } from './waits.ts';
import './lists.css';

type Lines = Parameters<typeof placeNames>[0];

const PAGE = 20;
const ORDER: ListId[] = ['you', 'outside', 'ai', 'queued', 'ci', 'deploy', 'step', 'machine', 'stuck', 'parked', 'none', 'backlog', 'release', 'done', 'all', 'p0'];
export const LIST_WORD: Record<ListId, string> = { ...HOLDER_WORD, all: '全部', p0: '未结 P0' };
/** A run of this many rows with the same title up to the first colon (a nightly failure per spec) folds into one row. */
const FOLD = 8;
const rank = (p?: string) => (p && /^P\d$/.test(p) ? Number(p[1]) : 9);
const typeWord = (x: string) => x.replace(/^type:/, '');
const values = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort();
const head = (title: string) => {
  const i = title.search(/[:：]/);
  return i >= 4 ? plainText(title.slice(0, i)) : '';
};

/** `yours` is the needs-you queue: 等你 counts it and opens it (`setList('you')`), like the header pill. */
export function Lists({ t, ck, lines = [], list, setList, open, close, yours }: { t: T; ck: CockpitView | undefined; lines?: Lines; list: ListId; setList: (l: ListId) => void; open: (key: string) => void; close: () => void; yours?: number | undefined }) {
  const [only, setOnly] = useState<{ prio?: string | undefined; type?: string | undefined }>({});
  // another list starts at its first page
  const [at, setAt] = useState({ list, page: 0 });
  const setPage = (page: number) => setAt({ list, page });
  const [opened, setOpened] = useState<string[]>([]);
  const all = ck?.lists?.all ?? [];
  const rows = (ck?.lists?.[list] ?? [])
    .filter((r) => (!only.prio || r.priority === only.prio) && (!only.type || r.type === only.type))
    .sort((a, b) => rank(a.priority) - rank(b.priority) || a.key.localeCompare(b.key, 'en', { numeric: true }));
  // repeated titles fold into one row (expand to see the members); the rest stay single rows
  const alike = new Map<string, ListRow[]>();
  for (const r of rows) alike.set(head(r.title), [...(alike.get(head(r.title)) ?? []), r]);
  const units = rows.flatMap((r): { fold?: string; rows: ListRow[] }[] => {
    const fold = head(r.title);
    const same = alike.get(fold) as ListRow[];
    return !fold || same.length < FOLD ? [{ rows: [r] }] : same[0] === r ? [{ fold, rows: same }] : [];
  });
  const pages = Math.max(1, Math.ceil(units.length / PAGE));
  const pg = at.list === list ? Math.min(at.page, pages - 1) : 0;
  const filter = (k: 'prio' | 'type', xs: string[]) =>
    xs.map((x) => (
      <button key={x} className={only[k] === x ? 'on' : ''} onClick={() => (setOnly({ ...only, [k]: only[k] === x ? undefined : x }), setPage(0))}>
        {typeWord(x)}
      </button>
    ));
  const turn = (to: number, sign: string) => (
    <button className="btn" disabled={to < 0 || to >= pages} onClick={() => setPage(to)}>
      {sign}
    </button>
  );
  const prios = values(all.map((r) => r.priority));
  const types = values(all.map((r) => r.type));
  const item = (r: ListRow) => <Item key={r.key} r={r} t={t} lines={lines} open={open} />;
  return (
    <Overlay t={t} cls="tk" testid="worklist" close={close}>
      <div className="ls-h">
        <h2>{t('工单列表')}</h2>
      </div>
      <div className="ls-tabs">
        {ORDER.map((l) => (
          <button key={l} className={list === l ? 'on' : ''} data-list={l} onClick={() => setList(l)}>
            {HOLDERS.includes(l as Holder) ? <i style={{ background: HOLDER_COLOR[l as Holder] }} /> : null}
            {t(LIST_WORD[l])}
            <b data-testid={`count-${l}`}>{(l === 'you' ? yours : undefined) ?? ck?.lists?.[l]?.length ?? 0}</b>
          </button>
        ))}
      </div>
      {prios.length || types.length ? (
        <div className="ls-f">
          {filter('prio', prios)}
          {types.length ? <em /> : null}
          {filter('type', types)}
        </div>
      ) : null}
      {list === 'machine' || list === 'stuck' ? <Reasons t={t} rows={ck?.lists?.[list] ?? []} /> : null}
      <div className="ls-rows" data-testid="list-rows">
        {units.slice(pg * PAGE, pg * PAGE + PAGE).map(({ fold, rows: xs }) => {
          if (!fold) return xs.map(item);
          const on = opened.includes(fold);
          const worst = xs[0]?.priority ?? '';
          return (
            <div key={fold} className="ls-fold">
              <button className={on ? 'on' : ''} data-fold={fold} aria-expanded={on} onClick={() => setOpened(on ? opened.filter((x) => x !== fold) : [...opened, fold])}>
                <u className={worst}>{worst}</u>
                <b>×{xs.length}</b>
                <span>{fold}</span>
                <small>{`${xs[0]?.key} … ${xs.at(-1)?.key}`}</small>
                <i>{on ? '▾' : '▸'}</i>
              </button>
              {on ? xs.map(item) : null}
            </div>
          );
        })}
        {units.length === 0 ? <div className="sr-none">{t('没有')}</div> : null}
      </div>
      {pages > 1 ? (
        <div className="ls-pg">
          {turn(pg - 1, '‹')}
          <span>{`${pg + 1} / ${pages}`}</span>
          {turn(pg + 1, '›')}
        </div>
      ) : null}
    </Overlay>
  );
}

function Item({ r, t, lines, open }: { r: ListRow; t: T; lines: Lines; open: (key: string) => void }) {
  const where = cardWhere({ holder: r.holder, ...placeNames(lines, r.line, r.station) }, t);
  const waits = waitsText(t, r.waits);
  return (
    <button data-item={r.key} onClick={() => open(r.key)}>
      <u className={r.priority ?? ''}>{r.priority ?? ''}</u>
      <b>{r.key}</b>
      <span>{ticketTitle(r.title)}</span>
      <small>{r.type ? <em className="tg">{typeWord(r.type)}</em> : null}</small>
      <small title={where}>{where}</small>
      <small className="wt" title={r.waits?.hand}>
        {waits || t(HOLDER_WORD[r.holder])}
        {r.waits?.hand !== undefined ? <em className="tg">{t('旧板手写')}</em> : null}
      </small>
    </button>
  );
}
