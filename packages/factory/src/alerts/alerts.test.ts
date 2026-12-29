// why-long: every alert and who gets it, all against the one factory of stand-ins below
import { hostname } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Attempts, Effects, Env, Outside, Questions, Reading, Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import { pushDoer } from '../effects/push.ts';
import { Cards } from '../state/cards.ts';
import { EventLog } from '../state/log.ts';
import { Alerts } from './round.ts';
import { coordinatorWaits } from './coordinator.ts';

const T0 = Date.UTC(2026, 0, 2, 12);
const sha = (c: string): string => c.repeat(40);
const WEB = 'acme/web';
let n = 0;

/** A factory of stand-ins. `witness`: what each source answers when it is asked once more; a missing one does not answer. */
function factory(witness: Record<string, EventIn[]> = {}, more: { alive?: 'yes' | 'no' | 'unknown'; reader?: string | undefined; mode?: 'live' | 'withheld' } = {}) {
  let now = T0;
  const clock = { now: () => new Date(now).toISOString() };
  const log = new EventLog(join(makeTemp('alerts'), `${n++}.db`), clock);
  const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
  const effects: { kind: string; id: string; args: Record<string, unknown> }[] = [];
  const asks: string[] = [];
  const outside: Outside = {
    ask: async (source) => {
      asks.push(source);
      const events = witness[source];
      if (!events) throw new Error('no answer');
      for (const e of events) log.append(e);
      return { source, asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true, events } satisfies Reading;
    },
    alive: () => ('reader' in more ? more.reader : clock.now()),
  };
  const questions: Questions = {
    ask: (q, id, card = '') => void log.append({ kind: 'question', card, ref: id, data: q }),
    answer: (id, a) => (log.one('SELECT 1 AS x FROM open_question WHERE ref = ?', id) ? (log.append({ kind: 'answer', ref: id, data: a }), 'stored') : 'gone'),
  };
  const settings = {
    factory: 'acme', front: {},
    drive: { mode: 'drive', ceiling: 2, min_mem_gb: 1, min_disk_gb: 20 }, tools: [], repos: [{ id: WEB, aliases: [], base: 'dev', local: false }],
    outside: { machine: 'here', janitor: { disks: [{ path: '/data', min_free_gb: 150 }] }, probes: [{ env: 'production', monitor: 'prod' }, { env: 'staging' }], services: [{ id: 'b2-backup', kind: 'b2' }] },
  } as unknown as Settings;
  const env: Env = {
    home: '/nowhere', clock, log, outside, questions, settings, fault: (where, e) => { throw new Error(`${where}: ${String(e)}`); },
    // as the real port does, it writes down how it went: what rings again is read from there
    effects: { mode: more.mode ?? 'live', ask: async (kind, id, args) => (effects.push({ kind, id, args }), log.append({ kind: 'effect', ref: id, data: { kind, phase: 'done', args: {}, result: {} } }), { id, phase: 'done', result: {} }) } satisfies Effects,
    attempts: { alive: async () => more.alive ?? 'no' } as unknown as Attempts,
  };
  log.append({ kind: 'setting', ref: `repo:${WEB}`, at: at(-9999), data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } });
  const alerts = new Alerts(env);
  return {
    env, log, alerts, effects, asks, at,
    /** Appends what happened `min` minutes from noon. */
    put: (min: number, ...events: EventIn[]) => void log.append(...events.map((e) => ({ ...e, at: at(min) }))),
    card: (card: string) => void log.append({ kind: 'card', card, at: at(-9000), data: { by: 'person' } }, { kind: 'field', card, ref: 'verify', at: at(-9000), data: { value: 'it works', by: 'person' } }),
    seen: (ref: string, min: number, ok = true, late_ms = 0, asked = 0) => log.seen({ ref, asked_at: at(asked), answered_at: at(min), late_ms, ok }),
    clock: (min: number) => void (now = T0 + min * 60_000),
    go: async (min: number) => ((now = T0 + min * 60_000), alerts.round()),
    codes: () => alerts.lit().map((l) => l.ref),
    unknown: () => alerts.view().alerts.filter((a) => a.sev === 'info').map((a) => a.id),
  };
}
type F = ReturnType<typeof factory>;
const reading = (ref: string, value: Record<string, unknown>, ok = true): EventIn => ({ kind: 'reading', ref, data: { ok, value } });
const pull = (state: 'open' | 'merged', more: Record<string, unknown> = {}): EventIn => ({ kind: 'pull', ref: `${WEB}#1`, data: { repo: WEB, state, head: sha('a'), base: 'dev', branch: 'a-1-1', cards: ['A-1'], checks: 'green', ...(state === 'merged' ? { merge: sha('b') } : {}), ...more } }) as EventIn;
const run = (id: number, state: 'red' | 'green' | 'running'): EventIn => ({ kind: 'run', ref: `${WEB}:${id}`, data: { repo: WEB, workflow: 'CI', branch: 'dev', sha: sha('d'), state, what: 'check' } });
const says = (up: boolean | null): EventIn[] => [reading('monitor:prod', { up })];
const newest = (hours: number): EventIn[] => [reading('service:b2-backup', { metrics: [{ key: 'newest', value: T0 - hours * 3_600_000 }] })];

