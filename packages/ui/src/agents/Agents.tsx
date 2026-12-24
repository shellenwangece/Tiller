// Agents overlay (T-032, c25 agents): from the running count to each agent, its step and last progress. Rows
// and tally are the daemon's `agents` view; the page words states and progress kinds and formats times. Rows are
// grouped by model: what runs first, then what ended in the last 24 h.
import { Fragment, useState, type ReactNode } from 'react';
import { shortModel, since, splitWords, took } from '../format.ts';
import type { AgentRow, AgentsView, AgentState, DoneAgentRow, ModelCount } from '../views.ts';

type T = (zh: string) => string;

export const AGENT_STATE: Record<AgentState, string> = { running: '在跑', waiting_machine: '等机器', stalled: '久无进展', lost: '失联', waiting_you: '等你' };
const STATE_CLASS: Record<AgentState, string> = { running: 'run', waiting_machine: 'ci', stalled: 'slow', lost: 'lost', waiting_you: 'slow' };
export const PROGRESS: Record<string, string> = { edit: '改文件', tool_use: '用工具', commit: '提交', test: '跑测试' };

export const hatOf = (tool: string) => (tool.includes('codex') ? 'cx' : tool.includes('opencode') ? 'oc' : '');
export const agentName = (r: Pick<AgentRow, 'tool_label' | 'model'>) => `${r.tool_label}${r.model ? ` · ${r.model}` : ''}`;
export const stepText = (t: T, r: AgentRow) => [r.step.stage ? t(r.step.stage) : '', r.step.progress ? t(PROGRESS[r.step.progress] ?? r.step.progress) : ''].filter(Boolean).join(' · ') || '—';
export const stateText = (t: T, r: AgentRow) => (r.frozen ? `${t('失联')} · ${t('已冻结')}` : t(AGENT_STATE[r.state]));

const HOW: Record<string, string> = { done: '干完', cancelled: '已取消', error: '出错', lost: '失联' };

type Row = AgentRow | DoneAgentRow;
/** What a row works on: the card and its title; an inbox draft or no card gives way to the task's own name. */
function Work({ t, r }: { t: T; r: Row }) {
  const draft = r.item?.startsWith('DRAFT-');
  const said = !r.item || draft ? r.label : undefined;
  if (!r.item && !said) return <span className="ag-no">{t(r.role === 'coordinator' ? '协调员' : '没有工单')}</span>;
  return (
    <b title={[r.item, r.title, r.label].filter(Boolean).join(' · ')}>
      {r.item && !draft ? <u>{r.item}</u> : null}
      {said ?? r.title ?? ''}
    </b>
  );
}

