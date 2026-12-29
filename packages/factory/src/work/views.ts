// What the pages show of the agents and of the dispatch, in the shapes they read today.
import type { AgentRow, AgentsView, BenchCause, CockpitView, DoneAgentRow, ModelCount, PatternsView, SessionsView, WhyNotMore } from '@tiller/protocol/views';
import { KINDS } from '../contract/events.ts';
import { ROOM_REF, type Clock, type Log, type RoomValue, type Settings } from '../contract/ports.ts';
import { projectFinder, shownName } from '../contract/projects.ts';
import { CARD_WORD, type Shown } from '@tiller/protocol';
import { SCRIPT, type Workers } from './attempts.ts';
import type { Dispatcher } from './dispatch.ts';
import { cardsOfSessions } from '../outside/whose.ts';
import { bucketOf } from '../state/buckets.ts';
import { needsLine } from '../state/done-when.ts';
import { placesOf } from '../state/places.ts';
import { modeOf, refusedBy, startable, type Room } from '../state/decide.ts';

export type ViewDeps = { log: Log; clock: Clock; settings: Settings; workers: Workers; dispatcher: Dispatcher; machine: string; /** Only this project's. */ project?: string };
/** Is a card of the project that is shown? No card (`''`: the coordinator and other sessions) is of the first one. */
function shown(d: ViewDeps): (card: string) => boolean {
  if (d.project === undefined) return () => true;
  const find = projectFinder(d.log, d.settings);
  return (card) => find(card) === d.project;
}
type Dispatch = NonNullable<CockpitView['dispatch']>;
type Work = { attempt: string; card: string; role: 'build' | 'verify'; at: string; end_at: string | null; how: string | null; tool: string; model: string | null; machine: string | null; pos: string };

