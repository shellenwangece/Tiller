// The links page: what belongs to no card (sessions, branches, pull requests), each with the card it nearly names, the daily
// sample of links nobody but the rules made, and what a person says about them. Whose a pull request is, states.sql says; this
// file adds sessions and branches.
import type { Data } from '../contract/events.ts';
import type { Answer, Caller, Log } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { cardOfSession, LEASES_SQL, type LeaseRow } from '../contract/whose.ts';
import { dayOf } from './days.ts';

type View = Shapes['links'];
type What = Data<'excluded'>['what'];
type Row = View['sessions'][number];
type Thing = { what: What; ref: string; label: string; at: string; /** The other text that may name its card. */ also?: string; card?: string | undefined; /** Only the rules say so. */ rule?: boolean; usd?: number };
const SAMPLE = 20;
const WHAT: readonly What[] = ['session', 'branch', 'pr'];
const WHY = { session: 'key_nearly_in_cwd', branch: 'key_nearly_in_name', pr: 'key_nearly_in_title' };

/** FNV-1a, 32 bit: the same day gives the same sample, and the same one as the old page showed. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Finds the card a text names loosely: any case, with or without its separators, not followed by another digit. The longest wins. */
export function namedIn(cards: string[]): (text: string) => string | undefined {
  const byName = new Map(cards.map((c) => [plain(c), c]));
  // nearly all names are letters and a number: those are looked up, the others (E2E-7) are searched for one by one
  const odd = [...byName].filter(([name]) => name && !/^[a-z]+\d+$/.test(name));
  return (text) => {
    const t = plain(text);
    const found: string[] = [];
    for (const [, letters, digits] of t.matchAll(/([a-z]+)(\d+)/g) as Iterable<[string, string, string]>) for (let i = 0; i < letters.length; i++) found.push(byName.get(letters.slice(i) + digits) ?? '');
    for (const [name, card] of odd) for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) if (!/\d$/.test(name) || !/\d/.test(t.charAt(i + name.length))) found.push(card);
    return found.reduce((best, c) => (c.length > best.length ? c : best), '') || undefined;
  };
}

/** What a person said, the newest per card and thing: the card a thing was given, and the cards it is not of. */
function said(log: Log): (what: What, ref: string) => { card?: string; by?: string; not: Set<string> } {
  const of = new Map<string, { card?: string; by?: string; not: Set<string> }>();
  for (const l of log.all(`SELECT card, ref, data ->> 'on' AS "on", data ->> 'by' AS by, coalesce(data ->> 'what', 'pr') AS what, max(pos) AS pos FROM event WHERE kind = 'link' GROUP BY card, ref, what ORDER BY pos`)) {
    const key = `${l.what} ${l.ref}`;
    const x = of.get(key) ?? { not: new Set<string>() };
    of.set(key, x);
    if (l.on) Object.assign(x, { card: String(l.card), by: String(l.by) });
    else x.not.add(String(l.card));
  }
  const none = { not: new Set<string>() };
  return (what, ref) => of.get(`${what} ${ref}`) ?? none;
}

