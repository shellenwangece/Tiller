// REQ-667: a long queue costs no more statements than a short one, and the daily report leaves nothing listening behind it.
// Work done is counted, never seconds; the times are measured by `pnpm measure`.
import { dirname } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Env, Settings } from '../contract/ports.ts';
import { Asked } from '../front/questions.ts';
import { EventLog } from '../state/log.ts';
import { makeState } from '../state/part.ts';
import { makeWork } from './index.ts';

afterEach(() => void vi.restoreAllMocks());

const clock = { now: () => '2026-12-01T12:00:00.000Z' };
const settings: Settings = {
  factory: 'speed', timezone: 'UTC', drive: { mode: 'observe', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 },
  repos: [{ id: 'acme/web', aliases: ['web'], path: '/nowhere', base: 'main', local: false, production: null, test_site: null, gate: 'true', node_bin: dirname(process.execPath), env: {}, allow: { build: ['Edit'], verify: ['Read'], script: [] } }],
  tools: [{ id: 'claude', driver: 'claude-code', model: 'claude-opus-5-6', at_once: 5 }], state: {}, work: {}, outside: {}, front: {},
};

const card = (key: string, repo?: string): EventIn[] => [
  { kind: 'card', card: key, data: { by: 'person' } },
  ...Object.entries({ title: key, text: 'do it', verify: 'it holds', ...(repo ? { repo } : {}) }).map(([ref, value]): EventIn => ({ kind: 'field', card: key, ref, data: { value, by: 'person' } })),
];

function stand(cards: number) {
  const home = makeTemp('tiller-speed-');
  const log = new EventLog(':memory:', clock);
  log.append({ kind: 'setting', ref: 'login:claude', data: { by: 'person', value: true } }, ...Array.from({ length: cards }, (_, i) => card(`A-${i + 1}`, ['web', 'acme/web', 'other', undefined][i % 4])).flat());
  const outside = { alive: () => clock.now(), ask: () => Promise.reject(new Error('nothing outside')) };
  const work = makeWork({ home, clock, log, outside, settings, mode: 'live', url: '', fault: (where, e) => { throw new Error(`${where}: ${String(e)}`); }, machine: () => ({ mem_gb: 64, disk_gb: 500 }), uptime: () => 0 });
  return { home, log, work };
}

test('a round over a long queue reads what it needs once, and decides for each card as a look at that card alone does', async () => {
  const s = stand(200);
  await s.work.dispatcher.round();
  // every statement the log runs is prepared by its database first
  const statements = vi.spyOn((s.log as unknown as { db: { prepare(sql: string): unknown } }).db, 'prepare');
  await s.work.dispatcher.round();
  expect(statements.mock.calls.length).toBeLessThanOrEqual(40);
  const next = s.work.dispatcher.next();
  expect(next).toHaveLength(200);
  for (const n of next) expect(n.why).toEqual(s.work.attempts.lacks(n.card, n.role));
  expect(new Set(next.map((n) => n.why?.code))).toContain('no_repository');
});

test('the newest event is the last of all of them, however they are named and whenever they arrived', () => {
  const log = new EventLog(':memory:', clock);
  const reading = (ref: string, hour: number): EventIn => ({ kind: 'reading', ref, at: `2026-12-01T0${hour}:00:00.000Z`, data: { ok: true, value: { hour } } });
  // the later one came first
  log.append(reading('a', 3), reading('a', 1), reading('b', 2), ...card('A-1'), ...card('A-2'));
  for (const where of [{}, { ref: 'a' }, { ref: 'b' }, { ref: 'none' }]) expect(log.latest('reading', where)).toEqual(log.events('reading', where).at(-1));
  for (const where of [{ card: 'A-1' }, { card: 'A-1', ref: 'title' }, { card: '' }]) expect(log.latest('field', where)).toEqual(log.events('field', where).at(-1));
  expect(log.latest('reading', { ref: 'a' })?.data.value).toEqual({ hour: 3 });
});

test('daily reports of a project leave no listener behind, and still see what happened since', () => {
  const s = stand(1);
  const env = { home: s.home, clock, log: s.log, settings, fault: () => {}, questions: new Asked(s.log), attempts: s.work.attempts, effects: s.work.effects, outside: { alive: () => undefined } } as unknown as Env;
  const commands = makeState(env).commands;
  const listening = vi.spyOn(s.log, 'onChange');
  const report = () => commands?.['report/daily']?.({ project: 'speed', date: '2026-12-01' }, { by: 'person', from: 'browser' }) as { body: { started: number; sent_back: number; done: { count: number } } };
  for (let i = 0; i < 1000; i++) report();
  expect(listening).not.toHaveBeenCalled();
  expect(report().body.done.count).toBe(0);
  s.log.append({ kind: 'carried', card: 'A-1', data: { closed: true } });
  expect(report().body.done.count).toBe(1);
});
