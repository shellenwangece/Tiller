// What was done: today, the week, the records and marks, and the way into the whole list.
import type { ReactNode } from 'react';
import { TILE_LABEL, fmtTile } from '../efficiency/words.ts';
import { ticketTitle } from '../format.ts';
import { Ring } from '../hud.tsx';
import type { Tile, TileId } from '../views.ts';
import { All, Panel, Row, Time, type T } from './parts.tsx';
import type { RoView } from './view.ts';

const NEWEST = 5;

export function Today({ v, t }: { v: RoView; t: T }) {
  const c = v.counts;
  const top = Math.max(1, ...v.days.map((d) => d.n));
  const lead = c.lead_min === null ? '—' : c.lead_min < 120 ? `${c.lead_min} ${t('分')}` : `${(c.lead_min / 60).toFixed(1)} ${t('小时')}`;
  const facts: [string, ReactNode][] = [
    [t('昨天'), c.done_yesterday ?? '—'],
    [t('吞吐 / 天'), c.per_day ?? '—'],
    [t('交付周期'), lead],
    [t('一次做对'), c.first_right_pct === null ? '—' : `${c.first_right_pct}%`],
    [t('没结的 P0'), c.p0_open ?? '—'],
  ];
  return (
    <Panel id="today" name={t('今天完成')} n={c.done_today ?? '—'}>
      {v.days.length ? (
        <div className="ro-bars" role="img" aria-label={v.days.map((d) => `${d.day} ${d.n}`).join(', ')}>
          {v.days.map((d) => (
            <span key={d.day}>
              <em>{d.n}</em>
              <i style={{ height: `${Math.max(3, Math.round((44 * d.n) / top))}px` }} />
              <small>{d.day.slice(8)}</small>
            </span>
          ))}
        </div>
      ) : null}
      <dl>
        {facts.map(([k, x]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{x}</dd>
          </div>
        ))}
      </dl>
      {v.done.slice(0, NEWEST).map((d) => (
        <Row key={d.key} dot="done" k={d.key} title={ticketTitle(d.title)} {...(v.cards[d.key] ? { open: `card:${d.key}` } : {})}>
          <Time iso={d.at} />
        </Row>
      ))}
      {v.records.total ? <All open="done" name={t('全部做完的卡')} n={v.records.total} /> : null}
    </Panel>
  );
}

export function Records({ v, t }: { v: RoView; t: T }) {
  const r = v.records;
  const today = v.counts.done_today;
  if (!r.total) return null;
  const over = v.goals.filter((g) => g.over).length;
  const tiles: [string, string, string, string?][] = [
    ...(r.best_day ? [[`${r.best_day.n}`, t('一天完成最多'), r.best_day.day.slice(5)] as [string, string, string]] : []),
    [`${r.streak}`, t('连续有产出的天数'), ''],
    ...(r.fastest ? [[`${r.fastest.min} ${t('分')}`, t('最快做完一张卡'), r.fastest.key, `card:${r.fastest.key}`] as [string, string, string, string]] : []),
    [`${r.clean_run}`, t('连续一次做对'), ''],
    ...(over ? [[`${over}`, t('达成的目标'), '', 'goals'] as [string, string, string, string]] : []),
  ];
  const last = r.steps[r.steps.length - 1]?.n ?? 0;
  return (
    <Panel id="records" name={t('成就')}>
      {today === null ? null : (
        <div className="ro-day1">
          <Ring frac={r.avg ? today / r.avg : undefined} text={String(today)} tone="ok" />
          <span>
            <b>{r.rank === 1 ? t('一周里最多的一天') : r.rank ? `${t('一周里排第')} ${r.rank}` : t('今天还没有做完的')}</b>
            {r.avg === null ? null : <small>{`${t('前六天平均')} ${r.avg}`}</small>}
          </span>
        </div>
      )}
      <div className="ro-recs">
        {tiles.map(([n, name, small, open]) => {
          const inside = (
            <>
              <b>{n}</b>
              <span>{name}</span>
              <small>{small}</small>
            </>
          );
          return open ? (
            <button key={name} data-open={open}>
              {inside}
            </button>
          ) : (
            <div key={name}>{inside}</div>
          );
        })}
      </div>
      <ol className="ro-steps">
        {r.steps.slice(-4).map((s) => (
          <li key={s.n}>
            <b>{s.n.toLocaleString('en-US')}</b>
            <small>
              <time dateTime={s.at} data-day="">
                {s.at.slice(5, 10)}
              </time>
            </small>
          </li>
        ))}
        {r.next > r.total ? (
          <li className="next" style={{ ['--p' as string]: `${Math.round((100 * (r.total - last)) / (r.next - last))}%` }}>
            <b>{r.next.toLocaleString('en-US')}</b>
            <small>{`${t('还差')} ${r.next - r.total}`}</small>
          </li>
        ) : null}
      </ol>
    </Panel>
  );
}

export function Targets({ v, t }: { v: RoView; t: T }) {
  if (!v.targets.length) return null;
  const miss = v.targets.filter((x) => !x.met).length;
  return (
    <Panel id="targets" name={t('效率指标')} n={v.targets.length} note={miss ? `${miss} ${t('项没达标')}` : t('都达标')}>
      <div className="ro-tg">
        {[...v.targets].sort((a, b) => Number(a.met) - Number(b.met)).map((x) => (
          <span key={x.id} className={x.met ? '' : 'miss'}>
            {t(TILE_LABEL[x.id as TileId] ?? x.id)}
            <b>{fmtTile({ unit: x.unit as Tile['unit'] }, x.v, t)}</b>
          </span>
        ))}
      </div>
    </Panel>
  );
}
