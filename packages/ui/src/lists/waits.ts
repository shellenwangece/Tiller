// What a card waits for, in words (REQ-515): the daemon says what (`waits`), this names it.
import type { Waits } from '../views.ts';

type T = (zh: string) => string;
export const WAITS_WORD: Record<string, string> = { worker: '等工人', no_rule: 'Tiller 出错：没认出谁该做', verify: '等验收员', checks_on_head: '等 CI', staging_batch: '等测试站', awaits_parked: '等的卡搁置了', production: '等上生产', backmerge: '等合回 dev',event: '等发版、PR 或 CI', landing: '等合并', coordinator: '等协调者', release: '等发版', failed: '验收没过，待退回', no_clauses: '没有验收线', no_time: '在等的事没给时间', wait_due: '到点了，等协调者查', review_failed: '复审没过' };
/** Why the last plan did not take a card from the queue. */
const QUEUE_WHY: Record<string, string> = { not_chosen: '派工只放行点名的卡', no_slot: '工位满了', machine_gate: '机器忙', disk_low: '磁盘不够', vendor_no_headroom: '额度不够', not_in_only: '派工只放行点名的卡', no_repository: '仓库没登记', no_gate: '没有检查命令', no_node: '找不到 node', bad_settings: '设置有错', no_tool: '没有可用的工具', no_login: '登录关着', no_model: '模型名不对', no_permissions: '权限没给够', no_browser: '浏览器起不来', not_ready: '工作区备不好', start_failed: '工人起不来', branch_taken: '分支被占着', machine_away: '它那台电脑用不了',no_merge: '找不到合并', failed_often: '验收连续两次没过', facts_conflict: '事实互相矛盾' };
const day = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

/** The reason alone, without the card, time or place: what waits are counted by. */
export function reasonWord(w: Waits | undefined): string {
  if (!w?.for) return '其他原因';
  if (w.for === 'cards') return '等别的卡';
  if (w.for === 'time' || w.for === 'wait') return '等到点';
  return WAITS_WORD[w.for] ?? w.for;
}

export function waitsText(t: T, w: Waits | undefined): string {
  if (!w?.for) return w?.hand ?? '';
  if (w.for === 'cards') return `${t('等卡')} ${(w.on ?? []).join(', ')}`;
  if (w.for === 'time' || w.for === 'wait') return w.at ? `${t('等到')} ${day(w.at)}` : '';
  const why = QUEUE_WHY[w.why ?? ''];
  return [t(w.for === 'verify' && w.script_failed ? '脚本没过，要派验收员' : (WAITS_WORD[w.for] ?? w.for)), ...(w.place && !w.script_failed ? [t('第 {n} 位').replace('{n}', String(w.place))] : []), ...(why ? [t(why)] : [])].join(' · ');
}
