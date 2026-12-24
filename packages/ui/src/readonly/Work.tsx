// Who works on what (REQ-551), and what the patrol found.
import { LABEL } from '../alerts/labels.ts';
import { shortModel, splitWords, ticketTitle } from '../format.ts';
import { Fold, Panel, Row, Time, type T } from './parts.tsx';
import type { RoView, RoWorker } from './view.ts';
import { span, stationName } from './words.ts';

/** Who works: one row for each AI with every card it holds; cards no AI is seen on; the coordinator apart (REQ-551). */
export function Running({ v, t }: { v: RoView; t: T }) {
  const c = v.counts;
  const ais = v.workers.filter((w) => !w.lead);
  const seen = new Set(ais.flatMap((w) => w.cards));
  const quiet = v.items.filter((i) => i.holder === 'ai' && !seen.has(i.key));
  const place = (k: string) => {
    const x = v.cards[k];
    return x ? t(stationName(v, x.l, x.s)) : '';
  };
  const meta = (w: RoWorker) => (
    <>
      {w.state === 'stalled' ? <em className="late">{t('久无进展')}</em> : null}
      {w.model ? <em>{shortModel(w.model)}</em> : null}
    </>
  );
  const time = (iso: string | undefined) => (iso ? <em>{span(iso, v.at, t)}</em> : null);
  return (
    <Panel id="running" name={t('在做')} n={c.ai_cards === null ? '—' : `${c.ai_cards} ${t('张卡')}`} note={c.agents_running === null ? null : [`${c.agents_running} ${t('个 AI 在干活')}`, ...(v.split ? splitWords(v.split, t).slice(1) : [])].join(' · ')}>
      {ais.map((w, i) => {
        const rows = w.cards.map((k) => (
          <Row key={k} dot={w.state === 'running' ? 'live' : 'warn'} k={k} title={ticketTitle(v.cards[k]?.t ?? '')} open={`card:${k}`}>
            {place(k)}
            {time(v.cards[k]?.b)}
            {w.cards.length === 1 ? meta(w) : null}
          </Row>
        ));
        return rows.length > 1 ? (
          <div key={i} className="ro-pair" data-ai={w.cards.join(' ')}>
            <h3>
              {`1 ${t('个 AI')} · ${rows.length} ${t('张卡')}`}
              <small>{meta(w)}</small>
            </h3>
            {rows}
          </div>
        ) : (
          (rows[0] ?? (
            <Row key={i} dot={w.state === 'running' ? 'live' : 'warn'} title={w.title || t('没挂卡')}>
              {w.title ? t('没挂卡') : null}
              {time(w.since)}
              {meta(w)}
            </Row>
          ))
        );
      })}
      {quiet.length ? (
        <div className="ro-pair quiet">
          <h3>{t('没看到 AI 在做')}</h3>
          {quiet.map((i) => (
            <Row key={i.key} dot="warn" k={i.key} title={ticketTitle(i.title)} open={`card:${i.key}`}>
              {place(i.key)}
              {time(v.cards[i.key]?.b)}
            </Row>
          ))}
        </div>
      ) : null}
      {v.workers.filter((w) => w.lead).map((w, i) => (
        <p key={i} className="ro-lead">
          <i />
          <b>{t('协调员')}</b>
          {t(w.state === 'running' ? '在线' : '待命')}
          {w.model ? <small>{shortModel(w.model)}</small> : null}
        </p>
      ))}
    </Panel>
  );
}

/** The patrol: when it last looked, the nightly run, and everything it found with the way out. */
export function Patrol({ v, t }: { v: RoView; t: T }) {
  const rows = [...v.alerts].sort((a, b) => Number(a.state === 'acked') - Number(b.state === 'acked') || Number(b.sev === 'err') - Number(a.sev === 'err'));
  const night = v.release.runs.find((r) => r.id === 'e2e');
  // the three words of the desk's alert page, and each the number of its tab there
  const of = (...states: string[]) => rows.filter((a) => states.includes(a.state)).length;
  const [open, assigned, acked] = [of('lit', 'overdue'), of('assigned'), of('acked')];
  if (!rows.length && !v.patrol.last) return null;
  return (
    <Panel id="alerts" name={t('巡检')} n={rows.length} note={v.patrol.stopped ? <em className="late">{t('停了')}</em> : v.patrol.last ? <>{t('上次')} <Time iso={v.patrol.last} /></> : null}>
      <div className="ro-sum">
        <span className={open ? 'warn' : 'ok'}>
          <b>{open}</b>
          {t('未确认')}
        </span>
        <span>
          <b>{assigned}</b>
          {t('归协调员')}
        </span>
        <span>
          <b>{acked}</b>
          {t('已知晓')}
        </span>
        {night ? (
          <span className={night.ok ? 'ok' : 'bad'}>
            <b>{t(night.ok ? '通过' : '没通过')}</b>
            {t('夜间测试')}
          </span>
        ) : null}
      </div>
      <Fold
        id="alerts"
        show={4}
        t={t}
        rows={rows.map((a, i) => (
          <Row key={i} dot={a.state === 'acked' ? 'held' : a.sev === 'err' ? 'bad' : 'warn'} {...(v.cards[a.on] ? { k: a.on, open: `card:${a.on}` } : {})} title={`${t(LABEL[a.code]?.[0] ?? a.code)}${a.on && !v.cards[a.on] ? ` · ${a.on}` : ''}`}>
            {LABEL[a.code] ? t((LABEL[a.code] as [string, string])[1]) : null}
            {a.since ? <em>{span(a.since, v.at, t)}</em> : null}
          </Row>
        ))}
      />
    </Panel>
  );
}
