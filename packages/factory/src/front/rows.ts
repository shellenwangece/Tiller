// What needs the coordinator now. A row stands until it is answered, so a reader that was not there misses nothing. The
// first part is plain Node's: `tiller inbox wait` and the turns read rows from the file and need nothing else.
import type { Log } from '../contract/ports.ts';
import { LAND_TRIES, toLand } from '../state/landing.ts';

export const INBOX_FILE = 'coordinator-inbox.json';
export const MESSAGE_ROW = 'message:';
export const ANSWER_ROW = 'answer:';
export type InboxRow = {
  id: string;
  kind: 'message' | 'answer' | 'alert' | 'worker' | 'wait' | 'pull';
  /** It does not wait for others: the person wrote, production is down, or a P0 card. */
  urgent?: true;
  item?: string;
  /** Short: the alert's code, `user-message`, `user-answer`, `worker-blocked`, `wait-due`, `pr-held`. */
  reason: string;
  text: string;
  since: string;
  /** The words after `tiller` that answer it. */
  answer: string[];
  /** The answer is a text of its own, from standard input or `--file PATH`. */
  stdin?: true;
  /** The other way to settle it. */
  or?: string[];
};
export type InboxFile = { v: 1; seq: number; at: string; factory: string; rows: InboxRow[] };
/** The person's own words: read in full, and no limit holds them back. */
export const fromUser = (r: InboxRow): boolean => r.kind === 'message' || r.kind === 'answer';

/** The rows as text: id, reason, and the command that answers each. */
export const rowLines = (rows: InboxRow[], line: (args: string[]) => string): string[] =>
  rows.flatMap((r, i) => [`${i + 1}. ${r.id}`, `   ${r.reason} since ${r.since}`, `   ${r.text}`, `   answer: ${line(r.answer)}${r.stdin ? " <<'REPLY'" : ''}`, ...(r.stdin ? ['   (your text on the next lines, REPLY alone on the last; or --file PATH instead of the <<)'] : []), ...(r.or ? [`   ${r.kind === 'message' ? 'no answer needed' : 'or'}: ${line(r.or)}`] : [])]);

const NOTE = ['--note', 'WHAT YOU DID'];
/** A text of somebody else on one line, in quotes: it cannot pass for a row, a command or a rule. */
const quoted = (s: unknown): string => JSON.stringify(String(s ?? '')).replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** What holds a finished pull request and what to do about it, by the code the reader gives. */
const HELD: Record<string, (repo: string, n: string, head: string) => string> = {
  draft: (repo, n) => `it is a draft -> when it is finished: gh pr ready ${n} -R ${repo}`,
  hold_label: (repo, n) => `it has the label "hold" -> when it may be merged: gh pr edit ${n} -R ${repo} --remove-label hold`,
  blank_shop_pass_missing: (repo, n) => `it changes money and its body has no line "blank-shop: PASS" -> run the acceptance on a fresh empty shop, then add that line: gh pr edit ${n} -R ${repo}`,
  review_missing: (_r, _n, head) => `no write-time review for ${head} -> review the change (not its author), then write a comment with this first line: write-time review: OK ${head}`,
  checks_missing: (_r, _n, head) => `the check is not green on ${head} and nothing has started -> look at the runners, then run the checks again`,
  not_merged: (_r, _n, head) => `green on ${head} and nothing holds it, but it is not merged -> an open P0 card goes first, the merge failed (the page says so), or nothing merges here: look at the old merge timer and the setting outside.github.automerge.merge`,
};

/** Nobody's card: no worker is sent for it, so it is the coordinator's. */
const FOREIGN: typeof HELD = {
  not_clean: () => 'it conflicts with its base -> have its worker merge the base into the branch and push',
  checks_not_green: (_r, _n, head) => `red on ${head} -> have its worker push a fix, or run the job again when the machine or the network was at fault`,
};

/** A record that was written and still not read, or does not count, is told after this long. */
const RECORD_MS = 10 * 60_000;

/**
 * Where Tiller's own review of this head stands (jobs/review.ts). Undefined: Tiller starts none, the row is as without it.
 * `wait`: it is to come or runs, nobody is needed.
 */
