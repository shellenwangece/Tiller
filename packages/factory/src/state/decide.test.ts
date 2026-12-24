// REQ-707: random events, then what the dispatcher starts from, what every page draws and what the alerts say are held
// against each other: the views themselves, the file for `tiller stop-gate` and the alarms' own evidence. All come from
// decide.ts; this keeps a second calculation from growing beside it. A new page that says whether a card can start, how many
// places are free or what holds it gets its line here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { Nightly } from '../../../upkeep/src/jobs/nightly.ts';
import { alarms } from '../alerts/alarms.ts';
import type { EventIn } from '../contract/events.ts';
import type { Env, Settings } from '../contract/ports.ts';
import { makeFront, type FrontDeps } from '../front/part.ts';
import { SNAPSHOT_FILE, type GateFile } from '../front/snapshots.ts';
import { Dispatcher } from '../work/dispatch.ts';
import { ticketView } from '../work/ticket.ts';
import { agentsView, dispatchView, type ViewDeps } from '../work/views.ts';
import { cardViews, Cards } from './cards.ts';
import { unpassing, type Machine } from './decide.ts';
import { goalsView } from './goals.ts';
import { EventLog } from './log.ts';
import { metricsView } from './metrics.ts';
import { event, one, START } from './testing/random.ts';

const NOW = '2026-02-01T00:00:00.000Z';
/** Past the time the alarm waits before it says that nobody started. */
const LATER = '2026-02-01T00:11:00.000Z';
const THEN = '2026-01-02T00:00:00.000Z';

/** What a start of the card `B-1` can run into: said by the settings (`lacks`) or remembered from the last try. */
const REFUSALS = [undefined, undefined, undefined, ['lacks', 'no_gate'], ['lacks', 'not_ready'], ['tried', 'branch_taken'], ['tried', 'start_failed'], ['tried', 'tool_full'], ['tried', 'not_known']] as const;

const shape = fc.record({
  events: fc.array(one, { minLength: 1, maxLength: 80, size: 'max' }),
  mode: fc.constantFrom('drive', 'drive', 'drive', 'observe'),
  ceiling: fc.integer({ min: 0, max: 4 }),
  at_once: fc.integer({ min: 0, max: 4 }),
  mem_gb: fc.constantFrom(1, 64, 64, 64),
  disk_gb: fc.constantFrom(1, 500, 500, 500),
  only: fc.constantFrom(false, false, false, true),
  refusal: fc.constantFrom(...REFUSALS),
  // cards the random events leave alone: without them a card that can start is rare
  fresh: fc.integer({ min: 0, max: 3 }),
});
const field = (card: string, ref: string, value: unknown): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'person' }, at: THEN }) as EventIn;
/** Each has a goal, waited for a card that is gone, and stands for a failing test of the night. */
const ready = (n: number): EventIn[] => Array.from({ length: n }, (_, i) => `B-${i + 1}`).flatMap((card): EventIn[] => [
  { kind: 'card', card, data: { by: 'person', kind: 'card' }, at: THEN },
  field(card, 'verify', 'v1'), field(card, 'goal', 'G-1'), field(card, 'depends_on', ['Z-9']), field(card, 'title', `Nightly E2E fails: ${card}`),
]);
const WORLD: EventIn[] = [
  { kind: 'card', card: 'G-1', data: { by: 'person', kind: 'goal' }, at: THEN },
  { kind: 'nightly', ref: 'e2e:1', src: 'nightly:1', data: { suite: 'e2e', repo: 'me/web', sha: 'abcdef1', full: true, crashed: false, passed: 9, skipped: 0, passed_tests: [], failed: [], flaky: [] }, at: THEN } as EventIn,
];
const sorted = (x: Iterable<string>): string[] => [...x].sort();

