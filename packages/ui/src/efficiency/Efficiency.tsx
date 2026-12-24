// The efficiency page (REQ-281, cards 28, 34): the headline "AI worked N hours today" from measured run time with the
// engineer-equivalent as a quiet second line, the concurrency block and the AI sessions. Every number is the daemon's
// (`ck.metrics`); the page formats and lays out.
import { known } from '../format.ts';
import type { CockpitView, MetricsView } from '../views.ts';
import { WhyNotMoreLine } from '../dispatch/Why.tsx';
import { IdleLines } from '../dispatch/Blocks.tsx';
import './efficiency.css';

type T = (zh: string) => string;

function Bars({ vs, hi, label }: { vs: (number | null)[]; hi?: number; label?: (i: number) => string }) {
  const top = hi ?? Math.max(1, ...vs.map((x) => x ?? 0));
  return (
    <div className="ef-bars">
      {vs.map((x, i) => (
        <i key={i} title={label?.(i)} className={x === null ? 'nil' : ''}>
          <u style={{ height: `${x === null ? 4 : Math.max(4, (100 * x) / top)}%` }} />
        </i>
      ))}
    </div>
  );
}

export function Efficiency({ t, ck, close }: { t: T; ck?: CockpitView; close: () => void }) {
  const m: MetricsView | undefined = ck?.metrics;
  const h = m?.ai_hours;
  const hv = h && known(h.today) ? h.today.v : undefined;
  const online = m && known(m.ai_online) ? m.ai_online.v : undefined;
  return (
    <section className="panel on ef" id="ov" data-testid="efficiency">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>{t('效率')}</h2>
      </div>
      {!m ? (
        <div className="ef-none">{t('还没有数据')}</div>
      ) : (
        <>
          <div className="ef-top">
            <div className="ef-hero" data-testid="ai-hours">
              <span>{t('AI 今天工作了')}</span>
              <div className="ef-big">
                <b data-testid="ai-hours-today">{hv === undefined ? '—' : hv}</b>
                <em>{t('小时')}</em>
              </div>
              <small data-testid="engineer-days">{known(m.engineer_days) ? `≈ ${m.engineer_days.v} ${t('位工程师干满一天')}（8 ${t('小时')}）` : t('未接上')}</small>
              <div className="ef-mini">
                <span>
                  {t('平均同时')} <b>{h && known(h.avg_concurrent) ? h.avg_concurrent.v : '—'}</b>
                </span>
                <span>
                  {t('最多的一天')} <b>{h && known(h.best_day) ? `${h.best_day.v.h} ${t('小时')}` : '—'}</b>
                </span>
                <span>
                  {t('协调员')} <b>{h && known(h.coordinator_h) ? `${h.coordinator_h.v} ${t('小时')}` : '—'}</b>
                </span>
              </div>
            </div>
            <div className="ef-card">
              <header>
                <span>{t('每天')}</span>
                <small>{t('干活的 AI 运行时间（小时）')}</small>
              </header>
              <Bars vs={(h?.days ?? []).map((d) => d.h)} label={(i) => `${h?.days[i]?.day} · ${h?.days[i]?.h}`} />
              <div className="ef-days">
                {(h?.days ?? []).map((d) => (
                  <span key={d.day}>
                    {d.day.slice(5)}
                    <b>{d.h}</b>
                  </span>
                ))}
              </div>
            </div>
            <div className="ef-card" data-testid="concurrency-card">
              <header>
                <span>{t('同时干活的 AI')}</span>
                <small>
                  {t('上限')} {known(m.concurrency.ceiling) ? m.concurrency.ceiling.v : '—'}
                </small>
              </header>
              <div className="ef-conc">
                <b>{known(m.concurrency.now) ? m.concurrency.now.v : '—'}</b>
                <span>
                  {t('今日峰值')} <b>{known(m.concurrency.peak_today) ? m.concurrency.peak_today.v : '—'}</b>
                </span>
                {known(m.concurrency.idle) ? (
                  <span>
                    {t('空位且有活可派')} <b>{m.concurrency.idle.v}</b>
                  </span>
                ) : null}
              </div>
              <Bars vs={m.concurrency.hourly.map((x) => (known(x) ? x.v : null))} label={(i) => `-${23 - i} h`} />
              <div className="ef-axis">
                <span>-24 h</span>
                <span>-12 h</span>
                <span>{t('现在')}</span>
              </div>
              <WhyNotMoreLine t={t} ck={ck} />
              {ck?.dispatch ? <IdleLines t={t} view={ck.dispatch} /> : null}
            </div>
          </div>
          <div className="ef-online" data-testid="ai-online">
            <span>{t('AI 会话')}</span>
            {online ? (
              <>
                <b>{online.working}</b> {t('干活')} · <b>{online.waiting}</b> {t('待命')} · <b>{online.coordinator}</b> {t('协调')}
              </>
            ) : (
              <b>—</b>
            )}
            <span className="ef-sep" />
            <span>{t('吞吐 / 天')}</span>
            <div className="ef-thru" data-testid="throughput-7d">
              {m.throughput.map((d) => (
                <span key={d.day} title={d.day}>
                  {d.day.slice(5)}
                  <b>{d.v}</b>
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
