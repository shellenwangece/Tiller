// What a person or the coordinator does to a card or a goal: new, changed, sent back, dropped, waiting, put in order. Each
// is one or a few events in one step. There is no command that sets a state: a state follows from the events.
import { calendarWait, splitVerify } from '@tiller/protocol';
import { fullModel } from '../work/claude.ts';
import type { CardRow } from '../contract/states.ts';
import type { EventIn } from '../contract/events.ts';
import type { Answer, Attempts, Caller, Clock, Log, Settings } from '../contract/ports.ts';
import { scrub } from '../effects/scrub.ts';
import { boardOf, startable } from '../state/decide.ts';

export type Body = Record<string, unknown>;
export const ok = (body: Record<string, unknown>): Answer => ({ status: 200, body: { ok: true, ...body } });
export const no = (status: number, code: string, error: string, more: Record<string, unknown> = {}): Answer => ({ status, body: { code, error, ...more } });
const bad = (error: string): Answer => no(422, 'invalid', error);
/** What the pages call the person at this machine. */
export const shownBy = (by: string): string => (by === 'person' || by === 'chat' ? 'local' : by);
export const isText = (x: unknown): x is string => typeof x === 'string' && x.trim() !== '';

export const field = (log: Log, card: string, name: string): string => String(log.one('SELECT value FROM field WHERE card = ? AND name = ?', card, name)?.value ?? '');
export const cardOf = (log: Log, card: unknown): CardRow | undefined => (typeof card === 'string' ? (log.one('SELECT * FROM card WHERE card = ?', card) as CardRow | undefined) : undefined);
/** The card a request already made, when it comes a second time. */
const madeBy = (log: Log, src: string): string | undefined => log.one('SELECT card FROM event WHERE src = ?', src)?.card as string | undefined;
export const listOf = (json: string): string[] => {
  try {
    const v = JSON.parse(json || '[]') as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** What to say about a card nobody knows: how a key is written, and the one that is meant when only its case is wrong. */
export function noCard(log: Log, key: unknown): Answer {
  const near = log.one('SELECT card FROM card WHERE lower(card) = lower(?)', String(key ?? '').trim())?.card ?? undefined;
  const last = log.one('SELECT card FROM card ORDER BY created DESC LIMIT 1')?.card;
  return bad(`no card "${String(key ?? '')}": ${near ? `write ${near}` : `write its key as the page shows it${last ? `, like ${last}` : ''}`}`);
}

type Goal = { key: string; rank: number; title: string; archived: boolean };
function goalsOf(log: Log): Goal[] {
  const rows = log.all(`SELECT c.card AS key, (SELECT value FROM field f WHERE f.card = c.card AND f.name = 'rank') AS rank, (SELECT value FROM field f WHERE f.card = c.card AND f.name = 'title') AS title,
    (SELECT value FROM field f WHERE f.card = c.card AND f.name = 'archived') AS archived FROM event c WHERE c.kind = 'card' AND c.data ->> 'kind' = 'goal' GROUP BY c.card`);
  return rows.map((r) => ({ key: String(r.key), rank: Number(r.rank ?? 0), title: String(r.title ?? ''), archived: Number(r.archived ?? 0) === 1 })).sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9) || (a.key < b.key ? -1 : 1));
}

const FIELDS = ['priority', 'goal', 'labels', 'depends_on', 'deploy', 'repo', 'hold', 'model'] as const;
type Write = { name: (typeof FIELDS)[number] | 'verify'; value: string | string[] | null };
/** A Verify line is something to check today: one that waits for days to pass is not taken. */
function waits(verify: string): Answer | undefined {
  const hit = calendarWait(verify);
  return hit ? bad(`a Verify line must not wait on the calendar ("${hit}"): say how to check it today (run it N times now, replay recorded logs, run the job by hand, inject the fault)`) : undefined;
}
const words = (x: unknown): x is string[] => Array.isArray(x) && x.every(isText);

