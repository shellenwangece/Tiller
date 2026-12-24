// why-long: one card, every state of a decision: main, send back, defer, sending, sent, refused, failed.
// One decision card (c25 round 2): accept, only-you and answer, with the send-back and defer views. The card
// shows the record the daemon built and sends back its revision and hash; it decides nothing itself.
// Sending locks the buttons; a failure keeps what was chosen and typed and retries with the same key.
import { useEffect, useRef, useState } from 'react';
import type { Decision, EvidenceRow, Outcome, ReleasePipeline } from '../views.ts';
import { ReleaseBox } from '../release/Release.tsx';
import { AnswerBox, answerText, cardQuestion } from './Answer.tsx';
import { failWord } from '../stream.ts';
import { post, newKey } from './send.ts';
import { GAP_ACTION, KIND, OUTCOME, WHY, after, alertOf, claimOf, deferChoices, keyOf, rowText, scopeParts, sha, titleOf, waited } from './words.ts';
import { LABEL } from '../alerts/labels.ts';

type T = (zh: string) => string;
type View = 'main' | 'back' | 'defer';
type Done = { title: string; sub: string; shadow: boolean; deferred?: boolean };
type Refused = { code: string; by?: string; outcome?: string; rows?: string[]; commits?: string[]; error?: string };
type GapState = { state: 'running' | 'shadow' | 'sent' | 'failed'; note?: string };

export type CardProps = {
  /** The latest record from the view, or undefined once it has left the open list. */
  d: Decision | undefined;
  no: number;
  factory: string;
  t: T;
  now: number;
  openCount: number;
  /** The release pipeline of the cockpit: gate, runs, passphrase lock (release cards). */
  pipeline?: ReleasePipeline;
  /** A station id as the person reads it (its stage group). */
  station: (id: string) => string;
  onClose: () => void;
  onNext: () => void;
  onDeferred: () => void;
};

