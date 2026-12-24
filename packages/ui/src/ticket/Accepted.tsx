// How the item was accepted (REQ-448): one row per Verify clause. What a command proved, what an AI or a person judged and
// what somebody only wrote down never look the same.
import type { ReactNode } from 'react';
import { dayTime, type T } from '../kit.tsx';
import type { AcceptanceRow, TicketView } from '../views.ts';

const KIND: Record<AcceptanceRow['kind'], string> = { command: '命令', agent: 'AI 判断', human: '人工判断', written: '手写（旧）', typed: '手写，不算' };
/** What the command of a clause gave: its exit code, how long it ran, on which commit. */
const ran = (x: AcceptanceRow, t: T) =>
  [x.timed_out ? t('超时') : `${t('退出码')} ${x.exit ?? '—'}`, x.seconds === undefined ? '' : `${x.seconds}s`, x.commit?.slice(0, 7), x.dirty ? t('有本地改动') : ''].filter(Boolean).join(' · ');

export function Accepted({ v, t }: { v: TicketView; t: T }) {
  const a = v.acceptance;
  if (!a) return null;
  const r = a.record;
  const row = (key: string | number, kind: AcceptanceRow['kind'], tag: string, body: ReactNode, bad?: boolean) => (
    <li key={key} data-kind={kind} className={bad === undefined ? undefined : bad ? 'bad' : ''}>
      <i className={`tag ${kind}`}>{t(tag)}</i>
      <div>{body}</div>
    </li>
  );
  const person = (kind: 'human' | 'typed', tag: string, what: string, by?: { by: string; at: string }) =>
    by
      ? row(kind, kind, tag, (
          <>
            <b>{t(what)}</b>
            <small>{`${by.by} · ${dayTime(by.at)}`}</small>
          </>
        ))
      : null;
  return (
    <div data-testid="acceptance">
      <div className="h">
        <span>{t('验收记录')}</span>
        {r ? (
          <small title={r.by}>
            {`${r.by.slice(0, 24)} · ${dayTime(r.at)}`}
            {r.stale ? <span className="old"> · {t('上一轮的')}</span> : null}
          </small>
        ) : null}
      </div>
      <ul className="tk-ac">
        {(r?.rows ?? []).map((x, i) => row(i, x.kind, KIND[x.kind], (
          <>
            <b>
              {x.ok ? null : <em>{t('没通过')} </em>}
              {x.text}
            </b>
            {x.cmd ? <code title={x.cmd}>$ {x.cmd}</code> : null}
            {x.kind === 'command' ? <small>{ran(x, t)}</small> : x.file ? <small title={x.file}>{x.file.slice(x.file.lastIndexOf('/') + 1)}</small> : null}
          </>
        ), !x.ok))}
        {person('human', KIND.human, '通过', a.approved)}
        {person('typed', '跳步', '跳过了验收', a.skipped)}
      </ul>
    </div>
  );
}
