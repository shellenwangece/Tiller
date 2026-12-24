// Alerts and patrol (REQ-279, parity cards 13, 14, 27): the patrol's heartbeat, the nightly E2E card, and the open
// alerts with the fix to try. Everything comes from the cockpit's `alerts` view; the page words it.
import { useState } from 'react';
import './alerts.css';
import type { AlertRow, AlertsView, CockpitView } from '../views.ts';
import { LABEL, owner } from './labels.ts';
import { post } from '../stream.ts';

type T = (zh: string) => string;
type Tab = 'open' | 'assigned' | 'asked' | 'acked' | 'all';

const clock = (iso: string) => new Date(Date.parse(iso.slice(0, 24))).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const ago = (now: number, iso: string, t: T) => {
  const m = Math.max(0, Math.floor((now - Date.parse(iso.slice(0, 24))) / 60_000));
  return m < 90 ? `${m} ${t('分钟')}` : m < 2880 ? `${Math.round(m / 60)} ${t('小时')}` : `${Math.round(m / 1440)} ${t('天')}`;
};

/** `first`: the tab it opens on. */
export function Alerts({ t, now, v, ck, open, close, first = 'open' }: { t: T; now: number; v?: AlertsView; ck?: CockpitView; open: (item: string) => void; close: () => void; first?: Tab }) {
  const [tab, setTab] = useState<Tab>(first);
  const rows = (v?.alerts ?? []).filter((a) => (tab === 'all' ? true : a.sev !== 'info' && (tab === 'open' ? a.state === 'lit' || a.state === 'overdue' : a.state === tab)));
  const groups = group(rows, now);
  const todo = rows.filter((a) => a.state === 'lit' || a.state === 'overdue' || a.state === 'assigned');
  const e2e = ck?.ci?.e2e_last;
  const e2eRun = e2e && 'v' in e2e ? e2e.v : undefined;
  const p = v?.patrol;
  return (
    <section className="panel on ag al" id="ov" data-testid="alerts">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>{t('告警')}</h2>
        <div className="tally">
          <span>
            {t('未确认')} <b data-testid="al-unacked">{v?.unacked ?? '…'}</b>
          </span>
          <span>
            {t('归协调员')} <b data-testid="al-assigned">{v?.assigned ?? '…'}</b>
          </span>
          <span>
            {t('要你处理')} <b data-testid="al-asked">{v?.asked ?? '…'}</b>
          </span>
          <span>
            {t('已知晓')} <b data-testid="al-acked">{v?.acked ?? '…'}</b>
          </span>
        </div>
      </div>
      <div className="al-cards">
        <div className={`al-card ${p?.stopped ? 'bad' : 'ok'}`} data-testid="patrol">
          <small>{t('巡逻')}</small>
          <b>{p ? (p.stopped ? t('巡逻已停') : `${p.age_min} ${t('分钟')} ${t('前')}`) : '…'}</b>
          <em>{p?.last_tick ? `${t('上次巡逻')} ${clock(p.last_tick)}` : ''}</em>
        </div>
        <div className={`al-card ${e2eRun ? (e2eRun.conclusion === 'success' ? 'ok' : 'bad') : ''}`} data-testid="e2e-card">
          <small>{t('夜间 E2E')}</small>
          <b>{e2eRun ? t(e2eRun.conclusion === 'success' ? '成功' : '失败') : '—'}</b>
          <em>{e2eRun ? `${e2eRun.workflow} · ${ago(now, e2eRun.at, t)} ${t('前')}` : ''}</em>
        </div>
      </div>
      <div className="al-tabs">
        {(['open', 'assigned', 'asked', 'acked', 'all'] as const).map((k) => (
          <button key={k} className={tab === k ? 'on' : ''} data-tab={k} onClick={() => setTab(k)}>
            {t(k === 'open' ? '未确认' : k === 'assigned' ? '归协调员' : k === 'asked' ? '要你处理' : k === 'acked' ? '已知晓' : '全部')}
          </button>
        ))}
        {todo.length ? (
          <button className="al-all" data-testid="al-ack-all" onClick={() => void ackAll(todo)}>
            {`${t('全部确认')} · ${todo.length}`}
          </button>
        ) : null}
      </div>
      <div className="ov-t al-list" data-testid="al-list">
        {rows.length === 0 ? <div className="al-none">{t('没有告警')}</div> : groups.map((g) => <Group key={g.code} t={t} now={now} g={g} open={open} />)}
      </div>
    </section>
  );
}

type Grp = { code: string; label: string; fix: string; rows: AlertRow[]; since: number; red: boolean; you: boolean };

