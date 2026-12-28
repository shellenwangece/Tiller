// Talk with the coordinator (REQ-275, parity card 25): a post bar (message, answer or comment), the posts with the
// coordinator's replies under each, and a banner when nobody is listening. The numbers (unread, listener state)
// are the daemon's `talk` view; the page words them.
import './talk.css';
import { useEffect, useState } from 'react';
import { failWord, post } from '../stream.ts';
import { newKey } from '../decisions/send.ts';
import type { TalkView } from '../views.ts';
import { Wakes } from './Wakes.tsx';

type T = (zh: string) => string;
type Kind = TalkView['posts'][number]['kind'];

const KINDS: Kind[] = ['message', 'answer', 'comment'];
const KIND_WORD: Record<Kind, string> = { message: '留言', answer: '回答', comment: '评论' };
/** No word for `never`: a coordinator that reads its inbox sends no beat, so none ever seen says nothing. */
const LISTENER_WORD: Record<Exclude<TalkView['listener']['state'], 'never'>, string> = { listening: '协调者在听', stopped: '协调者已停止收听', silent: '协调者没有心跳了' };
const hm = (iso: string) => new Date(Date.parse(iso.slice(0, 24))).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** The strip under the top bar: shown only when a listener existed and went quiet or stopped. */
export function TalkBanner({ t, v, open }: { t: T; v?: TalkView; open: () => void }) {
  if (!v || !(v.listener.state === 'stopped' || v.listener.state === 'silent')) return null;
  return (
    <button className="talk-banner" data-testid="talk-banner" data-state={v.listener.state} onClick={open}>
      <i />
      <span>{t(LISTENER_WORD[v.listener.state])}</span>
      {v.listener.last_at ? <time>{hm(v.listener.last_at)}</time> : null}
    </button>
  );
}

export function Talk({ t, v, factory, item, close }: { t: T; v?: TalkView; factory: string; item?: string; close: () => void }) {
  const [kind, setKind] = useState<Kind>('message');
  const [text, setText] = useState('');
  const [card, setCard] = useState(item ?? '');
  const [key, setKey] = useState(newKey);
  const [send, setSend] = useState<string>();
  const q = `?factory=${encodeURIComponent(factory)}`;
  const unread = v?.unread ?? 0;
  // reading the panel marks the replies seen
  useEffect(() => {
    if (unread > 0) void post(`/api/talk/seen${q}`, {});
  }, [unread, q]);

  async function submit() {
    if (!text.trim() || send === 'sending') return;
    setSend('sending');
    const r = await post(`/api/talk/post${q}`, { kind, text, request: key, ...(card.trim() ? { item: card.trim() } : {}) });
    if (r.kind !== 'ok') return setSend(r.kind === 'failed' && r.doubt ? failWord(r) : '没发出去，再点一次');
    setText('');
    setKey(newKey());
    setSend(undefined);
  }

  return (
    <section className="panel on tk" id="ov" data-testid="talk">
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      <div className="ov-h">
        <h2>{t('和协调者说话')}</h2>
        {v && v.listener.state !== 'never' ? (
          <span className={`tk-state ${v.listener.state}`} data-testid="talk-state" data-state={v.listener.state}>
            <i />
            {t(LISTENER_WORD[v.listener.state])}
            {v.listener.last_at ? <time> · {hm(v.listener.last_at)}</time> : null}
          </span>
        ) : null}
      </div>
      {v?.wakes ? <Wakes t={t} v={v.wakes} factory={factory} /> : null}
      <div className="tk-bar">
        <div className="tk-kinds" role="tablist">
          {KINDS.map((k) => (
            <button key={k} className={kind === k ? 'on' : ''} data-kind={k} onClick={() => setKind(k)}>
              {t(KIND_WORD[k])}
            </button>
          ))}
        </div>
        {kind !== 'message' ? <input className="tk-card" data-testid="talk-item" value={card} onChange={(e) => setCard(e.target.value)} placeholder={t('工单号')} /> : null}
        <textarea data-testid="talk-text" aria-label={t(KIND_WORD[kind])} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && void submit()} />
        <button className="tk-send" data-testid="talk-send" disabled={!text.trim() || send === 'sending'} onClick={() => void submit()}>
          {t('发送')}
        </button>
        {send && send !== 'sending' ? <em className="tk-fail">{t(send)}</em> : null}
      </div>
      <div className="tk-list">
        {[...(v?.posts ?? [])].reverse().map((p) => (
          <div className="tk-post" key={p.id} data-post={p.id} data-kind={p.kind}>
            <div className="tk-meta">
              <b>{t(KIND_WORD[p.kind])}</b>
              {p.item ? <span>{p.item}</span> : null}
              <time>{hm(p.at)}</time>
              {p.open ? <em data-testid="talk-unanswered">{t('未回复')}</em> : null}
            </div>
            <p>{p.text}</p>
            {p.replies.map((r, i) => (
              <div className="tk-reply" key={i} data-testid="talk-reply">
                <time>{hm(r.at)}</time>
                <p>{r.text}</p>
              </div>
            ))}
            {p.done ? (
              <div className="tk-reply tk-done" data-testid="talk-done">
                <time>{hm(p.done.at)}</time> <b>{t('已处理')}</b>
                <p>{p.done.note}</p>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}
