// Words for decision records: kinds, row codes and consequence ids become text here (the daemon sends ids).
import type { Decision, EvidenceRow, Outcome } from '../views.ts';
import { PATTERN_NAME } from '../patterns/Patterns.tsx';
import { LABEL } from '../alerts/labels.ts';

type T = (zh: string) => string;

export const KIND: Record<Decision['kind'], string> = { accept: '验收', release: '放行', only_you: '只有你能办', answer: '回答', playbook: '改做法', merge: '合并' };
export const BEACON: Record<Decision['kind'], string> = { accept: '要你验收', release: '要你放行', only_you: '要你办', answer: '要你回答', playbook: '要你批做法', merge: '要你批合并' };
export const OUTCOME: Record<Outcome, string> = { approve: '通过', send_back: '退回', defer: '暂缓', answer: '回答', done_by_user: '办好了' };
export const WHY: [string, string][] = [
  ['wrong_result', '结果不对'],
  ['missing_case', '少了一种情况'],
  ['unclear', '看不懂'],
  ['other', '别的'],
];

const CLAIM: Record<string, string> = { scope: '范围', staging: '测试站', backup: '生产库备份', rollback: '回退', checks: '检查', 'risk:database': '改数据库', 'risk:permissions': '改权限', 'risk:money': '动到钱', 'risk:data_delete': '会删数据', 'risk:custom': '其他风险', scenarios: '场景', review: '独立审查', reason: '理由' };
const TEXT: Record<string, string> = {
  checks_passed: '全部通过',
  checks_failed: '有失败',
  only_reported: '只有 AI 自报，没有检查结果',
  no_checks_on_version: '这一版还没跑检查',
  no_head: '还没有版本',
  no_version: '还没有版本',
  unknown: '未知',
  no_scenarios: '还没写验收场景',
  passed: '通过',
  failed: '没通过',
  old_version: '跑在旧版本上',
  version_mismatch: 'Tiller 看到的版本不同',
  evidence_invalid: '证据文件有错',
  no_result: '还没有结果',
  stale: '只有旧版本的结果',
  checks_skipped: '有跳过或取消的',
  runs_candidate: '正跑着这一版',
  no_data_yet: '还没读到',
  not_measured: '还没实测过',
  pattern_numbers: '提议时的数据',
  reviewed_independently: '另一个 AI 已独立审过',
  needs_independent_review: '动到钱、权限或数据库：合并前要另一个 AI 独立审一遍',
};
export const GAP_ACTION: Record<string, string> = { rerun: '重跑检查', assess: '让 AI 查清' };

export const sha = (s?: string) => (s ? s.slice(0, 7) : '');
export const keyOf = (d: Decision) => (d.subject.startsWith('item:') ? d.subject.slice(5) : '');
/** An alert nobody acknowledged (REQ-362): its code and the thing it is about, from the subject `alert:<code>@<kind>:<ref>`. */
export function alertOf(d: Decision): { code: string; kind: string; ref: string } | undefined {
  const m = /^alert:([^@]+)@([^:]+):(.+)$/.exec(d.subject);
  return m ? { code: m[1] as string, kind: m[2] as string, ref: m[3] as string } : undefined;
}
export function titleOf(d: Decision, t: T): string {
  const a = alertOf(d);
  // a session id is long: its last part tells it apart
  if (a) return `${a.kind === 'session' ? a.ref.slice(a.ref.lastIndexOf('/') + 1).slice(0, 12) : a.ref} ${t(LABEL[a.code]?.[0] ?? d.title)}`;
  return keyOf(d) ? `${keyOf(d)} ${d.title}` : d.title;
}
export const claimOf = (r: EvidenceRow, t: T) => t(CLAIM[r.id] ?? (r.id.startsWith('pattern:') ? (PATTERN_NAME[r.id.slice(8)] ?? r.id.slice(8)) : r.claim));