export function Card(p: CardProps) {
  const { t, now } = p;
  // the record as the person saw it: kept while sending and after, so the answer is about what they saw
  const [seen, setSeen] = useState<Decision | undefined>(p.d);
  const [view, setView] = useState<View>('main');
  const [why, setWhy] = useState<number | undefined>();
  const [txt, setTxt] = useState('');
  const [pick, setPick] = useState<string | undefined>();
  const [when, setWhen] = useState<number | undefined>();
  const [send, setSend] = useState<'sending' | 'fail' | 'doubt' | undefined>();
  const [done, setDone] = useState<Done | undefined>();
  const [refused, setRefused] = useState<Refused | undefined>();
  const [gaps, setGaps] = useState<Record<string, GapState>>({});
  /** release: per commit "accept this change" state, and the clean-candidate request */
  const [taken, setTaken] = useState<Record<string, GapState>>({});
  const keys = useRef(new Map<string, string>());
  // the number the person saw stays on the card after the decision leaves the list
  const no = useRef(p.no);
  if (p.d && p.no) no.current = p.no;
  const locked = send === 'sending' || done !== undefined || refused !== undefined;
  useEffect(() => {
    if (!locked && p.d) setSeen(p.d);
  }, [p.d, locked]);
  const d = seen;
  if (!d) return null;
  const choices = deferChoices(now);

  async function submit(outcome: Outcome, extra: { reason?: string; text?: string; until?: string }) {
    if (!d || send === 'sending') return;
    // one key per outcome of this revision: a retry after a failure is the same command
    const slot = `${d.revision}:${outcome}`;
    const key = keys.current.get(slot) ?? newKey();
    keys.current.set(slot, key);
    setSend('sending');
    const r = await post<{ destination: string; mode: 'live' | 'shadow' }>('/api/decisions/resolve', { decision: d.id, outcome, revision: d.revision, decision_hash: d.decision_hash, idempotency_key: key, ...extra });
    if (r.kind === 'failed') return setSend(r.doubt ? 'doubt' : 'fail');
    setSend(undefined);
    if (r.kind === 'refused') return setRefused({ code: String(r.body.code ?? r.status), by: r.body.by as string | undefined, outcome: r.body.outcome as string | undefined, rows: r.body.rows as string[] | undefined, commits: r.body.commits as string[] | undefined, error: r.body.error as string | undefined });
    const k = keyOf(d) || t('这件事');
    const shadow = r.body.mode === 'shadow';
    if (outcome === 'defer') {
      const label = choices[when ?? 0]?.label ?? '';
      return setDone({ title: `${t('已暂缓到')} ${t(label)}`, sub: t('在「等你决定 › 已暂缓」里'), shadow, deferred: true });
    }
    const sub: Record<Outcome, string> = {
      approve: d.kind === 'merge' ? `${k} · ${t('合并')}` : `${k} → ${t('下一站')}`,
      send_back: d.kind === 'merge' ? t('不合并') : `${k} → ${t('在做')}`,
      answer: `${k} · ${t('回答已记下')}`,
      done_by_user: `${t('核对')}${t('：')}${(d.scope?.items ?? []).map(p.station).join(' · ')}`,
      defer: '',
    };
    const title: Record<Outcome, string> = { approve: '已通过', send_back: '已退回', answer: '已回答', done_by_user: '已记下', defer: '' };
    setDone({ title: t(title[outcome]), sub: sub[outcome], shadow });
  }

  async function closeGap(row: EvidenceRow) {
    if (!d || !row.close_with) return;
    setGaps((g) => ({ ...g, [row.id]: { state: 'running' } }));
    const r = await post<{ mode: 'live' | 'shadow'; status: string; error?: string }>('/api/decisions/close_gap', { decision: d.id, row: row.id, action: row.close_with.command });
    const next: GapState = r.kind === 'ok' ? (r.body.mode === 'shadow' ? { state: 'shadow' } : r.body.status === 'failed' ? { state: 'failed', note: r.body.error ?? '' } : { state: 'sent' }) : { state: 'failed', note: r.kind === 'refused' ? String(r.body.error ?? r.status) : t(failWord(r)) };
    setGaps((g) => ({ ...g, [row.id]: next }));
  }

  const head = (
    <div className="fx-h">
      <i className="no">{no.current}</i>
      <span className="k">
        {t(KIND[d.kind])} · {t('等你')}
      </span>
      {d.mode === 'shadow' ? (
        <span className="fx-shadow" title={t('影子：只记下你的决定，不执行')}>
          {t('影子')}
        </span>
      ) : null}
      <span className="fx-fac">{p.factory}</span>
      <span className="fx-w">
        {t('等了')} {waited(d.raised_at, now, t)}
      </span>
    </div>
  );
  const fail = send === 'fail' || send === 'doubt' ? (
    <div className="fx-fail" data-testid="send-failed">
      <b>{t(send === 'doubt' ? '没确认' : '没送到')}</b>
      {send === 'doubt' ? `${t(failWord({ doubt: true }))}${t('。')}${t('你选的和写的都还在。')}` : t('连不上 Tiller 服务。你选的和写的都还在。')}
    </div>
  ) : null;
  /** [label, action, class, disabled]: while sending everything is locked, so nothing goes twice */
  const buttons = (list: [string, () => void, string?, boolean?][]) => (
    <div className="a">
      {list.map(([label, act, cls, dis], i) => (
        <button key={label} className={`btn big ${cls ?? ''}`} disabled={send === 'sending' || dis} onClick={act}>
          {send === 'sending' && i === 0 ? (
            <>
              <i className="spin" />
              {t('提交中')}
            </>
          ) : fail && i === 0 ? (
            t('重试')
          ) : (
            t(label)
          )}
        </button>
      ))}
    </div>
  );
  const X = (
    <button className="x" onClick={p.onClose} aria-label={t('关闭')}>
      ×
    </button>
  );

  if (done) {
    return (
      <>
        {X}
        {head}
        <div className="fx-ok" data-testid="sent">
          <i />
          <div>
            <b>{done.title}</b>
            <span>{done.sub}</span>
            {done.shadow ? <small className="fx-shadow-note">{t('影子：只记下了，没有执行')}</small> : null}
          </div>
        </div>
        <div className="a">
          {done.deferred ? (
            <button className="btn big" onClick={p.onDeferred}>
              {t('看已暂缓')}
            </button>
          ) : null}
          {p.openCount > 0 ? (
            <button className="btn big go" onClick={p.onNext}>
              {t('下一个决定')} · {p.openCount}
            </button>
          ) : (
            <button className="btn big go" onClick={p.onClose}>
              {t('好')}
            </button>
          )}
        </div>
      </>
    );
  }
  if (refused) {
    const msg =
      refused.code === 'already_resolved'
        ? `${t('已经处理过了')}${t('：')}${refused.by ?? ''} · ${t(OUTCOME[refused.outcome as Outcome] ?? refused.outcome ?? '')}`
        : refused.code === 'stale'
          ? t('这个决定刚更新过，请再看一遍。')
          : refused.code === 'scope_unclean'
            ? `${t('未批准的改动')} ${(refused.commits ?? []).length} ${t('处')}${t('：')}${(refused.commits ?? []).map(sha).join(' · ')}`
            : refused.code === 'gaps_open'
            ? `${t('还有缺口')}${t('：')}${(refused.rows ?? []).map((r) => claimOf({ id: r, claim: r } as EvidenceRow, t)).join(' · ')}`
            : refused.code === 'no_right'
              ? t('你没有做这个决定的权限。')
              : (refused.error ?? refused.code);
    return (
      <>
        {X}
        {head}
        <h2>{titleOf(d, t)}</h2>
        <div className="fx-refused" data-testid="refused" data-code={refused.code}>
          {msg}
        </div>
        <div className="a">
          {refused.code === 'already_resolved' || refused.code === 'no_right' ? (
            <button className="btn big go" onClick={p.onClose}>
              {t('好')}
            </button>
          ) : (
            <button
              className="btn big go"
              onClick={() => {
                setRefused(undefined);
                setView('main');
              }}
            >
              {t('看新的')}
            </button>
          )}
        </div>
      </>
    );
  }

  const textarea = (ph: string) => <textarea id="fx-txt" placeholder={t(ph)} value={txt} onChange={(e) => setTxt(e.target.value)} />;
  if (view === 'back') {
    return (
      <>
        {X}
        {head}
        <h2>
          {t('退回')} {keyOf(d) || t('这件事')}
        </h2>
        <div className="seg2">
          {WHY.map(([, label], i) => (
            <button key={label} className={why === i ? 'on' : ''} onClick={() => setWhy(i)}>
              {t(label)}
            </button>
          ))}
        </div>
        {textarea(d.kind === 'merge' ? '为什么不合？只记下来' : '哪里不对？AI 会照这句话改')}
        <p className="fx-after">{after(d, 'send_back', t)}</p>
        {fail}
        {buttons([
          ['退回', () => void submit('send_back', { reason: WHY[why ?? 0]?.[0] as string, text: txt.trim() }), 'go', why === undefined || !txt.trim()],
          ['取消', () => setView('main')],
        ])}
      </>
    );
  }
  if (view === 'defer') {
    return (
      <>
        {X}
        {head}
        <h2>
          {t('暂缓')} {keyOf(d) || t('这件事')}
        </h2>
        <div className="seg2 col">
          {choices.map((c, i) => (
            <button key={c.label} className={when === i ? 'on' : ''} onClick={() => setWhen(i)}>
              {t(c.label)}
            </button>
          ))}
        </div>
        <p className="fx-after">{after(d, 'defer', t)}</p>
        {fail}
        {buttons([
          ['暂缓', () => void submit('defer', { until: choices[when ?? 0]?.until as string }), 'go', when === undefined],
          ['取消', () => setView('main')],
        ])}
      </>
    );
  }

  const go = (v: View) => () => {
    setSend(undefined);
    setView(v);
  };
  const rows = d.evidence.filter((r) => !r.id.startsWith('scenario:'));
  if (d.kind === 'only_you') {
    return (
      <>
        {X}
        {head}
        <h2>{alertOf(d) ? titleOf(d, t) : t(d.title)}</h2>
        <div className="fx-rows">
          {alertOf(d) ? (
            <>
              <div className="fx-r">
                <span>{t('告警')}</span>
                <b className="fx-q">{d.title}</b>
              </div>
              <div className="fx-r">
                <span>{t('怎么办')}</span>
                <b className="fx-q">{t(LABEL[alertOf(d)?.code ?? '']?.[1] ?? d.question ?? '')}</b>
              </div>
            </>
          ) : (
            <div className="fx-r">
              <span>{t('卡住了')}</span>
              <b>{(d.scope?.items ?? []).map(p.station).join(' · ')}</b>
            </div>
          )}
        </div>
        <p className="fx-after">{after(d, 'done_by_user', t, p.station)}</p>
        {fail}
        {buttons([
          ['我办好了', () => void submit('done_by_user', {}), 'go'],
          ['暂缓…', go('defer')],
        ])}
      </>
    );
  }
  if (d.kind === 'answer') {
    return (
      <>
        {X}
        {head}
        <h2>{titleOf(d, t)}</h2>
        <div className="fx-rows">
          <div className="fx-r">
            <span>{t(cardQuestion(d) ? '问题' : '它问')}</span>
            <b className="fx-q">{d.question || t('（没有读到问题的原文）')}</b>
          </div>
          {cardQuestion(d) ? null : (
            <div className="fx-r">
              <span>{t('谁在问')}</span>
              <b>{d.subject.startsWith('session:') ? d.subject.slice(8) : keyOf(d)}</b>
            </div>
          )}
        </div>
        <AnswerBox id="answer-txt" t={t} d={d} a={{ txt, ...(pick ? { pick } : {}) }} set={(a) => (setPick(a.pick), setTxt(a.txt))} />
        {cardQuestion(d) ? null : <p className="fx-after">{after(d, 'answer', t)}</p>}
        {fail}
        {buttons([
          ['回答', () => void submit('answer', { text: answerText(d, { txt, ...(pick ? { pick } : {}) }) }), 'go', !answerText(d, { txt, ...(pick ? { pick } : {}) })],
          ['暂缓…', go('defer')],
        ])}
      </>
    );
  }
  if (d.kind === 'release') {
    const sp = scopeParts(d);
    const live = d.live_version && 'v' in d.live_version ? d.live_version.v : d.base;
    const blocked = d.blocked_by.filter((r) => r !== 'scope').length;
    async function take(commit: string) {
      if (!d) return;
      setTaken((x) => ({ ...x, [commit]: { state: 'running' } }));
      const r = await post<{ accepted: string }>('/api/decisions/accept_change', { decision: d.id, commit, revision: d.revision });
      setTaken((x) => ({ ...x, [commit]: r.kind === 'ok' ? { state: 'sent' } : { state: 'failed', note: r.kind === 'refused' ? String(r.body.error ?? r.body.code ?? r.status) : t(failWord(r)) } }));
    }
    async function clean() {
      if (!d) return;
      setTaken((x) => ({ ...x, clean: { state: 'running' } }));
      const r = await post<{ mode: 'live' | 'shadow'; item?: string }>('/api/decisions/clean_candidate', { decision: d.id, revision: d.revision });
      setTaken((x) => ({ ...x, clean: r.kind === 'ok' ? (r.body.mode === 'shadow' ? { state: 'shadow' } : { state: 'sent', note: r.body.item ?? '' }) : { state: 'failed', note: r.kind === 'refused' ? String(r.body.error ?? r.body.code ?? r.status) : t(failWord(r)) } }));
    }
    const cl = taken.clean;
    return (
      <>
        {X}
        {head}
        <h2>{sp.unapproved.length ? `${t('这一版里有')} ${sp.unapproved.length} ${t('处未批准的改动')}` : `${t('把')} ${sp.items.length} ${t('项改动发到')} ${t(d.target?.env ?? '')}`}</h2>
        <div className="fx-rows">
          <div className="fx-r">
            <span>{t('去向')}</span>
            <b>{t(d.target?.env ?? '')}{d.target?.url ? ` · ${d.target.url}` : ''}</b>
          </div>
          <div className="fx-r">
            <span>{t('版本')}</span>
            <b data-testid="rel-version">
              {sha(d.version)}
              <small>
                {t('线上现在是')} {sha(live)}
                {d.build ? ` · ${d.build.kind === 'digest' ? t('镜像') : t('代码树')} ${d.build.value.replace(/^sha256:/, '').slice(0, 7)}` : ''}
              </small>
            </b>
          </div>
          <div className="fx-r">
            <span>{t('范围')}</span>
            <b data-testid="rel-scope">
              {sp.items.length} {t('项已验收')}
              {sp.unapproved.length ? <em className="fx-unclean">{`${t('未批准的改动')} ${sp.unapproved.length} ${t('处')}`}</em> : <small>{t('没有未批准的改动')}</small>}
            </b>
          </div>
        </div>
        {sp.unapproved.length ? (
          <div className="fx-unapp" data-testid="rel-unapproved">
            {sp.unapproved.slice(0, 8).map((u) => {
              const g = taken[u.commit];
              return (
                <div key={u.commit} data-commit={u.commit}>
                  <code>{sha(u.commit)}</code>
                  <span title={u.title}>{u.item ? `${u.item} ${t('还没验收')}` : t('不属于任何一项')}</span>
                  {u.item ? null : g?.state === 'sent' ? (
                    <small>{t('已接受')}</small>
                  ) : (
                    <button className="btn" disabled={g?.state === 'running'} onClick={() => void take(u.commit)} title={g?.note}>
                      {g?.state === 'failed' ? t('重试') : t('接受这处改动')}
                    </button>
                  )}
                </div>
              );
            })}
            {sp.unapproved.length > 8 ? <small>{`${t('还有')} ${sp.unapproved.length - 8} ${t('处')}`}</small> : null}
          </div>
        ) : null}
        <div className="fx-facts">
          {rows
            .filter((r) => r.id !== 'scope')
            .map((r) => {
              const g = gaps[r.id];
              const tone = r.status === 'ok' ? 'ok' : r.status === 'warn' ? 'warn' : r.non_blocking ? 'warn' : 'gap';
              return (
                <div key={r.id} className={tone} data-row={r.id}>
                  <i />
                  <span>{claimOf(r, t)}</span>
                  <b>
                    {rowText(r, t)}
                    {r.source ? <small>{`${t('旁注，不算数')}${t('：')}${r.source.replace('AI 自报', t('AI 自报'))}`}</small> : null}
                    {g?.state === 'shadow' ? <small className="fx-shadow-note">{t('影子：没有执行')}</small> : g?.state === 'sent' ? <small>{t('已发出，等结果')}</small> : null}
                  </b>
                  {r.close_with && r.status !== 'ok' && g?.state !== 'shadow' && g?.state !== 'sent' ? (
                    <button className="btn" disabled={g?.state === 'running'} onClick={() => void closeGap(r)}>
                      {t(GAP_ACTION[r.close_with.label] ?? r.close_with.label)}
                    </button>
                  ) : null}
                </div>
              );
            })}
        </div>
        <p className="fx-after">{sp.unapproved.length ? t('有未批准的改动时不能放行：去验收那一项，或做一个不含这些改动的版本。') : after(d, 'approve', t)}</p>
        {cl?.state === 'shadow' ? <p className="fx-shadow-note">{t('影子：只记下了，没有执行')}</p> : cl?.state === 'sent' ? <p className="fx-after">{`${t('已开工单')} ${cl.note ?? ''}`}</p> : null}
        {fail}
        {sp.unapproved.length ? null : <ReleaseBox t={t} now={now} d={d} pipeline={p.pipeline} blocked={blocked > 0} onStarted={(mode) => setDone({ title: t('已放行'), sub: `${sp.items.join(' · ')} → ${t(d.target?.env ?? '')}`, shadow: mode === 'shadow' })} />}
        {buttons([
          ...(sp.unapproved.length ? ([[cl?.state === 'running' ? t('提交中') : '做一个不含这些改动的版本', () => void clean(), 'go', cl?.state === 'running' || cl?.state === 'shadow' || cl?.state === 'sent']] as [string, () => void, string?, boolean?][]) : []),
          ['退回…', go('back')],
          ['暂缓…', go('defer')],
        ])}
      </>
    );
  }
  if (d.kind === 'merge') {
    return (
      <>
        {X}
        {head}
        <h2>{titleOf(d, t)}</h2>
        <div className="fx-rows">
          <div className="fx-r">
            <span>PR</span>
            <b className="fx-q">{d.question}</b>
          </div>
          <div className="fx-r">
            <span>{t('版本')}</span>
            <b>{sha(d.version)}</b>
          </div>
        </div>
        <p className="fx-after">{after(d, 'approve', t)}</p>
        {fail}
        {buttons([
          ['通过', () => void submit('approve', {}), 'go'],
          ['退回…', go('back')],
          ['暂缓…', go('defer')],
        ])}
      </>
    );
  }
  // accept
  const scen = d.scenarios ?? [];
  const byId = new Map(d.evidence.map((r) => [r.id, r]));
  const source = d.evidence.find((r) => r.source)?.source;
  const open = d.blocked_by.length;
  return (
    <>
      {X}
      {head}
      <h2>{titleOf(d, t)}</h2>
      <div className="fx-rows">
        <div className="fx-r">
          <span>{t('在哪看的')}</span>
          <b>
            {d.target?.env === 'local' || !d.target ? t('这台电脑') : t(d.target.env)} · {d.version ? sha(d.version) : t('还没有版本')}
          </b>
        </div>
      </div>
      {scen.length ? (
        <div className="fx-sc">
          <div className="hd">
            <span>{t('场景')}</span>
            <span>{t('应该')}</span>
            <span>
              {t('实际')}
              {source ? <em className="fx-src">{source.replace('AI 自报', t('AI 自报'))}</em> : null}
            </span>
          </div>
          {scen.map((s) => {
            const r = byId.get(`scenario:${s.id}`);
            return (
              <div key={s.id} className={r?.status === 'ok' ? '' : 'gap'} data-row={`scenario:${s.id}`}>
                <span>{s.situation}</span>
                <span>{s.expected}</span>
                <b title={r?.note}>
                  <i />
                  {r?.status === 'ok' ? s.actual : r ? rowText(r, t) : ''}
                </b>
              </div>
            );
          })}
        </div>
      ) : null}
      <div className="fx-facts">
        {rows.map((r) => {
          const g = gaps[r.id];
          const tone = r.status === 'ok' ? 'ok' : r.status === 'warn' ? 'warn' : r.non_blocking ? 'warn' : 'gap';
          return (
            <div key={r.id} className={tone} data-row={r.id}>
              <i />
              <span>{claimOf(r, t)}</span>
              <b>
                {rowText(r, t)}
                {r.source ? <small>{t(r.source)}</small> : null}
                {g?.state === 'shadow' ? <small className="fx-shadow-note">{t('影子：没有执行')}</small> : g?.state === 'sent' ? <small>{t('已发出，等结果')}</small> : g?.state === 'failed' ? <small>{`${t('没发出')}${t('：')}${g.note ?? ''}`}</small> : null}
              </b>
              {r.close_with && r.status !== 'ok' && g?.state !== 'shadow' && g?.state !== 'sent' ? (
                <button className="btn" disabled={g?.state === 'running'} onClick={() => void closeGap(r)}>
                  {g?.state === 'running' ? <i className="spin" /> : null}
                  {t(GAP_ACTION[r.close_with.label] ?? r.close_with.label)}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="fx-after">{after(d, 'approve', t)}</p>
      {fail}
      {buttons([
        [open ? `${t('通过')} · ${t('还有')} ${open} ${t('个缺口')}` : '通过', () => void submit('approve', {}), 'go', open > 0],
        ['退回…', go('back')],
        ['暂缓…', go('defer')],
      ])}
    </>
  );
}