/** The fields a body sets, checked in one place for a new card and for a change; or what is wrong and what to write instead. */
function fields(log: Log, s: Settings, b: Body, who: Caller, on?: string): Write[] | Answer {
  const out: Write[] = [];
  if (b.priority !== undefined) {
    if (typeof b.priority !== 'string' || !/^P[0-3]$/.test(b.priority)) return bad('priority is P0, P1, P2 or P3');
    out.push({ name: 'priority', value: b.priority });
  }
  if (b.goal !== undefined) {
    const goals = goalsOf(log);
    if (typeof b.goal !== 'string' || (b.goal && !goals.some((g) => g.key === b.goal))) return bad(`no goal "${String(b.goal)}": goal is a goal key (${goals.filter((g) => !g.archived).map((g) => g.key).join(', ')}), or empty for none`);
    out.push({ name: 'goal', value: b.goal });
  }
  if (b.labels !== undefined) {
    if (!words(b.labels)) return bad('labels is a list of words');
    out.push({ name: 'labels', value: b.labels.map((x) => x.trim()) });
  }
  if (b.depends_on !== undefined) {
    if (!words(b.depends_on)) return bad('depends_on is a list of other card keys');
    const unknown = b.depends_on.find((k) => !cardOf(log, k));
    if (unknown !== undefined) return noCard(log, unknown);
    if (on && b.depends_on.includes(on)) return bad(`depends_on is a list of other card keys: ${on} cannot wait for itself`);
    // A card that waits stands still while slots are free, and cards were chained only to keep two workers off the same
    // files (REQ-710 to 714, 12-24): the coordinator says what this one takes over from the other.
    if (b.depends_on.length && who.from === 'cli' && !who.token && !isText(b.depends_why)) return no(409, 'say_why', 'a card waits for another only when it needs what that one makes: say what with --depends-why TEXT. Touching the same files is no reason, leave --depends-on out then');
    out.push({ name: 'depends_on', value: b.depends_on });
  }
  if (b.deploy !== undefined) {
    if (b.deploy !== 'none' && b.deploy !== '') return bad('deploy is none (no test deploy needed), or empty');
    if (b.deploy || (on && field(log, on, 'deploy'))) out.push({ name: 'deploy', value: b.deploy || null });
  }
  if (b.hold !== undefined) {
    if (typeof b.hold !== 'string' || b.hold.length > 200) return bad('hold is why no builder may start on it, in up to 200 characters, or none');
    const why = b.hold.trim();
    // an empty variable of a shell must not release a card, and these words would hold nothing
    if (['', '0', 'false'].includes(why)) return bad(`hold '${why}' says nothing: say why no builder may start on it, or none to release it`);
    out.push({ name: 'hold', value: why === 'none' ? null : why });
  }
  if (b.model !== undefined) {
    const model = typeof b.model === 'string' ? b.model.trim() : '';
    if (model !== 'none' && !fullModel(model)) return bad('model is a full name like claude-opus-5-6, or none for the model of the tool');
    // what a card costs is not the choice of the one who works on it
    if (who.token) return no(409, 'no_right', 'an agent does not choose the model of a card');
    if (model !== 'none' || (on && field(log, on, 'model'))) out.push({ name: 'model', value: model === 'none' ? null : model });
  }
  if (b.repo !== undefined) {
    const hit = s.repos.find((r) => typeof b.repo === 'string' && [r.id, ...r.aliases].some((x) => x.toLowerCase() === (b.repo as string).trim().toLowerCase()));
    if (!hit) return bad(`no repository "${String(b.repo)}": repo is ${s.repos.map((r) => r.aliases[0] ?? r.id).join(', ') || 'one of settings.json, which lists none'}`);
    out.push({ name: 'repo', value: hit.aliases[0] ?? hit.id });
  }
  return out;
}

export type CardDeps = { log: Log; clock: Clock; settings: Settings; attempts: Attempts; live: () => boolean; /** `drive` or `observe`, as switched now. */ mode: () => string; /** Will a script accept this card? The part that verifies says it. */ outlook: (card: string) => Promise<Body> };