export function rowText(r: EvidenceRow, t: T): string {
  if (r.text === 'pattern_numbers' && r.note) {
    const n = JSON.parse(r.note) as { cards: number; done: number; usd: number; first_pass: number | null; rework_rounds: number };
    const fp = n.first_pass === null ? t('未知') : `${Math.round(n.first_pass * 100)}%`;
    return `${n.cards} ${t('张工单')} · ${t('做完')} ${n.done} · $${n.usd.toFixed(2)} · ${t('一次过')} ${fp} · ${t('返工轮')} ${n.rework_rounds}`;
  }
  const m = /^count:(\d+)$/.exec(r.text);
  if (m) {
    const n = Number(m[1]);
    if (n === 0) return `0 · ${t('已查')}`;
    return `${n} ${t('项')}${r.irreversible ? ` · ${t('发出后不能自动回退')}` : ''}`;
  }
  const p = /^([a-z_]+):(.+)$/.exec(r.text);
  if (p) {
    const v = p[2] as string;
    switch (p[1]) {
      case 'unapproved':
        return `${t('未批准的改动')} ${v} ${t('处')}`;
      case 'items':
        return `${v} ${t('项，全部已验收')}`;
      case 'runs_other':
        return `${t('跑的是别的版本')} ${v}`;
      case 'age_h':
        return `${v} ${t('小时前')}`;
      case 'history_unknown':
        return `${t('有')} ${v} ${t('处历史 Tiller 还没读到')}`;
      case 'base_not_in_candidate':
        return `${t('生产上有')} ${v} ${t('处改动这一版没有')}`;
    }
  }
  return t(TEXT[r.text] ?? r.text);
}

/** The change set of a release, split for the card: approved items, and what keeps it unclean. */
export function scopeParts(d: Decision): { items: string[]; unapproved: { commit: string; title: string; item?: string }[] } {
  const ch = d.scope?.changes ?? [];
  return {
    items: d.scope?.items ?? [],
    unapproved: ch.filter((c) => !c.approved).map((c) => ({ commit: c.commit, title: c.title, ...(typeof c.attributed_to === 'object' && 'item' in c.attributed_to ? { item: c.attributed_to.item } : {}) })),
  };
}

/** "等了 12 分" */
export function waited(iso: string, now: number, t: T): string {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} ${t('分')}` : m < 1440 ? `${Math.round(m / 60)} ${t('小时')}` : `${Math.round(m / 1440)} ${t('天')}`;
}

export const clock = (iso: string, lang: string) => new Date(iso).toLocaleString(lang === 'en' ? 'en-GB' : 'zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "通过后：…" lines, from the consequence ids of the record. */
export function after(d: Decision, what: 'approve' | 'send_back' | 'defer' | 'answer' | 'done_by_user', t: T, station: (id: string) => string = (s) => s): string {
  const k = keyOf(d) || t('这件事');
  switch (what) {
    case 'approve':
      if (d.kind === 'release') return `${t('放行后')}${t('：')}${(d.scope?.items ?? []).length} ${t('项发到')} ${t(d.target?.env ?? '')}${t('，线上换成')} ${sha(d.version)}${t('。')}`;
      if (d.kind === 'playbook') return `${t('通过后')}${t('：')}${t('做法手册按这条改，之后的工单照新做法选。')}`;
      if (d.kind === 'merge') return `${t('通过后')}${t('：')}${t('Tiller 合并这个 PR。')}`;
      return `${t('通过后')}${t('：')}${k} ${t('验收通过，进下一站。')}`;
    case 'send_back':
      if (d.kind === 'merge') return `${t('退回后')}${t('：')}${t('不合并，PR 留着；有新提交再问你。')}`;
      return `${t('退回后')}${t('：')}${k} ${t('回到「在做」，带上你写的话，编号不变。')}`;
    case 'defer':
      return `${t('暂缓期间')}${t('：')}${k} ${t('停在这里，不挡别的。到点回到队列。')}`;
    case 'answer':
      return `${t('回答后')}${t('：')}${t('提问的 AI 收到你的回答，接着做。')}`;
    case 'done_by_user':
      if (alertOf(d)) return `${t('办好后')}${t('：')}${t('Tiller 再查一遍，问题还在就再问你。')}`;
      return `${t('办好后')}${t('：')}${t('Tiller 核对，再点亮这些站')}${t('：')}${(d.scope?.items ?? []).map(station).join(' · ')}`;
  }
}

/** Defer choices that are still ahead of `now`, as local times. */
export function deferChoices(now: number): { label: string; until: string }[] {
  const d = new Date(now);
  const at = (days: number, h: number) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, 0, 0, 0);
    return x.toISOString();
  };
  const out = [{ label: '1 小时后', until: new Date(now + 3600_000).toISOString() }];
  if (d.getHours() < 19) out.push({ label: '今晚 20:00', until: at(0, 20) });
  out.push({ label: '明早 9:00', until: at(1, 9) });
  return out;
}