const HERE = `machine:${hostname()}`;
/** One row per alert: what speaks for it, and what the witness says for yes, not known and no. */
type Case = { id: string; set: (f: F) => void; yes: Record<string, EventIn[]>; no: Record<string, EventIn[]>; alive?: true };
const CASES: Case[] = [
  { id: 'production-down@env:production', set: (f) => (f.put(-2, reading('site:production', { status: 503 }, false)), f.seen('site:production', 0)), yes: { monitors: says(false) }, no: { monitors: says(true) } },
  { id: `line-stuck@pr:${WEB}#1`, set: (f) => (f.card('A-1'), f.put(-90, pull('open'))), yes: { [`pull:${WEB}#1`]: [] }, no: { [`pull:${WEB}#1`]: [pull('merged')] } },
  { id: 'line-stuck@env:test-site', set: (f) => (f.card('A-1'), f.put(-150, pull('merged'))), yes: { 'site:staging': [] }, no: { 'site:staging': [{ kind: 'arrived', ref: 'staging', data: { repo: WEB, merge: sha('b'), build: sha('c') } }] } },
  { id: 'backup-stale@service:prod-db', set: (f) => f.put(-5, reading('backup:prod-db', { age_h: 40 })), yes: { 'service:b2-backup': newest(40) }, no: { 'service:b2-backup': newest(3) } },
  { id: 'disk-low@machine:far', set: (f) => f.put(-5, reading('machine:far', { 'disk:/:used_pct': 97, 'disk:/:size_gb': 100 })), yes: { 'machine:far': [reading('machine:far', { 'disk:/:used_pct': 98 })] }, no: { 'machine:far': [reading('machine:far', { 'disk:/:used_pct': 60 })] } },
  // a data disk of this machine under the floor the settings name for it, long before it is 95 % full
  { id: `disk-low@${HERE}`, set: (f) => f.put(-5, reading(HERE, { 'disk:/data:used_pct': 88, 'disk:/data:size_gb': 1000 })), yes: { [HERE]: [reading(HERE, { 'disk:/data:used_pct': 88, 'disk:/data:size_gb': 1000 })] }, no: { [HERE]: [reading(HERE, { 'disk:/data:used_pct': 79, 'disk:/data:size_gb': 1000 })] } },
  // room is left, the file numbers are not; and 80 % of the room is enough to say so
  { id: 'disk-low@machine:full-of-files', set: (f) => f.put(-5, reading('machine:full-of-files', { 'disk:/fast:used_pct': 30, 'disk:/fast:size_gb': 100, 'disk:/fast:inodes_pct': 80 })), yes: { 'machine:full-of-files': [reading('machine:full-of-files', { 'disk:/fast:used_pct': 30, 'disk:/fast:size_gb': 100, 'disk:/fast:inodes_pct': 81 })] }, no: { 'machine:full-of-files': [reading('machine:full-of-files', { 'disk:/fast:used_pct': 30, 'disk:/fast:size_gb': 100, 'disk:/fast:inodes_pct': 79 })] } },
  { id: 'disk-low@machine:filling', set: (f) => f.put(-5, reading('machine:filling', { 'disk:/:used_pct': 80, 'disk:/:size_gb': 100 })), yes: { 'machine:filling': [reading('machine:filling', { 'disk:/:used_pct': 80, 'disk:/:size_gb': 100 })] }, no: { 'machine:filling': [reading('machine:filling', { 'disk:/:used_pct': 79, 'disk:/:size_gb': 100 })] } },
  {
    id: 'machine-offline@machine:far', set: (f) => (f.seen('machine:far', -20), f.put(-30, reading(`runner:${WEB}:r-far`, { online: true }))),
    yes: { [`runners:${WEB}`]: [reading(`runner:${WEB}:r-far`, { online: false })] }, no: { [`runners:${WEB}`]: [reading(`runner:${WEB}:r-far`, { online: true })] },
  },
  { id: 'cert-expiring@service:acme.example', set: (f) => f.put(-5, reading('cert:acme.example', { not_after: '2026-01-10T00:00:00Z' })), yes: { 'cert:acme.example': [] }, no: { 'cert:acme.example': [reading('cert:acme.example', { not_after: '2026-04-10T00:00:00Z' })] } },
];

