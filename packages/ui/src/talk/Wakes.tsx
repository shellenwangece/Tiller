// The turns of the coordinator on the talk panel (REQ-512, REQ-801): the model of the next one, changed with one click, and
// today's turns: how many of the cap, why, their tokens, each of them. Every number is the daemon's (`talk.wakes`).
import { useState } from 'react';
import { failWord, post } from '../stream.ts';
import { LABEL } from '../alerts/labels.ts';
import { big, shortModel } from '../format.ts';
import type { WakesView } from '../views.ts';

type T = (zh: string) => string;
const REASON: Record<string, string> = { 'user-message': '你的留言', 'user-answer': '你的回答', 'production-down': '生产出错', 'wait-due': '等的事到了', 'pr-held': 'PR 没合并', 'failed-often': '接连失败' };
const WHY = { urgent: '紧急', deadline: '告警快到期', batch: '攒到一起' };
const hm = (iso: string) => new Date(Date.parse(iso)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export function Wakes({ t, v, factory }: { t: T; v: WakesView; factory: string }) {
  const [asked, setAsked] = useState<{ model: string; fail?: string }>();
  const word = (r: string) => t(REASON[r] ?? LABEL[r]?.[0] ?? r);
  const { today } = v;
  const unknown = today.n > 0 && today.tokens.read === 0 && today.tokens.missing > 0;
  const used = (x: WakesView['today']['turns'][number]) => {
    if (x.read !== undefined) return `${t('读')} ${big(x.read)} · ${t('写')} ${big(x.written ?? 0)}`;
    if (!x.end) return t('在跑');
    return x.end === 'no_answer' ? t('模型没回答') : '—';
  };
  async function choose(model: string) {
    setAsked({ model });
    const r = await post(`/api/drive/coordinator_model?factory=${encodeURIComponent(factory)}`, { model });
    setAsked(r.kind === 'ok' ? undefined : { model, fail: r.kind === 'failed' && r.doubt ? failWord(r) : '没换成，再点一次' });
  }
  return (
    <div className="wk" data-testid="wakes" data-state={v.state}>
      <div className="wk-row">
        <b>{t('协调者模型')}</b>
        <div className="tk-kinds" role="group" aria-label={t('协调者模型')}>
          {v.models.map((m) => (
            <button key={m} className={v.model === m ? 'on' : ''} aria-pressed={v.model === m} data-model={m} disabled={asked !== undefined && !asked.fail} onClick={() => v.model !== m && void choose(m)}>
              {shortModel(m)}
            </button>
          ))}
        </div>
        <span className="wk-side" data-testid="wakes-now">
          {v.state === 'off' ? t('未开启') : v.running.length ? `${t('在跑')} ${v.running.map((r) => shortModel(r.model)).join(', ')}` : v.waiting.at ? `${v.waiting.n} ${t('件攒着，最晚')} ${hm(v.waiting.at)}` : t('没有在等的事')}
        </span>
      </div>
      {asked?.fail ? <em className="tk-fail">{t(asked.fail)}</em> : null}
      <div className="wk-nums">
        <div data-testid="wakes-today" data-over={today.n > today.cap}>
          <span>{t('今天叫醒')}</span>
          <b>
            {today.n}
            <small> / {today.cap}</small>
          </b>
          <meter min={0} max={today.cap} value={Math.min(today.n, today.cap)} aria-label={t('今天叫醒')} />
        </div>
        <div>
          <span>{t('其中紧急')}</span>
          <b>{today.urgent}</b>
        </div>
        <div data-testid="wakes-tokens">
          <span>{t('读入 token')}</span>
          <b>{unknown ? '—' : big(today.tokens.read)}</b>
          <small>
            {t('缓存')} {big(today.tokens.cached)}
          </small>
        </div>
        <div>
          <span>{t('写出 token')}</span>
          <b>{unknown ? '—' : big(today.tokens.written)}</b>
          {today.tokens.missing ? (
            <small>
              {today.tokens.missing} {t('次未知')}
            </small>
          ) : null}
        </div>
      </div>
      {v.held ? (
        <p className="wk-held" data-testid="wakes-held">
          {t('叫醒被挡住')}: {v.held.detail}
        </p>
      ) : null}
      {today.reasons.length ? (
        <div className="wk-why" data-testid="wakes-reasons">
          {today.reasons.map((r) => (
            <span key={r.reason}>
              {word(r.reason)} <b>{r.n}</b>
            </span>
          ))}
        </div>
      ) : null}
      {today.turns.length ? (
        <details open>
          <summary>{t('每次叫醒')}</summary>
          <table data-testid="wakes-turns">
            <tbody>
              {today.turns.map((x) => (
                <tr key={x.id}>
                  <td>{hm(x.at)}</td>
                  <td>{x.why ? t(WHY[x.why]) : ''}</td>
                  <td>{x.about.map((a) => `${a.item ? `${a.item} ` : ''}${word(a.reason)}`).join(', ')}</td>
                  <td>{shortModel(x.model)}</td>
                  <td>{used(x)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </div>
  );
}