export function cardCommands(d: CardDeps) {
  const { log, clock, settings } = d;
  const by = (who: Caller): string => who.by;
  const put = (card: string, name: string, value: Write['value'] | number | boolean, who: Caller, src?: string): EventIn => ({ kind: 'field', card, ref: name, data: { value, by: by(who) }, ...(src ? { src } : {}) }) as EventIn;

  async function newCard(b: Body, who: Caller): Promise<Answer> {
    if (!isText(b.text)) return bad('text is required');
    if (b.intent !== 'dispatch' && b.intent !== 'note') return bad('intent is dispatch or note');
    if (!isText(b.request)) return bad('request (an idempotency key) is required');
    const verify = splitVerify(typeof b.done_when === 'string' ? scrub(b.done_when).text : '').join('\n');
    // the page's dialog asks for it as its next step; a terminal has no next step
    if (who.from === 'cli' && !verify) return bad('a card needs a Verify line: what must hold when it is done, one clause per line or ;');
    const late = waits(verify);
    if (late) return late;
    const set = fields(log, settings, b, who);
    if (!Array.isArray(set)) return set;
    const src = `new_item:${b.request}`;
    const text = scrub(b.text.trim()).text;
    const title = text.split('\n')[0]?.trim() ?? '';
    const card = log.alone(() => {
      const had = madeBy(log, src);
      if (had) return had;
      const own = settings.front.key_prefix;
      const prefix = (typeof own === 'string' ? own : (settings.factory.split(/[^A-Za-z0-9]/).find(Boolean) ?? 'T')).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'T';
      const n = Number(log.one(`SELECT max(cast(substr(card, ?) AS INTEGER)) AS n FROM event WHERE kind = 'card' AND card GLOB ?`, prefix.length + 2, `${prefix}-[0-9]*`)?.n ?? 0);
      const key = `${prefix}-${n + 1}`;
      log.append({ kind: 'card', card: key, data: { by: by(who) }, src }, put(key, 'title', title, who), put(key, 'text', text, who), put(key, 'source', who.from === 'browser' ? 'user' : 'coordinator', who), ...(b.intent === 'note' ? [put(key, 'intent', 'note', who)] : []),...(verify ? [put(key, 'verify', verify, who)] : []), ...set.map((w) => put(key, w.name, w.value, who)));
      return key;
    });
    // without a Verify line it is not in the queue yet, and the answer says what it needs
    const held = !!verify && !startable(boardOf({ log, settings, attempts: d.attempts })).some((n) => n.card === card);
    const dispatch = b.intent === 'note' ? 'noted' : d.mode() !== 'drive' ? 'observe' : !d.live() ? 'shadow' : held ? 'held' : 'queued';
    return ok({ item: card, title, dispatch, needs: verify ? [] : ['scenarios'], ...(await d.outlook(card)) });
  }

  async function edit(b: Body, who: Caller): Promise<Answer> {
    if (!cardOf(log, b.item)) return noCard(log, b.item);
    const other = Object.keys(b).find((k) => !['item', 'request', 'acceptance', 'depends_why', ...FIELDS].includes(k));
    if (other !== undefined) return bad(`${other} cannot be changed: only ${FIELDS.join(', ')} and acceptance can. A state is never set, it follows from what happened`);
    const card = b.item as string;
    const set = fields(log, settings, b, who, card);
    if (!Array.isArray(set)) return set;
    if (b.acceptance !== undefined) {
      const verify = splitVerify(scrub(String(b.acceptance)).text).join('\n');
      if (!verify) return bad('acceptance needs at least one clause: what must hold when the card is done, one per line or ;');
      const late = waits(verify);
      if (late) return late;
      set.push({ name: 'verify', value: verify });
    }
    if (who.token && b.hold !== undefined) return no(409, 'no_right', 'an agent does not put a card on hold or take it off');
    // the same hold said again is a new word on it: it counts from now
    // (a release is also a new word on a hold that is in dispute, whichever of the two words arrived last)
    const changed = set.filter((w) => (w.name === 'hold' && (w.value || log.one('SELECT 1 AS x FROM now_hold WHERE card = ?', card))) || field(log, card, w.name) !== (Array.isArray(w.value) ? JSON.stringify(w.value) : (w.value ?? '')));
    // its worker sits in a worktree of the repository it was started for
    if (changed.some((w) => w.name === 'repo') && log.one('SELECT 1 AS x FROM lease WHERE card = ? AND end_pos IS NULL', card)) return no(409, 'running', `${card} has a running worker in another repository: stop it first`);
    if (changed.length) log.append(...changed.map((w) => put(card, w.name, w.value, who)));
    return ok({ item: card, changed: changed.map((w) => (w.name === 'verify' ? 'acceptance' : w.name)), ...(changed.length ? await d.outlook(card) : {}) });
  }

  function doneWhen(b: Body, who: Caller): Answer {
    if (!isText(b.item) || !isText(b.done_when) || !isText(b.request)) return bad('item, done_when and request are required');
    if (!cardOf(log, b.item)) return noCard(log, b.item);
    const verify = splitVerify(scrub(b.done_when).text).join('\n');
    const late = waits(verify);
    if (late) return late;
    log.append(put(b.item, 'verify', verify, who, `done_when:${b.request}`));
    return ok({ item: b.item });
  }

  /** Starts a new round, with new tries. A card that waits or is at work goes back by a verdict, a review or red checks, not by hand. */
  /** Tiller stops after three runs that gave nothing. A retry starts that count again: for when what stood in the way is gone. */
  function retry(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    // "go again" also ends the wait its stopped worker left for the coordinator: else it shows as stuck for good (REQ-717)
    const held = log.one(`SELECT kind, data ->> 'person' AS person FROM event WHERE card = ? AND kind IN ('wait', 'wait_end') ORDER BY pos DESC LIMIT 1`, c.card);
    log.append(put(c.card, 'retry', Date.now(), who), ...(held?.kind === 'wait' && held.person === 'coordinator' ? [{ kind: 'wait_end' as const, card: c.card, data: { by: by(who) } }] : []));
    return ok({ item: c.card });
  }
  function reopen(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    if (!isText(b.reason)) return bad('a reason is required');
    if (!isText(b.request)) return bad('request (an idempotency key) is required');
    const src = `reopen:${c.card}:${b.request}`;
    if (madeBy(log, src)) return ok({ item: c.card, round: c.round });
    if (c.state === 'dropped') return no(409, 'dropped', `${c.card} was dropped, and a dropped card stays closed: make a new card for the work`);
    // nobody goes on with one that stopped after its tries, nor with one whose pull request was refused and that nobody took up
    const stands = c.state === 'to_start' && log.one(`SELECT 1 AS x FROM label WHERE card = ? AND label IN ('stuck', 'refused')`, c.card);
    if (c.state !== 'done' && c.state !== 'to_release' && !stands) return no(409, 'not_done', `${c.card} is not done, so there is nothing to reopen: change the card instead`);
    log.append({ kind: 'sent_back', card: c.card, data: { by: by(who), reason: b.reason.trim() }, src });
    return ok({ item: c.card, round: c.round + 1 });
  }

  /** Gives a card up, then stops its worker: in this order, since a dropped card is not started again. */
  async function drop(b: Body, who: Caller): Promise<Answer> {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    if (!isText(b.reason)) return bad('a reason is required');
    if (!isText(b.request)) return bad('request (an idempotency key) is required');
    const src = `drop:${c.card}:${b.request}`;
    if (!madeBy(log, src)) {
      if (c.state === 'done' || c.state === 'to_release') return no(409, 'done', `${c.card} is done: reopen it if it is wrong`);
      if (c.state === 'dropped') return no(409, 'dropped', `${c.card} is dropped already`);
      if (c.merges > 0) return no(409, 'merged', `${c.card} is merged: a drop would pass its acceptance by. Accept it (tiller verify check ${c.card} says what is missing)`);
      log.append({ kind: 'dropped', card: c.card, data: { by: by(who), reason: b.reason.trim() }, src });
    }
    const open = log.all(`SELECT attempt FROM lease WHERE card = ? AND end_pos IS NULL AND role <> 'person'`, c.card);
    if (!open.length) return ok({ item: c.card });
    // the drop is stored: whatever comes of the stop is told, and is no error
    try {
      for (const l of open) await d.attempts.stop(String(l.attempt), by(who));
      return ok({ item: c.card, worker: { stopped: d.live(), why: 'told to stop' } });
    } catch (e) {
      return ok({ item: c.card, worker: { stopped: false, why: e instanceof Error ? e.message : String(e) } });
    }
  }

  // ---- waits: until a time. One on a pull request, a run or a deploy holds until that is there (`waitsThatEnd`) or somebody clears it. ----

  const WAIT_ON = 'time:ISO|pr:N|ci:ID|deploy:SHA|deploy-prod:SHA';
  /** After so long the coordinator hears that what a card waits for is still not there. */
  const LOOK_MS = 90 * 60_000;
  const time = (x: unknown): string | undefined => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})?$/.test(x) && !Number.isNaN(Date.parse(x)) ? new Date(x).toISOString() : undefined);
  function wait(b: Body, who: Caller): Answer {
    const c = cardOf(log, b.item);
    if (!c) return noCard(log, b.item);
    const action = b.action ?? 'set';
    const note = typeof b.note === 'string' ? b.note.trim() : '';
    if (note.length > 200) return bad('note is at most 200 characters');
    if (action === 'clear') {
      log.append({ kind: 'wait_end', card: c.card, data: { by: by(who) } });
      return ok({ item: c.card, wait: 'cleared' });
    }
    if (action !== 'set') return bad('action is set or clear');
    const [kind = '', ...rest] = String(b.on ?? '').split(':');
    const ref = rest.join(':').trim();
    if (!['time', 'pr', 'ci', 'deploy', 'deploy-prod', 'none'].includes(kind) || (kind !== 'none' && !ref)) return bad(`on is ${WAIT_ON}`);
    if (kind === 'time' && !time(ref)) return bad(`time needs an ISO time, got "${ref}"`);
    if (b.check_at !== undefined && b.check_at !== '' && !time(b.check_at)) return bad('check_at is an ISO time');
    // it reads like "hold" and would hold nothing
    if (kind === 'none' && !time(b.check_at)) return bad(`nothing would end a wait on "none": name the time with --on time:ISO (a far one holds the card until \`wait clear\`), or what it waits for: ${WAIT_ON}`);
    if (c.state === 'done' || c.state === 'dropped') return no(409, 'closed', `${c.card} is closed`);
    const timed = kind === 'time' || kind === 'none';
    const check_at = time(b.check_at) ?? time(ref) ?? new Date(Date.parse(clock.now()) + LOOK_MS).toISOString();
    log.append({ kind: 'wait', card: c.card, data: { by: by(who), ...(timed ? { until: check_at } : {}), check_at, note: timed ? note : `[${kind}:${ref}] ${note}`.trim() } });
    return ok({ item: c.card, wait: 'set', check_at });
  }

  // ---- goals ----

  const goal = (key: unknown): string | undefined => goalsOf(log).find((g) => g.key === key)?.key;
  function order(keys: unknown, who: Caller): Answer {
    const all = goalsOf(log);
    const wrong = 'order is a list of goal keys';
    if (!Array.isArray(keys) || !keys.length) return bad(wrong);
    const unknown = keys.find((k) => !all.some((g) => g.key === k));
    if (unknown !== undefined) return bad(`${wrong}: there is no goal "${String(unknown)}"`);
    const twice = keys.find((k, i) => keys.indexOf(k) !== i);
    if (twice !== undefined) return bad(`${wrong}: "${String(twice)}" is in it twice`);
    const rank = new Map(all.map((g) => [g.key, g.rank]));
    const set = (keys as string[]).flatMap((k, i) => (rank.get(k) === i + 1 ? [] : [put(k, 'rank', i + 1, who)]));
    log.append(...set);
    return ok({ changed: set.length });
  }
  function newGoal(b: Body, who: Caller): Answer {
    if (!isText(b.title) || !isText(b.request)) return bad('title and request are required');
    const { title, request } = { title: b.title.trim(), request: `goal_new:${b.request}` };
    return log.alone(() => {
      const had = madeBy(log, request);
      if (had) return ok({ goal: had });
      const all = goalsOf(log);
      const n = Math.max(0, ...all.map((g) => Number(/^G-(\d+)$/.exec(g.key)?.[1] ?? 0))) + 1;
      const key = `G-${String(n).padStart(2, '0')}`;
      const first = b.first === true;
      log.append({ kind: 'card', card: key, data: { by: by(who), kind: 'goal' }, src: request }, put(key, 'title', title, who), put(key, 'done_when', typeof b.done_when === 'string' ? b.done_when.trim() : '', who),
        put(key, 'rank', first ? 1 : Math.max(0, ...all.map((g) => g.rank)) + 1, who), ...(first ? all.filter((g) => g.rank).map((g) => put(g.key, 'rank', g.rank + 1, who)) : []));
      return ok({ goal: key });
    });
  }
  const onGoal = (check: (b: Body) => boolean, wrong: string, set: (key: string, b: Body, who: Caller) => [EventIn[], Body]) => (b: Body, who: Caller): Answer => {
    const key = goal(b.goal);
    if (!key || !check(b)) return bad(wrong);
    const [events, said] = set(key, b, who);
    log.append(...events);
    return ok({ goal: key, ...said });
  };

  return {
    'drive/new_item': newCard,
    'drive/edit_item': edit,
    'drive/done_when': doneWhen,
    'drive/reopen_item': reopen,
    'drive/retry_item': retry,
    'drive/drop_item': drop,
    'drive/wait': wait,
    'drive/goal_new': newGoal,
    'drive/goal_order': (b: Body, who: Caller) => order(b.order, who),
    'drive/goal_first': (b: Body, who: Caller) => (Array.isArray(b.goals) && b.goals.length ? order([...b.goals, ...goalsOf(log).map((g) => g.key).filter((k) => !(b.goals as unknown[]).includes(k))], who) : bad('goals is a list of goal keys')),
    // `archived` set to false by a person also keeps it open when all its cards are done
    'drive/goal_reopen': onGoal(() => true, 'goal is a goal key', (k, _b, who) => [[put(k, 'archived', false, who)], {}]),
    // a goal made by mistake leaves the pages; one with unfinished cards stays
    'drive/goal_drop': onGoal((b) => !log.one(`SELECT 1 AS n FROM card c JOIN field f ON f.card = c.card AND f.name = 'goal' WHERE f.value = ? AND c.state NOT IN ('done', 'to_release', 'dropped')`, String(b.goal)), 'goal is a goal key without unfinished cards', (k, _b, who) => [[put(k, 'archived', true, who)], {}]),
    'drive/goal_change': onGoal((b) => isText(b.done_when), 'goal and done_when are required', (k, b, who) => [[put(k, 'done_when', scrub(b.done_when as string).text.trim(), who)], {}]),
    'drive/goal_group': onGoal((b) => typeof b.group === 'string' && b.group.length <= 80, 'goal and group (a name of up to 80 characters, empty to leave the group) are required', (k, b, who) => [[put(k, 'group', (b.group as string).trim(), who)], { group: (b.group as string).trim() }]),
  };
}

