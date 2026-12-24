// What a person can do to the item on its card (cards 23, 32): the verdict (pass, or send back with a reason), the answer
// to its question, sending a finished one back, a wait, and the edit form; with the one line that says why the item is
// where it is. Facts and numbers are the daemon's; the commands are those of the decision card and the drive routes.
import { useState, type ReactNode } from 'react';
import { Btn, dayTime, Field, Row, useSend, type T } from '../kit.tsx';
import { AnswerBox, answerText, cardQuestion, type Draft } from '../decisions/Answer.tsx';
import { newKey } from '../decisions/send.ts';
import { failWord } from '../stream.ts';
import { WHY, keyOf } from '../decisions/words.ts';
import { HOLDER_WORD } from '../factory/Drawer.tsx';
import { waitsText } from '../lists/waits.ts';
import type { Decision, GoalRow, Holder, TicketView } from '../views.ts';

type P = { t: T; v: TicketView; factory: string };
type Why = NonNullable<TicketView['why']>;

/** The card's word, as the lists have it, and what it waits for. */
export function whyText(t: T, w: Why): string {
  const word = w.code === 'dropped' ? '已放弃' : (HOLDER_WORD[w.code as Holder] ?? w.code);
  return [t(word), w.person, w.on, waitsText(t, w.waits)].filter(Boolean).join(' · ');
}

export const Failed = ({ t, said, head }: { t: T; said: string | undefined; head?: boolean }) =>
  said ? (
    <div className="fx-fail">
      {head ? <b>{t(said.startsWith(t(failWord({ doubt: true }))) ? '没确认' : '没送到')}</b> : null}
      {said}
    </div>
  ) : null;
const Acts = ({ children }: { children: ReactNode }) => <div className="a">{children}</div>;
const Txt = ({ t, id, ph, value, set, focus }: { t: T; id: string; ph?: string; value: string; set: (s: string) => void; focus?: boolean }) => <textarea data-testid={id} autoFocus={focus} placeholder={ph && t(ph)} value={value} onChange={(e) => set(e.target.value)} className="tk-txt" />;
const WRONG = '哪里不对？AI 会照这句话改';

export function Verdict({ t, v, factory, decisions }: P & { decisions: Decision[] }) {
  const d = decisions.find((x) => keyOf(x) === v.key && (x.kind === 'accept' || x.kind === 'answer'));
  const [fail, setFail] = useState(false);
  const [why, setWhy] = useState<number>();
  const [a, setA] = useState<Draft>({ txt: '' });
  const [keys] = useState(() => new Map<string, string>());
  const { said, send: post } = useSend(factory, t);
  if (!d) return null;
  const send = (outcome: 'approve' | 'send_back' | 'answer', extra: Record<string, unknown>) => {
    const slot = `${d.revision}:${outcome}`;
    const key = keys.get(slot) ?? newKey();
    keys.set(slot, key);
    void post('decisions/resolve', { decision: d.id, outcome, revision: d.revision, decision_hash: d.decision_hash, idempotency_key: key, ...extra });
  };
  return (
    <div className="fx-rows tk-verdict" data-testid="verdict">
      {d.kind === 'answer' ? (
        <>
          <Row label={t(cardQuestion(d) ? '问题' : '它问')}>
            <b className="fx-q">{d.question || t('（没有读到问题的原文）')}</b>
          </Row>
          <AnswerBox id="verdict-txt" t={t} d={d} a={a} set={setA} />
          <Acts>
            <Btn big go id="answer-send" disabled={!answerText(d, a)} onClick={() => send('answer', { text: answerText(d, a) })}>
              {t('回答')}
            </Btn>
          </Acts>
        </>
      ) : fail ? (
        <>
          <div className="seg2">
            {WHY.map(([, label], i) => (
              <button key={label} className={why === i ? 'on' : ''} onClick={() => setWhy(i)}>
                {t(label)}
              </button>
            ))}
          </div>
          <Txt t={t} id="verdict-txt" ph={WRONG} value={a.txt} set={(txt) => setA({ ...a, txt })} />
          <Acts>
            <Btn big go id="verdict-send-back" disabled={why === undefined || !a.txt.trim()} onClick={() => send('send_back', { reason: WHY[why ?? 0]?.[0], text: a.txt.trim() })}>
              {t('退回')}
            </Btn>
            <Btn big onClick={() => setFail(false)}>
              {t('取消')}
            </Btn>
          </Acts>
        </>
      ) : (
        <Acts>
          <Btn big go id="verdict-pass" disabled={!d.can_approve} {...(d.can_approve ? {} : { title: t('还有没过的检查') })} onClick={() => send('approve', {})}>
            {t('通过')}
          </Btn>
          <Btn big id="verdict-fail" onClick={() => setFail(true)}>
            {t('不通过')}
          </Btn>
        </Acts>
      )}
      <Failed t={t} said={said} head />
    </div>
  );
}