function things(log: Log): Thing[] {
  const link = said(log);
  const own = (what: What, ref: string, rule: string | undefined): Pick<Thing, 'card' | 'rule'> => {
    const l = link(what, ref);
    const by = rule && !l.not.has(rule) ? rule : undefined;
    // Tiller's own word is a rule too, carried over from the old log
    return l.card ? { card: l.card, rule: l.by === 'tiller' } : { card: by, rule: !!by };
  };
  const pulls = log.all(`SELECT ref, max(at) AS at, data ->> 'title' AS title, data ->> 'branch' AS branch, data -> 'cards' AS cards, max(pos) AS pos FROM event WHERE kind = 'pull' GROUP BY ref`);
  const first = (cards: unknown) => (JSON.parse(String(cards)) as string[])[0];
  const branches = log.all(`SELECT ref, max(at) AS at, data -> 'cards' AS cards, data ->> 'gone' AS gone, max(pos) AS pos FROM event WHERE kind = 'branch' GROUP BY ref`).filter((b) => !b.gone);
  const leased = cardOfSession(log.all(LEASES_SQL) as LeaseRow[]);
  const used = new Map(log.all(`SELECT ref, sum(data ->> 'usd') AS usd, max(at) AS at FROM event WHERE kind = 'usage' GROUP BY ref`).map((u) => [String(u.ref), u]));
  return [
    ...log.all(`SELECT ref, at, data ->> 'cwd' AS cwd, min(pos) AS pos FROM event WHERE kind = 'session' GROUP BY ref`).map((s): Thing => {
      const [ref, cwd, u] = [String(s.ref), String(s.cwd), used.get(String(s.ref))];
      return { what: 'session', ref, label: cwd, at: String(u?.at ?? s.at), usd: Number(u?.usd ?? 0), ...own('session', ref, leased(ref, cwd, String(s.at))) };
    }),
    ...branches.map((b): Thing => ({ what: 'branch', ref: String(b.ref), label: String(b.ref).slice(String(b.ref).indexOf(':') + 1), at: String(b.at), ...own('branch', String(b.ref), first(b.cards)) })),
    // in a repository without a remote the branch is its own pull request, and stands in the list of branches
    ...pulls.filter((p) => String(p.ref).includes('#')).map((p): Thing => ({ what: 'pr', ref: String(p.ref), label: String(p.title), also: String(p.branch), at: String(p.at), ...own('pr', String(p.ref), first(p.cards)) })),
  ];
}

export function linksView(log: Log, now: string, timezone: string): View {
  const title = new Map(log.all(`SELECT card, data ->> 'value' AS title, max(pos) FROM event WHERE kind = 'field' AND ref = 'title' GROUP BY card`).map((f) => [String(f.card), String(f.title ?? '')]));
  const items = log.all(`SELECT DISTINCT card FROM event WHERE kind = 'card' AND data ->> 'kind' = 'card' ORDER BY card`).map(({ card }) => ({ key: String(card), title: title.get(String(card)) ?? '' })).filter((c) => !c.key.startsWith('DRAFT-'));
  const nearly = namedIn(items.map((c) => c.key));
  const cards = new Set(items.map((c) => c.key));
  const out = new Set(log.all(`SELECT ref, data ->> 'what' AS what, data ->> 'on' AS "on", max(pos) FROM event WHERE kind = 'excluded' GROUP BY ref, what`).filter((x) => x.on).map((x) => `${x.what} ${x.ref}`));
  const all = things(log);
  const owned = all.filter((x) => x.card && cards.has(x.card));
  const branchOf = owned.filter((x) => x.what === 'branch').map((x) => [plain(x.label), x.card as string] as const);
  const suggest = (x: Thing): Pick<Row, 'suggestion'> => {
    const named = nearly(x.label) ?? nearly(x.also ?? '');
    if (named) return { suggestion: { item: named, why: WHY[x.what] } };
    const dir = x.what === 'session' ? plain(x.label.split('/').filter(Boolean).pop() ?? '') : '';
    const tree = dir.length >= 6 ? branchOf.find(([b]) => b.endsWith(dir) || dir.endsWith(b)) : undefined;
    return tree ? { suggestion: { item: tree[1], why: 'worktree_of_linked_branch' } } : {};
  };
  const loose = (what: What): Row[] =>
    all
      .filter((x) => x.what === what && !(x.card && cards.has(x.card)) && !out.has(`${what} ${x.ref}`))
      .map((x) => ({ kind: what, ref: x.ref, label: x.label, last_seen: x.at, ...(what === 'session' ? { usd: x.usd ?? 0 } : {}), ...suggest(x) }))
      .sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || (what === 'session' ? 0 : b.last_seen.localeCompare(a.last_seen)) || (a.ref < b.ref ? -1 : 1));
  const excluded = (what: What) => [...out].filter((x) => x.startsWith(`${what} `)).length;
  const day = dayOf(now, timezone);
  const told = new Map(log.all(`SELECT ref, data ->> 'what' AS what, data ->> 'right' AS "right", data ->> 'by' AS by, data ->> 'right_card' AS better, card, max(pos) FROM event WHERE kind = 'link_check' GROUP BY ref, what`).map((c) => [`${c.what} ${c.ref}`, c]));
  const audit = all
    // an answer "wrong" takes the link away; the row stays in the sample of that day with what was said
    .flatMap((x) => {
      const c = told.get(`${x.what} ${x.ref}`);
      const item = c ? String(c.card) : x.rule ? x.card : undefined;
      return item && cards.has(item) ? [{ kind: x.what, ref: x.ref, item, label: x.label, ...(c ? { answer: { verdict: c.right ? ('right' as const) : ('wrong' as const), by: String(c.by), ...(c.better ? { correct_item: String(c.better) } : {}) } } : {}) }] : [];
    })
    .map((row) => ({ row, k: shortHash(`${day}|${row.kind}|${row.ref}`) }))
    .sort((a, b) => a.k.localeCompare(b.k))
    .slice(0, SAMPLE)
    .map((x) => x.row);
  return { sessions: loose('session'), branches: loose('branch'), prs: loose('pr'), excluded: { sessions: excluded('session'), branches: excluded('branch'), prs: excluded('pr') }, items, day, audit };
}