/** Ends the waits whose pull request or deploy is there, or whose run has ended: a red one is a result too, and can be looked at now. */
export function waitsThatEnd(log: Log): void {
  for (const w of log.all(`SELECT card, note FROM wait WHERE kind = 'wait' AND note LIKE '[%'`)) {
    const m = /^\[(pr|ci|deploy|deploy-prod):([^\]]+)\]/.exec(String(w.note));
    if (!m) continue;
    const [, kind, ref = ''] = m;
    const there =
      kind === 'pr' ? log.one(`SELECT 1 AS x FROM pull WHERE state = 'merged' AND (ref = ?1 OR ref LIKE '%#' || ?1)`, ref.replace(/^#/, ''))
      // the newest word on the run: one that is repeated runs again; a red one no machine took has no result
      : kind === 'ci' ? log.one(`SELECT data ->> 'state' AS state, data ->> 'no_machine' AS none, max(pos) AS pos FROM event WHERE kind = 'run' AND (ref = ?1 OR ref LIKE '%:' || ?1) GROUP BY ref HAVING state <> 'running' AND coalesce(none, 0) <> 1`, ref)
      : log.one(`SELECT 1 AS x FROM event a JOIN repo r ON a.ref = ${kind === 'deploy' ? 'r.test_site' : 'r.production'} WHERE a.kind = 'arrived' AND a.data ->> 'merge' LIKE ?1 || '%' OR a.kind = 'build' AND a.data ->> 'sha' LIKE ?1 || '%'`, ref);
    if (there) log.append({ kind: 'wait_end', card: String(w.card), data: { by: 'tiller' } });
  }
}
