// Waits overlay (REQ-272, parity cards 9-11 and 24): the next 24 hours with one dot per waiting item at its check
// time, then the waits by group, the parked items, CI runs in flight, outside people and items that can start.
// Everything comes from the cockpit's `waits` view; the page words it and formats times.
import './waits.css';
import '../lists/lists.css';
import { Reasons } from '../lists/Reasons.tsx';
import { HOLDER_WORD } from '../factory/Drawer.tsx';
import type { ListRow, WaitDot, WaitsView } from '../views.ts';

type T = (zh: string) => string;

const ON: Record<string, string> = { ci: 'CI 跑完', pr: 'PR 合并', deploy_test: '测试站部署', deploy_prod: '生产部署', time: '到点', none: '到点看一眼' };
const STATUS: Record<WaitDot['status'], string> = { waiting: '等待中', overdue: '该查了', stuck: '卡住', failed: '失败' };
const GROUP: Record<WaitDot['group'], string> = { hour: '一小时内', today: '今天稍后', later: '更晚' };
const THEN: Record<string, string> = { merge_ok: '然后合并', deploy_ok: '然后验部署', close_if_ok: '然后收尾' };

const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const hm = (iso: string) => clock(Date.parse(iso.slice(0, 24)));

/** `machine` is the list of cards that wait for a machine: the header number, the top bar's and the left strip's. */
export function Waits({ t, now, v, machine, close, open }: { t: T; now: number; v?: WaitsView; machine?: ListRow[]; close: () => void; open: (item: string) => void }) {
  const dots = v?.dots ?? [];
  const leftOn = dots.length > 0 || !!v?.later.length;
  const groups = (['hour', 'today', 'later'] as const).map((g) => ({ g, rows: dots.filter((d) => d.group === g) }));
  return (
    <section className="panel on ag wt" id="ov" data-testid="waits">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>
          {t(HOLDER_WORD.machine)} {machine?.length ?? '…'}
        </h2>
        <div className="tally">
          {groups.map(({ g, rows }) => (
            <span key={g}>
              {t(GROUP[g])} <b>{rows.length}</b>
            </span>
          ))}
          <span>
            {t(HOLDER_WORD.parked)} <b>{v?.parked.length ?? 0}</b>
          </span>
          <span>
            {t('正在跑 CI')} <b>{v?.ci_running.length ?? 0}</b>
          </span>
        </div>
      </div>
      <Reasons t={t} rows={machine ?? []} />
      {dots.length === 0 ? <div className="wx-none" data-testid="wait-axis">{t('24 小时内没有到点的')}</div> : null}
      {dots.length ? <div className="wx" data-testid="wait-axis">
        <div className="wx-line" />
        {Array.from({ length: 25 }, (_, i) => (
          <div key={i} className={`wx-tick ${i % 3 === 0 ? 'big' : ''}`} style={{ left: `${(i / 24) * 100}%` }}>
            {i % 3 === 0 ? <em>{clock(now + i * 3_600_000)}</em> : null}
          </div>
        ))}
        {dots.map((d, k) => (
          <button key={d.key} className={`wx-dot ${d.status}`} data-wait={d.key} data-offset={d.offset_h} style={{ left: `${(d.offset_h / 24) * 100}%` }} title={`${d.key} · ${t(ON[d.on.kind] ?? d.on.kind)} · ${hm(d.at)}`} onClick={() => open(d.key)}>
            <i />
            <span style={{ top: k % 2 ? 6 : 24 }}>{d.key}</span>
          </button>
        ))}
      </div> : null}
      <div className={`wt-cols${leftOn ? '' : ' one'}`}>
      {leftOn ? <div className="ov-t wt-t">
        {groups.map(({ g, rows }) =>
          rows.length ? (
            <div key={g} className="wt-g" data-group={g}>
              <div className="grp">{t(GROUP[g])}</div>
              {rows.map((d) => (
                <Row key={d.key} t={t} d={d} open={open} />
              ))}
            </div>
          ) : null,
        )}
        {v && v.later.length ? (
          <div className="wt-g" data-group="beyond">
            <div className="grp">{t('更晚或已停')}</div>
            {v.later.map((d) => (
              <Row key={d.key} t={t} d={d} open={open} />
            ))}
          </div>
        ) : null}
      </div> : null}
      <div className="ov-t wt-t">
        {v?.ci_running.length ? (
          <div className="wt-g" data-group="ci">
            <div className="grp">{t('正在跑 CI')}</div>
            {v.ci_running.map((r) => (
              <button key={r.key} className="wt-r" data-ci={r.key} onClick={() => open(r.key)}>
                <b>{r.key}</b>
                <span>
                  {r.title}
                  <small>{r.where || '—'}</small>
                </span>
                <time>
                  {r.elapsed_min} {t('分钟')}
                </time>
              </button>
            ))}
          </div>
        ) : null}
        {v?.parked.length ? (
          <div className="wt-g" data-group="parked">
            <div className="grp">{t(HOLDER_WORD.parked)}</div>
            {v.parked.map((r) => (
              <button key={r.key} className="wt-r" data-parked={r.key} onClick={() => open(r.key)}>
                <b>{r.key}</b>
                <span>
                  {r.title}
                  <small>{r.on.join(' · ')}</small>
                </span>
                <time />
              </button>
            ))}
          </div>
        ) : null}
        {v?.can_start.length ? (
          <div className="wt-g" data-group="can_start">
            <div className="grp">{t('可以开始')}</div>
            {v.can_start.map((r) => (
              <button key={r.key} className="wt-r" data-can-start={r.key} onClick={() => open(r.key)}>
                <b>{r.key}</b>
                <span>
                  {r.title}
                  <small>{t('前面的都做完了')}</small>
                </span>
                <time />
              </button>
            ))}
          </div>
        ) : null}
        {v?.outside.length ? (
          <div className="wt-g" data-group="outside">
            <div className="grp">{t('外部的人')}</div>
            {v.outside.map((r) => (
              <button key={r.key} className={`wt-r ${r.due ? 'due' : ''}`} data-outside={r.key} onClick={() => open(r.key)}>
                <b>{r.key}</b>
                <span>
                  {r.title}
                  <small>
                    {r.person}
                    {r.asked ? ` · ${r.asked}` : ''}
                  </small>
                </span>
                <time>{r.check_at ? (r.due ? t('该再问了') : hm(r.check_at)) : ''}</time>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      </div>
    </section>
  );
}

function Row({ t, d, open }: { t: T; d: WaitDot; open: (item: string) => void }) {
  return (
    <button className={`wt-r ${d.status}`} data-row={d.key} onClick={() => open(d.key)}>
      <b>{d.key}</b>
      <span>
        {d.title}
        <small>
          {t(ON[d.on.kind] ?? d.on.kind)}
          {d.on.ref ? ` ${d.on.ref}` : ''}
          {d.then ? ` · ${t(THEN[d.then] ?? d.then)}` : ''}
        </small>
      </span>
      <time>
        {d.status === 'waiting' || d.status === 'overdue' ? hm(d.at) : t(STATUS[d.status])}
        {d.unmet ? ` · ${t('没满足')} ${d.unmet}` : ''}
      </time>
    </button>
  );
}
