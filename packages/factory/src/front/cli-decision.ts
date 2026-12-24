// `tiller decision`: writing down what the user decided, and finding it again. The words are looked up in the chats on
// this machine, so that the record holds them as said, with what was around them. Plain Node runs this file.
import { findRulings, rulingLine, type Ruling } from '@tiller/protocol';
import { scrub } from '../effects/scrub.ts';
import { userSaid, type Said } from './chats.ts';
import { command, only, Refused, send, Usage, type Call } from './cli-words.ts';

const USAGE = 'usage: tiller decision add|link|search|show|chat ... (tiller help decision)';
const OPTS: Record<string, string[]> = {
  add: ['quote', 'conclusion', 'role', 'module', 'principle', 'cards', 'replaces', 'no-conflict', 'message', 'on', 'since', 'chats'],
  link: ['cards', 'replaces'], search: ['role', 'module'], show: [], chat: ['since', 'chats'],
};

const word = (c: Call, name: string): string | undefined => {
  const v = c.opt[name];
  if (v === true) throw new Usage(`--${name} needs a value`);
  return v;
};
const list = (c: Call, name: string): string[] => word(c, name)?.split(/[,，\s]+/).filter(Boolean) ?? [];
const day = (c: Call, name: string): string | undefined => {
  const v = word(c, name);
  if (v === undefined) return undefined;
  if (!Number.isFinite(Date.parse(v))) throw new Usage(`--${name} is a date, like 2026-12-06`);
  return new Date(v).toISOString();
};
const said = (c: Call, words: string[]): Said[] => userSaid(words, day(c, 'since') ?? '', word(c, 'chats'));

async function all(c: Call): Promise<Ruling[]> {
  const r = await send(c.home, 'views/rulings');
  if (r.status !== 200) throw new Refused(`Tiller gave no view (${r.status})`);
  return (r.body as { rows: Ruling[] }).rows;
}

/** Where the words were said: the page's chat (the running Tiller looks), or a chat on this machine. */
function source(c: Call): Record<string, unknown> {
  const message = word(c, 'message');
  const quote = word(c, 'quote');
  if (message) return { message, ...(quote ? { quote } : {}) };
  if (!quote?.trim()) throw new Usage("decision add needs --quote 'the words of the user' (or --message ID of the page's chat)");
  const on = day(c, 'on');
  const first = said(c, [quote.trim()])[0];
  if (first) return { quote, said_at: first.at, source: `chat:${first.session}`, chat: first.around };
  if (!on) throw new Usage('the user wrote these words in no chat on this machine: copy them as said (tiller decision chat WORDS finds them), or give the day with --on DATE to write them down without the chat around them');
  return { quote, said_at: on };
}

export async function cmdDecision(c: Call): Promise<number> {
  const [action = '', ...rest] = c.pos;
  const opts = Object.hasOwn(OPTS, action) ? OPTS[action] : undefined;
  if (!opts) throw new Usage(USAGE);
  const odd = only(c.opt, opts);
  if (odd) throw new Usage(`--${odd} is not an option of decision ${action}`);
  if (action === 'add') {
    if (rest.length) throw new Usage(`what is "${rest[0]}"? Put a text with spaces in quotes`);
    const conclusion = word(c, 'conclusion');
    if (!conclusion?.trim()) throw new Usage("decision add needs --conclusion 'what holds from now on'");
    const r = await command(c, 'drive/ruling_add', { ...source(c), conclusion, role: word(c, 'role'), module: word(c, 'module'), principle: c.opt.principle !== undefined, no_conflict: c.opt['no-conflict'] !== undefined, cards: list(c, 'cards'), replaces: list(c, 'replaces') });
    return (c.log(`${String(r.id)} written down`), 0);
  }
  if (action === 'link') {
    const [id] = rest;
    const cards = list(c, 'cards');
    const replaces = list(c, 'replaces');
    if (!id || (!cards.length && !replaces.length)) throw new Usage('usage: tiller decision link D-n --cards K,K | --replaces D-n');
    await command(c, 'drive/ruling_link', { id, cards, replaces });
    return (c.log(`${id} linked`), 0);
  }
  if (action === 'chat') {
    const found = said(c, rest);
    for (const s of found) c.log(`${s.at.slice(0, 16)}  ${JSON.stringify(scrub(s.text).text.slice(0, 600))}`);
    return (c.log(`${found.length} message(s) of the user`), 0);
  }
  const rows = await all(c);
  if (action === 'show') {
    const r = rows.find((x) => x.id === rest[0]);
    if (!r) throw new Refused(`no decision ${rest[0] ?? ''}`);
    c.log(`${rulingLine(r)}\nwritten down by ${r.by}${r.role ? `, role ${r.role}` : ''}${r.module ? `, module ${r.module}` : ''}${r.cards.length ? `, cards ${r.cards.join(', ')}` : ''}${r.replaces.length ? `, replaces ${r.replaces.join(', ')}` : ''}`);
    for (const x of r.chat) c.log(`  ${x.who}: ${x.text}`);
    return 0;
  }
  const found = findRulings(rows, rest.join(' '), { role: word(c, 'role'), module: word(c, 'module') });
  for (const r of found) c.log(rulingLine(r));
  return (c.log(`${found.length} decision(s)`), 0);
}