function ownReview(log: Log, ref: string, head: string, kind: 'review' | 'shop'): 'wait' | { text: string; since: string } | undefined {
  const value = (of: string): { v: Record<string, unknown>; at: string } | undefined => {
    const r = log.one(`SELECT data -> 'value' AS v, at FROM event WHERE kind = 'reading' AND ref = ? ORDER BY pos DESC LIMIT 1`, of);
    return r ? { v: JSON.parse(String(r.v)) as Record<string, unknown>, at: String(r.at) } : undefined;
  };
  // a record on the pull request says it all, whoever wrote it
  // the record of a review says nothing about the empty shop
  if (!value('review:auto')?.v.on || (kind === 'review' && log.one(`SELECT 1 AS x FROM event WHERE kind = 'review' AND ref = ? AND data ->> 'head' = ?`, ref, head))) return undefined;
  const r = value(`${kind}:${ref}@${head}`);
  if (!r || r.v.state === 'running' || r.v.state === 'dropped') return 'wait';
  const report = r.v.report ? ` Report: ${String(r.v.report)}` : '';
  const [what, try_, ok, no] = kind === 'review'
    ? ['the review by Codex', 'review the change yourself (not its author)', `write-time review: OK ${head}`, `write-time review: NOT OK ${head}`]
    : ['the empty shop by Codex', 'try the change on a fresh empty shop yourself', `blank-shop: PASS ${head}`, `blank-shop: NOT OK ${head}`];
  if (r.v.state === 'not_ok') return { since: r.at, text: `${what} of ${head} says NOT OK.${report} -> check each finding; when one holds, write a comment with this first line: ${no}, and the findings; when none does: ${ok}` };
  if (r.v.state === 'failed') return { since: r.at, text: `${what} of ${head} failed: ${quoted(r.v.why)}.${report} -> repair what failed, or ${try_}, then write a comment with this first line: ${ok}` };
  if (Date.parse(String(log.one('SELECT now() AS t')?.t)) - Date.parse(r.at) < RECORD_MS) return 'wait';
  return { since: r.at, text: `Codex passed ${head} and Tiller wrote that on the pull request, but it does not count.${report} -> is the login of gh on this machine one of review_logins?` };
}

/** No row while this is undone: `answers` of a `message` of kind `done` names the row. */
const SETTLED = `NOT EXISTS (SELECT 1 FROM event d WHERE d.kind = 'message' AND d.data ->> 'kind' = 'done' AND d.data ->> 'answers' = `;