test('after any events every page, the dispatch and the alerts say the same', async () => {
  const dir = makeTemp('factory-decide-');
  const seen = { idle: 0, blocked: 0, full: 0, refused: 0, waited: 0 };
  await fc.assert(fc.asyncProperty(shape, async (x) => {
    const log = new EventLog(':memory:', { now: () => NOW });
    log.append(...[...START, ...x.events.map(event), ...ready(x.fresh), ...WORLD]);
    const first = log.one('SELECT card FROM queue')?.card;
    const settings = { name: 'f', factory: 'f', timezone: 'UTC', drive: { mode: x.mode, ceiling: x.ceiling, min_mem_gb: 4, min_disk_gb: 40, ...(x.only && first ? { only: [String(first)] } : {}) }, repos: [], tools: [{ id: 'claude-code', at_once: x.at_once }], front: {} } as unknown as Settings;
    const machine: Machine = { mem_gb: x.mem_gb, disk_gb: x.disk_gb };
    const clock = { now: () => NOW };
    const effects = { mode: 'live' } as Env['effects'];
    const [from, code] = x.refusal ?? [];
    const lacks = new Map(from === 'lacks' ? [['B-1', { code: code as string, step: '' }]] : []);
    const refusals = new Map(from === 'tried' ? [['B-1', { code: code as string, step: '' }]] : []);
    const workers = { lacking: () => (card: string) => lacks.get(card), refusals, output: () => ({ read: () => ({}), heard: 0 }), lost: () => false, open: () => [] } as never;
    const dispatcher = new Dispatcher({ log, effects, settings, workers, machine: () => machine, now: clock.now, uptime: () => 0, rest_ms: 60_000, fault: () => undefined });
    const attempts = { board: dispatcher, refusal: (card: string) => unpassing((lacks.get(card) ?? refusals.get(card))?.code), underWay: () => [] };
    const env = { log, settings, effects, clock, attempts, outside: { alive: () => LATER }, questions: {}, fault: () => undefined } as unknown as Env;

    // what each of them shows
    const views: ViewDeps = { log, clock, settings, workers, dispatcher, machine: 'm' };
    const cards = new Cards(env);
    const dispatch = dispatchView(views);
    const agents = agentsView(views);
    const metrics = metricsView(cards, undefined);
    const goals = goalsView(cards);
    const drawn = cardViews(cards);
    const waits = drawn['cockpit.waits']();
    const lists = drawn['cockpit.lists']();
    const items = drawn['cockpit.items']();
    const stations = drawn['cockpit.stations']();
    const e2e = new Nightly({ ...env, reader: { ask: async () => ({ ok: true }) }, jobs: () => ({ github: { nightly: { repo: 'me/web' } } }) } as never).view();
    const front = makeFront(env, { tillerHome: dir, factory: { id: 'f', name: 'f', dir }, look: (key: string) => (key === 'decisions' ? { open: [] } : []), root: dir, ask: async () => ({ status: 404, body: {} }) } as unknown as FrontDeps);
    const meta = front.views?.meta?.() as { drive: { free_slots: number } };
    await front.rounds?.find((r) => r.name === 'files')?.run();
    const gate = JSON.parse(readFileSync(join(dir, SNAPSHOT_FILE), 'utf8')) as GateFile;
    const alarm = (code_: string) => {
      const found = alarms(env).find((a) => a.code === code_);
      found?.evidence(log, NOW);
      return found?.evidence(log, LATER) ?? [];
    };
    const sick = alarm('tiller-sick').some((e) => e.on === 'daemon:idle');
    const stuck = alarm('card-stuck').filter((e) => e.text.includes('nobody started it'));

    // what the dispatcher has, and which cards can start by it: nothing of their own holds them and nothing holds all
    const next = dispatcher.next();
    const queue = new Map(next.map((n) => [n.card, n]));
    const stopped = dispatcher.room().blocks.length > 0;
    const can = stopped ? [] : next.filter((n) => !n.refused && !n.just_ended);
    const canSet = new Set(can.map((n) => n.card));
    const builds = can.filter((n) => n.role === 'build').map((n) => n.card);
    const starts = next.filter((n) => !n.why).slice(0, dispatcher.room().places);
    // a card that can start is one the dispatcher takes, unless it rests a minute after a try that says nothing about it
    for (const n of can) if (n.why) expect(['tool_full', 'not_known']).toContain(n.why.code);

    // one number of free places everywhere, and none while something stops every start
    const free = dispatch.free_benches;
    expect([agents.tally.free, meta.drive.free_slots, dispatch.why?.free]).toEqual([free, free, free]);
    expect(free).toBeLessThanOrEqual(dispatcher.room().places);
    expect(free).toBeLessThanOrEqual(dispatch.why?.empty ?? 0);
    expect(dispatch.why?.empty).toBe(Math.max(0, dispatch.ceiling - dispatch.running));
    if (stopped || x.mode === 'observe') expect([free, can.length]).toEqual([0, 0]);

    // the efficiency page, "why not more" and the idle line: the same places and the same cards
    const idle = Math.min(free, can.length);
    expect(metrics.concurrency).toMatchObject({ idle: { v: idle }, dispatchable: { v: can.length } });
    expect(metrics.tiles.find((t) => t.id === 'idle_benches')?.value).toMatchObject({ v: idle });
    expect(dispatch.why?.startable).toBe(can.length);
    if (dispatch.idle?.now) expect(dispatch.idle.now.startable).toBe(can.length);

    // the goals page
    const goal = builds.filter((c) => goals.rows.some((g) => g.items.some((i) => i.key === c)));
    expect(goals.dispatchable?.all).toBe(goal.length);
    for (const g of goals.rows) expect(g.dispatchable).toBe(builds.filter((c) => g.items.some((i) => i.key === c)).length);

    // the waits page: of those that had to wait for another card, the ones that can begin
    for (const r of waits.can_start) expect(builds).toContain(r.key);
    expect(sorted(waits.can_start.map((r) => r.key).filter((c) => c.startsWith('B-')))).toEqual(sorted(builds.filter((c) => c.startsWith('B-'))));

    // the class of a card in a station's drawer
    for (const [card, item] of Object.entries(dispatch.items)) {
      if (item.class === 'ready' || item.class === 'risky') expect(canSet).toContain(card);
      // a card that can start is never said to be held by dispatch
      if (canSet.has(card)) expect(['only', 'refused', 'stopped', 'settling']).not.toContain(item.reason);
    }

    // the word of a card: the lists, the drawing, the stations, its own page and the files say one, and `queued` only of a
    // card that nothing of its own holds
    const word = new Map(Object.entries(items).map(([key, i]) => [key, i.holder]));
    for (const row of lists.all) if (word.has(row.key)) expect(row.holder).toBe(word.get(row.key));
    for (const row of Object.values(stations)) for (const s of Object.values(row)) for (const i of s.items) if (word.has(i.key)) expect(i.holder).toBe(word.get(i.key));
    for (const [key, list] of word) {
      const n = queue.get(key);
      if (list === 'queued') expect(n && !n.refused).toBe(true);
      if (n?.refused) expect(list).not.toBe('queued');
      expect(ticketView(views, key)?.why?.code).toBe(list);
    }

    // the nightly tests page: a fix waits for a slot only when its card could start
    for (const row of e2e?.items ?? []) {
      if (row.fix === 'queued' || row.fix === 'would_start') expect(canSet).toContain(row.item);
      if (row.fix === 'held') expect(canSet).not.toContain(row.item);
    }

    // the alerts speak exactly where the page shows a free place with ready work (`drive.only` is the person's own limit)
    expect(sick).toBe(!settings.drive.only && idle > 0);
    if (stuck.length) expect(sick).toBe(true);
    for (const e of stuck) expect(canSet).toContain(e.on.slice('item:'.length));
    if (sick) expect(starts.length).toBeGreaterThan(0);

    // for somebody else than Tiller: its settings, the tools' sessions and observe mode do not count
    expect(gate.slots.free).toBe(dispatch.blocks.length ? 0 : dispatch.why?.empty);
    expect(sorted(gate.cards.filter((c) => c.startable).map((c) => c.key))).toEqual(sorted(next.filter((n) => n.role === 'build').map((n) => n.card)));

    // the dialog for a new card says "dispatched" only of one that can start (this writes a card: last)
    const made = await front.commands?.['drive/new_item']?.({ text: 'x', done_when: 'it holds', intent: 'dispatch', request: 'r' }, { by: 'person', from: 'browser' });
    const { item, dispatch: said } = (made as { body: { item: string; dispatch: string } }).body;
    if (said === 'queued') expect(sorted(dispatcher.room().blocks.length ? [] : dispatcher.next().filter((n) => !n.refused).map((n) => n.card))).toContain(item);
    if (said === 'held') expect(stopped || !!dispatcher.next().find((n) => n.card === item)?.refused || !dispatcher.next().some((n) => n.card === item)).toBe(true);

    if (sick) seen.idle++;
    if (dispatch.blocks.length && next.length) seen.blocked++;
    if (dispatch.why?.code === 'cap') seen.full++;
    if (queue.get('B-1')?.refused) seen.refused++;
    if (waits.can_start.length && goals.dispatchable?.all) seen.waited++;
    void log.close();
  }), { seed: 707, numRuns: 200 });
  // the run met each side
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(10);
});
