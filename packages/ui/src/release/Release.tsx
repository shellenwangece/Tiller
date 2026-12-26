// The release pipeline on the page (parity cards 15, 16, 20): the stages of a run, the batches the gate holds
// back and why, the test room's next deploy, and the box that starts a release with the passphrase (D-U60).
// Every number and verdict is the daemon's `release_pipeline`; this file formats them and sends the commands.
import { useState } from 'react';
import type { AutoState, Decision, GateBatch, ReleasePipeline, ReleaseRun, ReleaseStageKey } from '../views.ts';
import { failWord } from '../stream.ts';
import { newKey, post } from '../decisions/send.ts';
import { ticketTitle } from '../format.ts';

type T = (zh: string) => string;

export const STAGE_WORD: Record<ReleaseStageKey, string> = { pr: '开 PR', pr_ci: 'PR 检查', merge: '合并', trigger: '触发部署', build: '生产构建', rocket: '上线' };
const STATE_WORD = { waiting: '等', running: '进行中', ok: '已过', failed: '失败' } as const;
const CHECK_WORD = { verified: '全部已验收', ci: '这一版检查通过', passphrase: '口令已设', no_run: '没有在发的', new_content: '有新内容' } as const;
const VERDICT_WORD = { ok: '已验收', not_verified: '还没验收', no_item: '不属于任何一项' } as const;
export const HOLD_WORD: Record<string, string> = {
  draft: '草稿',
  not_clean: '有冲突或落后',
  checks_not_green: '检查没过',
  needs_review_mark: '待评审标记',
  local_acceptance_missing: '缺「本机验收」一段',
  blank_shop_pass_missing: '涉及钱，缺空白店通过',
  migration_not_reviewed: '迁移还没评审',
  hold_label: '有暂停标签',
  checks_missing: '一直没有检查结果',
  review_missing: '缺写时审查',
  not_merged: '能合并却没合并',
  p0_first: 'P0 卡先合',
  merge_failed: '合并失败，过后再试',
};
const DEPLOY_WORD: Record<string, string> = {
  deploy: '可以发下一批到测试站',
  nothing_waiting: '没有等着发的',
  verifier_present: '有人在测试站验收，先不发',
  run_queued: '已有一次部署在排队',
  too_soon: '离上次部署不到 15 分钟',
  no_head: '还没读到主干版本',
  not_green: '主干检查还没全绿',
  failed_before: '这个版本部署失败过，不再重试',
};

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const sha7 = (s: string) => s.slice(0, 7);

/** The six stages of one run, lit as the facts say; a failed stage shows the reason. */
export function RunStages({ run, t }: { run: ReleaseRun; t: T }) {
  return (
    <div className={`rel-run ${run.outcome}`} data-testid="rel-run" data-run={run.id} data-mode={run.mode} data-outcome={run.outcome}>
      <div className="rel-run-h">
        <b>{run.mode === 'rehearsal' ? t('演练') : t('发布')}</b>
        <code>{sha7(run.candidate)}</code>
        <em>{t(run.outcome === 'done' ? '已完成' : run.outcome === 'failed' ? '失败' : '进行中')}</em>
      </div>
      <ol>
        {run.stages.map((s, i) => (
          <li key={s.stage} className={s.state} data-stage={s.stage} data-state={s.state} title={s.detail}>
            <u>{i + 1}</u>
            <span>{t(STAGE_WORD[s.stage])}</span>
            <small>{s.state === 'failed' && s.detail ? s.detail.slice(0, 60) : t(STATE_WORD[s.state])}</small>
          </li>
        ))}
      </ol>
    </div>
  );
}

const BLOCK_WORD: Record<string, string> = {
  switched_off: '放行开关没开',
  no_build: '没有可发的新版本',
  all_held: '有改动还没验收',
  history_unknown: '读不出这一版带了什么',
  base_not_in_candidate: '生产上有改动不在这一版里',
  checks_failed: '这一版检查没过',
  checks_skipped: '这一版检查还没跑完',
  no_checks_on_version: '这一版没有检查结果',
  passphrase: '还没设口令',
  no_run: '已有一次在发',
  locked: '口令试错太多，暂时锁住',
  staging: '测试站跑的是另一版',
  backup: '备份不够新',
  rollback: '回退没有量过',
  'risk:database': '数据库风险没有评估',
  'risk:permissions': '权限风险没有评估',
  'risk:money': '资金风险没有评估',
  'risk:data_delete': '删数据风险没有评估',
  'risk:custom': '自定义风险没有评估',
};

