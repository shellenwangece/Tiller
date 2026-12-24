import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Env, Settings } from '../contract/ports.ts';
import { FILLED_BY } from '../contract/shapes.ts';
import { Cards } from './cards.ts';
import { dayOf, lastDays } from './days.ts';
import { EventLog } from './log.ts';
import { makeState } from './part.ts';

const T0 = Date.UTC(2026, 0, 2, 17);
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const sha = (c: string): string => c.repeat(40);
const WEB = 'acme/web';
const station = (id: string, kind: string, group: string, more = {}) => ({ id, kind, name: id, group, ...more });
const settings = {
  timezone: 'America/New_York', tools: [], outside: {}, drive: { mode: 'drive', ceiling: 2, min_mem_gb: 1, min_disk_gb: 1 },
  repos: [{ id: WEB, aliases: ['web'], base: 'dev' }, { id: 'local/tool', aliases: ['tool'], base: 'main', local: true }, { id: 'acme/app', aliases: ['app'], base: 'main' }],
  state: { lines: [
    { id: 'main', stage_groups: ['in', 'work', 'out'], stations: [station('new', 'intake', 'in'), station('ready', 'ready', 'in'), station('build', 'work', 'work'), station('pr', 'review', 'work'), station('dev', 'merge', 'work'), station('room', 'deploy', 'out', { env: 'staging', setup: 'connect it' }), station('gate', 'gate', 'out'), station('done', 'done', 'out')] },
    { id: 'own', repos: ['tool'], stage_groups: ['in', 'work', 'out'], stations: [station('new', 'intake', 'in'), station('build', 'work', 'work'), station('merged', 'merge', 'work'), station('done', 'done', 'out')] },
    { id: 'phone', repos: ['app'], stage_groups: ['in', 'work', 'out'], stations: [station('new', 'intake', 'in'), station('build', 'work', 'work'), station('merged', 'merge', 'work'), station('cloud', 'cloud', 'out', { env: 'phone-cloud' }), station('done', 'done', 'out')] },
  ] },
} as unknown as Settings;
let n = 0;

