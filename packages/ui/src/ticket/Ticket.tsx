// Ticket detail (T-032, c25 ticket / f4a): now, step, last progress, history with rounds, cost split, and the
// actions the session's tool and the factory's mode allow. Everything comes from `/api/ticket` (the daemon);
// the page words the event kinds. "问它一句" sends a follow-up that comes back in the history.
import { Fragment, useEffect, useState } from 'react';
import { getJson } from '../stream.ts';
import { since, usd } from '../format.ts';
import { Btn, hhmm, Overlay, q, Row, useSend, type T } from '../kit.tsx';
import { agentName, hatOf, stateText, stepText } from '../agents/Agents.tsx';
import type { Decision, GoalRow, TicketEvent, TicketView } from '../views.ts';
import { PATTERN_NAME } from '../patterns/Patterns.tsx';
import { RulingRow } from '../rulings/Rulings.tsx';
import { EditItem, Failed, Reopen, Verdict, WaitControl, whyText } from './TicketPlus.tsx';
import { Accepted } from './Accepted.tsx';
import '../goals/goals.css';

const ENDED: Record<string, string> = { cancelled_and_exit_observed: '已叫停，进程已退出', user_confirmed_stopped: '你确认它已经停了' };
const ASK_WHY: Record<string, string> = { running: '它还在做，做完这一轮再问', tool_cannot: '这个工具不能追问' };

function eventText(t: T, e: TicketEvent): string {
  const p = e.p as Record<string, string>;
  const said = (word: string, text: string | undefined) => (text ? `${t(word)}：${text}` : t(word));
  switch (e.kind) {
    case 'created':
      return t('你交代了这件事');
    case 'dispatched':
      return `${t('派给')} ${p.tool} · ${p.machine}`;
    case 'asked':
      return said('你问了一句', p.message);
    case 'branch':
      return `${t('开分支')} ${p.branch}`;
    case 'turn':
      return said('一轮做完', p.excerpt?.slice(0, 80));
    case 'question':
      return p.text ? said('问你', p.text) : t('问题撤回了');
    case 'answered':
      return said(p.via === 'chat' ? '你在聊天里回答' : '你回答', p.text);
    case 'cancel':
      return t('叫停');
    case 'ended':
      return t(ENDED[p.how ?? ''] ?? '会话结束');
    case 'frozen':
      return `${t('失联')} · ${t('已冻结')}`;
    case 'stall':
      return p.text || t('久无进展');
    default:
      return e.kind;
  }
}

/** The steps of the item's line: past, now and to come. */
function Track({ v, t }: { v: TicketView; t: T }) {
  const k = v.track;
  if (!k) return null;
  // the last step of a finished item is behind it, unless it still waits for its release
  const at = k.done && v.why?.code !== 'release' ? k.at + 1 : k.at;
  return (
    <div className="tk-track" data-testid="track">
      {k.steps.map((s, i) => (
        <span key={`${s}${i}`} className={i < at ? 'past' : i === at && i === k.at ? 'now' : ''}>
          {t(s)}
        </span>
      ))}
    </div>
  );
}

function History({ v, t }: { v: TicketView; t: T }) {
  return (
    <ul className="tk-ev" data-testid="history">
      {v.events.map((e, k) => {
        const before = v.events[k - 1]?.round;
        return (
          <Fragment key={k}>
            {e.round !== before && (before !== undefined || e.round > 1) ? (
              <li className="round">
                <time />
                <b>{`${t('第')} ${e.round} ${t('轮')}`}</b>
              </li>
            ) : null}
            <li className={e.kind === 'stall' || e.kind === 'frozen' ? 'warn' : ''}>
              <time>{hhmm(e.at)}</time>
              {eventText(t, e)}
            </li>
          </Fragment>
        );
      })}
    </ul>
  );
}

/** What can be said to the session behind the item: ask it, stop it, have another tool do it, or say that it stopped. */
function Actions({ v, t, ask, setAsk, act }: { v: TicketView; t: T; ask: string | undefined; setAsk: (s?: string) => void; act: (cmd: string, body: Record<string, unknown>) => Promise<boolean> }) {
  const { ask: can, cancel, redo, confirm_stopped: stopped } = v.actions;
  if (stopped)
    return (
      <Btn big go id="confirm-stopped" onClick={() => void act('confirm_stopped', { attempt: stopped.attempt })}>
        {t('确认它已经停了')}
      </Btn>
    );
  if (v.mode !== 'drive')
    return (
      <span className="hint" data-testid="observe-reason">
        {t('观察模式：只看，不能叫停或追问')}
      </span>
    );
  if (ask !== undefined)
    return (
      <>
        <Btn big go id="ask-send" disabled={!ask.trim()} onClick={() => void act('follow_up', { item: v.key, message: ask }).then((ok) => ok && setAsk())}>
          {t('发出去')}
        </Btn>
        <Btn big onClick={() => setAsk()}>
          {t('算了')}
        </Btn>
      </>
    );
  return (
    <>
      <Btn big go id="ask" disabled={!can.enabled} {...(can.why ? { title: t(ASK_WHY[can.why] ?? '还没有会话') } : {})} onClick={() => setAsk('')}>
        {t('问它一句')}
      </Btn>
      <Btn big id="cancel" disabled={!cancel.enabled} onClick={() => void act('cancel', { item: v.key })}>
        {t('叫停')}
      </Btn>
      {redo ? (
        <Btn big id="redo" disabled={!redo.enabled} {...(redo.why === 'no_other_tool' ? { title: t('只配了一个 AI 工具') } : {})} onClick={() => void act('redo', { item: v.key })}>
          {t('换一个 AI 重做')}
        </Btn>
      ) : null}
    </>
  );
}