const no = (status: number, error: string): Answer => ({ status, body: { error } });
/** `link` from the page and the command line: give a thing to a card or take it away, "not work for this factory", an answer to the sample. */
export function linkCommand(log: Log, b: Record<string, unknown>, who: Caller): Answer {
  const what = (b.kind ?? 'pr') as What;
  const ref = String(b.ref ?? '');
  const by = who.by;
  if (!WHAT.includes(what)) return no(422, 'kind is session, branch or pr');
  // a session may have used something before its folder was read
  const known = { session: ['session', 'usage'], branch: ['branch', 'pull'], pr: ['pull'] }[what];
  if (!log.one('SELECT 1 AS x FROM event WHERE kind IN (SELECT value FROM json_each(?)) AND ref = ?', JSON.stringify(known), ref)) return no(404, what === 'pr' ? 'no such pull request' : `no such ${what}`);
  const card = String(b.item ?? b.card ?? '');
  const isCard = (c: string) => log.one(`SELECT 1 AS x FROM event WHERE kind = 'card' AND card = ?`, c) !== undefined;
  const link = (to: string, on: boolean) => {
    // as in the old Tiller, whose a branch is, its pull requests are too
    const pulls = what === 'branch' ? log.all(`SELECT DISTINCT ref FROM event WHERE kind = 'pull' AND data ->> 'repo' || ':' || (data ->> 'branch') = ?`, ref).map((p) => String(p.ref)) : [];
    log.append({ kind: 'link', card: to, ref, data: { on, by, what } }, ...pulls.filter((p) => p !== ref).map((p) => ({ kind: 'link' as const, card: to, ref: p, data: { on, by } })));
  };
  const ok: Answer = { status: 200, body: { ok: true } };
  if (b.action === 'exclude') {
    log.appendIfNew({ kind: 'excluded', ref, data: { on: b.excluded !== false, by, what } });
    return ok;
  }
  if (!isCard(card)) return no(404, 'no such card');
  if (b.action === 'audit') {
    const better = b.correct_item ? String(b.correct_item) : undefined;
    if (b.verdict !== 'right' && b.verdict !== 'wrong') return no(422, 'verdict is right or wrong');
    if (better && !isCard(better)) return no(404, `no card ${better}`);
    log.append({ kind: 'link_check', card, ref, data: { right: b.verdict === 'right', by, what, ...(better ? { right_card: better } : {}) } });
    if (b.verdict === 'wrong') {
      link(card, false);
      if (better) link(better, true);
    }
    return ok;
  }
  link(card, b.action !== 'unlink' && b.on !== false);
  return ok;
}
