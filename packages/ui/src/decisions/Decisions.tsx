// The decision queue (T-024): the queue overlay with open and deferred tabs, and the card.
// Lists are the daemon's `decisions` view, sorted and filtered here for display only.
import { useState } from 'react';
import type { Decision, DecisionsView, QueueRow, ReleasePipeline } from '../views.ts';
import { plainText } from '../format.ts';
import { Card } from './Card.tsx';
import { cardQuestion } from './Answer.tsx';
import { KIND, clock, keyOf, titleOf, waited } from './words.ts';

type T = (zh: string) => string;

/** Numbers follow the order the decisions were raised in (oldest = 1), the same in the queue, card and world. */
export function numbered(v: DecisionsView | undefined): Map<string, number> {
  const all = [...(v?.open ?? []), ...(v?.deferred ?? []), ...(v?.held ?? [])].sort((a, b) => (a.raised_at < b.raised_at ? -1 : a.raised_at > b.raised_at ? 1 : a.id < b.id ? -1 : 1));
  return new Map(all.map((d, i) => [d.id, i + 1]));
}
const ITEM_KIND: Record<'you' | 'outside', string> = { you: '等你', outside: '等外面的人' };
/** The needs-you queue every surface reads: the daemon's list, or (a view without it) the open decisions alone. */
export const queueOf = (ck: { needs_you?: QueueRow[] } | undefined, v: DecisionsView | undefined): QueueRow[] | undefined =>
  ck?.needs_you ?? v?.open.map((d) => ({ id: d.id, kind: 'decision' as const, title: d.title, since: d.raised_at }));
const itemRows = (q: QueueRow[] | undefined): QueueRow[] => (q ?? []).filter((r) => r.kind !== 'decision');
const oldestFirst = (a: { raised_at: string }, b: { raised_at: string }) => (a.raised_at < b.raised_at ? -1 : a.raised_at > b.raised_at ? 1 : 0);

/** The line of a decision: a release names what goes where (items and target), the rest keep their title. */
const ENV_WORD: Record<string, string> = { production: '生产', staging: '测试站' };
function lineTitle(d: Decision, t: T): string {
  if (cardQuestion(d)) return `${keyOf(d)} ${d.question ?? ''}`;
  if (d.kind !== 'release') return titleOf(d, t);
  const env = t(ENV_WORD[d.target?.env ?? d.title] ?? d.title);
  const n = d.scope?.items.length;
  return n ? `${n} ${t('项改动已验收，等你发到')}${env}` : `${t('把测试站这一版发到')}${env}`;
}

export function Queue(p: { t: T; now: number; lang: string; v?: DecisionsView; queue?: QueueRow[]; factory: string; tab: 'open' | 'deferred'; setTab: (x: 'open' | 'deferred') => void; open: (id: string) => void; openItem?: (key: string) => void; close: () => void }) {
  const { t, now, v } = p;
  const [sort, setSort] = useState<'wait' | 'new'>('wait');
  const [fac, setFac] = useState<string>('');
  const no = numbered(v);
  const of = (tab: 'open' | 'deferred') => (tab === 'open' ? (v?.open ?? []) : (v?.deferred ?? []));
  const list = of(p.tab)
    .filter((d) => !fac || d.factory === fac)
    .sort((a, b) => (sort === 'wait' ? oldestFirst(a, b) : oldestFirst(b, a)));
  return (
    <div id="ov" className="panel on q" data-testid="queue">
      <button className="x" onClick={p.close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>{t('等你决定')}</h2>
        <div className="seg2">
          <button className={p.tab === 'open' ? 'on' : ''} onClick={() => p.setTab('open')}>
            {t('待处理')} {p.queue?.length ?? of('open').length}
          </button>
          <button className={p.tab === 'deferred' ? 'on' : ''} onClick={() => p.setTab('deferred')}>
            {t('已暂缓')} {of('deferred').length}
          </button>
        </div>
        <div className="seg2 r">
          <button className={sort === 'wait' ? 'on' : ''} onClick={() => setSort('wait')}>
            {t('等得最久')}
          </button>
          <button className={sort === 'new' ? 'on' : ''} onClick={() => setSort('new')}>
            {t('最新')}
          </button>
        </div>
      </div>
      <div className="chips">
        <button className={fac ? '' : 'on'} onClick={() => setFac('')}>
          {t('全部工厂')} <b>{p.tab === 'open' ? (p.queue?.length ?? of('open').length) : of(p.tab).length}</b>
        </button>
        <button className={fac ? 'on' : ''} onClick={() => setFac(of(p.tab)[0]?.factory ?? '')}>
          {p.factory} <b>{p.tab === 'open' ? (p.queue?.length ?? of('open').length) : of(p.tab).length}</b>
        </button>
      </div>
      <div className="ov-t qt">
        {list.map((d) => (
          <button key={d.id} data-dec={d.id} onClick={() => p.open(d.id)}>
            <i className="no">{no.get(d.id)}</i>
            <span className="k">{t(KIND[d.kind])}</span>
            <u>{p.factory}</u>
            <b>
              {cardQuestion(d) ? lineTitle(d, t) : titleOf(d, t)}
              {d.mode === 'shadow' ? <span className="fx-shadow">{t('影子')}</span> : null}
            </b>
            <time>{d.deferred_until ? `${t('到')} ${clock(d.deferred_until, p.lang)}` : `${t('等了')} ${waited(d.raised_at, now, t)}`}</time>
            <em>{t(d.deferred_until ? '现在处理' : '打开')}</em>
          </button>
        ))}
        {(p.tab === 'open' ? itemRows(p.queue) : [])
          .sort((a, b) => oldestFirst({ raised_at: a.since }, { raised_at: b.since }) * (sort === 'wait' ? 1 : -1))
          .map((r) => (
            <button key={r.id} data-queue-item={r.item} onClick={() => r.item && p.openItem?.(r.item)}>
              <i className="no">{r.kind === 'you' ? '·' : '…'}</i>
              <span className="k">{t(ITEM_KIND[r.kind as 'you' | 'outside'])}</span>
              <u>{p.factory}</u>
              <b>
                {r.item} {plainText(r.title)}
              </b>
              <time>{`${t('等了')} ${waited(r.since, now, t)}`}</time>
              <em>{t('打开')}</em>
            </button>
          ))}
        {list.length === 0 && (p.tab !== 'open' || itemRows(p.queue).length === 0) ? <p className="none">{t(p.tab === 'deferred' ? '没有暂缓的' : '没有事等你')}</p> : null}
      </div>
    </div>
  );
}

export function Focus(p: { t: T; now: number; pipeline?: ReleasePipeline; v?: DecisionsView; factory: string; station: (id: string) => string; id: string; close: () => void; open: (id: string) => void; deferred: () => void }) {
  const no = numbered(p.v);
  const d = [...(p.v?.open ?? []), ...(p.v?.deferred ?? []), ...(p.v?.held ?? [])].find((x) => x.id === p.id);
  const rest = (p.v?.open ?? []).filter((x) => x.id !== p.id).sort(oldestFirst);
  return (
    <div id="focus" className="panel on" data-testid="card" data-dec={p.id}>
      <Card
        key={p.id}
        d={d}
        no={no.get(p.id) ?? 0}
        factory={p.factory}
        t={p.t}
        now={p.now}
        openCount={rest.length}
        {...(p.pipeline ? { pipeline: p.pipeline } : {})}
        station={p.station}
        onClose={p.close}
        onNext={() => (rest[0] ? p.open(rest[0].id) : p.close())}
        onDeferred={p.deferred}
      />
    </div>
  );
}
