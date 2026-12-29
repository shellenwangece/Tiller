// The questions to the person: one queue for the question of a card, an acceptance, a release and what only they can do. A
// question can be put again with other words: it stays the same one, with a new revision. An answer is bound to what the
// person saw; one to a question that changed meanwhile is refused.
import { createHash } from 'node:crypto';
import { rulingLine } from '@tiller/protocol';
import { scrub } from '../effects/scrub.ts';
import { beforeAsking } from '../state/rulings.ts';
import type { Data, Stored } from '../contract/events.ts';
import type { Answer, Caller, Clock, Effects, Log, Questions } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { THEN } from './answers.ts';
import { cardOf, field, isText, no, noCard, ok, shownBy, type Body } from './cards.ts';
import { ANSWER_ROW } from './rows.ts';

type Decision = Shapes['decisions']['open'][number];
type Outcome = Data<'answer'>['outcome'];
const stable = (v: unknown): string => (v === null || typeof v !== 'object' ? (JSON.stringify(v) ?? 'null') : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(',')}}`);
/** Over all the person is shown to decide on. */
const hashOf = (q: Data<'question'>): string => createHash('sha256').update(stable({ kind: q.kind, text: q.text, options: q.options, about: q.about })).digest('hex');

type State = { ref: string; card: string; first: string; q: Stored<'question'>; revision: number; hash: string; answers: Stored<'answer'>[]; /** What ended the present revision. */ end?: Stored<'answer'> };

export class Asked implements Questions {
  constructor(private readonly log: Log) {}

  state(ref: string): State | undefined {
    const asked = this.log.events('question', { ref });
    const q = asked.at(-1);
    if (!q) return undefined;
    const answers = this.log.events('answer', { ref });
    const end = answers.find((a) => a.pos > q.pos && a.data.outcome !== 'defer');
    return { ref, card: q.card, first: asked[0]?.at as string, q, revision: asked.length, hash: hashOf(q.data), answers, ...(end ? { end } : {}) };
  }
  open(): State[] {
    return this.log.all('SELECT DISTINCT ref FROM open_question').flatMap((r) => this.state(String(r.ref)) ?? []);
  }
  /** The open question of a card, put by the coordinator. */
  ofCard(card: string): State | undefined {
    return this.open().filter((s) => s.card === card && s.q.data.kind === 'answer').at(-1);
  }
  ask(q: Data<'question'>, id: string, card = ''): void {
    const had = this.state(id);
    if (had && !had.end && had.hash === hashOf(q)) return;
    this.log.append({ kind: 'question', card, ref: id, data: q });
  }
  answer(id: string, a: Data<'answer'>, hash?: string): 'stored' | 'changed' | 'gone' {
    const s = this.state(id);
    if (a.key && s?.answers.some((x) => x.data.key === a.key)) return 'stored';
    if (!s || s.end) return 'gone';
    if (hash !== undefined && hash !== s.hash) return 'changed';
    this.log.append({ kind: 'answer', ref: id, data: a, ...(a.key ? { src: `answer:${id}:${a.key}` } : {}) });
    return 'stored';
  }
}

const OUTCOMES: Record<Decision['kind'], string[]> = { accept: ['approve', 'send_back', 'defer'], release: ['approve', 'send_back', 'defer'], playbook: ['approve', 'send_back', 'defer'], only_you: ['done_by_user', 'defer'], answer: ['answer', 'defer'], merge: ['approve', 'send_back', 'defer'] };
const LEADS_TO: Record<string, string> = { approve: 'accept.approve', send_back: 'accept.send_back', defer: 'defer', answer: 'answer.follow_up', done_by_user: 'only_you.done' };
const CARD_QUESTION = 'ask:';
/** A first choice that says the card passed: 通过, or 三项都通过. Not 不通过. */
export const PASSES = /^(\S{0,4}都)?通过$/;

/** Is the release the person's to start: nothing shuts it, and it does not go by itself, or waits for a click, or one that did has failed. */
export function releaseIsYours(pipeline: Shapes['cockpit.release_pipeline'], journey: Shapes['cockpit.release_journey']): boolean {
  if (pipeline?.gate?.blockers?.length !== 0) return false;
  return !journey?.versions?.auto || !!pipeline.taken_back || !!pipeline.waits_click ||pipeline.runs.find((r) => r.mode === 'live')?.outcome === 'failed';
}

export type AskDeps = { log: Log; clock: Clock; effects: Effects; asked: Asked; factory: () => string; /** See `releaseIsYours`. */ releasable: () => boolean };

export function questionPart({ log, clock, effects, asked, factory, releasable }: AskDeps) {
  const mode = (): 'live' | 'shadow' => (effects.mode === 'live' ? 'live' : 'shadow');

  function decision(s: State): Decision {
    const { data } = s.q;
    // an asker gives the record of the page in `about`: evidence, scenarios, target, version, scope, subject, title, kind
    const about = data.about as Partial<Decision>;
    const kind = about.kind ?? data.kind;
    const evidence = about.evidence ?? [];
    const blocked = evidence.filter((e) => e.status === 'gap' || (e.status === 'unknown' && !e.non_blocking)).map((e) => e.id);
    const later = s.answers.filter((a) => a.pos > s.q.pos && a.data.outcome === 'defer' && (a.data.until ?? '') > clock.now()).at(-1);
    const words = data.kind === 'answer' || data.kind === 'only_you' || data.kind === 'accept' || data.kind === 'merge' ?{ question: data.text, options: data.options } : {};
    return {
      ...words, ...about, id: s.ref, kind, factory: factory(), subject: about.subject ?? (s.card ? `item:${s.card}` : `setup:${s.ref}`), title: about.title ?? ((s.card && field(log, s.card, 'title')) || data.text), evidence,
      revision: s.revision, decision_hash: s.hash, raised_at: s.first, mode: s.ref.startsWith(CARD_QUESTION) ? 'live' : mode(), can_approve: ['accept', 'release', 'playbook', 'merge'].includes(kind) && !blocked.length, blocked_by: blocked, ...(later?.data.until ? { deferred_until: later.data.until } : {}),
    };
  }
  /** Of a card that is over nothing is asked any more. */
  const alive = (s: State): boolean => !s.card || !['done', 'dropped'].includes(cardOf(log, s.card)?.state ?? 'done');
  function decisions(): Shapes['decisions'] {
    const all = asked.open().filter(alive).map(decision).sort((a, b) => (a.raised_at < b.raised_at ? -1 : a.raised_at > b.raised_at ? 1 : a.id < b.id ? -1 : 1));
    // a release that cannot go, or that goes by itself, asks nothing of the person now: the page of the release says why
    const can = all.some((d) => d.kind === 'release') && releasable();
    const held = all.filter((d) => d.kind === 'release' && !can);
    const rest = all.filter((d) => !held.includes(d));
    const open = rest.filter((d) => !d.deferred_until);
    return { open, ...(held.length ? { held } : {}), deferred: rest.filter((d) => d.deferred_until).sort((a, b) => ((a.deferred_until as string) < (b.deferred_until as string) ? -1 : 1)), waiting: { v: open.length, at: clock.now() }, ...(open[0] ? { oldest_raised_at: open[0].raised_at } : {}) };
  }
  /** The one queue: what is asked, then the cards put aside for the person, then those that wait for somebody outside whom only he can chase. Oldest first. */
  function needsYou(): NonNullable<Shapes['cockpit.needs_you']> {
    const rows: NonNullable<Shapes['cockpit.needs_you']> = decisions().open.map((d) => ({ id: d.id, kind: 'decision', ...(d.subject.startsWith('item:') ? { item: d.subject.slice(5) } : {}), title: d.title, since: d.raised_at }));
    const has = new Set(rows.map((r) => r.item));
    // a hotfix at its gate waits for the person as well: only they let it into production
    for (const y of log.all(`SELECT card, at FROM for_you UNION ALL SELECT card, (SELECT max(p.at) FROM now_pull p WHERE p.ref = label.about) FROM label WHERE label = 'at_gate'`)) {
      const item = String(y.card);
      if (has.has(item)) continue;
      has.add(item);
      rows.push({ id: `item:${item}`, kind: 'you', item, title: field(log, item, 'title') || item, since: String(y.at) });
    }
    for (const w of log.all(`SELECT w.card, w.at FROM wait w JOIN card c ON c.card = w.card WHERE w.kind = 'wait' AND w.person IS NOT NULL AND w.person <> 'coordinator' AND c.state NOT IN ('done', 'to_release', 'dropped')`)) {
      const item = String(w.card);
      if (!has.has(item)) rows.push({ id: `item:${item}`, kind: 'outside', item, title: field(log, item, 'title') || item, since: String(w.at) });
    }
    return rows.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1));
  }

  const invalid = (error: string): Answer => ({ status: 422, body: { error } });
  /** One answer of the person, checked against the question as it stands now. */
  function resolve(b: Body, who: Caller): Answer {
    const { decision: id, outcome, revision, decision_hash: hash, idempotency_key: key } = b;
    if (!isText(id)) return invalid('decision is required');
    if (!isText(outcome) || !(outcome in LEADS_TO)) return invalid(`outcome is one of ${Object.keys(LEADS_TO).join(', ')}`);
    if (!Number.isInteger(revision)) return invalid('revision is required');
    if (!isText(hash)) return invalid('decision_hash is required');
    if (!isText(key) || key.length > 200) return invalid('idempotency_key is required');
    const text = typeof b.text === 'string' ? scrub(b.text.trim()).text.slice(0, 4000) : '';
    const s = asked.state(id);
    if (!s) return no(404, 'no_such_decision', 'no such decision');
    const had = s.answers.find((a) => a.data.key === key);
    if (had) return { status: 200, body: { destination: LEADS_TO[had.data.outcome] ?? 'defer', mode: mode(), replay: true } };
    const d = decision(s);
    if (outcome === 'approve' && d.kind === 'release') return no(409, 'use_release_start', 'a release is approved with the passphrase');
    if (s.end) return s.end.data.outcome === 'withdrawn' ? no(409, 'stale', 'the decision is no longer open') : no(409, 'already_resolved', 'answered already', { outcome: s.end.data.outcome, by: shownBy(s.end.data.by) });
    if (!alive(s)) return no(409, 'stale', 'the decision is no longer open');
    if (revision !== s.revision || hash !== s.hash) return no(409, 'stale', `current revision ${s.revision}`);
    if (!OUTCOMES[d.kind].includes(outcome)) return no(422, 'invalid', `${outcome} is not an outcome of ${d.kind}`);
    if (outcome === 'send_back' && (!isText(b.reason) || !text)) return no(422, 'invalid', 'send back needs a reason and a text');
    if (outcome === 'answer' && !text) return no(422, 'invalid', 'an answer needs a text');
    const until = isText(b.until) && Number.isFinite(Date.parse(b.until)) ? new Date(b.until).toISOString() : '';
    if (outcome === 'defer' && until <= clock.now()) return no(422, 'invalid', 'defer needs a time in the future');
    if (outcome === 'approve' && d.blocked_by.length) return no(409, 'gaps_open', 'something is still open', { rows: d.blocked_by });
    log.alone(() => {
      const said = outcome === 'send_back' ? `${String(b.reason)}: ${text}` : text;
      asked.answer(id, { by: who.by, outcome: (outcome === 'done_by_user' ? 'answer' : outcome) as Outcome, text: said, key, ...(until ? { until } : {}) }, hash);
      if (d.kind !== 'accept' || !s.card) return;
      if (outcome === 'send_back') log.append({ kind: 'sent_back', card: s.card, data: { by: who.by, reason: said } });
      const merges = log.all('SELECT merge_sha FROM merged WHERE card = ?', s.card).map((m) => String(m.merge_sha));
      if (outcome === 'approve') log.append({ kind: 'verdict', card: s.card, ref: id, data: { merges, verify: field(log, s.card, 'verify'), pass: true, runner: 'person', clauses: [], ...(d.target ? { env: d.target.env } : {}) } });
    });
    const leads = (s.q.data.about.consequence as Record<string, string> | undefined)?.[outcome] ?? LEADS_TO[outcome];
    return { status: 200, body: { destination: leads, mode: d.mode, replay: false } };
  }

  // ---- the coordinator puts the question of a card, takes it back, or writes down what the person said in chat ----

  function askUser(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    if (!isText(b.request)) return no(422, 'invalid', 'request (an idempotency key) is required');
    const text = isText(b.question) ? scrub(b.question.trim()).text : '';
    if (!text) return no(422, 'invalid', 'a question is required: one, in plain words');
    if (text.length > 1000) return no(422, 'invalid', `the question has ${text.length} characters, the most is 1000: ask one thing, in short`);
    const options = Array.isArray(b.options) ? b.options.map((o) => scrub(String(o).trim()).text).filter(Boolean) : [];
    if (options.length === 1 || options.length > 6 || new Set(options).size !== options.length) return no(422, 'invalid', 'the choices are 2 to 6 different texts, or none');
    if (options.some((o) => o.length > 200)) return no(422, 'invalid', 'a choice has at most 200 characters');
    if (c.state === 'done' || c.state === 'dropped') return no(409, 'closed', `${c.card} is ${c.state}: nothing on it waits for an answer`);
    // what each choice leads to, said before the user chooses (answers.ts)
    const then = Array.isArray(b.then) ? b.then.map((t) => String(t).trim()) : undefined;
    if (then && (b.kind === 'accept' || then.length !== options.length || then.some((t) => !(THEN as readonly string[]).includes(t)))) return no(422, 'invalid', `then has one of ${THEN.join(', ')} for each choice, and none for a card to be judged`);
    // asked as a plain question, the person's 通过 would accept nothing and the card would wait for somebody to say it again
    if (b.kind !== 'accept' && PASSES.test(options[0] ?? '')) return no(422, 'invalid', `a choice "${options[0]}" asks the user to pass the card: ask it with --kind accept, so that their click is the verdict`);
    const src = `question:${c.card}:${b.request}`;
    const open = asked.ofCard(c.card);
    // 'accept': the person judges the card; 通过 is its verdict, 打回 sends it back
    const data = { kind: b.kind === 'accept' ? ('accept' as const) : ('answer' as const), by: who.by, text, options, about: then ? { then } : {} };
    if (log.one('SELECT 1 AS x FROM event WHERE src = ?', src) || (open && open.hash === hashOf(data))) return ok({ item: c.card, asked: 'same' });
    // what the user decided before is read first: a question one of these answers is not asked. A card to be judged is no such question
    const before = data.kind === 'accept' || isText(b.not_decided) ? [] : beforeAsking(log, c.card, [field(log, c.card, 'title'), text, ...options].join('\n'));
    if (before.length) return no(409, 'decided', `not asked yet. The user decided before:\n${before.map(rulingLine).join('\n')}\nIf one of these, or a principle among them, gives the answer, go by it and do not ask (tiller decision link D-n --cards ${c.card}). If not, ask again with --not-decided 'why none answers it'`);
    const n = Number(log.one(`SELECT count(DISTINCT ref) AS n FROM event WHERE kind = 'question' AND card = ? AND ref LIKE '${CARD_QUESTION}%'`, c.card)?.n ?? 0);
    log.append({ kind: 'question', card: c.card, ref: open?.ref ?? `${CARD_QUESTION}${c.card}:q${n + 1}`, data, src });
    return ok({ item: c.card, asked: open ? 'reworded' : 'new' });
  }
  const none = (card: string): Answer => no(409, 'no_question', `${card} has no open question: put one with tiller card ask ${card} --question TEXT`);
  function withdraw(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    if (!isText(b.request)) return no(422, 'invalid', 'request (an idempotency key) is required');
    if (log.one(`SELECT 1 AS x FROM event WHERE src LIKE 'answer:%' AND data ->> 'key' = ?`, b.request)) return ok({ item: c.card });
    const s = asked.ofCard(c.card);
    if (!s) return none(c.card);
    asked.answer(s.ref, { by: who.by, outcome: 'withdrawn', text: '', key: b.request });
    return ok({ item: c.card });
  }
  function record(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    if (!isText(b.request)) return no(422, 'invalid', 'request (an idempotency key) is required');
    if (b.go_on !== undefined && typeof b.go_on !== 'boolean') return no(422, 'invalid', 'go_on is true or false');
    if (!isText(b.text)) return no(422, 'invalid', 'the answer is required, in the words of the user');
    if (b.text.length > 4000) return no(422, 'invalid', `the answer has ${b.text.length} characters, the most is 4000`);
    const before = log.one(`SELECT ref FROM event WHERE kind = 'answer' AND data ->> 'key' = ?`, b.request)?.ref;
    const ref = before === undefined ? asked.ofCard(c.card)?.ref : String(before);
    if (!ref) return none(c.card);
    // `chat`: the person said it there and the coordinator typed it
    const { text, request, go_on } = { text: scrub(b.text.trim()).text, request: b.request, go_on: b.go_on === true };
    log.alone(() => {
      asked.answer(ref, { by: 'chat', outcome: 'answer', text, key: request });
      // what a worker stopped for is answered: the card no longer waits for the coordinator
      if (go_on && log.one(`SELECT 1 AS n FROM wait WHERE card = ? AND kind = 'wait' AND person = 'coordinator'`, c.card)) log.append({ kind: 'wait_end', card: c.card, data: { by: who.by } });
      if (go_on) log.append({ kind: 'message', card: c.card, ref: `done-${ANSWER_ROW}${ref}`, data: { by: who.by, kind: 'done', text: 'goes on, as the user said in chat', answers: `${ANSWER_ROW}${ref}` }, src: `settled:${ANSWER_ROW}${ref}` });
    });
    return ok({ item: c.card, row: `${ANSWER_ROW}${ref}`, settled: go_on });
  }

  // ---- the other buttons of a release or an acceptance ----

  const release = (b: Body): { s: State; d: Decision } | Answer => {
    if (!isText(b.decision) || typeof b.revision !== 'number') return invalid('decision and revision are required');
    const s = asked.state(b.decision);
    const d = s && !s.end ? decision(s) : undefined;
    if (!s || !d || d.kind !== 'release') return no(404, 'no_such_decision', 'no such release');
    return b.revision === s.revision ? { s, d } : no(409, 'stale', `current revision ${s.revision}`);
  };
  /** One commit without a card, accepted by name. */
  function acceptChange(b: Body, who: Caller): Answer {
    if (!isText(b.commit) || !/^[0-9a-f]{7,64}$/.test(b.commit)) return invalid('commit is required');
    const r = release(b);
    if ('status' in r) return r;
    const { commit } = b;
    if (!(r.d.scope?.changes ?? []).some((x) => x.commit === commit && x.attributed_to === 'none')) return no(422, 'invalid', 'no such change without a card');
    log.append({ kind: 'answer', ref: `${r.s.ref}:change:${commit}`, data: { by: who.by, outcome: 'approve', text: commit }, src: `accept_change:${commit}` });
    return { status: 200, body: { accepted: commit } };
  }
  /** "Make a version without these changes": a card with that order. */
  function cleanCandidate(b: Body, newCard: (text: string, title: string, key: string) => string): Answer {
    const r = release(b);
    if ('status' in r) return r;
    const changes = r.d.scope?.changes ?? [];
    const out = changes.filter((c) => !c.approved).map((c) => c.commit.slice(0, 7));
    if (!out.length) return no(422, 'invalid', 'the scope is clean');
    if (mode() === 'shadow') return { status: 200, body: { mode: 'shadow' } };
    const version = r.d.version?.slice(0, 7) ?? '';
    const keep = changes.filter((c) => c.approved).map((c) => c.commit.slice(0, 7)).join(' ') || 'none';
    const item = newCard(`Build a release candidate forward from ${r.d.base} with only the accepted changes (${keep}). Leave out: ${out.join(' ')}. Do not revert on top of ${version}.`, `做一个不含 ${out.length} 处未批准改动的版本`, `CLEAN-${version}`);
    return { status: 200, body: { mode: 'live', item } };
  }
  /** The button beside an open row of evidence: run the checks again. */
  async function closeGap(b: Body): Promise<Answer> {
    if (!isText(b.decision) || !isText(b.row)) return invalid('decision and row are required');
    const s = asked.state(b.decision);
    const row = s && !s.end ? decision(s).evidence.find((e) => e.id === b.row) : undefined;
    if (!s || !row?.close_with) return no(404, 'no_such_row', 'nothing to do for this row');
    const r = await effects.ask('run.repeat', `close_gap:${s.ref}:${s.revision}:${row.id}`, { command: row.close_with.command, sha: row.as_of ?? null }, s.card || undefined);
    const status = r.phase === 'withheld' ? 'suppressed' : r.phase === 'done' ? 'completed' : r.phase === 'unsure' ? 'unverified' : 'failed';
    return { status: 200, body: { mode: mode(), status, ...(status === 'suppressed' ? { would_have: row.close_with.command } : status === 'failed' ? { error: String(r.result.error ?? 'failed') } : {}) } };
  }
  return { decisions, needsYou, resolve, askUser, withdraw, record, acceptChange, cleanCandidate, closeGap };
}