describe('an alert is lit when its witness says yes, and only then', () => {
  test.each(CASES)('$id', async ({ id, set, yes, no }) => {
    for (const [witness, lit, unknown] of [[yes, [id], []], [no, [], []], [{}, [], [id]]] as const) {
      const f = factory(witness);
      set(f);
      await f.go(0);
      expect([f.codes(), f.unknown()]).toEqual([lit, unknown]);
    }
  });

  test('base-red: a red finished run lights at once, and one that waits or runs does not hide it', async () => {
    const f = factory();
    f.put(-5, run(1, 'red'));
    f.put(-1, run(2, 'running'));
    await f.go(0);
    expect([f.codes(), f.effects]).toEqual([[`base-red@branch:${WEB}:dev`], []]);
    f.put(7, run(2, 'green'));
    await f.go(8);
    expect(f.codes()).toEqual([]);
  });

  test('base-red: one P0 card with the alert, a new one only when the branch turns red again after the last was dealt with', async () => {
    const f = factory();
    const cards = (): unknown[] => f.log.all(`SELECT c.card, (SELECT value FROM field p WHERE p.card = c.card AND p.name = 'priority') AS priority FROM card c ORDER BY c.card`).map((r) => [r.card, r.priority]);
    const turn = async (min: number, id: number, state: 'red' | 'green'): Promise<void> => (f.put(min, run(id, state)), f.go(min));
    f.put(-6, { kind: 'run', ref: `${WEB}:0`, data: { repo: WEB, workflow: 'CI', branch: 'dev', sha: sha('c'), state: 'cancelled', what: 'check' } });
    await f.go(-5);
    expect(cards()).toEqual([]);
    await turn(0, 1, 'red');
    await turn(1, 2, 'red');
    expect([f.codes(), cards()]).toEqual([[`base-red@branch:${WEB}:dev`], [['ACME-1', 'P0']]]);
    // green and red again while the card is open: the same card
    await turn(2, 3, 'green');
    await turn(3, 4, 'red');
    expect(cards()).toEqual([['ACME-1', 'P0']]);
    f.put(4, { kind: 'dropped', card: 'ACME-1', data: { by: 'coordinator', reason: 'flaky' } });
    await f.go(5);
    expect(cards()).toEqual([['ACME-1', 'P0']]);
    await turn(6, 5, 'green');
    await turn(7, 6, 'red');
    expect(cards()).toEqual([['ACME-1', 'P0'], ['ACME-2', 'P0']]);
  });

  // the three lists that promise something, each broken once
  test.each([
    ['AI works on it, and its process is gone', (f: F): void => f.put(-5, { kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller', unit: 'u' } }), /A-1\.1 has no living process/],
    ['queued, a place is free and nobody starts it', () => undefined, /could start and a place is free for 3 min/],
    ['waits for a time, and the time has passed', (f: F): void => f.put(-120,{ kind: 'wait', card: 'A-1', data: { by: 'coordinator', check_at: f.at(-60) } }), /stuck for 60 min: wait_due/],
  ] as const)('card-stuck: %s', async (_name, set, text) => {
    const f = factory();
    f.card('A-1');
    set(f);
    await f.go(0);
    await f.go(3);
    expect(f.codes()).toEqual(['card-stuck@item:A-1']);
    expect(f.alerts.view().alerts[0]?.text).toMatch(text);
  });

  test.each([['no', ['card-stuck@item:A-1']],['yes', []], ['unknown', []]] as const)('card-stuck, and systemd says the last worker lives: %s', async (alive, lit) => {
    const f = factory({}, { alive });
    f.card('A-1');
    for (const i of [1, 2, 3]) f.put(-i, { kind: 'lease', card: 'A-1', ref: `w${i}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `w${i}`, data: { how: 'nothing' } });
    await f.go(0);
    expect(f.codes()).toEqual(lit);
  });

  test('a card that only waits for the test site is not stuck itself: line-stuck says it once, for the site', async () => {
    const f = factory();
    f.card('A-1');
    f.put(0, pull('merged'));
    await f.go(239);
    expect(f.codes()).toEqual([]);
    await f.go(241);
    expect(f.codes()).not.toContain('card-stuck@item:A-1');
  });

  test.each<[string, EventIn]>([
    ['a wait that names them', { kind: 'wait', card: 'A-2', data: { by: 'coordinator', cards: ['A-1'] } }],
    ['its depends_on', { kind: 'field', card: 'A-2', ref: 'depends_on', data: { value: ['A-1'], by: 'coordinator' } }],
  ])('card-stuck: a day of waiting for other cards, counted from %s', async (_name, named) => {
    const f = factory({}, { alive: 'yes' });
    f.card('A-1');
    f.card('A-2');
    f.put(0, { kind: 'lease', card: 'A-1', ref: 'w', data: { role: 'build', by: 'tiller', unit: 'u' } }, named);
    await f.go(1439);
    expect(f.codes()).toEqual([]);
    await f.go(1441);
    expect(f.codes()).toEqual(['card-stuck@item:A-2']);
    expect(f.alerts.view().alerts[0]?.text).toMatch(/stuck for 24 h: cards/);
  });

  test('card-stuck: a day for two cards that wait for each other', async () => {
    const f = factory();
    f.card('A-1');
    f.card('A-2');
    f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', cards: ['A-2'] } }, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', cards: ['A-1'] } });
    await f.go(1439);
    expect(f.codes()).toEqual([]);
    await f.go(1441);
    expect(f.codes().sort()).toEqual(['card-stuck@item:A-1', 'card-stuck@item:A-2']);
  });

  test('card-stuck: a day of waiting for a card that is queued behind a full house', async () => {
    const f = factory({}, { alive: 'yes' });
    for (const card of ['A-1', 'A-2', 'A-3', 'A-4']) f.card(card);
    // the two places of the settings are taken, so A-1 takes its turn
    for (const card of ['A-3', 'A-4']) f.put(0, { kind: 'lease', card, ref: `w-${card}`, data: { role: 'build', by: 'tiller', unit: 'u' } });
    f.put(0, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', cards: ['A-1'] } });
    await f.go(1439);
    expect(f.codes()).toEqual([]);
    await f.go(1441);
    expect(f.codes()).toEqual(['card-stuck@item:A-2']);
    expect(f.alerts.view().alerts[0]?.text).toMatch(/stuck for 24 h: cards/);
  });

  test.each<[string, (f: ReturnType<typeof factory>) => void]>([
    ['an outside person', (f) => f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', person: 'Alex', check_at: f.at(20_000) } })],
    ['you', (f) => f.put(0, { kind: 'question', card: 'A-1', ref: 'ask:A-1:q1', data: { kind: 'answer', by: 'coordinator', text: 'Go?', options: [], about: {} } })],
  ])('card-stuck: not for a card that waits for a card which is with %s', async (_name, hand) => {
    const f = factory();
    f.card('A-1');
    f.card('A-2');
    hand(f);
    f.put(0, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', cards: ['A-1'] } });
    await f.go(1441);
    expect(f.codes()).toEqual([]);
    await f.go(14_400);
    expect(f.codes()).toEqual([]);
  });

  test('card-stuck: a wait is counted from when it began,not from when the card came to its station', async () => {
    const f = factory();
    f.card('A-1');
    f.put(-300, { kind: 'lease', card: 'A-1', ref: 'w', data: { role: 'build', by: 'tiller' } });
    f.put(-1, pull('open', { checks: 'running' }), { kind: 'lease_end', card: 'A-1', ref: 'w', data: { how: 'handed_over' } });
    await f.go(0);
    await f.go(100);
    expect(f.codes()).toEqual([]);
    await f.go(120);
    expect(f.codes()).toEqual(['card-stuck@item:A-1']);
    expect(f.alerts.view().alerts[0]?.text).toMatch(/stuck for 2 h: checks_on_head/);
  });

  test('card-stuck: three runs that handed nothing over, but commits wait: five minutes for their pull request', async () => {
    const f = factory();
    f.card('A-1');
    f.put(-10, { kind: 'branch', ref: `${WEB}:a-1`, data: { repo: WEB, head: sha('e'), unmerged: true, cards: ['A-1'] } });
    for (const i of [3, 2, 1]) f.put(-i, { kind: 'lease', card: 'A-1', ref: `w${i}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `w${i}`, data: { how: 'nothing' } });
    await f.go(0);
    expect(f.codes()).toEqual([]);
    await f.go(5);
    expect(f.codes()).toEqual(['card-stuck@item:A-1']);
  });

  test('card-stuck: not for a finished pull request that line-stuck already names', async () => {
    const f = factory({ [`pull:${WEB}#1`]: [] });
    f.card('A-1');
    f.put(-150, pull('open'));
    await f.go(0);
    expect(f.codes()).toEqual([`line-stuck@pr:${WEB}#1`]);
  });

  test('card-stuck: not while somebody has the card or knows what it waits for', async () => {
    const f = factory();
    f.card('A-1');
    for (const i of [1, 2, 3]) f.put(-i, { kind: 'lease', card: 'A-1', ref: `w${i}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `w${i}`, data: { how: 'nothing' } });
    f.put(-0.5, { kind: 'wait', card: 'A-1', data: { by: 'person', until: f.at(60) } });
    await f.go(0);
    expect(f.codes()).toEqual([]);
  });

  test('card-stuck: an agent that Tiller did not start has the card, and nobody heard of it for two hours', async () => {
    const f = factory({}, { alive: 'unknown' });
    const use = (min: number): void => f.put(min, { kind: 'usage', ref: 'claude-code:x/a1', data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    for (const c of ['A-1', 'A-2', 'A-3', 'A-4']) f.card(c);
    f.put(-6000, { kind: 'lease', card: 'A-1', ref: 'agent:a1', data: { role: 'build', by: 'coordinator' } });
    // a person has it himself; Tiller watches its own; one began just now
    f.put(-6000, { kind: 'lease', card: 'A-2', ref: 'A-2.person-1', data: { role: 'person', by: 'person' } }, { kind: 'lease', card: 'A-3', ref: 'A-3.1', data: { role: 'build', by: 'tiller', unit: 'u' } });
    f.put(-60, { kind: 'lease', card: 'A-4', ref: 'agent:a4', data: { role: 'verify', by: 'coordinator' } });
    // the old Tiller's own worker: its session is linked to the card, and its name says nothing
    f.card('A-5');
    f.put(-180, { kind: 'lease', card: 'A-5', ref: 'A-5#2.a1', data: { role: 'build', by: 'tiller' } });
    f.put(-179, { kind: 'session', ref: 'claude-code:s5', data: { tool: 'claude-code', cwd: '/w' } }, { kind: 'link', card: 'A-5', ref: 'claude-code:s5', data: { on: true, by: 'tiller', what: 'session' } });
    const five = (min: number): void => f.put(min, { kind: 'usage', ref: 'claude-code:s5', data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    five(-1);
    use(-30);
    await f.go(0);
    expect(f.codes()).toEqual([]);
    // the transcripts are read again before it is said; no answer from there is no sign of life either
    five(50);
    f.seen('usage', 99, true, 0, 99);
    await f.go(100);
    expect([f.codes(), f.asks]).toEqual([['card-stuck@item:A-1', 'card-stuck@item:A-4'], ['usage', 'usage']]);
    expect(f.alerts.view().alerts.find((a) => a.id === 'card-stuck@item:A-1')?.text).toMatch(/^A-1: agent:a1, which Tiller did not start, .*not heard of for 2 h.*tiller drive stop A-1/);
    expect(f.alerts.view().alerts.find((a) => a.id === 'card-stuck@item:A-4')?.text).toMatch(/Tiller cannot tell whether it still works/);
    // it writes again
    use(100);
    await f.go(101);
    expect(f.codes()).toEqual(['card-stuck@item:A-4']);
    f.put(102, { kind: 'lease_end', card: 'A-4', ref: 'agent:a4', data: { how: 'interrupted' } });
    await f.go(103);
    expect(f.codes()).toEqual([]);
    f.seen('usage', 171, true, 0, 171);
    await f.go(172);
    expect(f.codes()).toEqual(['card-stuck@item:A-5']);
  });

  test('line-stuck: commits that nobody goes on with, for an hour', async () => {
    const f = factory({ [`pull:${WEB}:a-1-2`]: [] });
    f.card('A-1');
    f.put(-90, pull('merged'), { kind: 'arrived', ref: 'staging', data: { repo: WEB, merge: sha('b'), build: sha('c') } }, { kind: 'branch', ref: `${WEB}:a-1-2`, data: { repo: WEB, head: sha('e'), unmerged: true, cards: ['A-1'] } });
    await f.go(-31);
    expect(f.codes()).toEqual([]);
    await f.go(0);
    expect(f.codes()).toEqual([`line-stuck@branch:${WEB}:a-1-2`]);
  });

  test('line-stuck: not for the branch of a squash merge, and for an older look only an hour after the merge', async () => {
    const f = factory({ [`pull:${WEB}:a-1-2`]: [] });
    f.card('A-1');
    const branch = (head: string): EventIn => ({ kind: 'branch', ref: `${WEB}:a-1-2`, data: { repo: WEB, head: sha(head), unmerged: true, cards: ['A-1'] } });
    const arrived: EventIn = { kind: 'arrived', ref: 'staging', data: { repo: WEB, merge: sha('b'), build: sha('c') } };
    // the look was taken before the last push: its head is not the one that was merged
    f.put(-180, branch('e'));
    f.put(-30, pull('merged'), arrived);
    await f.go(0);
    expect(f.codes()).toEqual([]);
    f.put(1, branch('a'));
    await f.go(120);
    expect(f.codes()).toEqual([]);
    f.put(121, branch('f'));
    await f.go(182);
    expect(f.codes()).toEqual([`line-stuck@branch:${WEB}:a-1-2`]);
  });

  test('your-word-waiting: a word nobody used, not one that was taken up or settled', async () => {
    // nothing is dispatched here: the cards that could start are not this test's matter
    const f = factory({}, { mode: 'withheld' });
    f.card('A-1');
    f.card('A-2');
    for (const c of ['A-1', 'A-2']) f.put(-40, { kind: 'message', card: c, ref: `m-${c}`, data: { by: 'person', kind: 'comment', text: 'no, blue' } });
    f.put(-20, { kind: 'field', card: 'A-2', ref: 'text', data: { value: 'blue', by: 'coordinator' } });
    await f.go(0);
    expect(f.codes()).toEqual(['your-word-waiting@item:A-1']);
    f.put(1, { kind: 'message', ref: 'd', data: { by: 'coordinator', kind: 'done', text: '', answers: 'message:m-A-1' } });
    await f.go(2);
    expect(f.codes()).toEqual([]);
  });

  test('REQ-723: the phone page not pushed for over ten minutes lights an alert, and a push puts it out', async () => {
    const down = [reading('push:phone', {}, false)];
    const f = factory({ 'push:phone': down });
    f.put(0, ...down);
    await f.go(9);
    expect(f.codes()).toEqual([]);
    await f.go(11);
    expect(f.codes()).toEqual(['phone-stale@service:phone-page']);
    f.put(12, reading('push:phone', {}));
    await f.go(13);
    expect(f.codes()).toEqual([]);
    // a later failure has ten minutes of its own
    f.put(14, ...down);
    await f.go(20);
    expect(f.codes()).toEqual([]);
  });

  test('tiller-sick: the reader is silent, or ready cards and a free place go together for ten minutes', async () => {
    const f = factory({}, { reader: undefined });
    f.put(-10, { kind: 'self', ref: 'start', data: {} });
    await f.go(0);
    expect(f.codes()).toEqual(['tiller-sick@daemon:reader']);
    const g = factory();
    g.card('A-1');
    await g.go(0);
    await g.go(9);
    // the card that was not started is named long before Tiller calls itself sick
    expect(g.codes()).toEqual(['card-stuck@item:A-1']);
    await g.go(11);
    expect(g.codes()).toEqual(['card-stuck@item:A-1', 'tiller-sick@daemon:idle']);
    g.put(12, { kind: 'lease', card: 'A-1', ref: 'w', data: { role: 'build', by: 'tiller' } });
    await g.go(12);
    expect(g.codes()).toEqual([]);
  });
});

// The false alerts 66, 70, 76, 77, 78 and 82 of docs/alerts-accuracy.md (REQ-621), played again
describe('no false alarm', () => {
  const ID = 'card-stuck@item:A-1';

  // 66, 76, 77, 78: "stuck for 90 min" seconds after the time of a wait had come
  test('a wait for a pull request, set 90 minutes ago, whose time to look has just come', async () => {
    const f = factory();
    f.card('A-1');
    f.put(-90, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', check_at: f.at(0), note: '[pr:acme/web#1]' } });
    for (const min of [-1, 0.1, 3, 59]) {
      await f.go(min);
      expect(f.codes()).toEqual([]);
    }
    // nobody looked for an hour: then it is stuck
    await f.go(61);
    expect(f.codes()).toEqual([ID]);
    expect(f.alerts.view().alerts[0]?.text).toMatch(/stuck for 61 min: wait_due/);
  });

  test('a wait for a time, seconds after that time: the list still has the card waiting', async () => {
    const f = factory();
    f.card('A-1');
    f.put(-90, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', until: f.at(0.5), check_at: f.at(0.5) } });
    await f.go(0.1);
    await f.go(0.6);
    expect(f.codes()).toEqual([]);
  });

  /** An agent of the coordinator has the card, and finishes in the same minute: the list still shows it as worked on. */
  const handOver = (f: F): void => {
    f.card('A-1');
    f.put(-10, { kind: 'link', card: 'A-1', ref: 'claude-code:x/a1', data: { on: true, by: 'coordinator', what: 'session' } });
    f.put(-1, { kind: 'usage', ref: 'claude-code:x/a1', data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
  };
  const finished = (f: F): void => f.put(0, reading('finished:claude-code:x/a1', { finished: true }));

  // 70, 82: "shows as worked on, and nobody holds it" in the seconds of a hand-over
  test('a hand-over of some seconds', async () => {
    const f = factory();
    handOver(f);
    await f.go(0);
    finished(f);
    for (const min of [0.1, 0.3, 1.1]) {
      await f.go(min);
      expect(f.codes()).toEqual([]);
    }
    // and when nobody takes it on after that, it is still said
    await f.go(4);
    expect(f.codes()).toEqual([ID]);
    expect(f.alerts.view().alerts[0]?.text).toMatch(/could start and a place is free/);
  });

  test('a card that goes on showing as worked on, and nobody holds it', async () => {
    const f = factory();
    // no free place, so that nothing else speaks for the card
    f.env.settings.drive.ceiling = 0;
    handOver(f);
    const stale = new Cards(f.env).places;
    const shown = vi.spyOn(Cards.prototype, 'places', 'get').mockReturnValue(stale);
    try {
      finished(f);
      await f.go(0);
      expect(f.codes()).toEqual([]);
      await f.go(3);
      expect(f.codes()).toEqual([ID]);
      expect(f.alerts.view().alerts[0]?.text).toMatch(/nobody holds it/);
    } finally {
      shown.mockRestore();
    }
  });
});

describe('not right after it was dealt with', () => {
  /** A time to look again that passed an hour ago: stuck, unless somebody has just seen to it. */
  const due = (): F => {
    const f = factory();
    f.card('A-1');
    f.put(-180, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', check_at: f.at(-120) } });
    return f;
  };

  test.each<[string, EventIn]>([
    ['its text was changed', { kind: 'field', card: 'A-1', ref: 'text', data: { value: 'blue', by: 'coordinator' } }],
    ['it was sent back', { kind: 'sent_back', card: 'A-1', data: { by: 'person', reason: 'again' } }],
    ['words were left for its worker', { kind: 'told', card: 'A-1', ref: 't', data: { by: 'coordinator', text: 'blue' } }],
  ])('%s: quiet for half an hour, then the alert if nothing came of it', async (_name, done) => {
    const f = due();
    f.put(-1, done);
    await f.go(0);
    await f.go(28);
    expect(f.codes()).toEqual([]);
    await f.go(90);
    expect(f.codes()).toEqual(['card-stuck@item:A-1']);
  });

  test('what was written before the trouble began does not keep it quiet', async () => {
    const f = factory();
    f.card('A-1');
    f.put(-20, { kind: 'field', card: 'A-1', ref: 'text', data: { value: 'blue', by: 'person' } });
    for (const n of [1, 2, 3]) f.put(-10, { kind: 'lease', card: 'A-1', ref: `a${n}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `a${n}`, data: { how: 'nothing', why: 'ended' } });
    await f.go(0);
    expect(f.codes()).toEqual(['card-stuck@item:A-1']);
  });

  test('commits that wait in no merge: the hour is counted from the end of the last run', async () => {
    const f = factory({ [`pull:${WEB}:a-1-2`]: [] });
    f.card('A-1');
    f.put(-300, pull('merged'), { kind: 'arrived', ref: 'staging', data: { repo: WEB, merge: sha('b'), build: sha('c') } }, { kind: 'branch', ref: `${WEB}:a-1-2`, data: { repo: WEB, head: sha('e'), unmerged: true, cards: ['A-1'] } });
    f.put(-90, { kind: 'lease', card: 'A-1', ref: 'w', data: { role: 'build', by: 'tiller' } });
    f.put(-1, { kind: 'lease_end', card: 'A-1', ref: 'w', data: { how: 'interrupted' } });
    await f.go(0);
    expect(f.codes()).not.toContain(`line-stuck@branch:${WEB}:a-1-2`);
    await f.go(60);
    expect(f.codes()).toContain(`line-stuck@branch:${WEB}:a-1-2`);
  });
});

describe('not from what was read before a start', () => {
  const SOURCE = `github:${WEB}`;
  const restarted = (): F => {
    const f = factory();
    f.card('A-1');
    f.put(-150, pull('open'));
    f.seen(SOURCE, -20, true, 0, -20);
    f.put(0, { kind: 'self', ref: 'start', data: {} });
    return f;
  };
  const lines = (f: F): string[] => f.codes().filter((c) => !c.startsWith('tiller-sick'));

  test('a pull request that was merged meanwhile raises no alert', async () => {
    const f = restarted();
    await f.go(0);
    expect([lines(f), f.asks]).toEqual([[], []]);
    f.put(1, pull('merged'), { kind: 'arrived', ref: 'staging', data: { repo: WEB, merge: sha('b'), build: sha('c') } });
    f.seen(SOURCE, 1, true, 0, 1);
    await f.go(2);
    expect(lines(f)).toEqual([]);
  });

  test.each([['answered again', 1], ['gave no answer for ten minutes', 11]] as const)('one that is still open is named once the source %s', async (what, min) => {
    const f = factory({ [`pull:${WEB}#1`]: [] });
    f.card('A-1');
    f.put(-150, pull('open'));
    f.seen(SOURCE, -20, true, 0, -20);
    f.put(0, { kind: 'self', ref: 'start', data: {} });
    await f.go(0);
    expect(lines(f)).toEqual([]);
    if (what === 'answered again') f.seen(SOURCE, min, true, 0, min);
    await f.go(min);
    expect(lines(f)).toEqual([`line-stuck@pr:${WEB}#1`]);
  });
});

describe('a card that waits for the coordinator', () => {
  const ID = 'card-stuck@item:A-1';
  /** A worker stopped with a question at noon. */
  const asks = (): F => {
    const f = factory();
    f.card('A-1');
    f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'A-1.1', person: 'coordinator', note: 'which colour?' } });
    return f;
  };
  const putOff = (f: F): EventIn => ({ kind: 'wait', card: 'A-1', data: { by: 'coordinator', until: f.at(6000), check_at: f.at(6000), note: 'tomorrow' } });
  const hold: EventIn = { kind: 'field', card: 'A-1', ref: 'hold', data: { value: 'later', by: 'coordinator' } };
  const rings = (f: F): number => f.effects.filter((e) => e.kind === 'phone.push').length;
  /** Without the pushes of alerts that nobody took. */
  const waitRings = (f: F): number => f.effects.filter((e) => e.id.startsWith('push:coordinator:')).length;

  test.each(['a delay', 'a hold', 'a note'] as const)('%s ends neither its alert nor the four hours', async (what) => {
    const f = asks();
    await f.go(1);
    f.put(100, what === 'a delay' ? putOff(f) : what === 'a hold' ? hold : { kind: 'message', card: 'A-1', ref: 'n', data: { by: 'coordinator', kind: 'comment', text: 'seen' } });
    await f.go(121);
    expect(f.codes()).toContain(ID);
    f.alerts.ack({ id: ID, note: 'later', eta: '10h' }, { by: 'coordinator', from: 'cli' });
    await f.go(239);
    expect([f.codes().includes(ID), rings(f)]).toEqual([true, 0]);
    await f.go(241);
    expect([f.codes().includes(ID), rings(f)]).toEqual([true, 1]);
  });

  test.each([['runs out', 30], ['runs out', 180], ['is ended by Tiller', 6000]] as const)('a delay that %s after %i min changes nothing', async (how, min) => {
    const f = asks();
    await f.go(1);
    f.put(2, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', until: f.at(min), check_at: f.at(min), note: 'later' } });
    await f.go(3);
    if (how === 'is ended by Tiller') f.put(4, { kind: 'wait_end', card: 'A-1', data: { by: 'tiller' } });
    await f.go(121);
    await f.go(181);
    expect([f.codes().includes(ID), waitRings(f)]).toEqual([true, 0]);
    await f.go(241);
    expect([f.codes().includes(ID), waitRings(f)]).toEqual([true, 1]);
  });

  test('a hold on the word of the user ends the alert and the wait', async () => {
    const f = asks();
    await f.go(1);
    await f.go(121);
    expect(f.codes()).toContain(ID);
    f.put(122, { kind: 'answer', ref: 'ask:A-1:q1', data: { by: 'person', outcome: 'answer', text: 'nobody moves for now', key: 'k' } }, hold);
    await f.go(123);
    await f.go(400);
    expect([f.codes().includes(ID), waitRings(f)]).toEqual([false, 0]);
  });

  test('the phone is silent while a time named for the card is near and not there yet', async () => {
    const f = asks();
    await f.go(1);
    f.put(2, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', until: f.at(900), check_at: f.at(900), note: 'after the run of tonight' } });
    await f.go(3);
    await f.go(600);
    expect(waitRings(f)).toBe(0);
    await f.go(901);
    expect(waitRings(f)).toBe(1);
  });

  test('a delay that somebody clears hands the card back, and ends the wait', async () => {
    const f = asks();
    await f.go(1);
    await f.go(121);
    f.put(122, putOff(f));
    await f.go(123);
    f.put(124, { kind: 'wait_end', card: 'A-1', data: { by: 'coordinator' } });
    await f.go(125);
    await f.go(300);
    expect(waitRings(f)).toBe(0);
  });

  test('a lit alert stays through a delay, and ends when the card is taken up', async () => {
    const f = asks();
    await f.go(1);
    await f.go(121);
    f.put(122, putOff(f));
    await f.go(123);
    expect(f.codes()).toEqual([ID]);
    f.put(124, { kind: 'lease', card: 'A-1', ref: 'A-1.2', data: { role: 'build', by: 'tiller' } });
    await f.go(125);
    expect(f.codes()).toEqual([]);
    await f.go(300);
    expect(rings(f)).toBe(0);
  });

  test.each(['a delay', 'a hold'] as const)('three runs that handed nothing over: %s does not clear the lit alert', async (what) => {
    const f = factory();
    f.card('A-1');
    for (const i of [3, 2, 1]) f.put(-i - 5, { kind: 'lease', card: 'A-1', ref: `w${i}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `w${i}`, data: { how: 'nothing' } });
    await f.go(0);
    expect(f.codes()).toEqual([ID]);
    f.put(10, what === 'a delay' ? putOff(f) : hold);
    await f.go(11);
    expect(f.codes()).toContain(ID);
    await f.go(241);
    expect([f.codes().includes(ID), waitRings(f)]).toEqual([true, 1]);
  });

  test('a card with no next step (待协调) is one too: a delay does not end it, and the phone rings', async () => {
    const f = factory();
    f.card('A-1');
    f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'coordinator' } });
    await f.go(1);
    expect(coordinatorWaits(f.log).map((w) => w.why)).toEqual(['no_time']);
    f.put(2, { kind: 'wait', card: 'A-1', data: { by: 'coordinator', until: f.at(30), check_at: f.at(30), note: 'later' } });
    await f.go(90);
    await f.go(245);
    expect(f.codes()).toContain(ID);
    expect(waitRings(f)).toBe(1);
  });

  test('the phone rings once, also after Tiller began anew, and a push that failed is sent again', async () => {
    const f = asks();
    let fail = true;
    const sent: unknown[] = [];
    const port = new EffectPort(f.log, 'live');
    port.register({ 'phone.push': async (a) => { if (fail) throw new Error('ntfy answered 500'); sent.push(a); return {}; } });
    f.env.effects = port;
    await f.go(1);
    await f.go(241);
    fail = false;
    await f.go(250);
    expect(sent).toEqual([]);
    await f.go(280);
    await f.go(600);
    f.clock(601);
    await new Alerts(f.env).round();
    expect(sent.filter((a) => (a as { title: string }).title === 'Tiller: waiting for the coordinator')).toEqual([{ title: 'Tiller: waiting for the coordinator', text: 'A-1 has waited for the coordinator for over 4 hours' }]);
  });
});

describe('the four ways an alert goes', () => {
  const ID = 'card-stuck@item:A-1';
  const work: EventIn = { kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller', unit: 'u' } };

  test.each([['yes', []], ['no', [ID]]] as const)('a worker on the card, and its process lives: %s', async (alive, lit) => {
    const f = factory({}, { alive });
    f.card('A-1');
    f.put(-60, work);
    for (const min of [0, 3, 60]) await f.go(min);
    expect(f.codes()).toEqual(lit);
  });

  test.each<[string, EventIn]>([
    ['dispatched', work],
    ['closed', { kind: 'dropped', card: 'A-1', data: { by: 'person', reason: 'not needed' } }],
  ])('a lit one goes out by itself when the card is %s', async (_how, event) => {
    const f = factory({}, { alive: 'yes' });
    f.card('A-1');
    f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'A-1.1', person: 'coordinator', note: 'which colour?' } });
    await f.go(1);
    await f.go(121);
    await f.go(370);
    expect([f.codes(), f.alerts.view().asked]).toEqual([[ID], 1]);
    // before a worker is sent, the question it stopped with is answered
    if (event.kind === 'lease') f.put(371, { kind: 'wait_end', card: 'A-1', data: { by: 'coordinator' } });
    f.put(371, event);
    await f.go(372);
    expect([f.codes(), f.log.all('SELECT ref FROM open_question')]).toEqual([[], []]);
  });

  /** An agent of the coordinator that names the card, and is heard of at `min`. */
  const agent = (min: number): EventIn[] => [
    ...(min === 122 ? [{ kind: 'link', card: 'A-1', ref: 'claude-code:s/a', data: { on: true, by: 'coordinator', what: 'session' } } as EventIn] : []),
    { kind: 'usage', ref: 'claude-code:s/a', data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } },
  ];
  test.each<[string, (f: F) => void]>([
    ['a question', (f) => f.put(0, { kind: 'wait', card: 'A-1', data: { by: 'A-1.1', person: 'coordinator', note: 'which colour?' } })],
    ['three runs', (f) => { for (const i of [3, 2, 1]) f.put(-i - 5, { kind: 'lease', card: 'A-1', ref: `w${i}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: `w${i}`, data: { how: 'nothing' } }); }],
  ])('a lit one (%s) goes out while an agent of the coordinator has the card, and is back when the agent is silent', async (_why, cause) => {
    const f = factory();
    f.card('A-1');
    cause(f);
    await f.go(0);
    await f.go(121);
    expect(f.codes()).toEqual([ID]);
    const rung = f.effects.length;
    // past the four hours
    for (let min = 122; min <= 302; min += 5) {
      f.put(min, ...agent(min));
      await f.go(min);
      expect(f.codes()).toEqual([]);
    }
    expect([f.effects.length, f.log.all('SELECT ref FROM open_question')]).toEqual([rung, []]);
    await f.go(330);
    expect(f.codes()).toEqual([ID]);
  });

  test.each<[string, EventIn]>([
    ['an agent has the card', agent(122)[0] as EventIn],
    ['the card is closed', { kind: 'dropped', card: 'A-1', data: { by: 'person', reason: 'not needed' } }],
  ])('your word: a lit one goes out when %s', async (_how, event) => {
    const f = factory({}, { mode: 'withheld' });
    f.card('A-1');
    f.put(0, { kind: 'message', card: 'A-1', ref: 'm', data: { by: 'person', kind: 'comment', text: 'no, blue' } });
    await f.go(31);
    expect(f.codes()).toContain('your-word-waiting@item:A-1');
    f.put(122, event);
    for (const min of [122, 124]) await f.go(min);
    expect(f.codes()).not.toContain('your-word-waiting@item:A-1');
  });

  test('nobody takes it: the phone rings once after 30 minutes, the person is asked after four hours', async () => {
    const f = factory({ [`pull:${WEB}#1`]: [] });
    const sent: unknown[] = [];
    const port = new EffectPort(f.log, 'live');
    port.register({ 'phone.push': async (a) => (sent.push(a), {}) });
    f.env.effects = port;
    f.card('A-1');
    f.put(-90, pull('open'));
    await f.go(0);
    await f.go(29);
    expect([f.alerts.view().assigned, sent]).toEqual([1, []]);
    for (const min of [30, 31, 120]) await f.go(min);
    expect(f.alerts.view().asked).toBe(0);
    await f.go(241);
    expect([f.alerts.view().asked, sent]).toEqual([1, [{ title: 'Tiller: nobody took line-stuck', text: expect.stringContaining('A-1') }]]);
  });

  test("Tiller's own error: one is a line in the log, the same one three times is an alert that rings the phone", async () => {
    const f = factory();
    const fault = (min: number): void => f.put(min, { kind: 'self', ref: 'fault', data: { text: 'alerts: Error: no such column' } });
    fault(0);
    fault(1);
    f.put(1, { kind: 'self', ref: 'fault', data: { text: 'outside: Error: other place' } });
    await f.go(2);
    expect(f.codes()).toEqual([]);
    fault(3);
    await f.go(4);
    expect([f.codes(), f.effects.map((e) => e.kind)]).toEqual([['tiller-sick@daemon:fault'], ['phone.push']]);
    await f.go(20);
    expect(f.codes()).toEqual([]);
  });
});

