// How right the shown states were on each of the last 7 days (REQ-516): three numbers a day, and the cards behind the
// picked day. The daemon measured them; the page only prints.
import { useState } from 'react';
import { dayTime } from '../kit.tsx';
import type { AccuracyView, WrongCode } from '../views.ts';

type T = (zh: string) => string;

const WRONG: Record<WrongCode, string> = {
  no_process: '显示 AI 在做，没有进程',
  process_unseen: 'AI 在做，没显示',
  landed_unseen: '已合并，还显示没合并',
  not_landed: '显示已合并，其实没有',
  accepted_unseen: '已验收，还显示没完',
  done_unaccepted: '显示完成，没有验收记录',
};

function Cell({ miss, v, of }: { miss: boolean; v: number | undefined; of?: number }) {
  return (
    <b className={v === undefined ? 'nil' : miss ? 'bad' : 'ok'}>
      {v ?? '—'}
      {of === undefined ? null : <small>/{of}</small>}
    </b>
  );
}

export function Accuracy({ t, a, dur }: { t: T; a: AccuracyView; dur: (min: number) => string }) {
  const [pick, setPick] = useState<string>();
  const day = a.days.find((d) => d.day === pick) ?? a.days.findLast((d) => d.miss.wrong || d.miss.fixes) ?? a.days.at(-1);
  const rows = day?.wrong?.rows ?? [];
  const untested = day?.fixes?.untested ?? [];
  return (
    <div className="ef-acc" data-testid="accuracy">
      <div className="ef-acc-t">
        <h3>{t('状态准不准')}</h3>
        <span>{t('手写的状态')}</span>
        <span>
          {t('错了超过')} {dur(a.limit_min)}
        </span>
        <span>{t('指出的显示错，有测试')}</span>
        <small data-testid="accuracy-next">
          {t('下次测量')} {dayTime(a.next_at)}
        </small>
      </div>
      <div className="ef-acc-d">
        {a.days.map((d) => (
          <button key={d.day} data-day={d.day} className={d.day === day?.day ? 'on' : ''} onClick={() => setPick(d.day)} title={d.hand?.old_board ? `${t('旧看板')} ${d.hand.old_board}` : undefined}>
            <span>{d.day.slice(5)}</span>
            <Cell miss={d.miss.hand} v={d.hand?.n} />
            <Cell miss={d.miss.wrong} v={d.wrong?.n} />
            <Cell miss={d.miss.fixes} v={d.fixes?.tested} {...(d.fixes ? { of: d.fixes.n } : {})} />
          </button>
        ))}
      </div>
      <div className="ef-worst ef-acc-w" data-testid="accuracy-rows">
        <span>{day?.day.slice(5)}</span>
        {rows.map((r) => (
          <div key={`${r.card}${r.from}`} data-card={r.card}>
            <b>{dur(r.min)}</b>
            <span>
              <strong>{r.card}</strong> {t(WRONG[r.code])}
            </span>
            <time>{r.alerted_min === undefined ? t('没告警') : `${dur(r.alerted_min)} ${t('后告警')}`}</time>
          </div>
        ))}
        {untested.map((k) => (
          <div key={k}>
            <b>—</b>
            <span>
              <strong>{k}</strong> {t('还没有测试')}
            </span>
            <time />
          </div>
        ))}
        {rows.length + untested.length === 0 ? <div className="ef-none">—</div> : null}
      </div>
    </div>
  );
}
