// Why benches stand empty (REQ-576): how many, how many cards could start, and what holds them, as one sentence. On the
// main screen as long as a bench is free, and with the lever on the efficiency page. The daemon names the causes
// (`ck.dispatch.why`); this only words them.
import './why.css';
import { blockText, classText } from './Blocks.tsx';
import type { BenchCause, CockpitView, WhyNotMore } from '../views.ts';

type T = (zh: string) => string;

const CAUSE: Record<string, string> = { only: '只派名单上的卡', ceiling: '同时干活上限已满', observe: '没开派工', shadow: '影子模式不派工', not_set_up: '缺设置', no_tool: '没有能做它的工具', tool_full: '工具同时会话数已满', yields: '有 P0 在办，夜间测试卡让路', unexplained: '派工器没给原因，是 Tiller 的错', area_busy: '同一处代码有人在改', linked: '和正在派的卡相关', frozen: '上一个工人没收干净', attempt_open: '上一个工人还没结束', start_failed: '工人起不来', not_ready: '备料失败', retry_settling: '等重派', settling: '等重派', probe_pending: '在测工具能力', no_send_back_reason: '打回没写原因，等协调者', question: '有问题没答', waiting: '在等条件', script: '脚本在验收' };
const LEVER: Record<string, string> = { only: '改名单', ceiling: '提高同时干活上限', observe: '打开派工', shadow: '接管后才派工', not_set_up: '补设置', no_tool: '加工具', tool_full: '提高工具的会话数', disk_low: '清理磁盘空间', machine_busy: '等机器空下来，或关掉空闲的开发服务', usage_floor: '等用量窗口恢复', rate_limited: '等限速解除', unexplained: '看派工记录' };
const BLOCKS = new Set(['disk_low', 'machine_busy', 'usage_floor', 'rate_limited']);

/** `alone`: the only cause, so its number was just said. */
function causeText(c: BenchCause, t: T, alone: boolean): string {
  const [head, reason] = c.code.split(':') as [string, string | undefined];
  const words = BLOCKS.has(head) ? blockText({ ...c, kind: head }, t) : (CAUSE[head] !== undefined ? t(CAUSE[head]) : classText({ class: head, ...(reason ? { reason } : {}) }, t));
  return `${words}${c.setting ? ` (${c.setting})` : ''}${alone ? '' : ` ${c.n} ${t('张')}`}`;
}

export function whyWords(w: WhyNotMore, t: T): { text: string; lever?: string } {
  if (w.code === 'cap') return { text: `${t('同时干活上限')} ${w.ceiling} ${t('已满')}`, lever: t('提高同时干活上限') };
  // an empty bench is not always one a card can start in (memory, disk, quota, the tools' sessions): both are said
  const benches = `${w.empty} ${t('个工位空着')}${w.free < w.empty ? `${t('，')}${t('现在能派')} ${w.free}` : ''}`;
  if (w.code === 'starting') return { text: `${benches}${t('，')}${w.startable} ${t('张能开工')}${t('，')}${t('正在派')}` };
  // a finished card that waits to go live holds no bench empty
  const causes = w.causes.filter((c) => !c.code.endsWith(':release'));
  const why = causes.map((c) => causeText(c, t, causes.length === 1 && c.n === w.startable)).join(t('；')) || t('没有打开的卡');
  if (w.code === 'nocard') return { text: `${benches}${t('，')}${t('没有能开工的卡')}${t('，')}${t('原因：')}${why}`, lever: t('拍板或补说明，让卡能开工') };
  const lever = LEVER[w.causes[0]?.code ?? ''];
  // none can start: the causes say why, each with its number
  const can = w.startable ? `${w.startable} ${t('张能开工')}${t('，')}` : '';
  return { text: `${benches}${t('，')}${can}${t('原因：')}${why}`, ...(lever ? { lever: t(lever) } : {}) };
}

/** On the main screen while a bench is free. Red once it is a fault. */
export function EmptyBenches({ t, ck, open }: { t: T; ck?: CockpitView; open: () => void }) {
  const w = ck?.dispatch?.why;
  if (!w || w.empty === 0) return null;
  const { text } = whyWords(w, t);
  return (
    <button className={`benches${w.fault ? ' hot' : ''}`} data-testid="empty-benches" data-why={w.code} data-fault={String(w.fault)} title={text} onClick={open}>
      <i />
      <span>{text}</span>
      {w.fault ? (
        <time>
          {w.minutes} {t('分')}
        </time>
      ) : null}
    </button>
  );
}

export function WhyNotMoreLine({ t, ck }: { t: T; ck?: CockpitView }) {
  const w = ck?.dispatch?.why;
  const x = w ? whyWords(w, t) : { text: t('未接上派工') };
  return (
    <div className="ef-why" data-testid="why-not-more" data-why={w?.code ?? 'none'}>
      <span>
        <i className={!w ? 'off' : w.fault ? 'bad' : 'warn'} />
        <b>{t('为什么没再加人')}</b>
      </span>
      <span>{x.text}</span>
      {x.lever ? (
        <span className="lv">
          {t('怎么改')}：{x.lever}
        </span>
      ) : null}
    </div>
  );
}