test('production that gives no answer: two misses while our own loop was on time', async () => {
  for (const [last, late, lit] of [[-0.5, 0, []], [-1, 6000, []], [-1, 0, ['production-down@env:production']]] as const) {
    const f = factory({ monitors: says(false) });
    f.seen('site:production', last, false, late);
    await f.go(0);
    expect(f.codes()).toEqual(lit);
  }
});

test('several unrelated sources that fail at once say nothing about any of them', async () => {
  const f = factory({ [`runners:${WEB}`]: [reading(`runner:${WEB}:r-far`, { online: false })] });
  CASES.find((c) => c.id.startsWith('machine-offline'))?.set(f);
  for (const s of ['machine:far', 'service:mail', 'github:acme/web']) f.seen(s, -20, false);
  await f.go(0);
  expect(f.codes()).toEqual([]);
});

describe('who gets a lit one', () => {
  const down = async (): Promise<F> => {
    const f = factory({ monitors: says(false) });
    CASES[0]?.set(f);
    await f.go(0);
    return f;
  };
  test('the phone once, then the coordinator, then the person; and it is taken back when it is over', async () => {
    const f = await down();
    f.seen('site:production', 5, true, 0, 5);
    await f.go(5);
    expect(f.effects.map((e) => e.kind)).toEqual(['phone.push']);
    expect(f.alerts.view()).toMatchObject({ assigned: 1, asked: 0, unacked: 0, lamps: { 'env:production': { color: 'red', n: 1 } } });
    await f.go(31);
    expect(f.alerts.view()).toMatchObject({ asked: 0 });
    await f.go(250);
    expect(f.alerts.view().alerts).toMatchObject([{ state: 'asked', owner: 'user' }]);
    f.put(251, reading('site:production', {}));
    f.seen('site:production', 252, true, 0, 252);
    await f.go(252);
    expect([f.codes(), f.log.all('SELECT ref FROM open_question')]).toEqual([[], []]);
  });
  test('who answers it has it until the time he gave', async () => {
    const f = await down();
    const id = 'production-down@env:production';
    const who = { by: 'coordinator', from: 'cli' } as const;
    expect([f.alerts.ack({ id, note: 'going back', eta: 'soon' }, who).status, f.alerts.ack({ id: 'other', note: 'x', eta: '5m' }, who).status, f.alerts.ack({ id, note: 'going back', eta: '45m' }, who).status]).toEqual([422, 404, 200]);
    expect(f.alerts.view()).toMatchObject({ acked: 1, assigned: 0, alerts: [{ state: 'acked', owner: 'coordinator', ack: { note: 'going back' } }] });
    await f.go(50);
    expect(f.alerts.view()).toMatchObject({ unacked: 1, oldest_unacked: { id, min: 5 } });
    await f.go(80);
    expect(f.alerts.view()).toMatchObject({ asked: 0 });
    await f.go(290);
    expect(f.alerts.view()).toMatchObject({ asked: 1 });
  });
});

