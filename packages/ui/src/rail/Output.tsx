// The second block of the right panel: daily completions as bars, the spend ring and the AI hours of the last days.
// Drawing only: every number comes from the daemon's cockpit view (metrics.throughput, ai_hours.days, spend).
import type { CockpitView } from '../views.ts';
import { Ring } from '../hud.tsx';
import { known, usd } from '../format.ts';

type T = (zh: string) => string;

/** Bars of a daily series, oldest first; the last bar is today. `max` is the scale top, `tone` picks the colour. */
export function DayBars({ days, tone = '', unit = '' }: { days: { day: string; n: number }[]; tone?: '' | 'm' | 'o'; unit?: string }) {
  const hi = Math.max(1, ...days.map((d) => d.n));
  return (
    <div className={`dbars ${tone}`} role="img">
      {days.map((d, i) => (
        <i key={d.day} className={i === days.length - 1 ? 'now' : ''} title={`${d.day}: ${Number(d.n.toFixed(2))}${unit}`}>
          <b style={{ height: `${Math.max(d.n > 0 ? 6 : 0, (100 * d.n) / hi)}%` }} />
        </i>
      ))}
    </div>
  );
}

export function RailOutput({ t, ck }: { t: T; ck?: CockpitView }) {
  const m = ck?.metrics;
  const done = (m?.throughput ?? []).slice(-14).map((d) => ({ day: d.day, n: d.v }));
  const hours = (m?.ai_hours.days ?? []).slice(-14).map((d) => ({ day: d.day, n: d.h }));
  const sp = ck?.spend;
  const today = sp && known(sp.today) ? sp.today.v : undefined;
  const month = sp && known(sp.month) ? sp.month.v : undefined;
  // the ring is today's share of the month
  const frac = sp?.frac;
  if (!done.length && !hours.some((h) => h.n > 0) && month === undefined) return null;
  const total = done.reduce((a, d) => a + d.n, 0);
  return (
    <>
      <div className="h">
        <span>{t('产出与开销')}</span>
        <small>{t('最近 14 天')}</small>
      </div>
      <div className="outp">
        {done.length ? (
          <div className="op-bars" data-testid="rail-done-bars">
            <div className="op-t">
              <span>{t('每天完成')}</span>
              <b>{done[done.length - 1]?.n ?? 0}</b>
              <small>
                {total} {t('合计')}
              </small>
            </div>
            <DayBars days={done} />
          </div>
        ) : null}
        {month !== undefined ? (
          <div className="op-ring" data-testid="rail-spend-ring">
            <Ring frac={frac} text={frac === undefined ? '—' : String(Math.round(frac * 100))} unit="%" tone="info" />
            <dl>
              <dt>{t('今天')}</dt>
              <dd>{today !== undefined ? usd(today) : '—'}</dd>
              <dt>{t('本月')}</dt>
              <dd>{usd(month)}</dd>
            </dl>
          </div>
        ) : null}
        {hours.some((h) => h.n > 0) ? (
          <div className="op-bars" data-testid="rail-hours-bars">
            <div className="op-t">
              <span>{t('AI 工时')}</span>
              <b>{Number((hours[hours.length - 1]?.n ?? 0).toFixed(1))} h</b>
            </div>
            <DayBars days={hours} tone="m" unit=" h" />
          </div>
        ) : null}
        {sp && sp.days.some((d) => d.usd > 0) ? (
          <div className="op-bars" data-testid="rail-spend-bars">
            <div className="op-t">
              <span>{t('每天开销')}</span>
            </div>
            <DayBars days={sp.days.map((d) => ({ day: d.day, n: d.usd }))} tone="o" unit=" USD" />
          </div>
        ) : null}
      </div>
    </>
  );
}
