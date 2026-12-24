import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import type { AgentsView, TicketView } from '@tiller/protocol/views';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { Answer, Effects } from '../contract/ports.ts';
import { quotaRef, ROOM_REF, type QuotaValue } from '../contract/ports.ts';
import { idleNow, roomFor } from '../state/decide.ts';
import { straysOf } from '../state/strays.ts';
import { BUILD, processes, standIn, type Stand } from './testing/factory.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => s?.close());
const HANG = 'sleep 100 & wait\n';
const ask = async (name: string, body: Record<string, unknown> = {}): Promise<Answer> => (await s.work().part.commands?.[name]?.(body, { by: 'person', from: 'browser' })) as Answer;
const dispatch = () => s.work().part.views['cockpit.dispatch']?.();
const now = () => s.clock.now();

describe('how many may work', () => {
  const big = { mem_gb: 64, disk_gb: 500 };
  test('each limit shuts the places with its numbers; a quota nobody could read is not low', slow, async () => {
    s = await standIn(makeTemp('factory-room-'));
    s.settings.drive = { mode: 'drive', ceiling: 3, min_mem_gb: 4, min_disk_gb: 40 };
    const room = (m = big) => roomFor(s.log, s.settings, m, now());
    expect(room()).toMatchObject({ mode: 'drive', ceiling: 3, running: 0, free: 3, blocks: [] });
    expect(room({ mem_gb: 3, disk_gb: 500 })).toMatchObject({ free: 0, blocks: [{ kind: 'machine_busy', reading: 3, limit: 4 }] });
    expect(room({ mem_gb: 64, disk_gb: 1 })).toMatchObject({ free: 0, blocks: [{ kind: 'disk_low', reading: 1, limit: 40 }] });
    const quota = (ok: boolean, remaining_pct: number, resets_at: string): void => {
      const value: QuotaValue = { remaining_pct, window: 'week', resets_at };
      s.log.append({ kind: 'reading', ref: quotaRef('stand-in', 'week'), data: { ok, value: ok ? value : {} } });
    };
    quota(true, 5, '2099-01-01T00:00:00.000Z');
    expect(room()).toMatchObject({ free: 0, blocks: [{ kind: 'usage_floor', reading: 5, until: '2099-01-01T00:00:00.000Z' }] });
    quota(true, 5, '2020-01-01T00:00:00.000Z');
    expect(room().free).toBe(3);
    quota(false, 0, '');
    expect(room().free).toBe(3);
    s.log.append({ kind: 'lease', card: 'A-9', ref: 'A-9.1', data: { role: 'build', by: 'tiller', unit: 'u' } }, { kind: 'lease_end', card: 'A-9', ref: 'A-9.1', data: { how: 'interrupted', why: 'limit: you have hit your limit' } });
    expect(room()).toMatchObject({ free: 0, blocks: [{ kind: 'rate_limited' }] });
  });

  test('ceiling, only and mode count from the next round on, with no restart; what a person sets wins', slow, async () => {
    s = await standIn(makeTemp('factory-room-'));
    s.plan('build', HANG);
    for (const c of ['A-1', 'A-2', 'A-3']) s.card(c, 'tool');
    s.settings.drive.only = ['A-2'];
    await s.work().dispatcher.round();
    expect(s.work().attempts.open().map((l) => l.card)).toEqual(['A-2']);
    expect(dispatch()?.why).toMatchObject({ code: 'held', startable: 0, causes: [{ code: 'only', n: 2, setting: 'drive.only' }] });
    delete s.settings.drive.only;
    await ask('drive/ceiling', { workers: 2 });
    await s.work().dispatcher.round();
    expect(s.work().attempts.open().map((l) => l.card)).toEqual(['A-2', 'A-1']);
    expect(dispatch()).toMatchObject({ ceiling: 2, running: 2, free_benches: 0, why: { code: 'cap' }, items: { 'A-1': { class: 'running' }, 'A-3': { class: 'ready' } } });
    await ask('drive/ceiling', { workers: 3 });
    await ask('drive/mode', { mode: 'observe' });
    await s.work().dispatcher.round();
    await s.work().dispatcher.round();
    expect(s.leases('A-3')).toEqual([]);
    const rooms = s.log.events('reading', { ref: ROOM_REF }).map((r) => r.data.value);
    expect(rooms.at(-1)).toEqual({ blocks: [{ kind: 'observe' }], idle: false });
    // written when it changes: the first round (nobody could start beside `drive.only`), and observe
    expect(rooms).toHaveLength(2);
    for (const l of s.work().attempts.open()) await s.work().attempts.stop(l.attempt, 'person');
  });

  test('beside the old Tiller: what it would start is stored, once, and nothing starts', slow, async () => {
    s = await standIn(makeTemp('factory-room-'), { mode: 'withheld' });
    s.card('A-1', 'tool');
    await s.work().dispatcher.round();
    await s.work().dispatcher.round();
    expect(s.log.events('effect').map((e) => [e.ref, e.data.phase])).toEqual([['A-1.1:start', 'withheld']]);
    expect([s.leases('A-1'), s.state('A-1')]).toEqual([[], 'to_start']);
    s.card('A-2', 'tool', { priority: 'P0', labels: '["money"]' });
    await s.work().dispatcher.round();
    // the page: in which order, and which of them needs a review before its merge
    expect(dispatch()).toMatchObject({ intent: { effects: 'shadow', picks: ['A-2', 'A-1'], review: ['A-2'] } });
  });

  test('a card that lacks only the line that says when it is done is seen beside a free place, with a draft', slow, async () => {
    // within its first minute: the person may still write the line
    s = await standIn(makeTemp('factory-room-'), { rest_ms: 60_000 });
    s.card('A-1', 'tool', { verify: '', title: 'Fix the print button', text: 'it crashes' });
    s.card('A-2', 'tool', { verify: '', title: 'Shop hours guide', text: 'last year is in it' });
    s.card('A-3', 'tool', { verify: '', title: 'an idea', text: '' });
    s.card('A-4', 'tool', { verify: '', title: 'later', text: 'x', hold: 'later' });
    await s.work().dispatcher.round();
    expect(dispatch()).toMatchObject({
      needs_done_when: [{ item: 'A-1', basis: 'fix', draft: 'Fix the print button: the failure no longer happens, a test covers it and checks are green.', is_draft: true }, { item: 'A-2', basis: 'docs' }],
      idle: { now: { reason: 'missing_done_when', startable: 0, needs_done_when: 2 } },
    });
    expect(idleNow({ log: s.log, settings: s.settings, effects: { mode: 'live' } as Effects })).toEqual({ idle: false, free: 3, ready: 0, lines: 2 });
    s.card('A-5', 'tool');
    expect(idleNow({ log: s.log, settings: s.settings, effects: { mode: 'live' } as Effects })).toEqual({ idle: true, free: 3, ready: 1 });
  });

  test('after a minute without the line Tiller writes the drafted one, marked, and starts the card; a note stays', slow, async () => {
    s = await standIn(makeTemp('factory-room-'), { rest_ms: 60_000 });
    s.plan('build', HANG);
    s.card('A-1', 'tool', { verify: '', title: 'Fix the print; $ button', text: 'it crashes' });
    s.card('A-2', 'tool', { verify: '', title: 'my own', text: 'x', intent: 'note' });
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual([]);
    s.clock.ahead = 61_000;
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual(['A-1.1 build open']);
    expect(s.log.one(`SELECT verify FROM card WHERE card = 'A-1'`)?.verify).toBe('Fix the print button: the failure no longer happens, a test covers it and checks are green. (drafted by Tiller)');
    expect(s.leases('A-2')).toEqual([]);
    for (const l of s.work().attempts.open()) await s.work().attempts.stop(l.attempt, 'person');
  });

  test('a worktree that takes long to prepare does not keep the other places empty', slow, async () => {
    const root = makeTemp('factory-room-');
    s = await standIn(root, { hold_ms: 50 });
    s.plan('build', HANG);
    const go = `${root}/go`;
    const web = s.settings.repos[1] as (typeof s.settings.repos)[number];
    web.prepare = `while [ -d '${root}' ] && [ ! -f '${go}' ]; do sleep 0.1; done`;
    s.card('A-1', 'web');
    await s.work().dispatcher.round();
    s.card('A-2', 'tool');
    await s.work().dispatcher.round();
    await s.until('the other card started', () => s.leases('A-2').length === 1);
    expect(s.leases('A-1')).toHaveLength(1);
    writeFileSync(go, '');
    await s.until('both work', () => s.log.events('effect').filter((e) => e.ref?.endsWith(':start') && e.data.phase === 'done').length === 2);
    for (const l of s.work().attempts.open()) await s.work().attempts.stop(l.attempt, 'person');
  });

  test('a place that no tool has a session for is not an empty one', slow, async () => {
    s = await standIn(makeTemp('factory-room-'));
    s.plan('build', HANG);
    s.settings.tools[0] = { ...(s.settings.tools[0] as (typeof s.settings.tools)[number]), at_once: 1 };
    s.card('A-1', 'tool');
    s.card('A-2', 'tool');
    await s.work().dispatcher.round();
    expect(idleNow({ log: s.log, settings: s.settings, effects: { mode: 'live' } as Effects })).toEqual({ idle: false, free: 0, ready: 1 });
    expect(s.log.events('reading', { ref: ROOM_REF }).at(-1)?.data.value).toMatchObject({ idle: false });
    for (const l of s.work().attempts.open()) await s.work().attempts.stop(l.attempt, 'person');
  });

  test('a setting that is missing is no failed try, and says what to do', slow, async () => {
    s = await standIn(makeTemp('factory-room-'));
    s.settings.tools = [{ id: 'claude-code', driver: 'claude-code', model: 'opus', at_once: 2 }];
    s.card('A-1', 'tool');
    await s.work().dispatcher.round();
    // nobody works on the subscription until a person switched it on
    expect(s.work().dispatcher.next()[0]?.why?.code).toBe('no_login');
    s.log.append({ kind: 'setting', ref: 'login:claude-code', data: { value: true, by: 'person' } });
    expect(s.work().dispatcher.next()[0]?.why).toMatchObject({ code: 'no_model', step: expect.stringContaining('claude-opus-5-6') });
    s.settings.tools[0] = { id: 'claude-code', driver: 'claude-code', model: 'claude-opus-5-6', at_once: 2 };
    expect(s.work().dispatcher.next()[0]?.why?.step).toMatch(/does not name Edit/);
    expect(s.leases('A-1')).toEqual([]);
  });
});

