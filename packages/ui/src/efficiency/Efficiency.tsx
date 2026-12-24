// The efficiency page (REQ-281, cards 26, 28, 34): the headline "AI worked N hours today" from measured run time with the
// engineer-equivalent as a quiet second line, the concurrency block, and a wall of tiles (target, 7-day trend against the
// 7 before, the levers, the 5 worst cases). Every number is the daemon's (`ck.metrics`); the page formats and lays out.
import { useState } from 'react';
import { known } from '../format.ts';
import type { CockpitView, MetricsView, Tile, TileId } from '../views.ts';
import { WhyNotMoreLine } from '../dispatch/Why.tsx';
import { IdleLines } from '../dispatch/Blocks.tsx';
import { Accuracy } from './Accuracy.tsx';
import { Overhead } from './Overhead.tsx';
import { TILE_LABEL, dur, fmtTile } from './words.ts';
import './efficiency.css';

type T = (zh: string) => string;

const LEVER: Record<string, string> = {
  slow_checks: '最慢的检查步骤',
  second_runner: '再加一台 runner',
  slow_deploys: '最慢的部署步骤',
  deploy_cache: '部署用缓存',
  stuck_after_merge: '合并后卡住的工单',
  release_batch: '放行批次大小',
  failing_first_push: '首推就红的分支',
  local_check_before_push: '推送前先跑本机检查',
  sent_back: '被打回的工单',
  acceptance_scenarios: '验收场景写清楚',
  backlog_ready: '可派的工单',
  ceiling: '同时干活上限',
  autofill: '目标自动补位',
  needs_spec: '缺说明的工单',
  done_when: '缺验收线的卡',
  longest_open: '开得最久的工单',
  alert_triage: '自动分诊没认出的告警',
  alert_owner: '负责人和时限',
  skipped_step: '跳过验收的卡',
  disk_cleanup: '占盘最大的东西',
  janitor_min_free_gb: '剩余空间下限',
  janitor_docker_cap: '缓存上限',
  docker_prune: '清理构建缓存',
  janitor_dry_run: '清理器的试运行开关',
  temp_leftovers: '没清掉的临时目录',
};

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

/** A tile with no value and no day of data: it folds into one line. */
const empty = (x: Tile) => !known(x.value) && x.trend.days.every((d) => d.v === null);

function TileCard({ t, tile, on, pick }: { t: T; tile: Tile; on: boolean; pick: () => void }) {
  const val = known(tile.value) ? fmtTile(tile, tile.value.v, t) : '—';
  const prev = tile.trend.prev7;
  const seen = tile.trend.days.flatMap((d) => (d.v === null ? [] : [d.v]));
  const lo = seen.length ? Math.min(...seen) : undefined;
  const hi = seen.length ? Math.max(...seen) : undefined;
  return (
    <button className={`ef-t ${on ? 'on' : ''} ${tile.met === false ? 'miss' : ''}`} data-testid={`tile-${tile.id}`} data-met={String(tile.met)} onClick={pick}>
      <span>{t(TILE_LABEL[tile.id])}</span>
      <b>{val}</b>
      <small>
        {tile.target ? (
          <>
            <em className={tile.met === null ? '' : tile.met ? 'ok' : 'bad'} />
            {t('目标值')} {tile.target.op === '<=' ? '≤' : '≥'} {fmtTile(tile, tile.target.v, t)}
          </>
        ) : (
          t('没有目标')
        )}
      </small>
      <Bars vs={tile.trend.days.map((d) => d.v)} label={(i) => `${tile.trend.days[i]?.day} · ${tile.trend.days[i]?.v ?? '—'}`} />
      <small className="ef-prev">
        {prev === null ? null : <span>{`${t('前 7 天')} ${fmtTile(tile, prev, t)}`}</span>}
        {lo === undefined || hi === undefined ? null : <span className="mm">{`${fmtTile(tile, lo, t)} – ${fmtTile(tile, hi, t)}`}</span>}
      </small>
    </button>
  );
}

export function Efficiency({ t, ck, close, openReport }: { t: T; ck?: CockpitView; close: () => void; openReport: () => void }) {
  const m: MetricsView | undefined = ck?.metrics;
  const [pick, setPick] = useState<TileId>();
  const tile = m?.tiles.find((x) => x.id === pick);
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
        <div className="tally">
          <span>{t('最近 7 天对比之前 7 天')}</span>
          <span className={m?.missing.length ? 'warn' : ''}>
            {t('没达标')} <b data-testid="ef-missing">{m?.missing.length ?? '—'}</b>
          </span>
        </div>
        <button className="btn" data-testid="open-report" onClick={openReport}>
          {t('日报')}
        </button>
      </div>
      {!m ? (
        <div className="ef-none">{t('还没有数据')}</div>
      ) : (
        <>
          <div className="ef-wall" data-testid="tile-wall">
            {m.tiles.filter((x) => !empty(x)).map((x) => (
              <TileCard key={x.id} t={t} tile={x} on={pick === x.id} pick={() => setPick(pick === x.id ? undefined : x.id)} />
            ))}
          </div>
          {m.tiles.some(empty) ? (
            <div className="ef-empty" data-testid="ef-empty">
              <span>{t('没测')}</span>
              {m.tiles.filter(empty).map((x) => (
                <em key={x.id}>{t(TILE_LABEL[x.id])}</em>
              ))}
            </div>
          ) : null}
          {tile ? (
            <div className="ef-detail" data-testid="tile-detail">
              <div>
                <h3>{t(TILE_LABEL[tile.id])}</h3>
                <div className="ef-lev">
                  <span>{t('杠杆')}</span>
                  {tile.levers.map((l) => (
                    <em key={l.code} className={l.kind}>
                      {l.kind === 'setting' ? t('设置') : t('看')}：{t(LEVER[l.code] ?? l.code)}
                    </em>
                  ))}
                </div>
              </div>
              <div className="ef-worst">
                <span>{t('最差的 5 个')}</span>
                {tile.worst.length ? (
                  tile.worst.map((w, i) => (
                    <div key={`${w.ref}${i}`} data-testid="worst-row">
                      <b>{fmtTile(tile.id === 'unacked_alerts' ? { unit: 'min' } : tile, w.show, t)}</b>
                      <span>{w.label}</span>
                      <time>{w.at.slice(5, 16).replace('T', ' ')}</time>
                    </div>
                  ))
                ) : (
                  <div className="ef-none">—</div>
                )}
              </div>
            </div>
          ) : null}
          {ck?.accuracy ? <Accuracy t={t} a={ck.accuracy} dur={(min) => dur('min', min, t)} /> : null}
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
      {ck?.overhead?.reasons?.length ? <Overhead t={t} o={ck.overhead} /> : null}
    </section>
  );
}