/** What went into production's branch, and who started it. */
export function Merges({ merges, t }: { merges: NonNullable<ReleasePipeline['merges']>; t: T }) {
  return (
    <>
      <div className="dsub">{t('合并记录')}</div>
      <ul className="dlist" data-testid="release-merges">
        {merges.map((m) => (
          <li key={m.candidate} data-merge={m.candidate}>
            <i className="ok" />
            <b>{sha7(m.candidate)}</b>
            <span>{[m.pr, m.merge ? sha7(m.merge) : '', t(m.auto ? '自动合并' : '人工放行')].filter(Boolean).join(' · ')}</span>
            <small>{`${new Date(m.at).toLocaleDateString([], { month: '2-digit', day: '2-digit' })} ${hhmm(m.at)}`}</small>
          </li>
        ))}
      </ul>
    </>
  );
}

const DAY_WORD: Record<AutoState, string> = { not_released: '没发', releasing: '正在发', merged: '已合并，等定时部署', watching: '已上线，观察中', released: '已发', rolling_back: '正在退回', rolled_back: '已回到旧版', rollback_failed: '退回没成', failed: '发版失败' };
const WHY_WORD: Record<string, string> = {
  paused: '已暂停',
  effects_withheld: '这个工厂不对外动手',
  run_in_progress: '已有一次在发',
  release_failed: '上次发版失败，等你处理',
  taken_back: '上次退回过，等你处理',
  unaccepted: '还有没验收的',
  nightly: '夜间测试没过',
  nothing_new: '没有新内容',
  checks: '检查没全过',
  record: '放行条件没齐',
  refused: '你打回或推迟过这一版',
  asked_before: '这一版发过一次了',
  irreversible: '有不能退回的数据库改动，等你点',
  deletes_data: '有删数据的代码，等你点',
  with_next: '跟下一版一起上',
  not_deployed: '到点后生产没换上新版',
  production_unhealthy: '生产现在不正常',
  never_started: '没能开始',
  superseded: '你之后又发了一版',
  start_failed: '新版起不来',
  unhealthy: '上线后出错',
  went_back: '生产自己回到了旧版',
  stage_pr: '开 PR 失败',
  stage_pr_ci: 'PR 检查没过',
  stage_merge: '合并失败',
  stage_trigger: '部署没启动',
  stage_build: '部署失败',
  stage_rocket: '生产没换上新版',
};

