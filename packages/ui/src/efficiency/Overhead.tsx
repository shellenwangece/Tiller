// What orchestration costs (REQ-669): tokens, share, and by reason the turns. Every number is the daemon's.
import { useState } from 'react';
import { big, known } from '../format.ts';
import type { CockpitView } from '../views.ts';

const WHY: Record<string, string> = { inbox: '收件箱', notice: '后台通知', hook: '钩子', alert: '告警', peer: '其他会话', retry: '重试', bookkeeping: '记账命令', fault: '工厂故障返工' };

export function Overhead({ t, o }: { t: (zh: string) => string; o: NonNullable<CockpitView['overhead']> }) {
  const [pick, setPick] = useState<string>();
  const picked = o.reasons.find((r) => r.why === pick);
  return (
    <div className="ef-card ef-over" data-testid="overhead">
      <header>
        <span>{t('编排开销')}</span>
        <small>
          {t('今天')} {known(o.tokens_today) ? big(o.tokens_today.v) : '—'} · {t('7 天')} {known(o.pct7) ? `${o.pct7.v}%` : '—'}
        </small>
      </header>
      <div className="ef-lev">
        {o.reasons.map((r) => (
          <button key={r.why} className="btn" aria-pressed={r.why === pick} data-testid={`why-${r.why}`} onClick={() => setPick(r.why === pick ? undefined : r.why)}>
            {t(WHY[r.why] ?? r.why)} {big(r.tokens)} · {r.pct}%
          </button>
        ))}
      </div>
      {picked ? (
        <div className="ef-worst">
          <span>
            {picked.turns.length} / {picked.n} {t('个回合')}
          </span>
          {picked.turns.map((x) => (
            <div key={`${x.session} ${x.turn}`} data-testid="overhead-turn" title={`${x.session}\n${x.turn}\n${x.ids.join('\n')}`}>
              <b>{big(x.tokens)}</b>
              <span>
                {x.session.slice(x.session.indexOf(':') + 1, x.session.indexOf(':') + 9)}
                {x.session.includes('/') ? `/${x.session.slice(x.session.indexOf('/') + 1, x.session.indexOf('/') + 7)}` : ''} · {x.turn.slice(0, 8)} · ×{x.calls}
              </span>
              <time>{x.at.slice(5, 16).replace('T', ' ')}</time>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
