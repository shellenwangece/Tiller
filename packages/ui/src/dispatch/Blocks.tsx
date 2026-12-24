// What keeps work from starting (card 17): free benches and the block that holds them, and the class of an item.
// The daemon decides; this only prints it.
type T = (zh: string) => string;
import type { CockpitView } from '../views.ts';

type View = NonNullable<CockpitView['dispatch']>;

const BLOCK_WORD: Record<string, string> = { disk_low: '磁盘空间不够', machine_busy: '机器太忙', usage_floor: '额度到底线', rate_limited: '被限速' };
export const CLASS_WORD: Record<string, string> = { running: 'AI 在做', needs_you: '等你', blocked: '被挡住', needs_spec: '缺说明', risky: '高风险', ready: '可开工' };
const REASON_WORD: Record<string, string> = { money: '涉及钱', permission: '涉及权限', migration: '涉及数据库', scenarios: '缺验收场景', text: '缺正文', 'scenarios+text': '缺正文和场景', 'text+scenarios': '缺正文和场景', queued: '排在别的卡后面', parked: '搁置', retries_exhausted: '重试用完', outside: '等外部的人', checks_on_head: '等检查', staging_batch: '等测试站批次', production: '等上生产', backmerge: '等合回 dev',landing: '等合并', coordinator: '等协调者', verify: '等验收', release: '等放行', wait: '等时间', time: '等时间', start_failed: '工人起不来', only: '不在派工名单上', refused: '开工条件不满足', stopped: '派工停着', settling: '等重派', waiting: '在等条件' };

const NEED_WORD: Record<string, string> = { image: '看图', web: '联网' };
const CAP_WORD: Record<string, string> = { can: '能', cannot: '不能', unmeasured: '未实测', version_changed: '版本变了，待重测' };

const num = (n: number | undefined) => (n === undefined ? '' : String(Math.round(n * 10) / 10));

/** The line "disk low: 12 GB free, needs 20" for one block. */
export function blockText(b: View['blocks'][number], t: T): string {
  const unit = b.kind === 'disk_low' ? ' GB' : b.kind === 'usage_floor' ? '%' : '';
  const nums = b.reading !== undefined && b.limit !== undefined ? ` · ${num(b.reading)}${unit} / ${num(b.limit)}${unit}` : b.kind === 'usage_floor' && b.limit !== undefined ? ` · <${b.limit}%` : '';
  return `${t(BLOCK_WORD[b.kind] ?? b.kind)}${nums}`;
}

/** "risky: money", "needs spec: scenarios" for an item. */
export function classText(c: View['items'][string], t: T): string {
  return `${t(CLASS_WORD[c.class] ?? c.class)}${c.reason ? `：${t(REASON_WORD[c.reason] ?? c.reason)}` : ''}`;
}

const RETRY_WORD: Record<string, string> = { ready: '重派中', settling: '等重派', exhausted: '已转人工', reported: '等协调者' };
const HOW_WORD: Record<string, string> = { crashed: '工人崩了', exited: '工人收工没交接', cancelled: '工人被中断' };

/** The factory-never-stops lines (REQ-332): idle benches, how long a gate held and why, cards with no done-when line, cards re-run after a dead worker. */
export function IdleLines({ t, view }: { t: T; view: View }) {
  const idle = view.idle;
  const gate = idle?.gate;
  const dw = view.needs_done_when ?? [];
  const retry = view.retry ?? [];
  if (!idle?.now && !gate && !dw.length && !retry.length) return null;
  return (
    <div className="didle" data-testid="idle-lines">
      {idle?.now ? (
        <div className={`didle-now${idle.now.alert ? ' hot' : ''}`} data-testid="idle-now" data-reason={idle.now.reason}>
          {idle.now.reason === 'missing_done_when' ? t('缺验收线的卡占着空位') : t('空位有活，没派出去')} · {idle.now.free} {t('个空位')} · {idle.now.minutes} {t('分')}
        </div>
      ) : null}
      {gate ? (
        <div className={`didle-gate${gate.open ? ' hot' : ''}`} data-testid="gate-hold" data-open={String(gate.open)}>
          {gate.open ? t('闸门挡着') : t('闸门已放开')} · {gate.detail.map((b) => blockText(b, t)).join('，') || gate.kinds.map((k) => t(BLOCK_WORD[k] ?? k)).join('，')} · {t('挡了')} {gate.minutes} {t('分')}
          {!gate.open && gate.refill_s !== null ? ` · ${t('补满用时')} ${gate.refill_s} ${t('秒')}` : ''}
        </div>
      ) : null}
      {dw.length ? (
        <div className="didle-dw" data-testid="needs-done-when">
          {dw.slice(0, 5).map((n) => (
            <div key={n.item} data-item={n.item}>
              <b>{n.item}</b>
              <em>{t('草稿')}</em>
              <span>{n.draft}</span>
            </div>
          ))}
          {dw.length > 5 ? <small>+{dw.length - 5}</small> : null}
        </div>
      ) : null}
      {retry.length ? (
        <div className="didle-retry" data-testid="retry-list">
          {retry.slice(0, 5).map((r) => (
            <div key={r.item} data-item={r.item} data-next={r.next}>
              <b>{r.item}</b>
              <span>
                {t(HOW_WORD[r.how] ?? r.how)} · {r.runs} {t('次')} · {t(RETRY_WORD[r.next] ?? r.next)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The benches line shown at the top of the intake and work stations' drawers. */
export function DispatchBlocks({ t, view }: { t: T; view: View }) {
  return (
    <div className="dblocks" data-testid="dispatch-blocks" data-free={view.free_benches}>
      <div className="dnums">
        <div className={`dn${view.blocks.length ? ' hot' : ''}`}>
          <b data-testid="free-benches">
            {view.free_benches} / {view.ceiling}
          </b>
          <span>{t('空闲工位')}</span>
        </div>
        <div className="dn">
          <b>{view.running}</b>
          <span>{t('在跑')}</span>
        </div>
      </div>
      {view.intent && view.intent.effects === 'shadow' && view.intent.picks.length ? (
        <div className="dintent" data-testid="dispatch-intent" data-picks={view.intent.picks.join(',')}>
          {t('Tiller 会派')} {view.intent.picks.length}：{view.intent.picks.slice(0, 5).join('、')}
          {view.intent.review.length ? ` · ${t('合并前要审查')} ${view.intent.review.length}` : ''}
        </div>
      ) : null}
      {view.capabilities?.length ? (
        <div className="dcaps" data-testid="dispatch-caps">
          {[...new Set(view.capabilities.map((c) => c.tool))].map((tool) => (
            <span key={tool} data-tool={tool}>
              {tool}：
              {view.capabilities?.filter((c) => c.tool === tool).map((c) => `${t(NEED_WORD[c.need] ?? c.need)} ${t(CAP_WORD[c.status] ?? c.status)}`).join(' · ')}
            </span>
          ))}
        </div>
      ) : null}
      {view.blocks.map((b) => (
        <div key={b.kind} className="dblock" data-block={b.kind}>
          {blockText(b, t)}
        </div>
      ))}
      <IdleLines t={t} view={view} />
    </div>
  );
}