const DAY_MS = 86_400_000;
/** A session is at work while it used a model in the last quarter of an hour. */
const QUIET_MS = 15 * 60_000;
const FAULT_MS = 5 * 60_000;
const minutes = (ms: number): number => Math.round(ms / 6000) / 10;
export const labelOf = (tool: string): string => ({ 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', [SCRIPT]: 'script' })[tool] ?? tool;

/** Every attempt of a card, or those that worked since a time, the oldest first. */
export function attemptsOf(log: Log, o: { card?: string; since?: string }): Work[] {
  return log.all(
    `SELECT l.attempt, l.card, l.role, l.at, l.end_at, l.how, l.pos, e.data ->> 'tool' AS tool, e.data ->> 'model' AS model, e.data ->> 'machine' AS machine FROM lease l JOIN event e ON e.pos = l.pos
     WHERE e.data ->> 'unit' IS NOT NULL AND (?1 IS NULL OR l.card = ?1) AND (?2 IS NULL OR l.end_at IS NULL OR l.end_at >= ?2) ORDER BY l.pos`, o.card ?? null, o.since ?? null) as unknown as Work[];
}
const titleOf = (log: Log, card: string): string => String(log.one(`SELECT value FROM field WHERE card = ? AND name = 'title'`, card)?.value ?? '');

type Everybody = { rows: AgentRow[]; done: DoneAgentRow[]; lists: Map<string, Shown>; checked: Set<string>; free: number };
/** Who is at work and who was, of the whole factory: the pages of every project and of the sessions are made of this one look. */
function everybody(d: ViewDeps): Everybody {
  const { log, machine } = d;
  const now = Date.parse(d.clock.now());
  const ours = attemptsOf(log, { since: new Date(now - DAY_MS).toISOString() });
  const own = new Set<string>();
  // each card's list: what an agent's row says of its card is that word
  const places = [...placesOf(log, d.settings).values()];
  const refused = refusedBy(d.dispatcher);
  const room = d.dispatcher.room();
  const lists = new Map<string, Shown>(places.filter((p) => p.state !== 'dropped').map((p) => [p.key, bucketOf(p, d.clock.now(), refused, room.places).list]));
  /** Cards whose pull request waits for its CI checks. */
  const inCi = new Set(places.filter((p) => p.holder === 'machine' && p.waits?.for === 'checks_on_head').map((p) => p.key));
  const rows: AgentRow[] = [];
  const done: DoneAgentRow[] = [];
  /** Cards a script checks now. */
  const checked = new Set<string>();
  for (const w of ours) {
    // a check by a script has no AI: it is no agent, and nobody stands for it
    if (w.tool === SCRIPT) {
      if (!w.end_at) checked.add(w.card);
      continue;
    }
    const out = d.workers.output(w.attempt);
    const said = out.read();
    const session = `${w.tool}:${said.session ?? said.thread ?? w.attempt}`;
    own.add(session);
    const about = { factory: shownName(d.settings), session, tool: w.tool, tool_label: labelOf(w.tool), ...(w.model ? { model: said.model ?? w.model } : {}), machine: w.machine ?? machine, item: w.card, title: titleOf(log, w.card), role: w.role === 'verify' ? 'review' : 'worker' };
    if (w.end_at) {
      const how = w.how === 'interrupted' ? 'cancelled' : w.how === 'nothing' ? 'error' : 'done';
      done.push({ ...about, started: w.at, ended: w.end_at, took_s: Math.max(0, Math.round((Date.parse(w.end_at) - Date.parse(w.at)) / 1000)), how });
      continue;
    }
    const heard = Math.max(out.heard, Date.parse(w.at));
    rows.push({ ...about, attempt: w.attempt, started: w.at, step: { ...(lists.has(w.card) ? { stage: CARD_WORD[lists.get(w.card) as Shown].zh } : {}),...(said.calls ? { progress: 'tool_use' } : {}) }, ...(out.testing ? { testing: true } : {}), last_progress: new Date(heard).toISOString(), state: d.workers.lost(w.attempt) ? 'lost' : out.waiting ? 'waiting_machine' : now - heard > QUIET_MS ? 'stalled' : 'running' });
  }
  // sessions nobody started through Tiller: the coordinator's and the user's own. They are shown, and never judged
  const used = log.all(`SELECT ref, max(at) AS at, min(at) AS since, data ->> 'model' AS model, data ->> 'tool' AS tool FROM event WHERE kind = 'usage' AND at >= ? GROUP BY ref`, new Date(now - DAY_MS).toISOString());
  const cards = cardsOfSessions(log);
  // an agent of the coordinator has a lease under its name, and that says when it ended
  const leases = new Map(log.all(`SELECT attempt, card, role, at, end_at FROM lease WHERE attempt LIKE 'agent:%' ORDER BY pos`).map((l) => [String(l.attempt).slice(6), l]));
  // while its lease is open and its card is AI 在做, such an agent is at work, however long it has said nothing
  const holds = (l: Record<string, unknown> | undefined): boolean => !!l && !l.end_at && lists.get(String(l.card)) === 'ai';
  const heardOf = new Set<string>();
  // what the agent's own file says of its end (outside/usage.ts); without it, a quarter of an hour of silence
  const finished = new Map(log.all(`SELECT ref, data -> 'value' AS v, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'finished:%' GROUP BY ref`).flatMap((r) => {
    const v = JSON.parse(String(r.v)) as { finished?: boolean; at?: string };
    return v.finished && v.at ? [[String(r.ref).slice('finished:'.length), v.at] as const] : [];
  }));
  // a run of OpenCode says itself whether it is at work (outside/opencode.ts); it has no row of use
  for (const r of log.all(`SELECT ref, data -> 'value' AS v, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'run:opencode:%' AND at >= ? GROUP BY ref`, new Date(now - DAY_MS).toISOString())) {
    const v = JSON.parse(String(r.v)) as { since: string; at: string; busy: boolean; model?: string };
    const ref = String(r.ref).slice('run:'.length);
    used.push({ ref, at: v.at, since: v.since, model: v.model ?? null, tool: 'opencode' });
    if (!v.busy) finished.set(ref, v.at);
  }
  for (const u of used) {
    const session = String(u.ref);
    if (own.has(session) || own.has(session.split('/')[0] as string)) continue;
    const tool = String(u.tool);
    const agent = session.slice(session.lastIndexOf('/') + 1);
    const lease = leases.get(agent);
    heardOf.add(agent);
    const card = cards.get(session) ?? (holds(lease) ? String(lease?.card) : undefined);
    const about = { factory: shownName(d.settings), session, tool,tool_label: labelOf(tool), ...(u.model ? { model: String(u.model) } : {}), machine, ...(card ? { item: card, title: titleOf(log, card) } : {}), role: lease?.role === 'verify' ? 'review' : card || session.includes('/') || tool === 'opencode' ? 'worker' : 'coordinator', started: String(lease?.at ?? u.since) };
    const ended = lease?.end_at ?? finished.get(session);
    const last = String(ended ?? u.at);
    const fresh = now - Date.parse(last) <= QUIET_MS;
    // the builder of a card that waits for CI waits with it
    const waits = !!card && about.role === 'worker' && inCi.has(card);
    if (!ended && (fresh || holds(lease))) rows.push({ ...about, step: {}, last_progress: last, state: waits ? 'waiting_machine' : fresh ? 'running' : 'stalled' });
    else done.push({ ...about, ended: last, took_s: Math.round((Date.parse(last) - Date.parse(about.started)) / 1000), how: 'done' });
  }
  // an agent of the coordinator whose own file was not read (another folder, or quiet for over a day) still holds its card
  for (const [agent, l] of leases) {
    if (heardOf.has(agent) || !holds(l)) continue;
    const card = String(l.card);
    const since = String(l.at);
    rows.push({ factory: shownName(d.settings), session: String(l.attempt), tool: 'claude-code', tool_label: labelOf('claude-code'), machine, item: card, title: titleOf(log, card), role: l.role === 'verify' ? 'review' : 'worker', started: since, step: {}, last_progress: since, state: now - Date.parse(since) <= QUIET_MS ? 'running' : 'stalled' });
  }
  return { rows, done, lists, checked, free: room.free };
}

export function agentsView(d: ViewDeps): AgentsView {
  // one second old at most, as `kept`: the sessions and every project ask for the same
  const { rows, done, lists, checked, free } = d.log.derived('everybody', KINDS, () => everybody(d), `${d.workers.looks} ${d.clock.now().slice(0, 19)}`);
  const mine = shown(d);
  const here = rows.filter((r) => mine(r.item ?? ''));
  const over = done.filter((r) => mine(r.item ?? '')).sort((a, b) => (a.ended > b.ended ? -1 : 1));
  const tally = { running: 0, waiting_machine: 0, stalled: 0, lost: 0, waiting_you: 0, free };
  for (const r of here) tally[r.state]++;
  // the same AIs as at the benches of the drawing: every one still there, also a silent one; the coordinator apart
  const there = here.filter((r) => r.state !== 'lost');
  const working = there.filter((r) => r.role !== 'coordinator');
  const lead = there.length - working.length;
  const split = splitOf(working, new Set([...lists].filter(([k, l]) => l === 'ai' && mine(k) && !checked.has(k)).map(([k]) => k)));
  return { tally, at_work: working.length, split: { ...split, ...(lead ? { lead } : {}) }, rows: here, done: over, models: countModels(here, over) };
}

/** How the agents at work and the cards an AI works on add up: at_work = cards + shared - unseen + other + no_card. */
function splitOf(working: AgentRow[], cards: ReadonlySet<string>): NonNullable<AgentsView['split']> {
  const on = working.flatMap((r) => (r.item && cards.has(r.item) ? [r.item] : []));
  const seen = new Set(on).size;
  const no_card = working.filter((r) => !r.item).length;
  return { cards: cards.size, no_card, shared: on.length - seen, unseen: cards.size - seen, other: working.length - on.length - no_card };
}

function countModels(rows: AgentRow[], done: DoneAgentRow[]): ModelCount[] {
  const by = new Map<string, ModelCount>();
  for (const r of [...rows, ...done]) {
    const c = by.get(r.model ?? '') ?? { ...(r.model ? { model: r.model } : {}), running: 0, live: 0, done: 0 };
    by.set(r.model ?? '', c);
    if (!('state' in r)) c.done++;
    else {
      c.live++;
      if (r.state === 'running') c.running++;
    }
  }
  return [...by.values()].sort((a, b) => Number(!a.model) - Number(!b.model) || b.running - a.running || b.live - a.live || b.done - a.done || ((a.model ?? '') < (b.model ?? '') ? -1 : 1));
}

export function sessionsView(d: ViewDeps): SessionsView {
  const v = agentsView(d);
  const counts = { running: 0, waiting_machine: 0, waiting_you: 0, stalled: 0, ended: v.done.length, unknown: 0 };
  // the card the coordinator acted on last, in the last 10 minutes: it goes and stands there
  const visits = d.log.one(`SELECT card FROM event WHERE pos >= ? AND card LIKE '%-%' AND card NOT LIKE 'G-%' AND kind IN ('card', 'field', 'message', 'question', 'answer', 'wait') AND data ->> 'by' = 'coordinator' ORDER BY pos DESC LIMIT 1`, new Date(Date.parse(d.clock.now()) - 10 * 60_000).toISOString())?.card;
  const sessions = [
    ...v.rows.map((r) => ({ ...(r.role === 'coordinator' && visits ? { visits: String(visits) } : {}), id: String(r.session), tool: r.tool, ...(r.model ? { model: r.model } : {}), machine: r.machine, role: r.role ?? 'worker', ...(r.item ? { item: r.item } : {}), last_progress: r.last_progress ?? '', state: r.state === 'lost' ? ('unknown' as const) : r.state, ...(r.testing ? { testing: true } : {}) })),
    ...v.done.map((r) => ({ id: r.session, tool: r.tool, ...(r.model ? { model: r.model } : {}), machine: r.machine, role: r.role ?? 'worker', ...(r.item ? { item: r.item } : {}), last_progress: r.ended, state: 'ended' as const })),
  ];
  for (const r of v.rows) counts[r.state === 'lost' ? 'unknown' : r.state]++;
  return { sessions, counts, running: { v: counts.running, at: d.clock.now() } };
}

// ---- the dispatch ----

const RISKS = ['money', 'permission', 'migration'];
/** What holds a card, in the words the page has. The first that applies counts. */
const HELD: Record<string, { class: string; reason?: string }> = {
  asked_you: { class: 'needs_you' }, answered: { class: 'blocked', reason: 'coordinator' }, no_verify: { class: 'needs_spec', reason: 'scenarios' }, stuck: { class: 'blocked', reason: 'retries_exhausted' }, by_hand: { class: 'running' },
  facts_conflict: { class: 'blocked', reason: 'coordinator' }, on_hold: { class: 'blocked', reason: 'parked' }, waits_for_person: { class: 'blocked', reason: 'outside' }, after: { class: 'blocked', reason: 'queued' }, not_before: { class: 'blocked', reason: 'time' }, needs_test_site: { class: 'blocked', reason: 'staging_batch' }, needs_production: { class: 'blocked', reason: 'production' }, needs_backmerge: { class: 'blocked', reason: 'backmerge' }, at_gate: { class: 'needs_you' },failed_often: { class: 'blocked', reason: 'coordinator' },
};
const BY_STATE: Record<string, { class: string; reason?: string }> = { working: { class: 'running' }, to_merge: { class: 'blocked', reason: 'checks_on_head' }, to_verify: { class: 'blocked', reason: 'verify' }, to_release: { class: 'blocked', reason: 'release' } };
/** Why a ready card did not start, as a cause the page has words for. */
const CAUSES: Record<string, { code: string; setting?: string }> = { not_in_only: { code: 'only', setting: 'drive.only' }, tool_full: { code: 'tool_full', setting: 'tools[].at_once' }, yields: { code: 'yields' }, branch_taken: { code: 'area_busy' }, start_failed: { code: 'start_failed' }, not_ready: { code: 'not_ready' }, withheld: { code: 'shadow' }, rests: { code: 'settling' }, not_known: { code: 'waiting' }, not_queued: { code: 'settling' }, no_merge: { code: 'waiting' }, machine_away: { code: 'waiting' }, log_behind: { code: 'waiting' } };
const causeOf = (code: string): { code: string; setting?: string } => CAUSES[code] ?? { code: 'not_set_up', setting: 'settings.json' };

/** Why a card with nothing of its own in the way is not one that can start: decide.ts says which can. */
function notNow(n: ReturnType<Dispatcher['next']>[number] | undefined): string {
  if (!n) return 'waiting';
  if (n.refused) return n.refused === 'not_in_only' ? 'only' : 'refused';
  return n.just_ended ? 'settling' : 'stopped';
}

function itemsOf(log: Log, board: Dispatcher): Dispatch['items'] {
  const can = new Set(startable(board).map((n) => n.card));
  const queue = new Map(board.next().map((n) => [n.card, n]));
  const labels = new Map<string, { label: string; about: string }[]>();
  for (const l of log.kept('SELECT card, label, about FROM label')) labels.set(String(l.card), [...(labels.get(String(l.card)) ?? []), { label: String(l.label), about: String(l.about) }]);
  const risk = new Map(log.all(`SELECT card, value FROM field WHERE name = 'labels'`).map((f) => [f.card, RISKS.find((r) => String(f.value).includes(`"${r}`))]));
  const out: Dispatch['items'] = {};
  for (const c of log.all(`SELECT card, state FROM card WHERE state NOT IN ('done', 'dropped')`)) {
    const key = String(c.card);
    const mine = labels.get(key) ?? [];
    const held = Object.keys(HELD).flatMap((k) => mine.filter((l) => l.label === k))[0];
    const tag = risk.get(key);
    if (held?.about === 'coordinator') out[key] = { class: 'blocked', reason: 'coordinator' };
    else if (held && c.state !== 'working') out[key] = HELD[held.label] as Dispatch['items'][string];
    else out[key] = BY_STATE[String(c.state)] ?? (!can.has(key) ? { class: 'blocked', reason: notNow(queue.get(key)) } : tag ? { class: 'risky', reason: tag } : { class: 'ready' });
  }
  return out;
}

/** Since when places are empty beside cards that could start, and how long that was in the last day. */
function idleOf(log: Log, now: number): { minutes_24h: number | null; since?: number; gate?: NonNullable<NonNullable<Dispatch['idle']>['gate']> } {
  const all = log.events('reading', { ref: ROOM_REF }).map((r) => ({ at: Date.parse(r.at), ...(r.data.value as RoomValue & { idle?: boolean }) }));
  if (!all.length) return { minutes_24h: null };
  let total = 0;
  let since: number | undefined;
  all.forEach((r, i) => {
    const to = all[i + 1]?.at ?? now;
    if (r.idle) total += Math.max(0, to - Math.max(r.at, now - DAY_MS));
    since = r.idle ? (since ?? r.at) : undefined;
  });
  const shut = all.findLastIndex((r) => r.blocks.length > 0);
  const first = shut < 0 ? shut : all.findLastIndex((r, i) => i < shut && !r.blocks.length) + 1;
  const [g, from, after] = [all[shut], all[first]?.at ?? now, all[shut + 1]];
  const gate = g && { open: !after, since: new Date(from).toISOString(), minutes: minutes((after?.at ?? now) - from), kinds: g.blocks.map((b) => b.kind), detail: g.blocks, ...(after ? { ended_at: new Date(after.at).toISOString() } : {}), refill_s: after && !after.idle ? 0 : null };
  return { minutes_24h: minutes(total), ...(since === undefined ? {} : { since }), ...(gate ? { gate } : {}) };
}

function whyOf(room: Room, items: Dispatch['items'], next: ReturnType<Dispatcher['next']>, can: number, since: number | undefined, now: number): WhyNotMore {
  // benches with nobody at them; in how many of them a card can start now is room.free
  const empty = Math.max(0, room.ceiling - room.running);
  const by = new Map<string, BenchCause>();
  const add = (card: string, c: Omit<BenchCause, 'n' | 'items'>): void => {
    const had = by.get(c.code) ?? { ...c, n: 0, items: [] };
    by.set(c.code, { ...had, n: had.n + 1, items: [...had.items, card].slice(0, 20) });
  };
  const block = room.blocks[0];
  for (const n of next) {
    if (block) add(n.card, { code: block.kind, ...(block.reading === undefined ? {} : { reading: block.reading }), ...(block.limit === undefined ? {} : { limit: block.limit }), ...(block.until ? { until: block.until } : {}), ...(block.kind === 'observe' ? { setting: 'mode' } : {}) });
    else if (n.refused || n.why) add(n.card, causeOf(n.refused ?? (n.why?.code as string)));
    else if (room.seats <= 0) add(n.card, causeOf('tool_full'));
  }
  if (!next.length) for (const [k, c] of Object.entries(items)) if (c.class !== 'running') add(k, { code: c.reason ? `${c.class}:${c.reason}` : c.class });
  const causes = [...by.values()].sort((a, b) => b.n - a.n || (a.code < b.code ? -1 : 1));
  const code = empty === 0 ? 'cap' : !next.length ? 'nocard' : causes.length ? 'held' : 'starting';
  const last = code === 'held' && since !== undefined ? minutes(now - since) : undefined;
  return { code, empty, free: room.free, ceiling: room.ceiling, running: room.running, startable: can, causes, ...(last === undefined ? {} : { since: new Date(since as number).toISOString(), minutes: last }), fault: last !== undefined && last * 60_000 >= FAULT_MS };
}

export function dispatchView(d: ViewDeps): Dispatch {
  const { log } = d;
  const now = Date.parse(d.clock.now());
  const room = d.dispatcher.room();
  const mine = shown(d);
  const items = Object.fromEntries(Object.entries(itemsOf(log, d.dispatcher)).filter(([card]) => mine(card)));
  const next = d.dispatcher.next().filter((n) => mine(n.card));
  const can = new Set(startable(d.dispatcher).filter((n) => mine(n.card)).map((n) => n.card));
  const idle = idleOf(log, now);
  const held = next.filter((n) => n.why || n.refused).length;
  const lines = needsLine(log).filter((l) => mine(l.item));
  const picks = d.dispatcher.withheld().filter(mine);
  // cards whose last worker of this round ended without a hand-over
  const retry = log.all(
    `SELECT c.card, c.round, c.builds, max(l.pos) AS pos, l.how, l.end_at, l.attempt FROM card c JOIN lease l ON l.card = c.card AND l.role = 'build' AND l.pos > c.start
     WHERE c.state = 'to_start' GROUP BY c.card HAVING l.how IN ('nothing', 'interrupted')`).filter((r) => mine(String(r.card)));
  return {
    ceiling: room.ceiling, running: room.running, free_benches: room.free, blocks: room.blocks.filter((b) => b.kind !== 'observe'), items, why: whyOf(room, items, next, can.size, idle.since, now),
    retry: retry.map((r) => {
      const card = String(r.card);
      const why = next.find((n) => n.card === card);
      const held = items[card]?.reason;
      return { item: card, round: Number(r.round), runs: Number(r.builds), next: held === 'retries_exhausted' ? 'exhausted' : held === 'coordinator' ? 'reported' : why && !can.has(card) ? 'settling' : 'ready', request: String(r.attempt), since: String(r.end_at), ready_at: String(r.end_at), how: r.how === 'interrupted' ? 'cancelled' : 'crashed' };
    }),
    ...(lines.length ? { needs_done_when: lines } : {}),
    ...(picks.length ? { intent: { at: d.clock.now(), effects: 'shadow' as const, outcome: 'picked', picks, review: picks.filter((c) => items[c]?.class === 'risky') } } : {}),
    idle: { minutes_24h: idle.minutes_24h, ...(idle.since === undefined ? {} : { now: { since: new Date(idle.since).toISOString(), minutes: minutes(now - idle.since), reason: held || !lines.length ? ('not_started' as const) : ('missing_done_when' as const), free: room.free, startable: can.size, needs_done_when: lines.length, alert: now - idle.since > FAULT_MS } }), ...(idle.gate ? { gate: idle.gate } : {}) },
  };
}

/** What `tiller drive` prints. */
export const driveView = (d: ViewDeps, live: boolean): Record<string, unknown> => {
  const { ceiling, running } = d.dispatcher.room();
  return {
    mode: modeOf(d.log, d.settings), effects: live ? 'live' : 'shadow', ceiling, running, only: d.settings.drive.only ?? null,
    workers: d.workers.open().map((l) => ({ item: l.card, attempt: l.attempt, verify: l.role === 'verify', state: 'running', since: l.at, ...(l.machine ? { machine: l.machine } : {}) })),
    next: d.dispatcher.next().filter((n) => n.why?.code !== 'not_in_only').map((n) => ({ item: n.card, verify: n.role === 'verify', ...(n.why ? { why: `${n.why.code}: ${n.why.step}` } : {}) })),
    login: d.settings.tools.every((t) => d.log.latest('setting', { ref: `login:${t.id}` })?.data.value === true),
  };
};

// ---- how a card is worked ----

export const PATTERNS = ['single', 'research_subagents', 'planner_worker_judge', 'writer_reviewer', 'map_reduce'];
export type Chosen = { pattern: string; reason: string; trial: boolean };
export const chosenFor = (log: Log, card: string): (Chosen & { by: string; at: string }) | undefined => {
  const e = log.latest('setting', { ref: `pattern:${card}` });
  return e && { ...(e.data.value as Chosen), by: e.data.by, at: e.at };
};
/** What the sessions of a card cost, by tool: those Tiller started on it, and those that belong to it by a lease or a link. */
export function costOf(d: Pick<ViewDeps, 'log' | 'workers'>, card: string, cards = cardsOfSessions(d.log)): { tool: string; label: string; usd: number }[] {
  const tools = new Map([...cards].filter(([, c]) => c === card).map(([ref]) => [ref, '']));
  for (const w of attemptsOf(d.log, { card })) {
    const session = d.workers.output(w.attempt).read().session;
    if (session) tools.set(`claude-code:${session}`, w.tool);
  }
  const by = new Map<string, number>();
  const seen = new Set<string>();
  for (const [ref, tool] of tools) {
    // a step of ten minutes is added up in the log: its last row counts. A session's agents are its cost, unless they have a card of their own
    for (const u of d.log.all(`SELECT ref, at, data ->> 'usd' AS usd, data ->> 'tool' AS tool, data ->> 'model' AS model, max(pos) FROM event WHERE kind = 'usage' AND (ref = ?1 OR ref LIKE ?1 || '/%') GROUP BY ref, at, model`, ref)) {
      const row = `${String(u.ref)} ${String(u.at)} ${String(u.model)}`;
      if (seen.has(row) || (u.ref !== ref && (cards.get(String(u.ref)) ?? card) !== card)) continue;
      seen.add(row);
      const id = tool || String(u.tool);
      by.set(id, (by.get(id) ?? 0) + Number(u.usd));
    }
  }
  return [...by].map(([tool, usd]) => ({ tool, label: labelOf(tool), usd: Math.round(usd * 1e6) / 1e6 }));
}

export function patternsView(d: ViewDeps): PatternsView {
  const owners = cardsOfSessions(d.log);
  const cards = d.log.all(`SELECT DISTINCT substr(ref, 9) AS card FROM event WHERE kind = 'setting' AND ref LIKE 'pattern:%'`).flatMap((r) => {
    const card = String(r.card);
    const c = d.log.one('SELECT state, round FROM card WHERE card = ?', card);
    const p = chosenFor(d.log, card);
    const end = d.log.one(`SELECT max(at) AS at FROM event WHERE kind = 'verdict' AND card = ?`, card)?.at;
    return c && p ? [{ card, ...p, done: c.state === 'done' || c.state === 'to_release', rounds: Number(c.round), usd: costOf(d, card, owners).reduce((n, x) => n + x.usd, 0), hours: end ? (Date.parse(String(end)) - Date.parse(p.at)) / 3_600_000 : undefined }] : [];
  });
  const round = (x: number): number => Math.round(x * 100) / 100;
  const mine = shown(d);
  const rows = PATTERNS.flatMap((pattern) => {
    const all = cards.filter((c) => c.pattern === pattern && mine(c.card));
    const done = all.filter((c) => c.done);
    const hours = done.flatMap((c) => (c.hours === undefined ? [] : [c.hours])).sort((a, b) => a - b);
    const middle = hours.length ? ((hours[Math.floor((hours.length - 1) / 2)] as number) + (hours[Math.floor(hours.length / 2)] as number)) / 2 : null;
    if (!all.length) return [];
    return [{
      pattern, cards: all.length, done: done.length, usd: round(all.reduce((n, c) => n + c.usd, 0)), usd_per_done: done.length ? round(done.reduce((n, c) => n + c.usd, 0) / done.length) : null,
      first_pass: done.length ? round(done.filter((c) => c.rounds === 1).length / done.length) : null, rework_rounds: all.reduce((n, c) => n + c.rounds - 1, 0), hours_to_merge: middle === null ? null : round(middle), trial_share: round(all.filter((c) => c.trial).length / all.length),
    }];
  });
  return { rows: rows.sort((a, b) => b.cards - a.cards || (a.pattern < b.pattern ? -1 : 1)) };
}