/** What the release by itself did each day, or why it did nothing. */
export function Days({ days, t }: { days: NonNullable<ReleasePipeline['days']>; t: T }) {
  return (
    <>
      <div className="dsub">{t('每天发版记录')}</div>
      <ul className="dlist" data-testid="release-days">
        {days.map((d) => (
          <li key={d.day} data-state={d.state} data-why={d.why}>
            <i className={d.state === 'released' || (d.state === 'merged' && !d.why) ? 'ok' : 'todo'} />
            <b>{d.day.slice(5)}</b>
            <span>{[t(DAY_WORD[d.state]), d.why ? t(WHY_WORD[d.why] ?? d.why) : '', d.items.join(' '), d.candidate ? sha7(d.candidate) : ''].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Why a release cannot go now, each reason with the cards behind it. */
export function Blockers({ gate, t, open }: { gate: ReleasePipeline['gate']; t: T; open?: (key: string) => void }) {
  const all = gate?.blockers ?? [];
  if (all.length === 0) return null;
  return (
    <div className="rel-why" data-testid="rel-why">
      <b>{t('现在发不了版')}</b>
      <ul>
        {all.map((b) => (
          <li key={b.id} data-blocker={b.id}>
            <span>{t(BLOCK_WORD[b.id] ?? b.id)}</span>
            {b.cards.map((k) =>
              open && !/^[0-9a-f]{7}$/.test(k) ? (
                <button type="button" key={k} onClick={() => open(k)}>
                  {k}
                </button>
              ) : (
                <code key={k}>{k}</code>
              ),
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Batches the gate holds back, each item with its reason. The picked batch is marked. */
export function GateBatches({ batches, pick, t, open }: { batches: GateBatch[]; pick?: string; t: T; open?: (key: string) => void }) {
  if (batches.length === 0) return null;
  return (
    <div className="rel-batches" data-testid="rel-batches">
      {batches.slice(0, 4).map((b) => (
        <div key={b.sha} className={b.sha === pick ? 'pick' : b.ok ? 'ok' : 'held'} data-batch={b.sha}>
          <header>
            <code>{sha7(b.sha)}</code>
            <b>{b.sha === pick ? t('这一版发出去') : b.ok ? t('可发') : t('先不发')}</b>
            <small>{hhmm(b.at)}</small>
          </header>
          <ul>
            {b.items.slice(0, 6).map((it) => (
              <li key={it.commit} className={it.verdict} data-item={it.key}>
                <i />
                <button type="button" disabled={!open || it.verdict === 'no_item'} onClick={() => open?.(it.key)}>
                  {it.key}
                </button>
                <span title={it.title}>{ticketTitle(it.title)}</span>
                <em>{t(VERDICT_WORD[it.verdict])}</em>
              </li>
            ))}
            {b.items.length > 6 ? <li className="more">{`+${b.items.length - 6}`}</li> : null}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The test room: why the next batch goes or waits, what is overdue, what can be verified now. */
export function TestRoom({ site, t, open }: { site: ReleasePipeline['test_site']; t: T; open: (key: string) => void }) {
  const d = site.decision;
  const reason = d.action === 'hold' ? d.reason : 'deploy';
  const [all, setAll] = useState(false);
  return (
    <div className="rel-room" data-testid="test-room">
      <div className={`rel-next ${d.action}`} data-testid="test-next" data-action={d.action} data-reason={reason}>
        <i />
        <em>{t('下一次部署')}</em>
        <b>{t(DEPLOY_WORD[reason] ?? reason)}</b>
        {d.action === 'hold' && d.retry_at ? <small>{hhmm(d.retry_at)}</small> : null}
        {d.action === 'deploy' ? <code>{sha7(d.sha)}</code> : null}
      </div>
      {site.overdue.overdue ? (
        <div className="rel-alert" data-testid="batch-overdue">
          <i />
          <b>{`${t('一批等了')} ${site.overdue.oldest_h} ${t('小时没发')}`}</b>
          <span>{site.overdue.items.join(' ')}</span>
        </div>
      ) : null}
      {site.verifiable.length ? (
        <div className="rel-can" data-testid="can-verify">
          <button type="button" className="tog" aria-expanded={all} onClick={() => setAll(!all)}>{`${site.verifiable.length} ${t('可验收')} ${all ? '⌃' : '›'}`}</button>
          {all
            ? site.verifiable.map((k) => (
                <button type="button" key={k} onClick={() => open(k)}>
                  {k}
                </button>
              ))
            : null}
        </div>
      ) : null}
      {site.waiting.length ? (
        <div className="dsub">{`${t('等着发到测试站')} · ${site.waiting.length}`}</div>
      ) : null}
      {site.waiting.length ? (
        <ul className="dlist">
          {site.waiting.map((w) => (
            <li key={w.key}>
              <button type="button" onClick={() => open(w.key)}>
                <i className="out" />
                <b>{w.key}</b>
                <span>{ticketTitle(w.title)}</span>
                <small>{hhmm(w.merged_at)}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type Msg = { text: string; hot?: boolean };

/** Starts a release: passphrase, rehearse, retry. Sends nothing without the daemon's gate being open. */
export function ReleaseBox(p: { t: T; now: number; d: Decision; pipeline?: ReleasePipeline; blocked: boolean; onStarted: (mode: 'live' | 'shadow') => void; open?: (key: string) => void }) {
  const { t, d, pipeline } = p;
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | undefined>();
  const gate = pipeline?.gate;
  const run = pipeline?.runs[0];
  const running = run?.outcome === 'running';
  const lock = pipeline?.locked_until && Date.parse(pipeline.locked_until) > p.now ? pipeline.locked_until : undefined;
  const unset = gate ? !gate.checks.find((c) => c.id === 'passphrase')?.ok : false;
  const failing = (gate?.checks ?? []).filter((c) => !c.ok && c.id !== 'passphrase');

  async function start(mode: 'live' | 'rehearsal', retry?: ReleaseRun) {
    setBusy(true);
    setMsg(undefined);
    const r = await post<{ mode: 'live' | 'shadow' | 'rehearsal'; run?: string }>('/api/release/start', { decision: d.id, revision: d.revision, decision_hash: d.decision_hash, idempotency_key: newKey(), mode, ...(mode === 'live' ? { passphrase: pass } : {}), ...(retry ? { retry_of: retry.id } : {}) });
    setBusy(false);
    if (r.kind === 'failed') return setMsg({ text: t(failWord(r)), hot: true });
    if (r.kind === 'refused') {
      const b = r.body as { code?: string; left?: number; until?: string; checks?: string[]; error?: string };
      setPass('');
      if (b.code === 'wrong_passphrase') return setMsg({ text: `${t('口令不对，还能试')} ${b.left ?? 0}`, hot: true });
      if (b.code === 'locked') return setMsg({ text: `${t('试了太多次，锁到')} ${hhmm(b.until ?? '')}`, hot: true });
      if (b.code === 'passphrase_not_set') return setMsg({ text: t('还没设口令'), hot: true });
      if (b.code === 'gate_closed') return setMsg({ text: `${t('放行门没开')}${t('：')}${(b.checks ?? []).map((c) => t(CHECK_WORD[c as keyof typeof CHECK_WORD] ?? BLOCK_WORD[c] ?? c)).join(' · ')}`, hot: true });
      if (b.code === 'run_in_progress') return setMsg({ text: t('已有一次在发'), hot: true });
      return setMsg({ text: String(b.error ?? b.code ?? r.status), hot: true });
    }
    setPass('');
    if (mode === 'live') p.onStarted(r.body.mode === 'shadow' ? 'shadow' : 'live');
  }

  const liveOff = busy || running || p.blocked || !!lock || pass.length === 0 || failing.length > 0 || !!gate?.blockers?.length || !d.can_approve;
  return (
    <div className="rel-box" data-testid="rel-box">
      {gate ? (
        <div className="rel-checks" data-testid="rel-checks">
          {gate.checks.map((c) => (
            <span key={c.id} className={c.ok ? 'ok' : 'off'} data-check={c.id}>
              <i />
              {t(CHECK_WORD[c.id])}
            </span>
          ))}
        </div>
      ) : null}
      <Blockers gate={gate} t={t} {...(p.open ? { open: p.open } : {})} />
      {gate ? <GateBatches batches={gate.batches.filter((b) => b.sha !== gate.pick?.sha)} t={t} {...(p.open ? { open: p.open } : {})} /> : null}
      {gate?.pick?.migrations.length ? (
        <div className="rel-mig" data-testid="rel-migrations">
          <span>{t('迁移')}</span>
          {gate.pick.migrations.map((m) => (
            <code key={m}>{m}</code>
          ))}
        </div>
      ) : null}
      {run ? <RunStages run={run} t={t} /> : null}
      <div className="rel-pass">
        <input type="password" autoComplete="off" data-testid="rel-pass" aria-label={t('放行口令')} placeholder={t('放行口令')} value={pass} disabled={busy || running || !!lock || unset} onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !liveOff && void start('live')} />
        {lock ? (
          <span className="rel-msg hot" data-testid="rel-locked">{`${t('试了太多次，锁到')} ${hhmm(lock)}`}</span>
        ) : unset ? (
          <span className="rel-msg hot" data-testid="rel-unset">
            {t('还没设口令')}：<code>tiller release-passphrase</code>
          </span>
        ) : msg ? (
          <span className={`rel-msg${msg.hot ? ' hot' : ''}`} data-testid="rel-msg">
            {msg.text}
          </span>
        ) : null}
      </div>
      <div className="a rel-actions">
        <button type="button" className="btn big go" data-testid="rel-go" disabled={liveOff} onClick={() => void start('live')}>
          {t('放行')}
        </button>
        <button type="button" className="btn big" data-testid="rel-rehearse" disabled={busy || running || p.blocked || !d.can_approve} onClick={() => void start('rehearsal')}>
          {t('演练')}
        </button>
        {run?.outcome === 'failed' && run.candidate === d.version ? (
          <button type="button" className="btn big" data-testid="rel-retry" disabled={busy || (run.mode === 'live' && (pass.length === 0 || !!lock))} onClick={() => void start(run.mode, run)}>
            {`${t('重试')} · ${t(STAGE_WORD[run.failed_stage ?? 'pr'])}`}
          </button>
        ) : null}
      </div>
    </div>
  );
}
