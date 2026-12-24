// What the user decided, and how one is found again: by the words of a search, and by likeness to a new question.
// No model: shared words, and in Chinese shared pairs of characters. Pure.

export type RulingChat = { at?: string; who: 'user' | 'coordinator'; text: string };
export type Ruling = {
  id: string;
  /** When the user said it. */
  said_at: string;
  quote: string;
  conclusion: string;
  role: string;
  module: string;
  /** A rule that answers more than the case it was said for. */
  principle: boolean;
  cards: string[];
  chat: RulingChat[];
  source: string;
  /** Who wrote it down. */
  by: string;
  replaces: string[];
  replaced_by?: string;
};

/** Pairs that almost every sentence has: they make nothing alike. */
const COMMON = new Set('不是 可以 能不 不能 一个 这个 那个 什么 怎么 是不 要不 不要 我们 他们 就是 还是 没有 一下 然后 因为 所以 需要 应该 现在 时候 以后 是否 如果 一样 自己 这样 那样 the and for that this with not can you are was'.split(' '));

export function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9_]{2,}/g) ?? []) out.add(w);
  for (const run of lower.match(/\p{Script=Han}+/gu) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  for (const w of out) if (COMMON.has(w) || /[的了吗呢吧啊]/.test(w)) out.delete(w);
  return out;
}

const about = (r: Ruling): Set<string> => wordsOf(`${r.quote}\n${r.conclusion}\n${r.module}\n${r.role}`);
const shared = (a: Set<string>, b: Set<string>): number => [...a].filter((w) => b.has(w)).length;
const newest = (a: Ruling, b: Ruling): number => (a.said_at < b.said_at ? 1 : a.said_at > b.said_at ? -1 : 0);

/** Those that hold every word as typed come first; then those that share at least half of its words (two or more). */
export function findRulings<R extends Ruling>(rows: readonly R[], query: string, only: { role?: string; module?: string } = {}): R[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const asked = wordsOf(query);
  return rows
    .filter((r) => (!only.role || r.role === only.role) && (!only.module || r.module === only.module))
    .map((r) => {
      const all = [r.id, r.quote, r.conclusion, r.role, r.module, ...r.cards, ...r.chat.map((c) => c.text)].join('\n').toLowerCase();
      const n = shared(asked, about(r));
      return { r, score: terms.every((t) => all.includes(t)) ? Number.MAX_SAFE_INTEGER : n >= 2 && n * 2 >= asked.size ? n : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || newest(a.r, b.r))
    .map((x) => x.r);
}

/** The decisions that still hold and speak of what this text speaks of, the most alike first. */
export function relatedRulings<R extends Ruling>(rows: readonly R[], text: string, module = ''): R[] {
  const words = wordsOf(text);
  return rows
    .filter((r) => !r.replaced_by)
    .map((r) => ({ r, n: shared(words, about(r)) + (module && r.module === module ? 1 : 0) }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n || newest(a.r, b.r))
    .slice(0, 8)
    .map((x) => x.r);
}

export const rulingLine = (r: Ruling): string => `${r.id} ${r.said_at.slice(0, 10)}${r.principle ? ' [principle]' : ''}${r.replaced_by ? ` [replaced by ${r.replaced_by}]` : ''} ${r.conclusion} — user: ${JSON.stringify(r.quote)}`;