export function Agents({ t, now, v, mode, open, openPatterns, close }: { t: T; now: number; v?: AgentsView; mode: 'observe' | 'drive'; open: (item: string) => void; openPatterns: () => void; close: () => void }) {
  // the model picked in the chips; '' is the unknown one
  const [only, setOnly] = useState<string>();
  const tl = v?.tally;
  const total = tl?.running;
  const models = v?.models ?? [];
  const nameOf = (m: ModelCount) => (m.model ? shortModel(m.model) : t('未知模型'));
  const picked = models.some((m) => (m.model ?? '') === only) ? only : undefined;
  const shown = models.filter((m) => picked === undefined || (m.model ?? '') === picked);
  const factories = new Set([...(v?.rows ?? []), ...(v?.done ?? [])].map((r) => r.factory));
  const name = (r: Row, own?: boolean) => (
    <span className="ag-n" title={`${agentName(r)}${r.session ? ` · ${r.session}` : ''}${own ? ` · ${t('只看得到 Tiller 开的会话')}` : ''}`}>
      <i className={`hat ${hatOf(r.tool)}`} />
      <em>{r.model ? shortModel(r.model) : t('未知模型')}</em>
      <small className="ag-id">{r.tool_label}</small>
      {r.session ? <small className="ag-id">{r.session.slice(-4)}</small> : null}
      {own ? <small style={{ color: 'var(--ink3)' }}>{t('只看得到 Tiller 开的会话')}</small> : null}
    </span>
  );
  /** The rows of each model under its name and count, by factory where there are several, those with a card first. */
  const groups = <R extends Row>(rows: R[], word: string, n: (m: ModelCount) => number, cells: (r: R) => ReactNode) =>
    shown.map((m) => {
      const own = rows.filter((r) => r.model === m.model).sort((a, b) => (factories.size > 1 ? (a.factory ?? '').localeCompare(b.factory ?? '') : 0) || ('state' in a && 'state' in b ? Number(a.state !== 'running') - Number(b.state !== 'running') || Number(!a.item) - Number(!b.item) : 0));
      if (!own.length) return null;
      return (
        <Fragment key={m.model ?? ''}>
          <div className="ag-g" data-model={m.model ?? 'unknown'}>
            {nameOf(m)}
            <small>
              {t(word)} <b>{n(m)}</b>
            </small>
          </div>
          {own.map((r, k) => (
            <Fragment key={r.session ?? ('attempt' in r ? r.attempt : k)}>
              {factories.size > 1 && r.factory && own[k - 1]?.factory !== r.factory ? (
                <div className="hd" data-factory={r.factory}>
                  <span>{r.factory}</span>
                </div>
              ) : null}
              <button data-item={r.item} data-session={r.session} onClick={() => r.item && open(r.item)}>
                {cells(r)}
              </button>
            </Fragment>
          ))}
        </Fragment>
      );
    });
  return (
    <section className="panel on ag" id="ov" data-testid="agents">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>
          {t('AI 在跑')} {total ?? '…'}
        </h2>
        {v?.split ? (
          <div className="tally" data-testid="at-work">
            <span>
              {t('AI 在干活')} <b>{v.at_work}</b> {splitWords(v.split, t).join(' · ')}
            </span>
          </div>
        ) : null}
        {tl ? (
          <div className="tally" data-testid="tally">
            <span>
              {t('在跑')} <b>{tl.running}</b>
            </span>
            <span>
              {t('等机器')} <b>{tl.waiting_machine}</b>
            </span>
            <span className={tl.stalled ? 'warn' : ''}>
              {t('久无进展')} <b>{tl.stalled}</b>
            </span>
            <span className={tl.lost ? 'warn' : ''}>
              {t('失联')} <b>{tl.lost}</b>
            </span>
            <span>
              {t('等你')} <b>{tl.waiting_you}</b>
            </span>
            {tl.free === null ? null : (
              <span>
                {t('空位')} <b>{tl.free}</b>
              </span>
            )}
          </div>
        ) : null}
        <button className="back" data-testid="open-patterns" onClick={openPatterns} style={{ marginLeft: 'auto' }}>
          {t('做法')} ›
        </button>
      </div>
      {models.length ? (
        <div className="chips ag-m" data-testid="ag-models">
          {models.map((m) => (
            <button key={m.model ?? ''} data-model={m.model ?? 'unknown'} className={picked === (m.model ?? '') ? 'on' : ''} aria-pressed={picked === (m.model ?? '')} onClick={() => setOnly(picked === (m.model ?? '') ? undefined : (m.model ?? ''))}>
              <strong>{nameOf(m)}</strong>
              <span>
                {t('在跑')} <b>{m.running}</b>
              </span>
              <span>
                {t('已结束')} <b>{m.done}</b>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="ov-t at">
        <div className="hd">
          <span>{t('代理')}</span>
          <span>{t('机器')}</span>
          <span>{t('工单')}</span>
          <span>{t('这一步')}</span>
          <span>{t('开工')}</span>
          <span>{t('最近进展')}</span>
          <span>{t('状态')}</span>
        </div>
        {groups(
          v?.rows ?? [],
          '在跑',
          (m) => m.running,
          (r) => (
            <>
              {name(r, r.own_only)}
              <span>{r.machine}</span>
              <Work t={t} r={r} />
              <span>{stepText(t, r)}</span>
              <time>{r.started ? since(r.started, now, t) : '—'}</time>
              <time>{r.last_progress ? since(r.last_progress, now, t) : '—'}</time>
              <em className={STATE_CLASS[r.state]}>{stateText(t, r)}</em>
            </>
          ),
        )}
        {v && v.rows.length === 0 ? <p className="none">{t(mode === 'observe' ? '没有在跑的。观察模式下，你在自己的工具里开工，这里会出现。' : '没有在跑的')}</p> : null}
      </div>
      {v?.done.length ? (
        <div className="ov-t at ag-done" data-testid="ag-done">
          <h3>
            {t('24 小时内结束')} {picked === undefined ? <b>{v.done.length}</b> : null}
          </h3>
          <div className="hd">
            <span>{t('代理')}</span>
            <span>{t('机器')}</span>
            <span>{t('工单')}</span>
            <span>{t('工单现在')}</span>
            <span>{t('用时')}</span>
            <span>{t('结束')}</span>
            <span>{t('状态')}</span>
          </div>
          {groups(
            v.done,
            '已结束',
            (m) => m.done,
            (r) => (
              <>
                {name(r)}
                <span>{r.machine}</span>
                <Work t={t} r={r} />
                <span>{r.stage ? t(r.stage) : '—'}</span>
                <time>{took(r.took_s, t)}</time>
                <time>{since(r.ended, now, t)}</time>
                <em className={r.how === 'done' ? 'fin' : r.how === 'cancelled' ? 'ci' : 'lost'}>{t(HOW[r.how] ?? r.how)}</em>
              </>
            ),
          )}
        </div>
      ) : null}
    </section>
  );
}