/** Alerts of one cause become one group: worst first, the ones in the person's queue before the rest, then the biggest. */
function group(rows: AlertRow[], now: number): Grp[] {
  const m = new Map<string, Grp>();
  for (const a of rows) {
    const [label, fix] = LABEL[a.code] ?? [a.text, a.fix ?? ''];
    const g = m.get(a.code) ?? { code: a.code, label, fix, rows: [], since: now, red: false, you: false };
    g.rows.push(a);
    g.you ||= a.state === 'asked';
    g.since = Math.min(g.since, Date.parse(a.since.slice(0, 24)));
    g.red ||= a.sev === 'err' || a.state === 'overdue';
    m.set(a.code, g);
  }
  return [...m.values()].sort((x, y) => Number(y.you) - Number(x.you) || Number(y.red) - Number(x.red) || y.rows.length - x.rows.length || x.since - y.since);
}

async function ackAll(rows: AlertRow[]): Promise<void> {
  await Promise.all(rows.map((a) => post('/api/alerts/ack', { id: a.id, note: 'seen in the cockpit', eta: '60m' })));
}

function Group({ t, now, g, open }: { t: T; now: number; g: Grp; open: (item: string) => void }) {
  const [on, setOn] = useState(false);
  const todo = g.rows.filter((a) => a.state !== 'acked');
  const canAck = todo.some((a) => a.state !== 'asked');
  const refs = [...new Set(g.rows.map((a) => a.on.ref))];
  const cls = todo.length === 0 ? 'blue' : g.red ? 'red' : 'yellow';
  return (
    <div className={`al-g ${cls}${g.you ? ' you' : ''}`} data-group={g.code} data-n={g.rows.length}>
      <div className="al-gh">
        <i />
        <button className="al-gt" aria-expanded={on} onClick={() => setOn(!on)}>
          <b>{t(g.label)}</b>
          {g.rows.length > 1 ? <u>{`× ${g.rows.length}`}</u> : null}
          {g.you ? <s>{t('要你处理')}</s> : null}
          <span>{`${refs.slice(0, 2).join(' ')}${refs.length > 2 ? ` +${refs.length - 2}` : ''}`}</span>
        </button>
        <time>{`${g.rows.length > 1 ? `${t('最久')} ` : ''}${ago(now, new Date(g.since).toISOString(), t)}`}</time>
        {canAck ? (
          <button className="al-ack-btn" data-testid="al-ack" onClick={() => void ackAll(todo.filter((a) => a.state !== 'asked'))}>
            {t('确认')}
          </button>
        ) : (
          <span className="al-ack-btn done" />
        )}
      </div>
      {on || g.rows.length === 1 ? g.rows.map((a) => <Row key={a.id} t={t} now={now} a={a} open={open} />) : null}
    </div>
  );
}

function Row({ t, now, a, open }: { t: T; now: number; a: AlertRow; open: (item: string) => void }) {
  const [label, fix] = LABEL[a.code] ?? [a.text, a.fix ?? ''];
  // a disk alert names the volume and the reading it came from: the same numbers the machine card and the plant chip show
  const dm = a.code.startsWith('machine-disk') ? /(\d+)% full(?: \(([^)]*)\))?/.exec(a.text) : null;
  const cls = a.state === 'acked' ? 'blue' : a.sev === 'err' || a.state === 'overdue' ? 'red' : 'yellow';
  return (
    <div className={`al-r ${cls}`} data-alert={a.id} data-state={a.state}>
      <i />
      <div>
        <button className="al-t" onClick={() => (a.on.kind === 'item' ? open(a.on.ref) : undefined)} disabled={a.on.kind !== 'item'} title={a.text}>
          <b>{a.on.ref}</b> {t(label)}
          {dm ? ` · ${dm[1]}%${dm[2] ? ` ${dm[2]}` : ''}` : ''}
        </button>
        <small className="al-fix">
          {t('怎么办')}: {t(fix)}
        </small>
        {a.state === 'asked' ? (
          <small className="al-ack" data-testid="al-asked-since">
            {`${t('在你的待办里')} · ${clock(a.due)}`}
          </small>
        ) : a.ack && a.state !== 'assigned' ? (
          <small className="al-ack" data-auto={a.ack.auto ? '1' : '0'} {...(a.state === 'overdue' ? { 'data-testid': 'al-owner' } : {})}>
            {a.state === 'overdue' ? `${t('超时未处理')} · ${t('负责人')} ${owner(a.owner, t)} · ` : ''}
            {a.ack.auto ? `${t('自动确认')} · ` : ''}
            {a.ack.note} · {t('预计')} {clock(a.ack.eta)}
          </small>
        ) : (
          <small className="al-ack" data-testid="al-owner">
            {`${t('负责人')} ${owner(a.owner, t)} · ${a.state === 'assigned' ? `${t('没人接就转给你')} ${clock(a.due)}` : `${t('时限')} ${clock(a.due)}`}`}
            {a.ntfy ? ` · ${t('已推送到手机')}` : a.escalations ? ` · ${t('已升级给协调员')}` : ''}
          </small>
        )}
      </div>
      <time>{ago(now, a.since, t)}</time>
    </div>
  );
}
