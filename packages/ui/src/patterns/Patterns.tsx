// Per-pattern numbers (T-052, D-U40c): how each collaboration pattern did on this factory's cards. Rows come
// from the daemon's `patterns` view; the page only formats them. No finished card: unknown, never 0.
import { usd } from '../format.ts';
import type { PatternsView } from '../views.ts';

type T = (zh: string) => string;
export const PATTERN_NAME: Record<string, string> = { single: '单人', research_subagents: '主写 + 调研子代理', planner_worker_judge: '规划 / 执行 / 评判', writer_reviewer: '一人写 + 独立审', map_reduce: '分片 + 汇总' };

export function Patterns({ t, v, back, close }: { t: T; v?: PatternsView; back: () => void; close: () => void }) {
  const unk = <span className="u">{t('未知')}</span>;
  const pct = (x: number | null) => (x === null ? unk : <span>{Math.round(x * 100)}%</span>);
  return (
    <section className="panel on" id="ov" data-testid="patterns">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <button className="back" onClick={back}>
          ‹ {t('AI 在跑')}
        </button>
        <h2>{t('做法')}</h2>
      </div>
      <div className="ov-t pt">
        <div className="hd">
          <span>{t('做法')}</span>
          <span>{t('工单')}</span>
          <span>{t('做完')}</span>
          <span>{t('花费')}</span>
          <span>{t('每件花费')}</span>
          <span>{t('一次过')}</span>
          <span>{t('返工轮')}</span>
          <span>{t('到合并')}</span>
          <span>{t('试验')}</span>
        </div>
        {(v?.rows ?? []).map((r) => (
          <div key={r.pattern} data-pattern={r.pattern}>
            <b>{t(PATTERN_NAME[r.pattern] ?? r.pattern)}</b>
            <span>{r.cards}</span>
            <span>{r.done}</span>
            <span>{usd(r.usd)}</span>
            {r.usd_per_done === null ? unk : <span>{usd(r.usd_per_done)}</span>}
            {pct(r.first_pass)}
            <span>{r.rework_rounds}</span>
            {r.hours_to_merge === null ? unk : <span>{r.hours_to_merge < 1 ? `${Math.round(r.hours_to_merge * 60)} ${t('分')}` : `${r.hours_to_merge.toFixed(1)} ${t('小时')}`}</span>}
            {pct(r.trial_share)}
          </div>
        ))}
        {v && v.rows.length === 0 ? <p className="none">{t('还没有工单选过做法')}</p> : null}
      </div>
    </section>
  );
}