/** A done item sent back with a reason (the board's "打回重做"): the same key goes to Ready for another round. */
export function Reopen({ t, v, factory, after }: P & { after: () => void }) {
  const [open, setOpen] = useState(false);
  const [txt, setTxt] = useState('');
  const [request] = useState(newKey);
  const { said, send } = useSend(factory, t);
  if (!v.track?.done) return null;
  return (
    <div className="fx-rows tk-verdict" data-testid="reopen">
      {open ? <Txt t={t} id="reopen-txt" focus ph={WRONG} value={txt} set={setTxt} /> : null}
      <Acts>
        {open ? (
          <>
            <Btn big go id="reopen-send" disabled={!txt.trim()} onClick={() => void send('drive/reopen_item', { item: v.key, reason: txt.trim(), request }).then((ok) => ok && (setOpen(false), after()))}>
              {t('打回重做')}
            </Btn>
            <Btn big onClick={() => setOpen(false)}>
              {t('算了')}
            </Btn>
          </>
        ) : (
          <Btn big id="reopen-open" onClick={() => setOpen(true)}>
            {t('打回重做')}
          </Btn>
        )}
      </Acts>
      <Failed t={t} said={said} />
    </div>
  );
}

const split = (s: string) => s.split(/[,，\s]+/).filter(Boolean);
export function EditItem({ t, v, factory, goals, close }: P & { goals: GoalRow[]; close: () => void }) {
  const f = v.fields;
  const [was] = useState({ priority: f?.priority ?? '', goal: f?.goal ?? '', labels: (f?.labels ?? []).join(', '), depends_on: (f?.depends_on ?? []).join(', '), acceptance: f?.acceptance ?? '' });
  const [is, setIs] = useState(was);
  const { said, send } = useSend(factory, t);
  const field = (k: keyof typeof was) => ({ value: is[k], onChange: (e: { target: { value: string } }) => setIs({ ...is, [k]: e.target.value }) });
  const save = async () => {
    const body: Record<string, unknown> = { item: v.key, request: newKey() };
    // a priority and a done-when can change but not be taken away
    if (is.priority && is.priority !== was.priority) body.priority = is.priority;
    if (is.goal !== was.goal) body.goal = is.goal;
    if (is.labels !== was.labels) body.labels = split(is.labels);
    if (is.depends_on !== was.depends_on) body.depends_on = split(is.depends_on);
    if (is.acceptance.trim() && is.acceptance.trim() !== was.acceptance) body.acceptance = is.acceptance;
    if (await send('drive/edit_item', body)) close();
  };
  return (
    <div className="fx-rows tk-edit" data-testid="edit-form">
      <Field label={t('优先级')}>
        <select data-testid="edit-priority" {...field('priority')}>
          <option value="">—</option>
          {['P0', 'P1', 'P2', 'P3'].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </Field>
      <Field label={t('目标')}>
        <select data-testid="edit-goal" {...field('goal')}>
          <option value="">{t('收件箱（未归目标）')}</option>
          {goals.map((g) =>
            g.status === 'active' || g.key === was.goal ? (
              <option key={g.key} value={g.key}>
                {`${g.key} ${g.title}`}
              </option>
            ) : null,
          )}
        </select>
      </Field>
      <Field label={t('标签')}>
        <input data-testid="edit-labels" {...field('labels')} />
      </Field>
      <Field label={t('依赖')}>
        <input data-testid="edit-deps" {...field('depends_on')} />
      </Field>
      <Field label={t('做到什么算完成')}>
        <textarea data-testid="edit-acceptance" className="tk-txt" {...field('acceptance')} />
      </Field>
      <Failed t={t} said={said} />
      <Acts>
        <Btn big go id="edit-save" onClick={() => void save()}>
          {t('保存')}
        </Btn>
        <Btn big onClick={close}>
          {t('算了')}
        </Btn>
      </Acts>
    </div>
  );
}

/** What a wait can be on: as the command takes it, and as the daemon gives it back (`deploy_test`). */
const WAIT_KINDS: Record<string, string> = { none: '到点再看', time: '时间', pr: 'PR', ci: 'CI', deploy: '测试站部署', 'deploy-prod': '生产部署' };
const ON_WORD: Record<string, string> = { ...WAIT_KINDS, deploy_test: '测试站部署', deploy_prod: '生产部署' };

/** The item's open wait (what, next check, note) with a form to set one and a button to clear it: the same facts `tiller wait` writes. */
export function WaitControl({ t, v, factory, after }: P & { after: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ kind: 'none', ref: '', when: '', note: '' });
  const { said, send } = useSend(factory, t);
  if (v.track?.done || v.why?.code === 'dropped') return null;
  const w = v.wait;
  const field = (k: keyof typeof f) => ({ 'data-testid': `wait-${k}`, value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  const timed = f.kind === 'none' || f.kind === 'time';
  const iso = () => new Date(f.when).toISOString();
  const put = (body: Record<string, unknown>) => void send('drive/wait', { ...body, item: v.key }).then((ok) => ok && (setOpen(false), after()));
  const set = () => put({ action: 'set', on: f.kind === 'none' ? 'none' : `${f.kind}:${f.kind === 'time' ? iso() : f.ref.trim()}`, ...(f.when && f.kind !== 'time' ? { check_at: iso() } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}) });
  return (
    <div className="fx-rows" data-testid="wait-control">
      <Row label={t('等待')}>
        <b data-testid="wait-now">{w ? [`${t(ON_WORD[w.on.kind] ?? w.on.kind)}${w.on.ref ? ` ${w.on.ref}` : ''}`, dayTime(w.check_at), w.note].filter(Boolean).join(' · ') : '—'}</b>
      </Row>
      {open ? (
        <div className="tk-edit">
          <Field label={t('等什么')}>
            <select {...field('kind')}>
              {Object.entries(WAIT_KINDS).map(([k, word]) => (
                <option key={k} value={k}>
                  {t(word)}
                </option>
              ))}
            </select>
          </Field>
          {timed ? null : (
            <Field label={t('编号')}>
              <input {...field('ref')} />
            </Field>
          )}
          <Field label={t(timed ? '什么时候' : '下次检查')}>
            <input type="datetime-local" {...field('when')} />
          </Field>
          <Field label={t('备注')}>
            <input maxLength={200} {...field('note')} />
          </Field>
        </div>
      ) : null}
      <Failed t={t} said={said} />
      <Acts>
        {open ? (
          <>
            <Btn big go id="wait-save" disabled={timed ? !f.when : !f.ref.trim()} onClick={set}>
              {t('记下')}
            </Btn>
            <Btn big onClick={() => setOpen(false)}>
              {t('算了')}
            </Btn>
          </>
        ) : (
          <>
            <Btn big id="wait-open" onClick={() => setOpen(true)}>
              {t('设置等待')}
            </Btn>
            {w ? (
              <Btn big id="wait-clear" onClick={() => put({ action: 'clear' })}>
                {t('清除等待')}
              </Btn>
            ) : null}
          </>
        )}
      </Acts>
    </div>
  );
}