function factory(...events: [number, EventIn][]) {
  let now = T0;
  const clock = { now: () => new Date(now).toISOString() };
  const log = new EventLog(join(makeTemp('state-part'), `${n++}.db`), clock);
  const set = (repo: string, local: boolean, production: string | null, test_site: string | null): EventIn => ({ kind: 'setting', ref: `repo:${repo}`, data: { by: 'tiller', value: { local, production, test_site } } });
  log.append(...([[-9999, set(WEB, false, 'production', 'staging')], [-9999, set('local/tool', true, null, null)], [-9999, set('acme/app', false, 'phone-store', null)], ...events] as [number, EventIn][]).map(([min, e]) => ({ ...e, at: at(min) })));
  const env = { home: '', clock, log, settings, fault: () => undefined, effects: { mode: 'withheld' }, attempts: {}, outside: { alive: () => undefined, ask: () => Promise.reject(new Error('no')) }, questions: {} } as unknown as Env;
  const part = makeState(env);
  return { part, env, log, view: <K extends keyof typeof part.views>(k: K) => (part.views[k] as () => ReturnType<NonNullable<(typeof part.views)[K]>>)(), later: (min: number) => void (now = T0 + min * 60_000) };
}
const card = (id: string, fields: Record<string, unknown> = {}, min = -600): [number, EventIn][] => [[min, { kind: 'card', card: id, data: { by: 'person' } }], ...Object.entries({ title: `t ${id}`, verify: 'works', ...fields }).map(([ref, value]): [number, EventIn] => [min, { kind: 'field', card: id, ref, data: { value: value as string, by: 'person' } } as EventIn])];
const pull = (id: string, state: 'open' | 'merged', ref = `${WEB}#${id.slice(2)}`): EventIn => ({ kind: 'pull', ref, data: { repo: ref.split(/[#:]/)[0] as string, state, head: sha('a'), base: 'dev', branch: id, cards: [id], ...(state === 'merged' ? { merge: sha(id.slice(-1)) } : {}) } });
const lease = (id: string, role: 'build' | 'verify' = 'build'): EventIn => ({ kind: 'lease', card: id, ref: `${id}-${role}`, data: { role, by: 'tiller' } });
const arrived = (id: string, env: string): EventIn => ({ kind: 'arrived', ref: env, data: { repo: WEB, merge: sha(id.slice(-1)), build: sha('c') } });
const verdict = (id: string, pass = true): EventIn => ({ kind: 'verdict', card: id, ref: 'v', data: { merges: [sha(id.slice(-1))], verify: 'works', pass, runner: 'agent', clauses: [] } });

test('every view and command of this part has somebody who answers it, also with nothing in the log', () => {
  const f = factory();
  expect(Object.keys(f.part.views).sort()).toEqual(Object.keys(FILLED_BY).filter((k) => FILLED_BY[k as keyof typeof FILLED_BY].part === 'state').sort());
  for (const k of Object.keys(f.part.views)) expect(() => f.view(k as 'flow')).not.toThrow();
  expect(f.view('cockpit.done_today')).toEqual({ unknown: 'no_data_yet' });
});

test('each state has its station, its holder and the time it came there', () => {
  const f = factory(
    ...card('A-1'), ...card('A-2'), [-50, lease('A-2')], ...card('A-3'), [-40, pull('A-3', 'open')], ...card('A-4'), [-30, pull('A-4', 'merged')],
    ...card('A-5'), [-60, pull('A-5', 'merged')], [-20, arrived('A-5', 'staging')], ...card('A-6'), [-90, pull('A-6', 'merged')], [-80, arrived('A-6', 'staging')], [-10, verdict('A-6')],
    ...card('A-7'), [-90, pull('A-7', 'merged')], [-15, verdict('A-7', false)], ...card('A-8', { verify: '' }), ...card('A-9', { repo: 'tool' }), [-5, pull('A-9', 'merged', 'local/tool:a-9')],
  );
  const items = f.view('cockpit.items');
  expect(Object.fromEntries(Object.entries(items).map(([k, i]) => [k, `${i.line} ${i.station} ${i.holder} ${(Date.parse(i.since as string) - T0) / 60_000}`]))).toEqual({
    'A-1': 'main ready backlog -600', 'A-2': 'main build ai -50', 'A-3': 'main pr step -40', 'A-4': 'main dev step -30', 'A-5': 'main room queued -20', 'A-7': 'main before:build queued -15', 'A-8': 'main new backlog -600', 'A-9': 'own merged queued -5',
  });
  const lists = f.view('cockpit.lists');
  expect([lists.backlog, lists.queued, lists.step, lists.stuck, lists.release, lists.done].map((l) => l.map((r) => r.key))).toEqual([['A-1', 'A-8'], ['A-5', 'A-7', 'A-9'], ['A-3', 'A-4'], [], ['A-6'], []]);
  expect(f.view('cockpit.nobody')).toMatchObject({ v: 0 });
  expect(f.view('cockpit.line_station_counts')).toMatchObject({ main: { gate: 1, ready: 1, build: 1 }, own: { merged: 1 } });
  expect(f.view('cockpit.step_sources')).toEqual({ main: { room: { connected: false, setup: 'connect it', env: 'staging' } } });
  f.log.append({ ...arrived('A-6', 'production'), at: at(-1) });
  expect(f.view('cockpit.lists').done.map((r) => r.key)).toEqual(['A-6']);
});

test('the open P0 list is what its number counts: no card that is finished or waits for release', () => {
  const merged = (id: string): [number, EventIn][] => [...card(id, { priority: 'P0' }), [-90, pull(id, 'merged')], [-80, arrived(id, 'staging')], [-10, verdict(id)]];
  const f = factory(...merged('A-1'), [-5, arrived('A-1', 'production')], ...card('A-2', { priority: 'P0' }), ...merged('A-3'));
  const lists = f.view('cockpit.lists');
  expect([lists.done, lists.release, lists.p0].map((l) => l.map((r) => r.key))).toEqual([['A-1'], ['A-3'], ['A-2']]);
  expect(f.view('cockpit.p0_open')).toMatchObject({ v: 1 });
});

test('a build of the phone app moves its card along the road to the store; what waits for a card waits on a step, never parked', () => {
  const after = (on: string): Record<string, unknown> => ({ depends_on: [on] });
  const f = factory(
    ...card('A-1', { repo: 'app' }), [-60, pull('A-1', 'merged', 'acme/app#1')], [-30, { kind: 'arrived', ref: 'phone-cloud', data: { repo: 'acme/app', merge: sha('1'), build: sha('c') } }],
    ...card('A-2'), [-50, lease('A-2')], ...card('A-3', after('A-2')), ...card('A-4'), ...card('A-5', after('A-4')), ...card('A-6', after('A-3')),
  );
  const items = f.view('cockpit.items');
  expect(items['A-1']).toMatchObject({ line: 'phone', station: 'cloud', holder: 'queued' });
  expect(['A-3', 'A-5', 'A-6'].map((k) => items[k]?.holder)).toEqual(['step', 'step', 'step']);
  expect(f.view('cockpit.waits')?.can_start).toEqual([]);
});

test('a card that only waits for open cards stands under 等条件, not with what needs the coordinator', () => {
  const f = factory(...card('A-1'), [-50, lease('A-1')], ...card('A-2'), [-40, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', cards: ['A-1'] } }], ...card('A-3', { depends_on: ['A-1'] }));
  const lists = f.view('cockpit.lists');
  expect([lists.step, lists.queued, lists.stuck].map((l) => l.map((r) => `${r.key} ${r.waits?.for}`))).toEqual([['A-2 cards', 'A-3 cards'], [], []]);
});

test('a card that failed its verdict twice stands in 待协调, until the coordinator sends it again', () => {
  const f = factory(...card('A-1'), [-90, pull('A-1', 'merged')], [-80, arrived('A-1', 'staging')], [-70, verdict('A-1', false)], [-60, verdict('A-1', false)]);
  const lists = (): string[][] => [f.view('cockpit.lists').queued, f.view('cockpit.lists').stuck].map((l) => l.map((r) => `${r.key} ${r.waits?.for} ${r.waits?.why ?? ''}`));
  expect(lists()).toEqual([[], ['A-1 coordinator failed_often']]);
  f.log.append({ kind: 'field', card: 'A-1', ref: 'retry', data: { value: 1, by: 'coordinator' }, at: at(-1) });
  expect(lists()).toEqual([['A-1 worker '], []]);
});

test('a begun card that nothing takes further waits for the coordinator, and nobody counts only its own list', () => {
  const red = (id: string): [number, EventIn] => {
    const e = pull(id, 'open') as Extract<EventIn, { kind: 'pull' }>;
    return [-30, { ...e, data: { ...e.data, checks: 'red' } }];
  };
  const f = factory(...card('A-1', { verify: '' }), red('A-1'), ...card('A-2', { verify: '', hold: 'later' }), red('A-2'), ...card('A-3', { verify: '' }));
  expect(f.view('cockpit.nobody')).toMatchObject({ v: 0 });
  const items = f.view('cockpit.items');
  expect(['A-1', 'A-2', 'A-3'].map((k) => [items[k]?.station, items[k]?.holder])).toEqual([['pr', 'stuck'], ['pr', 'parked'], ['new', 'backlog']]);
  expect(f.view('cockpit.lists').stuck.map((r) => r.key)).toEqual(['A-1']);
});

test('queued holds what a free place can start, step what waits for something, stuck the rest and says why, in any order of arrival', () => {
  const events = [...card('A-1'), ...card('A-2'), ...card('A-3'), [-30, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', check_at: at(-10) } }] as [number, EventIn], [-30, { kind: 'wait', card: 'A-3', data: { by: 'coordinator', until: at(60) } }] as [number, EventIn], [-50, lease('A-1')] as [number, EventIn], [-40, { kind: 'lease_end', card: 'A-1', ref: 'A-1-build', data: { how: 'nothing' } }] as [number, EventIn]];
  for (const order of [events, [...events].reverse()]) {
    const f = factory(...order);
    const lists = (): string[][] => [f.view('cockpit.lists').queued, f.view('cockpit.lists').step, f.view('cockpit.lists').machine, f.view('cockpit.lists').stuck].map((l) => l.map((r) => `${r.key} ${r.waits?.why ?? r.waits?.for}`));
    expect(lists()).toEqual([['A-1 worker'], [], ['A-3 wait'], ['A-2 wait_due']]);
    f.env.attempts.refusal = () => 'no_gate';
    f.later(1);
    expect(lists()[3]).toEqual(['A-1 no_gate', 'A-2 wait_due']);
    f.env.attempts.refusal = () => 'not_ready';
    f.later(2);
    expect(lists()[1]).toEqual(['A-1 not_ready']);
  }
});

test('a pull request whose own review did not pass puts its card under what needs the coordinator, in any order of arrival', () => {
  const held = (id: string): [number, EventIn] => {
    const e = pull(id, 'open') as Extract<EventIn, { kind: 'pull' }>;
    return [-40, { ...e, data: { ...e.data, checks: 'green', held: ['review_missing'] } }];
  };
  const review = (id: string, state: string, head = sha('a')): [number, EventIn] => [-30, { kind: 'reading', ref: `review:${WEB}#${id.slice(2)}@${head}`, data: { ok: true, value: { state } } }];
  const ids = ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'];
  const events = [...ids.flatMap((id) => [...card(id), held(id)]), review('A-1', 'not_ok'), review('A-2', 'failed'), review('A-3', 'running'), review('A-4', 'not_ok', sha('b'))];
  for (const order of [events, [...events].reverse()]) {
    const f = factory(...order);
    const lists = f.view('cockpit.lists');
    expect([lists.stuck, lists.queued].map((l) => l.map((r) => `${r.key} ${r.waits?.for}`))).toEqual([['A-1 review_failed', 'A-2 review_failed', 'A-3 coordinator', 'A-4 coordinator', 'A-5 coordinator'], []]);
    // the item says the same wait as the list; still the coordinator's: its alert and the push to the phone count from the card's place
    expect((f.view('cockpit.items') as Record<string, { waits?: { for: string } }>)['A-1']?.waits?.for).toBe('review_failed');
    expect(new Cards(f.env).open().find((p) => p.key === 'A-1')?.waits?.for).toBe('coordinator');
  }
});

test('a build that holds a card moves it on and never back: on the test site and at the gate it stands there', () => {
  const [main, ...others] = (settings.state as { lines: { stations: object[] }[] }).lines as [{ stations: object[] }, ...{ stations: object[] }[]];
  const stations = main.stations.flatMap((s) => ((s as { id: string }).id === 'room' ? [station('image', 'build', 'out', { env: 'image' }), s] : [s]));
  const was = settings.state;
  settings.state = { lines: [{ ...main, stations }, ...others] };
  try {
    const merged = (id: string): [number, EventIn][] => [...card(id), [-60, pull(id, 'merged')], [-40, arrived(id, 'image')]];
    const f = factory(...merged('A-1'), ...merged('A-2'), [-50, arrived('A-2', 'staging')], ...merged('A-3'), [-50, arrived('A-3', 'staging')], [-10, verdict('A-3')]);
    expect(Object.fromEntries(Object.entries(f.view('flow').items).map(([k, i]) => [k, i.stage.station]))).toEqual({ 'A-1': 'image', 'A-2': 'room', 'A-3': 'gate' });
  } finally {
    settings.state = was;
  }
});

test('a goal says what the sessions of its cards cost, and follows a link at once', () => {
  const usage = (ref: string, usd: number): EventIn => ({ kind: 'usage', ref, data: { tool: 'codex', input: 0, output: 0, cache_read: 0, cache_create: 0, calls: 1, usd } });
  const f = factory([-700, { kind: 'card', card: 'G-1', data: { by: 'person', kind: 'goal' } }], ...card('A-1', { goal: 'G-1' }), ...card('A-2', { goal: 'G-1' }), ...card('A-3'), [-9, usage('codex:a', 1.254)], [-8, usage('codex:a', 2)], [-7, usage('codex:b', 4)]);
  const spent = () => f.view('cockpit.goals').rows.map((g) => [g.usd, g.items.map((i) => i.usd)]);
  const link = (id: string, ref: string): EventIn => ({ kind: 'link', card: id, ref, data: { on: true, by: 'person', what: 'session' } });
  expect(spent()).toEqual([[undefined, [undefined, undefined]]]);
  f.log.append(link('A-1', 'codex:a'), link('A-3', 'codex:b'));
  expect(spent()).toEqual([[3.25, [3.25, undefined]]]);
  f.log.append(usage('codex:a', 1), link('A-2', 'codex:b'));
  expect(spent()).toEqual([[8.25, [4.25, 4]]]);
});

test('a goal: 100 % only when nothing is open, and one that was put away comes back with a new card', () => {
  const goal: [number, EventIn][] = [[-900, { kind: 'card', card: 'G-1', data: { by: 'person', kind: 'goal' } }], [-900, { kind: 'field', card: 'G-1', ref: 'title', data: { value: 'ship', by: 'person' } }]];
  const done = (id: string): [number, EventIn][] => [...card(id, { goal: 'G-1' }), [-60, pull(id, 'merged')], [-50, verdict(id)], [-40, arrived(id, 'production')]];
  const f = factory(...goal, ...done('A-1'), ...done('A-2'));
  expect(f.view('cockpit.goals').rows).toMatchObject([{ key: 'G-1', title: 'ship', status: 'done', pct: 100, done: 2, total: 2 }]);
  f.log.append({ kind: 'field', card: 'G-1', ref: 'archived', data: { value: true, by: 'person' }, at: at(-30) });
  expect(f.view('cockpit.goals').rows).toMatchObject([{ status: 'archived' }]);
  f.log.append({ kind: 'field', card: 'G-1', ref: 'archived', data: { value: false, by: 'person' }, at: at(-25) });
  expect(f.view('cockpit.goals').rows).toMatchObject([{ status: 'active', keep_open: true, pct: 100 }]);
  f.log.append({ kind: 'field', card: 'G-1', ref: 'archived', data: { value: true, by: 'person' }, at: at(-20) });
  f.log.append(...card('A-3', { goal: 'G-1' }, -5).map(([min, e]) => ({ ...e, at: at(min) })));
  expect(f.view('cockpit.goals').rows).toMatchObject([{ status: 'active', pct: 67, dispatchable: 1, chips: { backlog: 1 } }]);
});

test('the efficiency numbers and the report of a day count the same cards', async () => {
  const f = factory(...card('A-1'), [-180, lease('A-1')], [-120, { kind: 'lease_end', card: 'A-1', ref: 'A-1-build', data: { how: 'handed_over' } }], [-100, pull('A-1', 'merged')], [-60, verdict('A-1')], [-50, arrived('A-1', 'production')]);
  const m = f.view('cockpit.metrics');
  const tile = (id: string) => m?.tiles.find((t) => t.id === id)?.value;
  expect([tile('lead_time'), tile('merge_to_live'), tile('rework')]).toMatchObject([{ v: 120 }, { v: 40 }, { v: 0 }]);
  expect(m?.ai_hours.today).toMatchObject({ v: 1 });
  const r = await f.part.commands?.['report/daily']?.({ date: '2026-01-02' }, { by: 'person', from: 'browser' });
  expect(r?.body).toMatchObject({ done: { count: 1, by_line: { main: 1 } }, started: 1, ai_hours: { v: 1 }, bottleneck: [{ line: 'main', station: 'build', minutes: 80 }] });
  expect(await f.part.commands?.['report/daily']?.({ date: '2025-01-02' }, { by: 'person', from: 'browser' })).toMatchObject({ status: 422 });
});

test('days begin at local midnight, also when the clock changes', () => {
  const tz = 'America/New_York';
  expect(dayOf('2026-01-02T04:59:59.999Z', tz)).toBe('2026-01-01');
  const days = lastDays(Date.parse('2026-11-02T12:00:00Z'), tz, 3);
  expect(days.map((d) => [d.day, (d.end - d.start) / 3_600_000])).toEqual([['2026-10-31', 24], ['2026-11-01', 25], ['2026-11-02', 24]]);
});

test('a linked pull request nobody ever saw is asked for, as long as its card is open', async () => {
  const f = factory(...card('A-1'), ...card('A-2'), ...['A-1', 'A-2'].map((c, i): [number, EventIn] => [-50, { kind: 'link', card: c, ref: `acme/web#${397 + i}`, data: { on: true, by: 'person' } }]), [-40, { kind: 'dropped', card: 'A-2', data: { by: 'person', reason: '' } }]);
  const asked: string[] = [];
  Object.assign(f.env.outside, { alive: () => true, ask: async (source: string) => {
    asked.push(source);
    f.log.append({ ...pull('A-1', 'merged', 'acme/web#397'), at: at(-30) });
    return { source, asked_at: '', late_ms: 0, ok: true, events: [] };
  } });
  const look = f.part.rounds?.find((r) => r.name === 'check');
  await look?.run();
  await look?.run();
  expect(asked).toEqual(['pull:acme/web#397']);
  expect(f.log.one(`SELECT state FROM card WHERE card = 'A-1'`)?.state).toBe('to_verify');
});

test('a day GitHub did not answer for is not known, and the next round asks for what is left', async () => {
  const f = factory(...card('A-1'), ...card('A-2'), [-50, pull('A-1', 'open')], [-50, pull('A-2', 'open')]);
  const asked: string[] = [];
  const down = new Set([`pull:${WEB}#1`, `pull:${WEB}#2`]);
  Object.assign(f.env.outside, { alive: () => true, ask: async (source: string) => {
    asked.push(source);
    if (down.has(source)) throw new Error('no answer');
    const id = `A-${source.at(-1)}`;
    f.log.append({ ...pull(id, 'merged'), at: at(-30) });
    return { source, asked_at: '', answered_at: f.env.clock.now(), late_ms: 0, ok: true, events: [] };
  } });
  const round = async (min: number): Promise<number | undefined> => {
    f.later(min);
    await f.part.rounds?.find((r) => r.name === 'check')?.run();
    return f.view('cockpit.accuracy')?.days.at(-1)?.wrong?.n;
  };
  expect(await round(0)).toBeUndefined();
  expect(f.view('check')?.at).toBeUndefined();
  down.delete(`pull:${WEB}#1`);
  // one of two answered: what it found wrong is told, the day is not done
  expect(await round(30)).toBe(1);
  down.clear();
  expect(await round(60)).toBe(2);
  asked.length = 0;
  expect(await round(90)).toBe(2);
  expect(asked).toEqual([]);
});

test('the page says when the next day is measured', async () => {
  const f = factory(...card('A-1'));
  Object.assign(f.env.outside, { alive: () => true });
  const next = (): number => (Date.parse(f.view('cockpit.accuracy')?.next_at ?? '') - Date.parse(at(0))) / 60_000;
  // not measured yet today: by the next round, half an hour after the start
  expect(next()).toBe(30);
  f.later(30);
  await f.part.rounds?.find((r) => r.name === 'check')?.run();
  // measured: by the first round after midnight, on the same half hours
  const midnight = (lastDays(Date.parse(at(30)), f.env.settings.timezone, 1)[0]?.end ?? 0) - Date.parse(at(0));
  expect(next()).toBe(Math.ceil(midnight / 1_800_000) * 30);
});

test('a card put aside for the person is his, also with a wait on it, until he has answered', () => {
  const hold = (id: string, value: string): [number, EventIn] => [-500, { kind: 'field', card: id, ref: 'hold', data: { value, by: 'person' } }];
  const wait = (id: string): [number, EventIn] => [-400, { kind: 'wait', card: id, data: { by: 'person', until: at(9999), check_at: at(9999), note: 'he waits for a number' } }];
  const asked = (id: string): [number, EventIn][] => [[-450, { kind: 'question', card: id, ref: `q:${id}`, data: { kind: 'answer', by: 'person', text: 'Go?', options: [], about: {} } }], [-300, { kind: 'answer', ref: `q:${id}`, data: { outcome: 'answer', by: 'person', text: 'not yet' } }]];
  const f = factory(
    ...card('A-1'), hold('A-1', 'for you: not released for work'), wait('A-1'), ...card('A-2'), hold('A-2', 'for you: not released for work'), ...card('A-3'), hold('A-3', 'waits for the plan'),
    // over, and its question was never answered
    ...card('A-7'), ...asked('A-7').slice(0, 1), [-10, { kind: 'dropped', card: 'A-7', data: { by: 'person', reason: 'not needed' } }],
    ...card('A-4'), hold('A-4', 'for you: a question'), ...asked('A-4'), wait('A-4'), ...card('A-5'), wait('A-5'), ...card('A-6'), hold('A-6', 'for you: a question'), [-100, lease('A-6')],
  );
  const items = f.view('cockpit.items');
  expect(['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6'].map((k) => items[k]?.holder)).toEqual(['you', 'you', 'parked', 'stuck', 'machine', 'ai']);});

test('a card that waits for the coordinator is not waiting on an outside person', () => {
  const wait = (id: string, person: string): [number, EventIn] => [-500, { kind: 'wait', card: id, data: { by: 'x', person } } as EventIn];
  const items = factory(...card('A-1'), ...card('A-2'), wait('A-1', 'coordinator'), wait('A-2', 'Sam')).view('cockpit.items') as Record<string, { holder: string; waits?: { for: string } }>;
  expect([items['A-1']?.holder, items['A-1']?.waits?.for, items['A-2']?.holder]).toEqual(['stuck', 'coordinator', 'outside']);
});

test('a verdict is in and the verifier still ends: the card is the AI\'s, not without anybody', () => {
  const f = factory(...card('A-1'), [-90, pull('A-1', 'merged')], [-80, arrived('A-1', 'staging')], [-20, { kind: 'lease', card: 'A-1', ref: 'A-1.v', data: { role: 'verify', by: 'tiller' } }], [-1, verdict('A-1', false)]);
  expect(f.view('cockpit.lists').ai.map((r) => r.key)).toEqual(['A-1']);
  expect(f.view('cockpit.nobody')).toMatchObject({ v: 0 });
});

test('a card the coordinator has in work is the AI\'s: by his agent while it lives, by his answer until it comes to nothing', () => {
  const failed = (id: string): [number, EventIn][] => [...card(id), [-90, pull(id, 'merged')], [-80, arrived(id, 'staging')], [-70, verdict(id, false)], [-60, verdict(id, false)]];
  const agent = (id: string): [number, EventIn] => [-5, { kind: 'link', card: id, ref: `claude-code:s/${id}`, data: { on: true, by: 'tiller' } }];
  const done = (id: string, min: number): [number, EventIn] => [min, { kind: 'message', card: id, ref: `done-failed:${id}`, data: { by: 'coordinator', kind: 'done', text: 'on it', answers: `failed:${id}` } }];
  const f = factory(...failed('A-1'), agent('A-1'), ...failed('A-2'), done('A-2', -5), ...failed('A-3'), done('A-3', -20), ...failed('A-4'), done('A-4', -10), agent('A-4'),
    [-2, { kind: 'reading', ref: 'finished:claude-code:s/A-4', data: { ok: true, value: { finished: true } } }]);
  const lists = (): string[][] => [f.view('cockpit.lists').ai, f.view('cockpit.lists').stuck].map((l) => l.map((r) => r.key));
  expect(lists()).toEqual([['A-1', 'A-2'], ['A-3', 'A-4']]);
  f.later(20);
  expect(lists()).toEqual([[], ['A-1', 'A-2', 'A-3', 'A-4']]);
});

test('a wait on a deploy, a pull request or a run stands under 等条件, and past its time under 待协调', () => {
  const f = factory(...card('A-1'), [-30, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', check_at: at(10), note: '[deploy-prod:abc1234]' } }]);
  const lists = (): string[][] => [f.view('cockpit.lists').step, f.view('cockpit.lists').stuck].map((l) => l.map((r) => `${r.key} ${r.waits?.for}`));
  expect(lists()).toEqual([['A-1 event'], []]);
  expect(f.view('cockpit.waits')?.count).toBe(0);
  f.later(20);
  expect(lists()).toEqual([[], ['A-1 wait_due']]);
});

test('a card that waits for a shelved one, directly or through another, is the coordinator’s: nothing would ever end it', () => {
  const f = factory(...card('A-1', { hold: 'later' }), ...card('A-2', { depends_on: ['A-1'] }), ...card('A-3', { depends_on: ['A-2'] }));
  expect(f.view('cockpit.lists').stuck.map((r) => `${r.key} ${r.waits?.for}`)).toEqual(['A-2 awaits_parked', 'A-3 awaits_parked']);
});

test('a worker’s wait for the coordinator ends once they name the card to wait for, and that card is done', () => {
  const f = factory(...card('A-1'), ...card('A-2'), [-60, { kind: 'lease', card: 'A-2', ref: 'A-2.1', data: { role: 'build', by: 'tiller' } }],
    [-50, { kind: 'wait', card: 'A-2', data: { by: 'A-2.1', person: 'coordinator' } }], [-49, { kind: 'lease_end', card: 'A-2', ref: 'A-2.1', data: { how: 'nothing' } }]);
  const stuck = (): string[] => f.view('cockpit.lists').stuck.map((r) => r.key);
  expect(stuck()).toEqual(['A-2']);
  f.log.append({ kind: 'field', card: 'A-2', ref: 'depends_on', data: { value: ['A-1'], by: 'coordinator' }, at: at(-40) } as EventIn);
  expect(stuck()).toEqual([]);
  f.log.append({ ...pull('A-1', 'merged'), at: at(-30) } as EventIn);
  f.log.append({ ...arrived('A-1', 'staging'), at: at(-20) } as EventIn);
  f.log.append({ ...verdict('A-1'), at: at(-10) } as EventIn);
  expect([stuck(), f.view('cockpit.lists').queued.map((r) => r.key)]).toEqual([[], ['A-2']]);
});
