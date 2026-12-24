// A small factory with one card for every word, for the tests that hold the views against each other (REQ-646).
import { join } from 'node:path';
import type { Shown } from '@tiller/protocol';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Env, Settings } from '../contract/ports.ts';
import { EventLog } from '../state/log.ts';
import { makeState } from '../state/part.ts';

export const T0 = Date.UTC(2026, 0, 2, 17);
export const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const sha = (c: string): string => c.repeat(40);
const WEB = 'acme/web';
const station = (id: string, kind: string, group: string, more = {}) => ({ id, kind, name: id, group, ...more });
export const settings = {
  timezone: 'America/New_York', tools: [], outside: {}, drive: { mode: 'drive', ceiling: 2, min_mem_gb: 1, min_disk_gb: 1 },
  repos: [{ id: WEB, aliases: ['web'], base: 'dev' }],
  state: { lines: [{ id: 'main', name: 'Main', stage_groups: ['in', 'work', 'out'], stations: [station('new', 'intake', 'in'), station('ready', 'ready', 'in'), station('build', 'work', 'work'), station('pr', 'review', 'work'), station('dev', 'merge', 'work'), station('gate', 'gate', 'out', { release: { source: 'gate' } }), station('done', 'done', 'out')] }] },
} as unknown as Settings;

export type At = [number, EventIn];
const card = (id: string, fields: Record<string, unknown> = {}): At[] => [[-600, { kind: 'card', card: id, data: { by: 'person' } }], ...Object.entries({ title: `t ${id}`, verify: 'works', goal: 'G-1', ...fields }).map(([ref, value]): At => [-600, { kind: 'field', card: id, ref, data: { value: value as string, by: 'person' } } as EventIn])];
const pull = (id: string, state: 'open' | 'merged', checks?: 'red'): EventIn => ({ kind: 'pull', ref: `${WEB}#${id.slice(2)}`, data: { repo: WEB, state, head: sha('a'), base: 'dev', branch: id, cards: [id], ...(checks ? { checks } : {}), ...(state === 'merged' ? { merge: sha(id.slice(-1)) } : {}) } });
const merged = (id: string): At[] => [...card(id), [-90, pull(id, 'merged')], [-60, { kind: 'verdict', card: id, ref: 'v', data: { merges: [sha(id.slice(-1))], verify: 'works', pass: true, runner: 'agent', clauses: [] } }]];
const wait = (id: string, data: Record<string, unknown>): At => [-30, { kind: 'wait', card: id, data: { by: 'coordinator', ...data } } as EventIn];

/** One card for every word. */
export const WANT: Record<string, Shown> = { 'A-1': 'backlog', 'A-2': 'ai', 'A-3': 'step', 'A-4': 'stuck', 'A-5': 'parked', 'A-6': 'you', 'A-7': 'outside', 'A-8': 'machine', 'A-9': 'release', 'A-10': 'done', 'A-11': 'queued' };
export const events: At[] = [
  [-700, { kind: 'card', card: 'G-1', data: { by: 'person', kind: 'goal' } }], [-700, { kind: 'field', card: 'G-1', ref: 'title', data: { value: 'ship', by: 'person' } }],
  [-9999, { kind: 'setting', ref: `repo:${WEB}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: null } } }],
  ...card('A-1'),
  ...card('A-2'), [-50, { kind: 'lease', card: 'A-2', ref: 'A-2.1', data: { role: 'build', by: 'tiller' } }],
  ...card('A-3'), [-40, pull('A-3', 'open')],
  ...card('A-4', { verify: '' }), [-40, pull('A-4', 'open', 'red')],
  ...card('A-5', { verify: '', hold: 'later' }), [-40, pull('A-5', 'open', 'red')],
  ...card('A-6', { hold: 'for you: not released for work' }),
  ...card('A-7'), wait('A-7', { person: 'Sam' }),
  ...card('A-8'), wait('A-8', { until: at(600), check_at: at(600) }),
  ...merged('A-9'),
  ...card('A-11'), [-90, pull('A-11', 'merged')], [-60, { kind: 'verdict', card: 'A-11', ref: 'v', data: { merges: [sha('1')], verify: 'works', pass: false, runner: 'agent', clauses: [] } }],
  ...merged('A-10'), [-40, { kind: 'arrived', ref: 'production', data: { repo: WEB, merge: sha('0'), build: sha('c') } }],
];
/** Beside them: a card of no goal, and two that are P0. */
export const more: At[] = [
  ...card('A-11', { goal: '', priority: 'P0' }), [-20, { kind: 'lease', card: 'A-11', ref: 'A-11.1', data: { role: 'build', by: 'tiller' } }],
  ...card('A-12', { priority: 'P0' }),
  [-700, { kind: 'field', card: 'G-1', ref: 'group', data: { value: 'meeting', by: 'person' } }],
];

let n = 0;
export function factory(list: At[], set: Settings = settings) {
  const clock = { now: () => at(0) };
  const log = new EventLog(join(makeTemp('words'), `${n++}.db`), clock);
  log.append(...[...list].sort((a, b) => a[0] - b[0]).map(([min, e]) => ({ ...e, at: at(min) })));
  const env = { home: '', clock, log, settings: set, fault: () => undefined, effects: { mode: 'withheld' }, attempts: {}, outside: { alive: () => undefined, ask: () => Promise.reject(new Error('no')) }, questions: {} } as unknown as Env;
  const part = makeState(env);
  const view = <K extends keyof typeof part.views>(k: K) => (part.views[k] as () => ReturnType<NonNullable<(typeof part.views)[K]>>)();
  return { env, log, view, clock };
}
