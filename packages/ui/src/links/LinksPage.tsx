// why-long: one screen: cost strip, three review lists with their row actions, and the audit sample.
// Links review (T-020): what is unlinked or doubtfully linked, with its cost, and one-click fixes. Every
// button writes one person fact through the daemon; the lists and the cost strip are the daemon's views.
import { useEffect, useMemo, useState } from 'react';
import { command, openStream, type StreamState } from '../stream.ts';
import { makeT, type Lang } from '../i18n.ts';
import { usd } from '../format.ts';
import type { AuditRow, CostSummary, LinkKind, LinksView, ReviewRow } from '../views.ts';
import './links-page.css';
import './links.css';

type T = (zh: string) => string;
type Send = (body: Record<string, unknown>) => void;

export function LinksPage({ lang }: { lang: Lang }) {
  const t = useMemo(() => makeT(lang), [lang]);
  const [s, setS] = useState<StreamState>({ views: {}, connected: false, rev: 0 });
  const [err, setErr] = useState('');
  useEffect(() => openStream(['links', 'cost'], setS), []);
  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = `Tiller · ${t('关联检查')}`;
  }, [lang, t]);
  const v = s.views.links as LinksView | undefined;
  const cost = s.views.cost as CostSummary | undefined;
  const send: Send = (body) => {
    setErr('');
    void command('/api/link', body).then((st) => st !== 200 && setErr(`${t('没记下')} (${st})`));
  };
  return (
    <div id="stage" className={`shadowpage linkspage ${s.connected ? '' : 'offline'}`}>
      <header className="panel sh-top">
        <div className="brand">
          <span>Tiller</span>
        </div>
        <h1>{t('关联检查')}</h1>
        {cost ? (
          <span className="lk-cost">
            {t('今天 · 按 API 价折算')} <b data-testid="cost-total">{usd(cost.total.usd)}</b>
            {t('未归属')} <b data-testid="cost-unattributed">{usd(cost.unattributed.usd)}</b>
            {cost.items.slice(0, 4).map((i) => (
              <span key={i.item} className="lk-item" data-testid={`cost-item-${i.item}`}>
                {i.item} <b>{usd(i.usd)}</b>
              </span>
            ))}
          </span>
        ) : null}
        {err ? <span className="sh-chip bad">{err}</span> : null}
      </header>
      {!v ? null : (
        <>
          <List t={t} title={t('未关联的会话')} kind="session" rows={v.sessions} items={v.items} send={send} cls="lk-sessions" excluded={v.excluded.sessions} />
          <List t={t} title={t('未认领的分支')} kind="branch" rows={v.branches} items={v.items} send={send} cls="lk-branches" excluded={v.excluded.branches} />
          <List t={t} title={t('未关联的 PR')} kind="pr" rows={v.prs} items={v.items} send={send} cls="lk-prs" excluded={v.excluded.prs} />
          <Audit t={t} rows={v.audit} day={v.day} items={v.items} send={send} />
          <datalist id="lk-items">
            {v.items.map((i) => (
              <option key={i.key} value={i.key}>
                {i.title}
              </option>
            ))}
          </datalist>
        </>
      )}
    </div>
  );
}

function List(p: { t: T; title: string; kind: LinkKind; rows: ReviewRow[]; items: LinksView['items']; send: Send; cls: string; excluded: number }) {
  const { t } = p;
  return (
    <section className={`panel lk-list ${p.cls}`}>
      <h2>
        {p.title} <small>{p.rows.length}</small>
        {p.excluded > 0 ? (
          <small>
            · {t('不是本工厂')} {p.excluded}
          </small>
        ) : null}
      </h2>
      <div className="sh-scroll">
        {p.rows.map((r) => (
          <Row key={r.ref} t={t} r={r} send={p.send} />
        ))}
      </div>
    </section>
  );
}

function Row({ t, r, send }: { t: T; r: ReviewRow; send: Send }) {
  const [item, setItem] = useState('');
  return (
    <div className="lk-row" data-ref={r.ref}>
      <div className="lk-what">
        <b title={r.ref}>{r.label || r.ref}</b>
        <span>
          {r.ref}
          {r.draft ? <i className="lk-draft">{r.draft}</i> : null}
        </span>
      </div>
      {r.usd !== undefined ? <span className="lk-usd">{usd(r.usd)}</span> : null}
      <div className="lk-act">
        {r.suggestion ? (
          <button type="button" className="btn go" title={t(r.suggestion.why)} onClick={() => send({ action: 'link', kind: r.kind, ref: r.ref, item: r.suggestion?.item })}>
            {t('关联到')} {r.suggestion.item}
          </button>
        ) : null}
        <input list="lk-items" placeholder={t('事项')} value={item} onChange={(e) => setItem(e.target.value)} aria-label={t('事项')} />
        <button type="button" className="btn" disabled={!item} onClick={() => send({ action: 'link', kind: r.kind, ref: r.ref, item })}>
          {t('关联')}
        </button>
        <button type="button" className="btn" onClick={() => send({ action: 'exclude', kind: r.kind, ref: r.ref, excluded: true })}>
          {t('不是本工厂')}
        </button>
      </div>
    </div>
  );
}

function Audit({ t, rows, day, send }: { t: T; rows: AuditRow[]; day: string; items: LinksView['items']; send: Send }) {
  return (
    <section className="panel lk-audit">
      <h2>
        {t('今天抽查')} <small>{day}</small> <small>{rows.length}</small>
      </h2>
      <div className="sh-scroll">
        {rows.map((r) => (
          <AuditLine key={`${r.kind}|${r.ref}`} t={t} r={r} send={send} />
        ))}
      </div>
    </section>
  );
}

function AuditLine({ t, r, send }: { t: T; r: AuditRow; send: Send }) {
  const [fix, setFix] = useState('');
  return (
    <div className="lk-row">
      <div className="lk-what">
        <b>
          {r.item} ← {t(r.kind)}
        </b>
        <span title={r.ref}>{r.label || r.ref}</span>
      </div>
      <div className="lk-act">
        {r.answer ? (
          <span className={`sh-chip ${r.answer.verdict === 'right' ? 'ok' : 'bad'}`}>
            {t(r.answer.verdict === 'right' ? '对' : '错')}
            {r.answer.correct_item ? ` → ${r.answer.correct_item}` : ''}
          </span>
        ) : (
          <>
            <button type="button" className="btn ok" onClick={() => send({ action: 'audit', kind: r.kind, ref: r.ref, item: r.item, verdict: 'right' })}>
              {t('对')}
            </button>
            <input list="lk-items" placeholder={t('应是')} value={fix} onChange={(e) => setFix(e.target.value)} aria-label={t('应是')} />
            <button type="button" className="btn" onClick={() => send({ action: 'audit', kind: r.kind, ref: r.ref, item: r.item, verdict: 'wrong', ...(fix ? { correct_item: fix } : {}) })}>
              {t('错')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