export function Ticket({ t, now, factory, item, rev, back, close, decisions, goals }: { t: T; now: number; factory: string; item: string; rev: unknown; back?: () => void; close: () => void; decisions: Decision[]; goals: GoalRow[] }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState<TicketView>();
  const [ask, setAsk] = useState<string>();
  const [bump, setBump] = useState(0);
  const { said, send } = useSend(factory, t);
  useEffect(() => {
    let live = true;
    void getJson<TicketView>(`/api/ticket${q(factory)}&item=${encodeURIComponent(item)}`).then((x) => live && x && setV(x));
    return () => {
      live = false;
    };
  }, [factory, item, rev, decisions.length, edit, bump]);
  if (!v) return null;
  const n = v.now;
  const of = { t, v, factory, after: () => setBump(bump + 1) };
  return (
    <Overlay t={t} cls="tk" testid="ticket" close={close}>
      <div className="ov-h">
        {back ? (
          <button className="back" onClick={back}>
            ‹ {t('AI 在跑')}
          </button>
        ) : null}
        <h2>{`${v.key} ${v.title}`}</h2>
      </div>
      <div className="tk-g">
        <div>
          <div className="fx-rows">
            <Row label={t('现在')}>
              {n ? (
                <b>
                  <i className={`hat ${hatOf(n.tool)}`} />
                  {`${agentName(n)} · ${n.machine}`}
                  {n.frozen ? <span className="warn">{stateText(t, n)}</span> : null}
                </b>
              ) : (
                <b>{t('没有 AI 在做')}</b>
              )}
            </Row>
            {n ? (
              <>
                <Row label={t('这一步')}>
                  <b>{stepText(t, n)}</b>
                </Row>
                <Row label={t('最近进展')}>
                  <b className={n.state === 'stalled' ? 'warn' : ''}>{n.last_progress ? since(n.last_progress, now, t) : '—'}</b>
                </Row>
              </>
            ) : null}
            <Row label={t('阶段')}>
              <b>{v.stage ? t(v.stage) : '—'}</b>
            </Row>
            {v.pattern ? (
              <Row label={t('做法')} id="pattern">
                <b title={v.pattern.reason}>
                  {t(PATTERN_NAME[v.pattern.pattern] ?? v.pattern.pattern)}
                  {v.pattern.trial ? <span className="warn"> · {t('试验')}</span> : null}
                </b>
              </Row>
            ) : null}
            <Row label={t('目标')}>
              <b>{v.goal ?? t('收件箱（未归目标）')}</b>
            </Row>
            {v.fields?.priority ? (
              <Row label={t('优先级')}>
                <b>{v.fields.priority}</b>
              </Row>
            ) : null}
          </div>
          {v.why ? (
            <div className="tk-why" data-testid="why-line" data-why={v.why.code}>
              <b>{t('为什么在这')}</b> · {whyText(t, v.why)}
            </div>
          ) : null}
          <Track v={v} t={t} />
          <Accepted v={v} t={t} />
          <Verdict {...of} decisions={decisions} />
          <Reopen {...of} />
          <WaitControl {...of} />
          {edit ? <EditItem {...of} goals={goals} close={() => setEdit(false)} /> : null}
          {ask !== undefined ? (
            <div className="fx-rows">
              <textarea data-testid="ask-txt" autoFocus className="tk-txt" placeholder={t('问它一句')} value={ask} onChange={(e) => setAsk(e.target.value)} />
            </div>
          ) : null}
          <Failed t={t} said={said} head />
          <div className="a">
            <Btn big id="edit-open" onClick={() => setEdit(!edit)}>
              {t('编辑')}
            </Btn>
            <Actions v={v} t={t} ask={ask} setAsk={setAsk} act={(cmd, body) => send(`drive/${cmd}`, body)} />
          </div>
        </div>
        <div>
          <div className="h">
            <span>{t('经过')}</span>
          </div>
          <History v={v} t={t} />
          {v.decisions?.length ? (
            <>
              <div className="h">
                <span>{t('依据的决定')}</span>
              </div>
              {v.decisions.map((r) => (
                <RulingRow key={r.id} t={t} r={r} />
              ))}
            </>
          ) : null}
          <div className="h">
            <span>{t('花费')}</span>
            <small>{usd(v.cost.usd)}</small>
          </div>
          <div className="tk-c">
            {v.cost.by_tool.map((c) => (
              <Fragment key={c.tool}>
                <span>{c.label}</span>
                <b>{usd(c.usd)}</b>
              </Fragment>
            ))}
            {v.cost.by_tool.length ? null : <span className="none">{t('还没花钱')}</span>}
          </div>
        </div>
      </div>
    </Overlay>
  );
}