describe('the phone hears of it, also when the first push does not get through', () => {
  /** A real effect port in front of a channel that can be down. */
  const channel = (f: F) => {
    const c = { down: true, tries: 0, got: [] as { title: string; text: string }[] };
    const port = new EffectPort(f.log, 'live');
    port.register({ 'phone.push': async (a) => {
      c.tries++;
      if (c.down) throw new Error('ntfy answered 500');
      c.got.push(a as { title: string; text: string });
      return {};
    } });
    f.env.effects = port;
    return c;
  };
  const broken = (witness: Record<string, EventIn[]>): F => {
    const f = factory(witness);
    CASES[0]?.set(f);
    return f;
  };
  const rounds = async (f: F, from: number, to: number): Promise<void> => {
    for (let min = from; min <= to; min++) await f.go(min);
  };

  test.each(['nobody takes it', 'somebody has taken it'] as const)('a fault that lasts an hour is pushed once the channel is back: %s', async (who) => {
    const f = broken({ monitors: says(false) });
    const c = channel(f);
    await f.go(0);
    if (who === 'somebody has taken it') f.alerts.ack({ id: 'production-down@env:production', note: 'looking', eta: '5h' }, { by: 'coordinator', from: 'cli' });
    await rounds(f, 1, 60);
    expect([c.got, c.tries > 1, c.tries <= 13, f.codes()]).toEqual([[], true, true, ['production-down@env:production']]);
    c.down = false;
    await rounds(f, 61, 180);
    expect(c.got.map((g) => g.title)).toEqual(['Tiller: production-down']);
  });

  test('a push that nobody took goes on being sent after somebody takes the alert', async () => {
    const f = factory({ [`pull:${WEB}#1`]: [] });
    const c = channel(f);
    f.card('A-1');
    f.put(-90, pull('open'));
    await f.go(0);
    await f.go(30);
    expect(c.tries).toBe(1);
    f.alerts.ack({ id: `line-stuck@pr:${WEB}#1`, note: 'looking', eta: '5h' }, { by: 'coordinator', from: 'cli' });
    c.down = false;
    await rounds(f, 31, 120);
    expect(c.got.map((g) => g.title)).toEqual(['Tiller: nobody took line-stuck']);
  });

  test.each(['does not answer', 'is not set up'] as const)('the second source %s: one push that says nobody can tell, also after a new start', async (how) => {
    const f = broken({});
    if (how === 'is not set up') (f.env.settings.outside as { probes: unknown[] }).probes = [];
    const c = channel(f);
    await rounds(f, 0, 20);
    c.down = false;
    await rounds(f, 21, 60);
    f.clock(61);
    await new Alerts(f.env).round();
    expect([c.got.map((g) => g.title), f.codes()]).toEqual([['Tiller: cannot tell production-down'], []]);
    expect(c.got[0]?.text).toContain('UptimeRobot');
    // it is over, and a new one is told again
    f.put(62, reading('site:production', {}));
    f.seen('site:production', 62, true, 0, 62);
    await f.go(62);
    f.put(70, reading('site:production', { status: 503 }, false));
    f.seen('site:production', 72, true, 0, 72);
    await rounds(f, 72, 90);
    expect(c.got).toHaveLength(2);
  });

  test('a second source that is back within minutes rings nothing', async () => {
    const answers: Record<string, EventIn[]> = {};
    const f = broken(answers);
    const c = channel(f);
    c.down = false;
    await rounds(f, 0, 3);
    answers.monitors = says(true);
    await rounds(f, 4, 30);
    expect(c.got).toEqual([]);
  });
});

test('the page says that nobody looks when the last look is ten minutes old', async () => {
  const f = factory();
  await f.go(0);
  expect(f.alerts.view().patrol).toMatchObject({ age_min: 0, stopped: false });
  f.clock(11);
  expect(f.alerts.view().patrol).toMatchObject({ age_min: 11, stopped: true });
});

test('the push says how it went and never the address', async () => {
  const url = 'https://ntfy.example/secret-topic';
  const sent: RequestInit[] = [];
  const answer = (status: number) => (async (_u: unknown, i: RequestInit) => (sent.push(i), { status })) as unknown as typeof fetch;
  await pushDoer(url, answer(200))({ title: '生产 down', text: 'x' });
  expect(sent[0]?.headers).toMatchObject({ Title: '?? down' });
  await expect(pushDoer(url, answer(500))({ title: 'a', text: 'b' })).rejects.toThrow('ntfy answered 500');
  await expect(pushDoer(url, (() => Promise.reject(new Error(url))) as unknown as typeof fetch)({ title: 'a', text: 'b' })).rejects.toThrow(/^ntfy did not take it \(Error\)$/);
});
