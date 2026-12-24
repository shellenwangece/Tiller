// The user's decisions: search by words, role and module; a click shows what was said around one. The same rows stand
// on the card they are tied to. The page words and filters them; what they say is the daemon's.
import { useState } from 'react';
import { findRulings, type Ruling } from '@tiller/protocol';
import { Overlay, type T } from '../kit.tsx';
import type { RulingsView } from '../views.ts';
import './rulings.css';

export function RulingRow({ t, r, open }: { t: T; r: Ruling; open?: (card: string) => void }) {
  return (
    <details className={`rl ${r.replaced_by ? 'old' : ''}`} data-ruling={r.id}>
      <summary>
        <b>{r.conclusion}</b>
        <q>{r.quote}</q>
        <small>
          {[r.id, r.said_at.slice(0, 10), r.principle ? t('原则') : '', r.role, r.module, `${t('记录')} ${r.by}`, r.replaced_by ? `${t('已被取代')} ${r.replaced_by}` : '', r.replaces.length ? `${t('取代')} ${r.replaces.join(', ')}` : ''].filter(Boolean).join(' · ')}
        </small>
      </summary>
      {r.chat.length ? (
        <ul>
          {r.chat.map((c, i) => (
            <li key={i} className={c.who}>
              <span>{t(c.who === 'user' ? '你' : '协调员')}</span>
              <p>{c.text}</p>
            </li>
          ))}
        </ul>
      ) : (
        <div className="rl-none">{t('没有记下当时的聊天')}</div>
      )}
      {open
        ? r.cards.map((c) => (
            <button key={c} className="btn" onClick={() => open(c)}>
              {c}
            </button>
          ))
        : null}
    </details>
  );
}

export function Rulings({ t, v, open, close }: { t: T; v: RulingsView | undefined; open: (card: string) => void; close: () => void }) {
  const [typed, setTyped] = useState('');
  const [role, setRole] = useState('');
  const [module, setModule] = useState('');
  const rows = v?.rows ?? [];
  const found = typed.trim() || role || module ? findRulings(rows, typed, { role, module }) : rows;
  const pick = (name: 'role' | 'module', word: string, at: string, set: (x: string) => void) => (
    <select aria-label={t(word)} value={at} onChange={(e) => set(e.target.value)}>
      <option value="">{t(word)}</option>
      {[...new Set(rows.map((r) => r[name]).filter(Boolean))].sort().map((x) => (
        <option key={x}>{x}</option>
      ))}
    </select>
  );
  return (
    <Overlay t={t} cls="rls" testid="rulings" close={close}>
      <div className="ov-h">
        <h2>{t('决定记录')}</h2>
      </div>
      <div className="rl-find">
        <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('关键词')} aria-label={t('关键词')} />
        {pick('role', '角色', role, setRole)}
        {pick('module', '模块', module, setModule)}
      </div>
      <div className="rl-list">
        {found.map((r) => (
          <RulingRow key={r.id} t={t} r={r} open={open} />
        ))}
        {found.length === 0 ? <div className="rl-none">{t('没有找到')}</div> : null}
      </div>
    </Overlay>
  );
}
