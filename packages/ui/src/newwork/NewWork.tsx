// New work and drive mode (T-031, c25 newwork / f1 / f2 / f3). One sentence becomes an item; in drive mode the
// dispatcher starts it, in observe mode it is only noted. Every number (free slots, estimate) is the
// daemon's (`meta.drive`); the page only words the will / will-not lines it is given.
import { useState, type ReactNode } from 'react';
import { failWord, post } from '../stream.ts';
import { newKey } from '../decisions/send.ts';
import { usd } from '../format.ts';
import { Btn, Overlay, q, Row, type T } from '../kit.tsx';
import type { DriveLine, MetaView } from '../views.ts';

type Reply = { item: string; dispatch: 'queued' | 'held' | 'noted' | 'observe' | 'shadow'; needs: string[] };

function willText(t: T, l: DriveLine) {
  if (l.kind === 'worktree.create') return t('在 {repo} 里开分支和工作区').replace('{repo}', l.repo ?? '—');
  if (l.kind === 'session.start') return t(l.subscription ? '用你已登录的 {tool} 启动会话' : '用你给 {tool} 配的密钥启动会话').replace('{tool}', l.tool ?? '—');
  return l.kind;
}
const WONT: Record<string, string> = { release: '推到 main 或发到生产', other_repos: '动别的仓库' };

