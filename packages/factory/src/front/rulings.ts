// Writing down what the user decided. Their own words are kept with the chat around them, secrets hidden before
// anything reaches the log. One that speaks of what an older one speaks of is stored only when the writer has said
// whether it replaces that one.
import { relatedRulings, rulingLine, type RulingChat } from '@tiller/protocol';
import type { Answer, Caller, Log } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { scrub } from '../effects/scrub.ts';
import { rulingsOf } from '../state/rulings.ts';
import { cardOf, isText, no, noCard, ok, shownBy, type Body } from './cards.ts';
import { MESSAGE_ROW } from './rows.ts';

const AROUND = 3;
const SNIPPET = 600;
const clean = (v: unknown, max: number): string => (typeof v === 'string' ? scrub(v.trim()).text.slice(0, max) : '');
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export const rulingsView = (log: Log): Shapes['rulings'] => ({ rows: rulingsOf(log).sort((a, b) => (a.said_at < b.said_at ? 1 : a.said_at > b.said_at ? -1 : 0)) });

/** A message of the page's talk, with what was written before and after it. */
function fromTalk(log: Log, given: string): { quote: string; at: string; chat: RulingChat[] } | undefined {
  const id = given.startsWith(MESSAGE_ROW) ? given.slice(MESSAGE_ROW.length) : given;
  const all = log.events('message').filter((m) => m.data.kind !== 'done');
  const i = all.findIndex((m) => m.ref === id && shownBy(m.data.by) === 'local');
  const m = all[i];
  if (!m) return undefined;
  const chat = all.slice(Math.max(0, i - AROUND), i + AROUND + 1).map((x): RulingChat => ({ at: x.at, who: shownBy(x.data.by) === 'local' ? 'user' : 'coordinator', text: x.data.text }));
  return { quote: m.data.text, at: m.at, chat };
}

export function rulingCommands(log: Log, now: () => string) {
  /** The cards as written, or the first one that is not there. */
  const cardsOf = (v: unknown): string[] | Answer => {
    const cards = ids(v);
    const odd = cards.find((k) => !cardOf(log, k));
    return odd === undefined ? cards : noCard(log, odd);
  };
  const unknown = (ids: string[]): Answer | undefined => {
    const have = new Set(rulingsOf(log).map((r) => r.id));
    const odd = ids.find((i) => !have.has(i));
    return odd === undefined ? undefined : no(404, 'no_such_decision', `no decision ${odd}: tiller decision search`);
  };

  function add(b: Body, who: Caller): Answer {
    if (!isText(b.request)) return no(422, 'invalid', 'request (an idempotency key) is required');
    const src = `ruling:${b.request}`;
    const had = log.one('SELECT ref FROM event WHERE src = ?', src)?.ref;
    if (had !== undefined) return ok({ id: String(had), again: true });
    const talk = isText(b.message) ? fromTalk(log, b.message) : undefined;
    if (isText(b.message) && !talk) return no(404, 'no_such_row', `the user wrote no message ${b.message}`);
    const said = isText(b.quote) ? b.quote.trim() : (talk?.quote ?? '');
    if (talk && !talk.quote.includes(said)) return no(422, 'invalid', 'the quote is not in that message: copy the words of the user');
    const quote = clean(said, 4000);
    const conclusion = clean(b.conclusion, 1000);
    if (!quote || !conclusion) return no(422, 'invalid', 'a decision needs the words of the user (quote) and the conclusion');
    const cards = cardsOf(b.cards);
    if (!Array.isArray(cards)) return cards;
    const replaces = ids(b.replaces);
    const odd = unknown(replaces);
    if (odd) return odd;
    const saidAt = talk?.at ?? (isText(b.said_at) && Number.isFinite(Date.parse(b.said_at)) ? new Date(b.said_at).toISOString() : now());
    const module = clean(b.module, 100);
    const all = rulingsOf(log);
    const open = relatedRulings(all, `${quote}\n${conclusion}`, module).filter((r) => !replaces.includes(r.id));
    if (open.length && !replaces.length && b.no_conflict !== true) {
      return no(409, 'related', `nothing is written yet. Older decisions speak of this:\n${open.map(rulingLine).join('\n')}\nDoes the new one go against one of them? Then add --replaces D-n. If not: --no-conflict`);
    }
    const chat = (talk?.chat ?? (Array.isArray(b.chat) ? (b.chat as RulingChat[]) : [])).map((c) => ({ ...(c.at ? { at: c.at } : {}), who: c.who, text: clean(c.text, SNIPPET) }));
    const id = `D-${new Set(log.events('ruling').map((e) => e.ref)).size + 1}`;
    log.append({ kind: 'ruling', ref: id, src, data: { by: who.by, said_at: saidAt, quote, conclusion, role: clean(b.role, 100), module, principle: b.principle === true, cards, replaces, chat, source: talk ? `talk:${String(b.message)}` : clean(b.source, 300) } });
    return ok({ id });
  }

  /** Adds cards to a decision, or says which older ones it replaces. */
  function link(b: Body, who: Caller): Answer {
    const old = rulingsOf(log).find((r) => r.id === b.id);
    if (!old) return no(404, 'no_such_decision', `no decision ${String(b.id)}: tiller decision search`);
    const cards = cardsOf(b.cards);
    if (!Array.isArray(cards)) return cards;
    const replaces = ids(b.replaces);
    if (replaces.includes(old.id)) return no(422, 'invalid', 'a decision does not replace itself');
    const odd = unknown(replaces);
    if (odd) return odd;
    const { id, replaced_by: _, ...data } = old;
    log.append({ kind: 'ruling', ref: id, data: { ...data, by: who.by, cards: [...new Set([...data.cards, ...cards])], replaces: [...new Set([...data.replaces, ...replaces])] } });
    return ok({ id });
  }
  return { 'drive/ruling_add': add, 'drive/ruling_link': link };
}