describe('the page and the command line', () => {
  test('stop, tell, take, give back, the ticket and the agents', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.plan('build', HANG);
    s.card('A-1', 'tool', { priority: 'P1' });
    await s.work().dispatcher.round();
    const views = s.work().part.views;
    expect(views.agents?.()).toMatchObject({ tally: { running: 1, free: 2 }, at_work: 1, rows: [{ item: 'A-1', attempt: 'A-1.1', role: 'worker', title: 'the title of A-1', step: { stage: 'AI 在做' } }] });
    expect(views.sessions?.()).toMatchObject({ counts: { running: 1 }, running: { v: 1 } });
    expect((await ask('drive/take', { item: 'A-1' })).status).toBe(409);
    expect(await ask('drive/follow_up', { item: 'A-1', message: 'use blue' })).toMatchObject({ status: 200 });
    s.settings.drive.ceiling = 0;
    expect(await ask('drive/cancel', { item: 'A-1' })).toMatchObject({ status: 200, body: { attempt: 'A-1.1' } });
    await s.until('ended', () => s.leases('A-1')[0] === 'A-1.1 build interrupted');
    expect(await ask('drive/cancel', { item: 'A-1' })).toMatchObject({ status: 409, body: { code: 'not_running' } });
    expect(await ask('drive/take', { item: 'A-1' })).toMatchObject({ body: { taken: true } });
    s.settings.drive.ceiling = 3;
    await s.work().dispatcher.round();
    expect([s.state('A-1'), s.leases('A-1').length]).toEqual(['working', 2]);
    expect(await ask('drive/take', { item: 'A-1' })).toMatchObject({ body: { taken: false } });
    const { body } = await ask('ticket', { item: 'A-1' });
    expect(body).toMatchObject({ key: 'A-1', stage: '排队', track: { at: 0, done: false }, fields: { priority: 'P1', acceptance: 'work.txt holds a line' }, actions: { cancel: { enabled: false, why: 'not_running' } }, why: { code: 'queued', round: 1, waits: { for: 'worker' } } });
    expect((body as { events: { kind: string }[] }).events.map((e) => e.kind)).toEqual(['created', 'dispatched', 'branch', 'asked', 'cancel', 'turn', 'ended']);
    expect((await ask('ticket', { item: 'A-7' })).status).toBe(404);
    // the next worker gets the words nobody had
    s.plan('build', BUILD);
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(s.briefOf('A-1.2')).toMatch(/Said to you since:\n- use blue/);
  });

  test('the card page: accepted and not in production can still go back; a wait says what it waits on', slow, async () => {
    s = await standIn(makeTemp('factory-page-'), { settings: { drive: { mode: 'drive', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 } } });
    const page = async (): Promise<unknown> => (await ask('ticket', { item: 'A-1' })).body;
    s.card('A-1', 'web');
    const until = '2099-01-01T00:00:00.000Z';
    s.log.append({ kind: 'wait', card: 'A-1', data: { by: 'person', until, check_at: until, note: '[pr:77] reviewer is on leave' } });
    expect(await page()).toMatchObject({ wait: { on: { kind: 'pr', ref: '77' }, note: 'reviewer is on leave', check_at: until }, why: { code: 'machine', on: 'pr' }, track: { done: false } });
    s.log.append({ kind: 'wait', card: 'A-1', data: { by: 'person', until, check_at: until, note: 'after the holidays' } });
    expect(await page()).toMatchObject({ wait: { on: { kind: 'time', at: until }, note: 'after the holidays' }, why: { code: 'machine' } });
    const merge = 'b'.repeat(40);
    s.log.append(
      { kind: 'wait_end', card: 'A-1', data: { by: 'person' } },
      { kind: 'setting', ref: 'repo:acme/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: null } } },
      { kind: 'pull', ref: 'acme/web#1', data: { repo: 'acme/web', state: 'merged', head: 'a'.repeat(40), base: 'main', branch: 'a-1-1', cards: ['A-1'], merge } },
      { kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: [merge], verify: 'work.txt holds a line', pass: true, runner: 'agent', clauses: [] } });
    expect(await page()).toMatchObject({ stage: '待放行', track: { done: true, at: 4 }, why: { code: 'release' } });
    // a person accepts on the page: the record of the verifier stays, and who accepted shows beside it
    s.log.append(
      { kind: 'answer', ref: 'q-1', data: { by: 'sam', outcome: 'approve', text: '' } },
      { kind: 'verdict', card: 'A-1', ref: 'q-1', data: { merges: [merge], verify: 'work.txt holds a line', pass: true, runner: 'person', clauses: [] } });
    expect(await page()).toMatchObject({ acceptance: { record: { by: 'v' }, approved: { by: 'sam' } } });
  });

  test('a worker nobody can say anything about is shown as lost; a person says that it stopped, unless it lives', slow, async () => {
    const units = processes();
    let answers = true;
    s = await standIn(makeTemp('factory-page-'), { units: { ...units, alive: async (u) => (answers ? units.alive(u) : 'unknown') } });
    s.plan('build', HANG);
    s.card('A-1', 'tool');
    await s.work().dispatcher.round();
    const page = async () => ({ row: (s.work().part.views.agents?.() as AgentsView | undefined)?.rows[0]?.state, stop: ((await ask('ticket', { item: 'A-1' })).body as TicketView).actions.confirm_stopped });
    expect(await ask('drive/confirm_stopped', { attempt: 'A-1.1' })).toMatchObject({ status: 409 });
    answers = false;
    for (let i = 0; i < 5; i++) await s.work().dispatcher.round();
    expect(await page()).toEqual({ row: 'running' });
    await s.work().dispatcher.round();
    expect(await page()).toEqual({ row: 'lost', stop: { attempt: 'A-1.1' } });
    answers = true;
    await s.work().dispatcher.round();
    expect(await page()).toEqual({ row: 'running' });
    answers = false;
    expect(await ask('drive/confirm_stopped', { attempt: 'A-1.1' })).toMatchObject({ status: 200 });
    expect(s.leases('A-1')).toEqual(['A-1.1 build interrupted']);
    await units.stop(`${String(s.log.events('lease')[0]?.data.unit)}-1`);
  });

  test('a check by a script is no AI: no row, not counted, and its card is not missed', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    s.log.append({ kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'verify', by: 'tiller', unit: 'u', tool: 'script' } });
    expect(s.work().part.views.agents?.()).toMatchObject({ rows: [], done: [], at_work: 0, models: [], split: { cards: 0, unseen: 0 }, tally: { running: 0 } });
    expect(s.work().part.views.sessions?.()).toMatchObject({ sessions: [], running: { v: 0 } });
  });

  test('a session somebody started by hand shows the card it works for; an agent that ended is among what ended', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    const use = (ref: string, model: string) => s.log.append({ kind: 'usage', ref, data: { tool: 'claude-code', model, input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    s.log.append({ kind: 'link', card: 'A-1', ref: 'claude-code:x', data: { on: true, by: 'person', what: 'session' } }, { kind: 'lease', card: 'A-1', ref: 'agent:a1', data: { role: 'verify', by: 'coordinator' } });
    s.log.append({ kind: 'session', ref: 'claude-code:x/a1', data: { tool: 'claude-code', cwd: '/w' } });
    use('claude-code:x', 'one');
    use('claude-code:x/a1', 'two');
    s.log.append({ kind: 'lease_end', card: 'A-1', ref: 'agent:a1', data: { how: 'handed_over' } });
    expect(s.work().part.views.agents?.()).toMatchObject({ rows: [{ session: 'claude-code:x', item: 'A-1', role: 'worker', model: 'one' }], done: [{ session: 'claude-code:x/a1', role: 'review', model: 'two', how: 'done' }] });
  });

  test('the builder of a card whose pull request waits for CI waits for a machine', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    s.log.append({ kind: 'link', card: 'A-1', ref: 'claude-code:x', data: { on: true, by: 'person', what: 'session' } }, { kind: 'usage', ref: 'claude-code:x', data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    expect(s.work().part.views.agents?.()).toMatchObject({ rows: [{ item: 'A-1', state: 'running' }] });
    s.log.append({ kind: 'pull', ref: 'acme/web#1', data: { repo: 'acme/web', state: 'open', head: 'a'.repeat(40), base: 'main', branch: 'a-1-x', cards: ['A-1'] } });
    expect(s.state('A-1')).toBe('to_merge');
    expect(s.work().part.views.agents?.()).toMatchObject({ rows: [{ item: 'A-1', state: 'waiting_machine' }], tally: { waiting_machine: 1, running: 0 } });
  });

  test('an agent that says it has finished is not counted; the number of those at work adds up with the cards an AI works on', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    const use = (ref: string) => s.log.append({ kind: 'usage', ref, data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    const says = (finished: boolean) => s.log.append({ kind: 'reading', ref: 'finished:claude-code:x/a1', data: { ok: true, value: { finished, at: now() } } });
    const view = () => s.work().part.views.agents?.() as AgentsView;
    s.log.append({ kind: 'lease', card: 'A-1', ref: 'agent:a2', data: { role: 'build', by: 'coordinator' } }, { kind: 'link', card: 'A-1', ref: 'claude-code:x/a2', data: { on: true, by: 'person', what: 'session' } });
    use('claude-code:x/a1');
    use('claude-code:x/a2');
    expect([view().at_work, view().split]).toEqual([2, { cards: 1, no_card: 1, shared: 0, unseen: 0, other: 0 }]);
    says(true);
    expect([view().at_work, view().split, view().done.map((r) => r.session)]).toEqual([1, { cards: 1, no_card: 0, shared: 0, unseen: 0, other: 0 }, ['claude-code:x/a1']]);
    // it was told to go on
    says(false);
    expect(view().at_work).toBe(2);
  });

  test('an agent of the coordinator counts while its lease holds its card, heard or not; the coordinator stands beside the number', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    s.card('A-2', 'tool');
    const long = new Date(Date.now() - 3_600_000).toISOString();
    const use = (ref: string, at: string) => s.log.append({ kind: 'usage', ref, at, data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    // a1 said nothing for an hour, a2 was never read
    s.log.append({ kind: 'lease', card: 'A-1', ref: 'agent:a1', data: { role: 'build', by: 'coordinator' } }, { kind: 'lease', card: 'A-2', ref: 'agent:a2', data: { role: 'build', by: 'coordinator' } });
    use('claude-code:x', now());
    use('claude-code:x/a1', long);
    const v = s.work().part.views.agents?.() as AgentsView;
    expect([v.at_work, v.split]).toEqual([2, { cards: 2, no_card: 0, shared: 0, unseen: 0, other: 0, lead: 1 }]);
  });

  test.each(['build', 'verify'] as const)('a lease (%s) of an agent that Tiller did not start: nobody starts beside it, Tiller never ends it, a person or the coordinator can', slow, async (role) => {
    s = await standIn(makeTemp('factory-page-'), { rest_ms: 0 });
    s.plan('verify', 'sleep 100 & wait\n');
    s.card('A-1', 'tool');
    const old = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
    s.log.append({ kind: 'lease', card: 'A-1', ref: 'agent:a1', at: old(100), data: { role, by: 'coordinator' } });
    s.log.append({ kind: 'pull', ref: 'local/tool:a-1-x', data: { repo: 'local/tool', state: 'merged', head: 'a'.repeat(40), base: 'main', branch: 'a-1-x', cards: ['A-1'], merge: execFileSync('git', ['-C', s.at('tool'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() } });
    s.log.append({ kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: null, test_site: null } } });
    expect(s.state('A-1')).toBe('to_verify');
    for (let i = 0; i < 3; i++) await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual([`agent:a1 ${role} open`]);
    // it is no ready work: only somebody's word goes on from here
    expect(s.log.one('SELECT card FROM queue')).toBeUndefined();
    expect((await ask('ticket', { item: 'A-1' })).body).toMatchObject({ actions: { confirm_stopped: { attempt: 'agent:a1' } } });
    expect(await s.work().attempts.alive('agent:a1')).toBe('unknown');
    // the session wrote something just now: it is at work, and nobody takes the card from it
    const wrote = (hours: number) => s.log.append({ kind: 'usage', ref: 'claude-code:x/a1', at: old(hours), data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    wrote(0);
    expect(((await ask('ticket', { item: 'A-1' })).body as { actions: object }).actions).not.toHaveProperty('confirm_stopped');
    expect(await ask('drive/cancel', { item: 'A-1' })).toMatchObject({ status: 409, body: { code: 'still_running' } });
    expect(await ask('drive/confirm_stopped', { attempt: 'agent:a1' })).toMatchObject({ status: 409, body: { code: 'still_running' } });
    s.clock.ahead = 3 * 3_600_000;
    s.log.seen({ ref: 'usage', asked_at: now(), answered_at: now(), late_ms: 0, ok: true });
    expect(await (role === 'build' ? ask('drive/cancel', { item: 'A-1' }) : ask('drive/confirm_stopped', { attempt: 'agent:a1' }))).toMatchObject({ status: 200 });
    expect(s.leases('A-1')).toEqual([`agent:a1 ${role} interrupted`]);
    expect(s.log.events('effect')).toEqual([]);
    await s.until('a verifier', () => s.leases('A-1')[1] === 'A-1.1 verify open');
    await s.work().attempts.stop('A-1.1', 'person');
  });

  test.each([['drive/cancel', 'A-1#2.a1'], ['drive/confirm_stopped', 'A-1#2.a1'], ['drive/cancel', 'legacy:b1']] as const)('%s on the lease %s of an old worker: its session is found by its link to the card, and one that is not known is not called quiet', slow, async (command, attempt) => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool');
    const ago = (min: number): string => new Date(Date.parse(now()) - min * 60_000).toISOString();
    const read = (): void => s.log.seen({ ref: 'usage', asked_at: now(), answered_at: now(), late_ms: 0, ok: true });
    const session = (ref: string, began: number, wrote: number): void => {
      s.log.append({ kind: 'session', ref, at: ago(began), data: { tool: 'claude-code', cwd: '/w' } }, { kind: 'link', card: 'A-1', ref, at: ago(began), data: { on: true, by: 'tiller', what: 'session' } });
      s.log.append({ kind: 'usage', ref, at: ago(wrote), data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    };
    const end = () => ask(command, command === 'drive/cancel' ? { item: 'A-1' } : { attempt });
    const button = async (): Promise<unknown> => ((await ask('ticket', { item: 'A-1' })).body as TicketView).actions.confirm_stopped?.attempt;
    read();
    s.log.append({ kind: 'lease', card: 'A-1', ref: attempt, at: ago(180), data: { role: 'build', by: 'tiller' } });
    // the coordinator's own session began before and goes on; the one of the lease wrote a minute ago
    session('claude-code:main', 900, 1);
    session('claude-code:s/b1', 179, 1);
    expect([await button(), await end()]).toMatchObject([undefined, { status: 409, body: { code: 'still_running' } }]);
    expect(s.leases('A-1')).toEqual([`${attempt} build open`]);
    // two hours later nothing more came; but while the transcripts are not read that says nothing
    s.clock.ahead = 125 * 60_000;
    const { log } = s;
    expect(straysOf(log, now())).toMatchObject([{ state: 'unknown' }]);
    read();
    expect(straysOf(log, now())).toMatchObject([{ state: 'quiet' }]);
    expect([await button(), await end()]).toMatchObject([attempt, { status: 200 }]);
    expect(s.why('A-1')).toMatch(/^person said that it has ended; its session wrote nothing since /);
    // no session at all: somebody's word ends it, and the log says that Tiller could not tell
    s.log.append({ kind: 'lease', card: 'A-1', ref: `${attempt}2`, at: ago(121), data: { role: 'build', by: 'tiller' } });
    s.log.append({ kind: 'link', card: 'A-1', ref: 'claude-code:s/b1', at: ago(120), data: { on: false, by: 'person', what: 'session' } });
    expect(straysOf(log, now())).toMatchObject([{ state: 'unknown' }]);
    expect(await ask('drive/cancel', { item: 'A-1' })).toMatchObject({ status: 200, body: { status: expect.stringMatching(/could not tell/) } });
    expect(s.why('A-1')).toBe('person said that it has ended; Tiller could not tell');
  });

  test('words that come while it works go to the same session when its turn ends', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.plan('build', `case $brief in *"also a second line"*) ${BUILD.trim()}; say done;; *) while [ ! -e "$PLAN/go" ]; do sleep 0.1; done; ${BUILD.trim()}; say first;; esac\n`);
    s.card('A-1', 'tool');
    await s.work().dispatcher.round();
    await ask('drive/follow_up', { item: 'A-1', message: 'also a second line' });
    s.plan('go', '');
    await s.until('handed over', () => s.state('A-1') === 'to_merge' && s.leases('A-1')[0] === 'A-1.1 build handed_over');
    expect(s.leases('A-1')).toHaveLength(1);
    expect(s.log.events('effect').filter((e) => e.data.kind === 'agent.tell').map((e) => e.data.phase)).toEqual(['asked', 'done']);
    expect(s.log.events('told').at(-1)?.data.given).toBe('A-1.1');
  });

  test('how a card is worked, and its numbers', slow, async () => {
    s = await standIn(makeTemp('factory-page-'));
    s.card('A-1', 'tool', { priority: 'P0' });
    expect(await ask('drive/pattern', { item: 'A-1', pattern: 'single', reason: 'small', trial: true })).toMatchObject({ status: 409 });
    expect(await ask('drive/pattern', { item: 'A-1', pattern: 'single', reason: 'small' })).toMatchObject({ status: 200, body: { pattern: 'single' } });
    expect(s.work().part.views.patterns?.()).toMatchObject({ rows: [{ pattern: 'single', cards: 1, done: 0, first_pass: null, trial_share: 0 }] });
    // accepted is done here, also while it waits for a release
    const sha = 'b'.repeat(40);
    s.log.append({ kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: 'production', test_site: null } } }, { kind: 'pull', ref: 'local/tool:x', data: { repo: 'local/tool', state: 'merged', head: sha, base: 'main', branch: 'x', cards: ['A-1'], merge: sha } }, { kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: [sha], verify: 'work.txt holds a line', pass: true, runner: 'agent', clauses: [] } });
    expect([s.state('A-1'), s.work().part.views.patterns?.()]).toMatchObject(['to_release', { rows: [{ pattern: 'single', done: 1, first_pass: 1 }] }]);
    // what a session used that somebody started by hand on this card is its cost too, on its page and among the numbers
    const use = (ref: string, usd: number, at: string) => s.log.append({ kind: 'usage', ref, at, data: { tool: 'codex', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd } });
    s.log.append({ kind: 'link', card: 'A-1', ref: 'codex:x', data: { on: true, by: 'person', what: 'session' } });
    use('codex:x', 0.5, '2026-01-01T00:00:00.000Z');
    use('codex:x', 0.75, '2026-01-01T00:00:00.000Z');
    use('codex:x/a', 1, '2026-01-01T00:10:00.000Z');
    use('codex:y', 9, '2026-01-01T00:10:00.000Z');
    expect((await ask('ticket', { item: 'A-1' })).body).toMatchObject({ cost: { usd: 1.75, by_tool: [{ label: 'Codex', usd: 1.75 }] } });
    expect(await ask('drive/playbook_edit', { edit: 'pe-1', text: 'more tests', reason: 'faults' })).toMatchObject({ status: 200, body: { decision: 'playbook:pe-1' } });
    expect(s.log.events('question')[0]).toMatchObject({ ref: 'playbook:pe-1', data: { about: { kind: 'playbook', title: 'more tests', evidence: [{ id: 'reason', text: 'faults' }, { id: 'pattern:single', note: expect.stringContaining('"usd":1.75') }] } } });
  });
});