/** The person's messages first, then what is urgent, then the oldest. */
export function inboxRows(log: Log): InboxRow[] {
  const out: InboxRow[] = [];
  const told: InboxRow[] = [];
  const posts = log.derived('posts', ['message'], () => log.all(`SELECT m.ref, m.card, m.at, m.data ->> 'kind' AS kind, m.data ->> 'text' AS text, m.data ->> 'by' AS by FROM event m WHERE m.kind = 'message' AND m.data ->> 'kind' IN ('message', 'answer', 'comment')
    AND ${SETTLED} '${MESSAGE_ROW}' || m.ref) AND NOT EXISTS (SELECT 1 FROM event r WHERE r.kind = 'message' AND r.data ->> 'kind' = 'reply' AND r.data ->> 'answers' = m.ref) ORDER BY m.pos`));
  for (const p of posts) {
    const id = `${MESSAGE_ROW}${p.ref}`;
    // a part of Tiller that needs the coordinator says so with a message too; those are not the person's words
    if (p.by !== 'person' && p.by !== 'local') {
      told.push({ id, kind: 'worker', ...(p.card ? { item: String(p.card) } : {}), reason: 'tiller-says', text: String(p.text), since: String(p.at), answer: ['inbox', 'done', id, ...NOTE] });
      continue;
    }
    out.push({ id, kind: 'message', urgent: true, ...(p.card ? { item: String(p.card) } : {}), reason: 'user-message', text: `the user wrote on the page${p.card ? ` about ${p.card}` : ''} (${p.kind}): ${quoted(p.text)}`, since: String(p.at), answer: ['inbox', 'reply', id], stdin: true, or: ['inbox', 'done', id, '--note', 'WHY NO REPLY'] });
  }
  // a card stands still until this is settled: the answer may be "no"
  const answers = log.derived('answers to settle', ['question', 'answer', 'message'], () => log.all(`SELECT a.ref, a.at, a.data ->> 'text' AS text, a.data ->> 'by' AS by, q.card, q.data ->> 'text' AS asked, max(q.pos) AS pos FROM event a JOIN event q ON q.kind = 'question' AND q.ref = a.ref AND q.card <> '' AND q.data ->> 'kind' = 'answer'
    WHERE a.kind = 'answer' AND a.data ->> 'outcome' = 'answer' AND ${SETTLED} '${ANSWER_ROW}' || a.ref) GROUP BY a.ref ORDER BY a.pos`));
  for (const a of answers) {
    const id = `${ANSWER_ROW}${a.ref}`;
    const c = log.one('SELECT state, verify FROM card WHERE card = ?', a.card as string);
    const next = !c || c.state === 'done' || c.state === 'dropped' ? '' : c.verify ? `. Nothing starts on ${a.card} until this is settled` : `. ${a.card} has no Verify line, so no worker can start on it: give it one (card change ${a.card} --verify ..) when the work goes on`;
    out.push({ id, kind: 'answer', urgent: true, item: String(a.card), reason: 'user-answer', text: `the user answered the question of ${a.card}: ${quoted(a.text)} ${a.by === 'chat' ? 'in chat ' : ''}(asked: ${quoted(a.asked)})${next}`, since: String(a.at), answer: ['inbox', 'done', id, ...NOTE] });
  }
  const p0 = new Set(log.all(`SELECT card FROM field WHERE name = 'priority' AND value = 'P0'`).map((r) => r.card));
  const rest = told;
  // lit and nobody has it, or the time somebody gave for it has passed
  const alerts = log.all(`SELECT * FROM (SELECT ref, card, at, data ->> 'phase' AS phase, data ->> 'code' AS code, data ->> 'text' AS text, data ->> 'until' AS until, max(pos) AS pos FROM event WHERE kind = 'alert' GROUP BY ref) WHERE phase = 'lit' OR (phase = 'given' AND until < now())`);
  for (const a of alerts) {
    const since = String(a.phase === 'given' ? a.until : a.at);
    const item = a.card || /@(?:item:)?([A-Z][A-Z0-9]*-\d+)$/.exec(String(a.ref))?.[1];
    rest.push({ id: `alert:${a.ref}:${since}`, kind: 'alert', ...(a.code === 'production-down' ? { urgent: true as const } : {}), ...(item ? { item: String(item) } : {}), reason: String(a.code), text: String(a.text), since, answer: ['ack', String(a.ref), '--note', 'WHAT YOU DO ABOUT IT', '--eta', '30m'] });
  }
  // answered or merged since, and still on hold: nobody else would say so
  const held = log.all('SELECT * FROM still_held');
  for (const h of held) {
    rest.push({ id: `hold:${h.card}:${String(h.pos).slice(0, 24)}`, kind: 'wait', item: String(h.card), reason: 'wait-due', text: `${h.card}: it is still on hold (${quoted(h.value)}), older than the last answer or merge on it, and nobody starts: release it, or say again why it stays on hold`, since: String(h.at), answer: ['card', 'change', String(h.card), '--hold', 'none'], or: ['card', 'change', String(h.card), '--hold', 'WHY IT STAYS ON HOLD'] });
  }
  // a wait that is over, on a card no machine takes on by itself
  const queued = new Set(log.kept('SELECT card, role FROM queue').map((q) => q.card));
  for (const w of log.all(`SELECT w.card, w.until, w.check_at, w.note, w.pos FROM wait w JOIN card c ON c.card = w.card WHERE w.kind = 'wait' AND coalesce(w.until, w.check_at) <= now() AND c.state IN ('to_start', 'to_verify', 'to_merge')
      AND NOT EXISTS (SELECT 1 FROM lease l WHERE l.card = w.card AND l.end_pos IS NULL) AND NOT EXISTS (SELECT 1 FROM label l WHERE l.card = w.card AND l.label IN ('asked_you', 'answered', 'refused', 'stuck'))`)) {
    if (queued.has(w.card) || held.some((h) => h.card === w.card)) continue;
    rest.push({ id: `wait:${w.card}:${String(w.pos).slice(0, 24)}`, kind: 'wait', item: String(w.card), reason: 'wait-due', text: `${w.card}: ${w.until ? 'the time it waited for is there, and nothing goes on by itself' : 'what it waits for is still not there, and until then nobody starts'}${w.note ? `. Note: ${quoted(w.note)}` : ''}`, since: String(w.until ?? w.check_at), answer: ['wait', 'clear', String(w.card), ...NOTE] });
  }
  for (const p of log.all(`SELECT p.ref, p.repo, p.head, p.state, p.held, p.at, p.cards, (SELECT data ->> 'title' FROM event e WHERE e.pos = p.pos) AS title FROM pull p WHERE p.ref LIKE '%#%' AND p.state IN ('open', 'draft') AND (p.held <> '[]' OR p.state = 'draft') AND ${SETTLED} 'pr:' || p.ref || ':' || p.at)`)) {
    const cards = JSON.parse(String(p.cards)) as string[];
    // a draft of a worker that still works is not held by anybody
    if (cards.some((c) => log.one('SELECT 1 AS x FROM lease WHERE card = ? AND end_pos IS NULL', c))) continue;
    const words = cards.length ? HELD : { ...HELD, ...FOREIGN };
    const code = [...(JSON.parse(String(p.held)) as string[]), ...(p.state === 'draft' ? ['draft'] : [])].find((x) => words[x]);
    // a conflict and red checks go back to a worker by themselves
    if (!code) continue;
    const n = /#(\d+)$/.exec(String(p.ref))?.[1] ?? '';
    const kind = code === 'review_missing' ? 'review' : code === 'blank_shop_pass_missing' ? 'shop' : undefined;
    const own = kind ? ownReview(log, String(p.ref), String(p.head), kind) : undefined;
    if (own === 'wait') continue;
    // the end of a review is a row of its own, settled by itself
    const id = `pr:${p.ref}:${own?.since ?? p.at}`;
    if (own && log.one(`SELECT 1 AS x FROM event WHERE kind = 'message' AND data ->> 'kind' = 'done' AND data ->> 'answers' = ?`, id)) continue;
    rest.push({ id, kind: 'pull', ...(cards[0] ? { item: cards[0] } : {}), reason: 'pr-held', text: `${p.ref} ${quoted(p.title)} is not merged: ${own?.text ?? (words[code] as (typeof HELD)[string])(String(p.repo), n, String(p.head))}`, since: own?.since ?? String(p.at), answer: ['inbox', 'done', id, ...NOTE] });
  }
  // two verdicts in a row failed: no further builder by itself
  for (const f of log.all(`SELECT l.card, l.about, v.at, v.pos FROM label l JOIN event v ON v.pos = (SELECT max(x.pos) FROM event x WHERE x.kind = 'verdict' AND x.card = l.card) WHERE l.label = 'failed_often'`)) {
    rest.push({ id: `failed:${f.card}:${String(f.pos).slice(0, 24)}`, kind: 'wait', item: String(f.card), reason: 'failed-often', text: `${f.card}: it failed its check ${f.about} times in a row, and nobody starts: read what the verifiers found, change the text or the Verify line, or have it tried again as it is`, since: String(f.at), answer: ['card', 'retry', String(f.card)], or: ['card', 'change', String(f.card), '--text', 'WHAT THE NEXT BUILDER HAS TO KNOW'] });
  }
  // a repository without a remote: no timer merges there; what Tiller does not land itself, somebody lands
  const landing = new Map(toLand(log).map((p) => [`${p.card} ${p.ref}`, p]));
  for (const p of log.all(`SELECT p.ref, p.repo, p.head, p.at, c.card FROM card_pull p JOIN card c ON c.card = p.card AND c.state = 'to_merge' JOIN repo r ON r.repo = p.repo AND r.local = 1 WHERE p.state = 'open' AND ${SETTLED} 'pr:' || p.ref || ':' || p.head) ORDER BY p.at`)) {
    const own = landing.get(`${p.card} ${p.ref}`);
    if (own && own.tries < LAND_TRIES && !own.withheld) continue;
    const id = `pr:${p.ref}:${p.head}`;
    const tried = own && own.tries >= LAND_TRIES ? `. Tiller tried ${own.tries} times, the last said: ${quoted(own.output.slice(-300))}` : '';
    rest.push({ id, kind: 'pull', item: String(p.card), reason: 'waits-for-landing', text: `${p.card}: its worker finished and the branch ${String(p.ref).slice(String(p.repo).length + 1)} waits for landing in ${p.repo}${tried}`, since: String(p.at), answer: ['inbox', 'done', id, ...NOTE] });
  }
  for (const r of rest) if (r.item && p0.has(r.item)) r.urgent = true;
  return [...out, ...rest.sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1))];
}