export function NewWork({ t, meta, close }: { t: T; meta: MetaView | undefined; close: (said?: string) => void }) {
  const drive = meta?.drive ?? null;
  const observe = meta?.mode !== 'drive';
  const tool = drive?.tools[0];
  const [key] = useState(newKey);
  const [txt, setTxt] = useState('');
  const [turnOn, setTurnOn] = useState(false);
  const [sending, setSending] = useState<'sending' | 'fail' | 'doubt'>();
  /** The item as it was made, when something is still missing or nothing was started; and what is typed for done. */
  const [step, setStep] = useState<Reply>();
  const [done, setDone] = useState('');
  const busy = sending === 'sending';
  const command = async <B,>(cmd: string, body: Record<string, unknown>): Promise<B | undefined> => {
    setSending('sending');
    const r = await post<B>(`/api/drive/${cmd}${q(meta?.factory.id ?? '')}`, body);
    setSending(r.kind === 'ok' ? undefined : r.kind === 'failed' && r.doubt ? 'doubt' : 'fail');
    return r.kind === 'ok' ? r.body : undefined;
  };
  const sent = (item: string) => close(`${t('已派给')} ${tool?.label ?? ''} · ${item}`);
  const send = async (intent: 'dispatch' | 'note') => {
    const b = await command<Reply>('new_item', { text: txt, intent, request: key, ...(meta?.new_repo ? { repo: meta.new_repo } : {}) });
    if (!b) return;
    if (b.dispatch === 'shadow' || (intent === 'dispatch' && b.needs.includes('scenarios'))) return setStep(b);
    if (b.dispatch === 'noted') close(`${t('记进收件箱了。你开工后，Tiller 会认出这条分支')} · ${b.item}`);
    else if (b.dispatch === 'held') close(`${t('记下了，现在还开不了工，原因看卡片')} · ${b.item}`);
    else sent(b.item);
  };
  const doneWhen = async (item: string) => (await command('done_when', { item, done_when: done, request: `${key}:dw` })) && sent(item);
  const box = (title: string, text: ReactNode, id?: string) => (
    <div className="nw-obs" data-testid={id}>
      <b>{t(title)}</b>
      <span>{text}</span>
    </div>
  );
  const failed =
    sending && !busy ? (
      <div className="fx-fail">
        <b>{t(sending === 'doubt' ? '没确认' : '没送到')}</b>
        {sending === 'doubt' ? `${t(failWord({ doubt: true }))}${t('。')}${t('你选的和写的都还在。')}` : t('连不上 Tiller 服务。你选的和写的都还在。')}
      </div>
    ) : null;
  const go = (word: string, act: () => unknown, off = false) => (
    <Btn big go disabled={busy || off} onClick={() => void act()}>
      {busy ? <i className="spin" /> : null}
      {word}
    </Btn>
  );

  if (turnOn && drive) {
    const list = (head: string, cls: string, lines: DriveLine[], word: (l: DriveLine) => string) => (
      <div>
        <h5>{t(head)}</h5>
        <ul className={cls}>
          {lines.map((l) => (
            <li key={l.kind}>{word(l)}</li>
          ))}
        </ul>
      </div>
    );
    return (
      <Overlay t={t} id="nw" testid="nw-drive" close={() => close()}>
        <h2>{t('开启驾驶模式')}</h2>
        <div className="nw-2">
          {list('Tiller 会', 'yes', drive.lists.will, (l) => willText(t, l))}
          {list('Tiller 不会', 'wont', drive.lists.will_not, (l) => t(WONT[l.kind] ?? l.kind))}
        </div>
        {tool ? (
          <div className="fx-rows">
            <Row label={t('订阅登录')}>
              <b>
                <button className={`btn ${tool.subscription ? 'on' : ''}`} data-testid="nw-login" onClick={() => void post(`/api/drive/login${q(meta?.factory.id ?? '')}`, { tool: tool.id, subscription: !tool.subscription })}>
                  {tool.label} · {t(tool.subscription ? '开' : '关')}
                </button>
                {tool.subscription ? null : <small>{t('关着时只用你给 CLI 配的密钥')}</small>}
              </b>
            </Row>
          </div>
        ) : null}
        {failed}
        <div className="a">
          {go(t('开启'), async () => (await command('mode', { mode: 'drive' })) && setTurnOn(false))}
          <Btn big onClick={() => setTurnOn(false)}>
            {t('先不开')}
          </Btn>
          <span className="hint">{t('随时能改回观察')}</span>
        </div>
      </Overlay>
    );
  }

  const shadow = step?.dispatch === 'shadow';
  const note = (word: string) => (
    <Btn big disabled={!txt.trim() || busy} onClick={() => void send('note')}>
      {t(word)}
    </Btn>
  );
  return (
    <Overlay t={t} id="nw" testid="nw" close={() => close()}>
      <h2>{t('新工作')}</h2>
      <textarea data-testid="nw-txt" placeholder={t('说一句话：要做成什么样')} value={txt} readOnly={!!step} onChange={(e) => setTxt(e.target.value)} />
      <div className="fx-rows">
        <Row label={t('放进')}>
          <b>
            <u className="pick">{t('收件箱（未归目标）')}</u>
          </b>
        </Row>
        {observe || !drive ? null : (
          <>
            <Row label={t('谁来做')}>
              <b>
                <u className="pick">{`${t('自动选')} · ${tool?.label ?? '—'}`}</u>
                <small data-testid="nw-slots">{`${t('空位')} ${drive.free_slots}`}</small>
              </b>
            </Row>
            {drive.estimate ? (
              <Row label={t('预计')}>
                <b>
                  {`${usd(drive.estimate.p25)} – ${usd(drive.estimate.p75)} `}
                  <small>{t('按同类工单估')}</small>
                </b>
              </Row>
            ) : null}
          </>
        )}
        {step && !shadow ? (
          <Row label={t('还差一步')} id="nw-step">
            <b>
              <input data-testid="nw-done" autoFocus placeholder={t('做完是什么样')} value={done} onChange={(e) => setDone(e.target.value)} />
            </b>
          </Row>
        ) : null}
      </div>
      {observe ? box('观察模式', t(drive ? 'Tiller 现在只看，不启动 AI，所以不能替你派工。' : '这个工厂还没设驾驶工具，Tiller 只看，不能替你派工。')) : null}
      {shadow ? box('影子模式', `${step.item} ${t('已记下；没有启动任何会话。')}`, 'nw-shadow') : null}
      {failed}
      <div className="a">
        {shadow ? (
          <Btn big go onClick={() => close()}>
            {t('好')}
          </Btn>
        ) : step ? (
          go(t('补上并派工'), () => doneWhen(step.item), !done.trim())
        ) : observe ? (
          <>
            {drive ? (
              <Btn big go onClick={() => setTurnOn(true)}>
                {t('开启驾驶模式…')}
              </Btn>
            ) : null}
            {note('只记下来，我自己开工')}
          </>
        ) : (
          <>
            {go(t(busy ? '提交中' : failed ? '重试' : '派工'), () => send('dispatch'), !txt.trim())}
            {note('只记下来')}
          </>
        )}
      </div>
    </Overlay>
  );
}
