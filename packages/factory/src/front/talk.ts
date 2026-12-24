// The chat between the person on the page and the coordinator. A message stands in the coordinator's inbox until it has a
// reply, or a note that it needs none; both show under it on the page.
import { createHash } from 'node:crypto';
import type { Answer, Caller, Log } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { scrub } from '../effects/scrub.ts';
import { cardOf, isText, no, ok, shownBy, type Body } from './cards.ts';
import { ANSWER_ROW, inboxRows, MESSAGE_ROW } from './rows.ts';

type Talk = Shapes['talk'];
type Post = Talk['posts'][number];
/** Shown: these, and every one that is still open. */
const SHOWN = 100;
const TEXT_MAX = 4000;
const PAGE = 'page';

export function talkView(log: Log, wakes: Talk['wakes']): Talk {
  const seen = log.events('message_seen', { ref: PAGE }).at(-1)?.at ?? '';
  const posts = new Map<string, Post>();
  const all = log.events('message');
  for (const m of all) if (shownBy(m.data.by) === 'local' && (m.data.kind === 'message' || m.data.kind === 'answer' || m.data.kind === 'comment')) posts.set(m.ref, { id: m.ref, kind: m.data.kind, text: m.data.text, at: m.at, ...(m.card ? { item: m.card } : {}), by: shownBy(m.data.by), replies: [], unread: 0, open: true });
  for (const m of all) {
    const post = posts.get(m.data.kind === 'done' && m.data.answers?.startsWith(MESSAGE_ROW) ? m.data.answers.slice(MESSAGE_ROW.length) : (m.data.answers ?? ''));
    if (!post || (m.data.kind !== 'reply' && m.data.kind !== 'done')) continue;
    if (m.data.kind === 'reply') post.replies.push({ text: m.data.text, at: m.at, ...(m.data.by === 'coordinator' ? {} : { by: m.data.by }) });
    else post.done = { note: m.data.text, at: m.at };
    post.open = false;
    if (m.at > seen) post.unread++;
  }
  const list = [...posts.values()];
  // nothing of the coordinator reports in by itself: the page says so, as before
  return { posts: list.filter((p, i) => p.open || i >= list.length - SHOWN), unread: list.reduce((n, p) => n + p.unread, 0), listener: { state: 'never' }, banner: true, next_changes: [], ...(wakes ? { wakes } : {}) };
}

export function talkCommands(log: Log, now: () => string) {
  const known = (id: string): boolean => !!log.one(`SELECT 1 AS x FROM event WHERE kind = 'message' AND ref = ? AND data ->> 'kind' IN ('message', 'answer', 'comment')`, id);

  function post(b: Body, who: Caller): Answer {
    if (b.kind !== 'message' && b.kind !== 'answer' && b.kind !== 'comment') return { status: 422, body: { error: 'kind is one of message, answer, comment' } };
    if (!isText(b.text)) return { status: 422, body: { error: 'text is required' } };
    if (b.text.length > TEXT_MAX) return { status: 422, body: { error: `text is too long (${TEXT_MAX} characters)` } };
    if (!isText(b.request)) return { status: 422, body: { error: 'request (an idempotency key) is required' } };
    if (b.item !== undefined && !cardOf(log, b.item)) return no(422, 'no_such_item', `no item ${String(b.item)}`);
    const id = `post-${b.request}`;
    // sent twice, stored once
    log.append({ kind: 'message', ...(isText(b.item) ? { card: b.item } : {}), ref: id, data: { by: who.by, kind: b.kind, text: scrub(b.text.trim()).text, key: b.request }, src: `talk:${b.request}` });
    return ok({ id });
  }
  function seen(ref: string) {
    return (_b: Body, who: Caller): Answer => {
      log.append({ kind: 'message_seen', ref, data: { by: who.by } });
      return ok({ upto: now() });
    };
  }
  function reply(b: Body, who: Caller): Answer {
    const given = String(b.id ?? '');
    const id = given.startsWith(MESSAGE_ROW) ? given.slice(MESSAGE_ROW.length) : given;
    const text = isText(b.text) ? scrub(b.text.trim()).text : '';
    if (!text) return no(422, 'invalid', 'the reply is empty');
    if (text.length > TEXT_MAX) return no(422, 'invalid', `the reply has ${text.length} characters, the most is ${TEXT_MAX}: shorten it, or send it in parts`);
    if (!known(id)) return no(404, 'no_such_row', `no such message: ${given}`);
    const key = createHash('sha256').update(text).digest('hex').slice(0, 24);
    const n = log.append({ kind: 'message', ref: `reply-${id}-${key}`, data: { by: who.by, kind: 'reply', text, answers: id }, src: `reply:${id}:${key}` });
    return ok({ id, again: n === 0 });
  }
  /** Settles a row without a reply: a message, an answer that was carried out, a pull request that is held on purpose. */
  function done(b: Body, who: Caller): Answer {
    if (!isText(b.note)) return no(422, 'invalid', 'note is required');
    const id = String(b.id ?? '');
    if (id.startsWith('alert:')) return no(422, 'invalid', 'an alert is answered with `tiller ack`, see its row');
    if (id.startsWith('wait:')) return no(422, 'invalid', 'a wait is answered with `tiller wait clear`, see its row');
    if (id.startsWith('hold:')) return no(422, 'invalid', 'a hold is answered with `tiller card change ITEM --hold ..`, see its row');
    const note = b.note.trim().slice(0, 300);
    const had = log.one(`SELECT data ->> 'text' AS note FROM event WHERE kind = 'message' AND data ->> 'kind' = 'done' AND data ->> 'answers' = ?`, id);
    // the same words again: the answer to the first call was lost on its way
    if (had) return had.note === note ? ok({ id, again: true }) : no(409, 'answered', `answered already: ${id}`);
    const row = inboxRows(log).find((r) => r.id === id);
    if (!row) return no(404, 'no_such_row', id.startsWith(MESSAGE_ROW) || id.startsWith(ANSWER_ROW) ? `answered already, or no such row: ${id}` : `no such row: ${id}`);
    log.append({ kind: 'message', ...(row.item ? { card: row.item } : {}), ref: `done-${id}`, data: { by: who.by, kind: 'done', text: note, answers: id }, src: `settled:${id}` });
    return ok({ id });
  }
  /** The alerts a reader has not seen yet. */
  function unread(b: Body): Answer {
    const reader = isText(b.reader) ? b.reader : 'coordinator';
    const from = log.events('message_seen', { ref: `inbox:${reader}` }).at(-1)?.pos ?? '';
    const rows = log.all(`SELECT * FROM (SELECT ref AS id, at, data ->> 'code' AS code, data ->> 'text' AS text, data ->> 'phase' AS phase, max(pos) AS pos FROM event WHERE kind = 'alert' GROUP BY ref) WHERE phase <> 'cleared' AND pos > ? ORDER BY pos`, from);
    return { status: 200, body: { reader, rows: rows.map((r) => ({ id: r.id, sev: 'err', code: r.code, text: r.text, at: r.at })), wake: rows.length > 0 } };
  }
  return {
    'talk/post': post,
    'talk/seen': seen(PAGE),
    'inbox/reply': reply,
    'inbox/done': done,
    inbox: unread,
    'inbox/read': (b: Body, who: Caller): Answer => (isText(b.reader) && /^[\w.-]{1,40}$/.test(b.reader) ? seen(`inbox:${b.reader}`)(b, who) : { status: 422, body: { error: 'reader is a short name' } }),
  };
}
