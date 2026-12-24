// The main side with a reader that a test plays, and once with the real process.
// why-long: one setup plays the reader for every kind of thing it reads.
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import type { DataIn, EventIn } from '../contract/events.ts';
import type { Env, Reading, Settings } from '../contract/ports.ts';
import { EventLog } from '../state/log.ts';
import { upkeep } from '../../../upkeep/src/index.ts';
import { makeOutside, partOf } from './index.ts';
import { branches, Builds } from './local.ts';
import { Reader } from './outside.ts';
import { look, type Question } from './reader.ts';
import { NoAnswer, Refused } from './net.ts';
import { hostsOf } from './views.ts';

const sha = (c: string): string => c.repeat(40);
const T0 = Date.parse('2026-05-20T12:00:00.000Z');
const time = (s: number): string => new Date(T0 + s * 1000).toISOString();
const SETTINGS = {
  factory: 'f', timezone: 'UTC', outside: { probes: [{ env: 'production', url: 'https://x.test/h', role: 'production', monitor: 'prod' }], services: [{ id: 'pay', kind: 'twilio', vars: {} }] },
  repos: [{ id: 'acme/web', local: false, production: 'production', test_site: null }, { id: 'local/tool', local: true, production: null, test_site: null }],
} as unknown as Settings;

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  got: Record<string, unknown>[] = [];
  constructor() {
    super();
    this.stdin.on('data', (d: Buffer) => this.got.push(...String(d).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Question & Record<string, unknown>)));
  }
  kill(signal = 'SIGTERM'): boolean {
    this.emit('exit', null, signal);
    return true;
  }
  say(r: Partial<Reading> & { ask?: number }): void {
    this.stdout.write(`${JSON.stringify({ source: 's', asked_at: time(0), answered_at: time(0), late_ms: 0, ok: true, events: [], ...r })}\n`);
  }
}
const open: { close(): void }[] = [];
afterEach(() => {
  vi.useRealTimers();
  open.splice(0).forEach((x) => x.close());
});
function setup() {
  let now = 0;
  const log = new EventLog(join(makeTemp('outside'), 'log.db'), { now: () => time(now) });
  const children: FakeChild[] = [];
  const faults: string[] = [];
  const options = { log, clock: { now: () => time(now) }, settings: { ...SETTINGS }, home: '/none', machine: 'me', fault: (w: string, e: unknown) => void faults.push(`${w}: ${e}`), start: (() => (children.push(new FakeChild()), children.at(-1))) as never };
  const reader = new Reader(options);
  open.push(reader, log);
  const take = (events: EventIn[], s = now, more: Partial<Reading> = {}): void => ((now = Math.max(now, s)), reader.take({ source: 's', asked_at: time(s), answered_at: time(s), late_ms: 0, ok: true, events, ...more }));
  const part = partOf({ log, clock: options.clock, home: options.home, settings: options.settings } as unknown as Env, reader, upkeep);
  return { log, reader, take, children, faults, options, part, at: (s: number) => (now = s) };
}
const pull = (more: Partial<DataIn<'pull'>> = {}, at?: string, ref = 'acme/web#1'): EventIn => ({ kind: 'pull', ref, ...(at ? { at } : {}), data: { repo: ref.split(/[#:]/)[0] as string, state: 'open', head: sha('a'), base: 'main', branch: 'a-1-1', cards: [], ...more } });

describe('what a reading does to the log', () => {
  test('only news is stored, with the cards of the branch; later news stands later whatever its time', () => {
    const { log, take } = setup();
    log.append({ kind: 'card', card: 'A-1', data: { by: 'person' }, at: time(0) });
    take([pull()], 10);
    take([pull()], 20);
    // merged before our last look, told after it
    take([pull({ state: 'merged', merge: sha('b') }, time(8))], 30);
    take([pull({ state: 'merged', merge: sha('b') }, time(8))], 40);
    expect(log.events('pull').map((e) => [e.data.state, e.data.cards, e.at])).toEqual([['open', ['A-1'], time(10)], ['merged', ['A-1'], time(10).replace('.000', '.001')]]);
  });
  test('a pull request read at an older version of its source covers nothing, also when the newer one said nothing new', () => {
    const { log, take } = setup();
    const at = (s: number, e: EventIn): EventIn => ({ ...e, source_rev: time(s) });
    take([at(5, pull())], 10);
    take([at(15, pull())], 20);
    take([at(12, pull({ state: 'closed' }))], 30);
    expect(log.events('pull').map((e) => [e.data.state, e.source_rev])).toEqual([['open', time(5)]]);
    take([at(35, pull({ state: 'closed' }))], 40);
    expect(log.events('pull').map((e) => e.data.state)).toEqual(['open', 'closed']);
  });
  test('a failure and a lost answer store nothing but that we asked; an answer is true also when we were late', () => {
    const { log, take } = setup();
    take([pull()], 10, { ok: false, error: 'ETIMEDOUT', answered_at: undefined as never });
    expect(log.events('pull')).toEqual([]);
    expect(log.one('SELECT answered_at, ok, error FROM seen')).toEqual({ answered_at: null, ok: 0, error: 'ETIMEDOUT' });
    take([pull()], 20, { late_ms: 60_000 });
    expect(log.events('pull')).toHaveLength(1);
    expect(log.one('SELECT ok, error FROM seen')).toEqual({ ok: 1, error: null });
  });
  test('runners that cannot be read, or were not read for long, are not shown as busy as before', () => {
    const { take, part, at } = setup();
    const source = 'runners:acme/web';
    const view = () => part.views['cockpit.runners']!() as unknown as Record<string, unknown>;
    const busy: EventIn = { kind: 'reading', ref: 'runner:acme/web:box-1', data: { ok: true, value: { online: true, busy: true, what: 'test', card: 'A-1' } } };
    take([busy], 10, { source });
    expect(view()).toMatchObject({ rows: [{ busy: true, what: 'test' }], busy: { v: 1 } });
    take([], 20, { source, ok: false, error: 'budget', answered_at: undefined as never });
    expect(view()).toMatchObject({ rows: [{ busy: false, online: false, unread: 'budget' }], busy: { unknown: 'budget', fix: { label: 'GitHub: budget' } }, online: { unknown: 'budget' } });
    expect(view().rows).not.toMatchObject([{ what: 'test' }]);
    expect(part.views['cockpit.hosts']!()).toMatchObject([{ unread: 'budget', busy: 0 }]);
    take([busy], 30, { source });
    expect(view()).toMatchObject({ rows: [{ busy: true }] });
    // the reader says nothing more
    at(30 + 601);
    expect(view()).toMatchObject({ rows: [{ busy: false, unread: 'stale' }], busy: { unknown: 'stale' } });
  });
  test('one bad event does not stop the others', () => {
    const { log, take, faults } = setup();
    take([{ kind: 'pull', ref: 'x', data: {} as never }, pull()]);
    expect(log.events('pull')).toHaveLength(1);
    expect(faults).toHaveLength(1);
  });
  test('the branch of a worker that failed is a draft, one that was handed over is open', () => {
    const { log, take } = setup();
    log.append({ kind: 'card', card: 'A-1', data: { by: 'person' }, at: time(0) });
    const states = (['nothing', 'handed_over'] as const).map((how, i) => {
      log.append({ kind: 'lease', card: 'A-1', ref: `b${i}`, data: { role: 'build', by: 'tiller' }, at: time(i * 10 + 1) }, { kind: 'lease_end', card: 'A-1', ref: `b${i}`, data: { how }, at: time(i * 10 + 2) });
      take([pull({}, undefined, 'local/tool:a-1-1')], i * 10 + 3);
      return log.events('pull').at(-1)?.data.state;
    });
    expect(states).toEqual(['draft', 'open']);
  });
  test('of an agent of the coordinator nobody saw how it ended: its branch is open, that of a worker of Tiller that was stopped is a draft', () => {
    const states = (['tiller', 'coordinator'] as const).map((by) => {
      const { log, take } = setup();
      log.append({ kind: 'card', card: 'A-1', data: { by: 'person' }, at: time(0) }, { kind: 'lease', card: 'A-1', ref: 'b', data: { role: 'build', by }, at: time(1) }, { kind: 'lease_end', card: 'A-1', ref: 'b', data: { how: 'interrupted' }, at: time(2) });
      take([pull({}, undefined, 'local/tool:a-1-1')], 3);
      return log.events('pull').at(-1)?.data.state;
    });
    expect(states).toEqual(['draft', 'open']);
  });
  test('a branch of a card; one that is gone from the whole list has nothing left to merge', () => {
    const { log, take } = setup();
    log.append({ kind: 'card', card: 'A-1', data: { by: 'person' }, at: time(0) });
    const b = (name: string): EventIn => ({ kind: 'branch', ref: `acme/web:${name}`, data: { repo: 'acme/web', head: sha('a'), unmerged: true, cards: [] } });
    const states = (): unknown[] => log.events('branch').map((e) => [e.ref, e.data.unmerged, e.data.cards, ...(e.data.gone ? ['gone'] : [])]);
    const card = (): unknown => log.all('SELECT card, state FROM card');
    const shown = card();
    take([b('a-1-1'), b('a-2-1')], 10, { source: 'branches:acme/web' });
    take([], 20, { source: 'branches:acme/web', ok: false });
    take([], 30, { source: 'branches:acme/web2' });
    // one that names no card is stored too, once
    expect(states()).toEqual([['acme/web:a-1-1', true, ['A-1']], ['acme/web:a-2-1', true, []]]);
    take([b('a-2-1')], 40, { source: 'branches:acme/web' });
    expect(states().slice(2)).toEqual([['acme/web:a-1-1', false, ['A-1'], 'gone']]);
    expect(card()).toEqual(shown);
    // its card is made later: the next look gives the branch to it
    log.append({ kind: 'card', card: 'A-2', data: { by: 'person' }, at: time(50) });
    take([b('a-2-1')], 60, { source: 'branches:acme/web' });
    expect(states().slice(3)).toEqual([['acme/web:a-2-1', true, ['A-2']]]);
    // one without a card, looked up or not: gone, and no word about a merge; it may come back
    const wip = (unmerged?: boolean): EventIn => ({ kind: 'branch', ref: 'acme/web:wip', data: { repo: 'acme/web', head: sha('b'), ...(unmerged === undefined ? {} : { unmerged }), cards: [] } });
    for (const [i, e] of [wip(), undefined, undefined, wip(true), undefined, wip()].entries()) take([b('a-2-1'), ...(e ? [e] : [])], 70 + i, { source: 'branches:acme/web' });
    expect(states().slice(4)).toEqual([[undefined], [undefined, 'gone'], [true], [undefined, 'gone'], [undefined]].map(([u, g]) => ['acme/web:wip', u, [], ...(g ? [g] : [])]));
  });
  test('a local branch with commits in no merge is deleted: at the next look its card no longer waits for a merge', () => {
    const { log, take } = setup();
    for (const card of ['A-1', 'A-2']) log.append({ kind: 'card', card, data: { by: 'person' }, at: time(0) });
    const seen = (name: string, head: string): EventIn[] => [
      { kind: 'branch', ref: `local/tool:${name}`, data: { repo: 'local/tool', head: sha(head), unmerged: true, cards: [] } },
      pull({ branch: name, head: sha(head) }, undefined, `local/tool:${name}`),
    ];
    // A-2 landed once and went on: the record of that landing is read on when its branch is gone
    const landed = pull({ branch: 'a-2-1', state: 'merged', head: sha('b'), merge: sha('c') }, undefined, 'local/tool:a-2-1');
    const states = (): unknown[] => log.all('SELECT card, state FROM card ORDER BY card').map((c) => c.state);
    const local = { source: 'local:local/tool' };
    take([...seen('a-1-1', 'a'), landed], 10, local);
    take([...seen('a-1-1', 'a'), landed, ...seen('a-2-1', 'd')], 20, local);
    expect(states()).toEqual(['to_merge', 'to_merge']);
    take([landed], 30, local);
    expect(states()).toEqual(['to_start', 'to_verify']);
    expect(log.events('branch').slice(-2).map((e) => [e.data.unmerged, e.data.gone])).toEqual([[false, true], [false, true]]);
  });
  test('a pull request opened later from a branch that a person gave to a card is that card\'s, until the link is taken back', () => {
    const { log, take } = setup();
    for (const c of ['A-1', 'A-2']) log.append({ kind: 'card', card: c, data: { by: 'person' }, at: time(0) });
    const link = (on: boolean, ref = 'acme/web:wip'): unknown => log.append({ kind: 'link', card: 'A-2', ref, data: { on, by: 'person', what: 'branch' } });
    const cards = (n: number, more: Partial<DataIn<'pull'>> = {}): unknown => {
      take([pull({ branch: 'wip', ...more }, undefined, `acme/web#${n}`)], n);
      return log.events('pull', { ref: `acme/web#${n}` }).at(-1)?.data.cards;
    };
    link(true, 'acme/app:wip');
    expect(cards(1)).toEqual([]);
    link(true);
    expect(cards(2)).toEqual(['A-2']);
    expect(cards(3, { title: 'A-1: text' })).toEqual(['A-1', 'A-2']);
    expect(cards(4, { branch: 'other' })).toEqual([]);
    link(false);
    expect(cards(5)).toEqual([]);
  });
  test('a branch nobody looked up stays that way, unless the log knows that its head was merged', () => {
    const { log, take } = setup();
    const b = (name: string, head: string): EventIn => ({ kind: 'branch', ref: `acme/web:${name}`, data: { repo: 'acme/web', head: sha(head), cards: [] } });
    take([pull({ state: 'merged', head: sha('b'), merge: sha('c') }), pull({ state: 'closed', head: sha('d') }, undefined, 'acme/web#2')], 5);
    for (const s of [10, 20]) take([b('wip', 'a'), b('done', 'b'), b('dropped', 'd')], s, { source: 'branches:acme/web' });
    expect(log.events('branch').map((e) => [e.ref.slice(9), e.data.unmerged])).toEqual([['wip', undefined], ['done', false], ['dropped', undefined]]);
  });
  test('numbers that always move stay in memory; the log gets one in five minutes', () => {
    const { log, take, reader, at } = setup();
    for (let s = 0; s <= 600; s += 10) {
      at(s);
      take([{ kind: 'reading', ref: 'machine:me', data: { ok: true, value: { load1: s } } }, { kind: 'reading', ref: 'site:production', data: { ok: true, value: { sha: sha('a'), ms: s } } }]);
    }
    expect(log.events('reading', { ref: 'machine:me' })).toHaveLength(3);
    expect(log.events('reading', { ref: 'site:production' }).map((e) => e.data.value)).toEqual([{ sha: sha('a') }]);
    expect(reader.recent.get('machine:me')).toHaveLength(61);
  });
});

describe('the process', () => {
  test('killed three times it comes back three times, and says so', () => {
    vi.useFakeTimers();
    const { reader, children, log } = setup();
    reader.open();
    for (const wait of [1000, 2000, 4000]) {
      children.at(-1)?.kill('SIGKILL');
      expect(reader.alive()).toBeUndefined();
      vi.advanceTimersByTime(wait);
    }
    expect(children).toHaveLength(4);
    expect(log.events('self').map((e) => e.data.text)).toEqual(Array(3).fill('ended: SIGKILL'));
  });
  test('silent for two minutes it is ended; a stall of our own does not count as its silence', () => {
    vi.useFakeTimers();
    const { reader, children, log } = setup();
    reader.open();
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(110_000);
    expect(children).toHaveLength(1);
    vi.advanceTimersByTime(15_000);
    expect(children).toHaveLength(2);
    expect(log.events('self')[0]?.data.text).toContain('silent');
  });
  test('changed settings give a new process, and that is no fault', () => {
    vi.useFakeTimers();
    const { reader, children, log, options } = setup();
    reader.open();
    options.settings.outside = { ...options.settings.outside, slower: 2 };
    vi.advanceTimersByTime(5000);
    expect(children).toHaveLength(2);
    expect(log.events('self')).toEqual([]);
  });
  test('a question is answered after its reading is stored; none is left open when the process ends', async () => {
    const { reader, children, log } = setup();
    reader.open();
    const child = children[0] as FakeChild;
    const answer = reader.ask('pull:acme/web#1', 30_000).then((r) => [r.ok, log.events('pull').length]);
    await waitFor(() => child.got.length === 2);
    child.say({ ask: child.got[1]?.ask as number, events: [pull()] });
    expect(await answer).toEqual([true, 1]);
    const lost = reader.ask('x', 30_000);
    child.kill();
    await expect(lost).rejects.toThrow('ended');
  });
  test('merges that a build holds are asked for once', async () => {
    const { reader, children, take } = setup();
    reader.open();
    const child = children[0] as FakeChild;
    take([pull({ state: 'merged', merge: sha('b') }), pull({ state: 'merged', merge: sha('c') }, undefined, 'acme/web#2'), { kind: 'build', ref: 'production', data: { repo: 'acme/web', sha: sha('d') } }]);
    const done = reader.arrivals();
    await waitFor(() => child.got.length === 2);
    expect(child.got[1]).toMatchObject({ source: 'arrived:production', build: sha('d'), merges: [sha('c'), sha('b')] });
    child.say({ ask: child.got[1]?.ask as number, events: [{ kind: 'arrived', ref: 'production', src: 'x', data: { repo: 'acme/web', merge: sha('b'), build: sha('d') } }] });
    await done;
    void reader.arrivals().catch(() => undefined);
    await waitFor(() => child.got.length === 3);
    expect(child.got[2]?.merges).toEqual([sha('c')]);
  });
  test('a hotfix is asked of production again, and of the newest merge into the branch that does not have it', async () => {
    const { reader, children, take } = setup();
    reader.open();
    const child = children[0] as FakeChild;
    take([{ kind: 'setting', ref: 'repo:acme/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: null, hotfix: { base: 'dev', branch: 'main' } } } },
      { kind: 'card', card: 'A-1', data: { by: 'person' } },
      pull({ state: 'merged', merge: sha('b'), cards: ['A-1'], branch: 'a-1-1', base: 'main' }), pull({ state: 'merged', merge: sha('c'), cards: [], branch: 'other', base: 'dev' }, undefined, 'acme/web#2'),
      { kind: 'arrived', ref: 'production', data: { repo: 'acme/web', merge: sha('b'), build: sha('d') } }, { kind: 'build', ref: 'production', data: { repo: 'acme/web', sha: sha('e') } }]);
    void reader.arrivals().catch(() => undefined);
    await waitFor(() => child.got.length === 2);
    expect(child.got[1]).toMatchObject({ source: 'arrived:production', build: sha('e') });
    expect(child.got[1]?.merges).toContain(sha('b'));
    child.say({ ask: child.got[1]?.ask as number, events: [] });
    await waitFor(() => child.got.length === 3);
    expect(child.got[2]).toMatchObject({ source: 'arrived:base:acme/web', build: sha('c'), merges: [sha('b')] });
  });
  test('each version of a test site is asked for the merges of cards that wait; a rollback is known already', async () => {
    const { reader, children, log, take } = setup();
    reader.open();
    const child = children[0] as FakeChild;
    const build = (c: string): EventIn => ({ kind: 'build', ref: 'staging', data: { repo: 'acme/web', sha: sha(c) } });
    const held = (merge: string, c: string): EventIn => ({ kind: 'arrived', ref: 'staging', src: `${merge}:${c}`, data: { repo: 'acme/web', merge: sha(merge), build: sha(c) } });
    take([{ kind: 'setting', ref: 'repo:acme/web', data: { by: 'tiller', value: { local: false, production: null, test_site: 'staging' } } },
      { kind: 'card', card: 'A-1', data: { by: 'person' } }, { kind: 'card', card: 'A-2', data: { by: 'person' } }, { kind: 'dropped', card: 'A-2', data: { by: 'person', reason: 'no' } },
      pull({ state: 'merged', merge: sha('b'), cards: ['A-1'], branch: 'a-1-1' }), pull({ state: 'merged', merge: sha('c'), cards: ['A-2'], branch: 'a-2-1' }, undefined, 'acme/web#2'),
      build('d'), held('b', 'd'), held('c', 'd'), build('e')]);
    void reader.arrivals().catch(() => undefined);
    await waitFor(() => child.got.length === 2);
    expect(child.got[1]).toMatchObject({ build: sha('e'), merges: [sha('b')] });
    // rolled back: what that version holds was asked before
    log.append(build('d'));
    await reader.arrivals();
    expect(child.got).toHaveLength(2);
  });
  test('the real one starts, reads this machine and ends with us',{ timeout: SPAWN_TIMEOUT }, async () => {
    const { log, options, faults } = setup();
    const settings = { ...SETTINGS, repos: [], outside: { agents: { claude_code: false, codex: false, opencode: false } } } as unknown as Settings;
    const { outside: reader, close } = makeOutside({ ...options, settings, home: makeTemp('reader') } as unknown as Env, upkeep);
    open.unshift({ close: () => void close() });
    await waitFor(() => log.all(`SELECT ref FROM event WHERE ref LIKE 'machine:%'`).length > 0);
    expect(await reader.ask('nothing', 30_000)).toMatchObject({ ok: false, error: 'no such source: nothing' });
    expect(faults).toEqual([]);
  });
});

test('no answer has no time of answer, a refusal by the server has one', async () => {
  expect(await look('s', () => Promise.reject(new NoAnswer('ETIMEDOUT')))).not.toHaveProperty('answered_at');
  expect(await look('s', () => Promise.reject(new Refused('budget')))).not.toHaveProperty('answered_at');
  expect(await look('s', () => Promise.reject(new Refused('http_500', 500)))).toMatchObject({ ok: false, error: 'http_500', answered_at: expect.any(String) as string });
});

test('a repository without a remote: branches ahead are open, landings are merged, and a build knows its merges', { timeout: SPAWN_TIMEOUT }, async () => {
  const path = makeTemp('repo');
  const git = (...a: string[]): string => execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const one = git('rev-parse', 'HEAD');
  for (const b of ['a-1-1', 'a-2-1']) {
    git('checkout', '-q', '-b', b, 'main');
    git('commit', '-q', '--allow-empty', '-m', b);
  }
  git('branch', 'a-3-1', 'main');
  // the same change by two ways: the commits differ, the content does not
  for (const b of ['a-4-1', 'main']) {
    git('checkout', '-q', b === 'main' ? b : '-b', ...(b === 'main' ? [] : [b, 'main']));
    writeFileSync(join(path, 'x'), 'x');
    git('add', 'x');
    git('commit', '-q', '-m', `x on ${b}`);
  }
  git('checkout', '-q', 'a-2-1');
  writeFileSync(join(path, 'y'), 'y');
  git('add', 'y');
  git('commit', '-q', '-m', 'y');
  const [a1, a2] = [git('rev-parse', 'a-1-1'), git('rev-parse', 'a-2-1')];
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-edit', 'a-1-1');
  execFileSync('mkdir', ['-p', join(path, '.git/tiller-land')]);
  const line = (branch: string, tip: string, verdict: string): string => `${JSON.stringify({ at: time(0), branch, tip, merged: tip, verdict })}\n`;
  writeFileSync(join(path, '.git/tiller-land/runs.jsonl'), line('a-1-1', a1, 'green') + line('a-1-1', a1, 'landed') + line('a-2-1', a2, 'conflict') + '{"at":"20');
  const repo = { id: 'local/tool', path, base: 'main', local: true } as Settings['repos'][number];
  const all = await branches(repo);
  expect(all.filter((e) => e.kind === 'branch').map((e) => [e.ref, e.data.unmerged])).toEqual([['local/tool:a-1-1', false], ['local/tool:a-2-1', true], ['local/tool:a-3-1', false], ['local/tool:a-4-1', false]]);
  expect(all.filter((e) => e.kind === 'branch' && e.at).map((e) => e.ref)).toEqual(['local/tool:a-2-1']);
  expect(all.filter((e) => e.kind === 'pull').map((e) => [e.ref, e.data.state, e.data.conflict])).toEqual([['local/tool:a-1-1', 'merged', undefined], ['local/tool:a-2-1', 'open', true]]);
  expect((await new Builds([repo]).arrived('live', 'local/tool', a1, [one, a2])).map((e) => (e.data as DataIn<'arrived'>).merge)).toEqual([one]);
});

describe('what the pages get', () => {
  test('an old or failed reading is unknown, never the last number', () => {
    const { take, part, at } = setup();
    const site: EventIn = { kind: 'reading', ref: 'site:production', data: { ok: true, value: { sha: sha('a'), ms: 40, extra: { db: true } } } };
    const load: EventIn = { kind: 'reading', ref: 'machine:me', data: { ok: true, value: { load1: 2, 'disk:/:used_pct': 75, 'disk:/:size_gb': 100 } } };
    take([site, load], 0);
    expect(part.views.health?.()?.envs[0]).toMatchObject({ ok: { v: true }, p95_ms: { v: 40 }, lamps: [{ name: 'db', ok: true }] });
    expect(part.views.machines?.()?.machines[0]).toMatchObject({ freshness: 'fresh', load1: { v: 2 }, disks: [{ mount: '/', free_gb: { v: 25 } }], cpu_pct: { unknown: 'not_supported' } });
    at(400);
    expect(part.views.health?.()?.envs[0]).toMatchObject({ ok: { unknown: 'stale' }, lamps: [] });
    expect(part.views.machines?.()?.machines[0]).toMatchObject({ freshness: 'stale', load1: { unknown: 'stale' } });
    expect(part.views.health?.().attention.count).toBe(0);
  });
  test('a balance: its spend by day, a payment in is no negative spend, and a failure hides the number', () => {
    const { take, part, at } = setup();
    const day = 86_400;
    const poll = (value: number): EventIn => ({ kind: 'reading', ref: 'service:pay', data: { ok: true, value: { every_s: 1800, metrics: [{ key: 'balance', label: 'Balance', kind: 'balance', value, unit: 'USD' }] } } });
    for (const [d, v] of [[0, 30], [1, 20], [2, 50], [3, 40], [4, 30]] as const) {
      at(d * day);
      take([poll(v)], d * day, { source: 'service:pay' });
    }
    const row = part.views.services?.().services[0];
    expect(row?.rows[0]).toMatchObject({ value: { v: 30 }, burn_per_day: { v: 7.5 }, days_left: { v: 4 }, trend_24h: { v: -10 }, status: 'warn' });
    take([], 4 * day + 60, { source: 'service:pay', ok: false, error: 'http_500' });
    expect(part.views.services?.().services[0]).toMatchObject({ status: 'unknown', failed: { code: 'http_500' }, rows: [{ value: { unknown: 'stale' } }] });
  });
  test('a project gets the sites, services, runners and runs of its own repositories only', () => {
    const { part, take, options } = setup();
    Object.assign(options.settings, {
      name: 'Shop', projects: [{ name: 'Tool', repos: ['tool'] }],
      repos: [{ id: 'acme/web', aliases: ['web'], local: false, production: 'production', test_site: null }, { id: 'local/tool', aliases: ['tool'], local: true, production: null, test_site: null }],
    });
    take([
      { kind: 'reading', ref: 'runner:acme/web:box-1', data: { ok: true, value: { online: true, busy: true } } },
      { kind: 'run', ref: 'acme/web:1', data: { repo: 'acme/web', state: 'red', what: 'check', workflow: 'ci', branch: 'dev', sha: sha('a') } },
    ]);
    const of = (name: string) => part.of!(name) as Record<string, () => Record<string, unknown> | undefined>;
    const [shop, tool] = [of('Shop'), of('Tool')];
    const view = (p: ReturnType<typeof of>, key: string) => p[key]!();
    expect(view(shop, 'health')).toEqual(part.views.health!());
    expect(view(tool, 'health')).toMatchObject({ envs: [], rows: [], backups: [], attention: { count: 0 } });
    expect(view(tool, 'services')).toMatchObject({ services: [] });
    expect(view(shop, 'cockpit.runners')).toMatchObject({ total: 1 });
    // hidden, not zero
    for (const key of ['cockpit.runners', 'cockpit.ci', 'cockpit.release']) expect(view(tool, key), key).toBeUndefined();
    expect((view(tool, 'cockpit.places') as unknown as { id: string }[]).map((p) => p.id)).toEqual(['me', 'people']);

    // the gate of the local repository ran: now it has checks
    take([{ kind: 'run', ref: 'local/tool:1', data: { repo: 'local/tool', state: 'green', what: 'check', workflow: 'gate', branch: 'main', sha: sha('b') } }], 5);
    expect(view(tool, 'cockpit.ci')).toMatchObject({ runs_today: { v: 1 }, failed_today: { v: 0 } });
    expect(view(shop, 'cockpit.ci')).toMatchObject({ runs_today: { v: 1 }, failed_today: { v: 1 } });
  });

  test('tokens: the log and the minutes it does not have yet are added once', () => {
    const { take, part, at } = setup();
    const use = (ref: string, s: number, usd: number, src?: string): EventIn => ({ kind: 'usage', ref, at: time(s), ...(src ? { src } : {}), data: { tool: 'claude-code', model: 'm', input: 10, output: 300, cache_read: 90, cache_create: 0, calls: 1, usd } });
    at(1200);
    take([use('claude-code:boss', 0, 1, 'u1'), use('claude-code:boss/w', 0, 3, 'u2')]);
    // minute 0 is in the log already, minute 19 is not
    take([use('claude-code:boss', 0, 1), use('claude-code:boss/w', 1140, 4)]);
    // an agent's inbox turn is overhead, the coordinator's work asked for is not: who made it says nothing
    const judged = (ref: string, turn: string, tokens: number, why?: 'inbox'): EventIn => ({ kind: 'turn_use', ref, at: time(0), src: turn, data: { tool: 'claude-code', turn, ids: [`${turn}-m`], ...(why ? { why } : {}), input: tokens, output: 0, cache_read: 0, cache_create: 0, calls: 1, usd: 1 } });
    take([judged('claude-code:boss', 't1', 700), judged('claude-code:boss/w', 't2', 100, 'inbox')]);
    expect(part.views.cost?.()).toMatchObject({ calls: 3, today: { v: 8 } });
    expect(part.views['cockpit.tokens']?.()).toMatchObject({ out_per_s: { v: 1 }, cache_hit_pct: { v: 90 }, codex_per_s: { unknown: 'not_connected' } });
    expect(part.views['cockpit.overhead_pct']?.()).toMatchObject({ v: 12.5 });
    expect(part.views['cockpit.overhead']?.()).toMatchObject({ usd_today: { v: 1 }, tokens_today: { v: 100 } });
    expect(part.views['cockpit.trend30']?.()?.live.slice(-1)).toEqual([1]);
    expect(part.views['cockpit.spend']?.()?.days.at(-1)).toEqual({ day: '2026-05-20', usd: 8 });
  });
  test('money goes to the card of the session, and moves at once when a person says so', () => {
    const { take, part, at, log } = setup();
    const use = (ref: string, usd: number): EventIn => ({ kind: 'usage', ref: `claude-code:${ref}`, at: time(600), src: `u:${ref}`, data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd } });
    const session = (ref: string, cwd: string, s = 300): EventIn => ({ kind: 'session', ref: `claude-code:${ref}`, at: time(s), data: { tool: 'claude-code', cwd } });
    const lease = (card: string, ref: string, s: number, more: object = {}): EventIn => ({ kind: 'lease', card, ref, at: time(s), data: { role: 'build', by: 'tiller', ...more } });
    at(1200);
    log.append(
      lease('REQ-1', 'REQ-1.1', 100, { worktree: '/w/one' }), lease('REQ-2', 'REQ-2.1', 200, { worktree: '/w/one' }), lease('REQ-3', 'REQ-3.1', 400, { worktree: '/w/one' }),
      lease('REQ-4', 'agent:a4', 100), lease('REQ-5', 'agent:a5', 100, { role: 'verify' }),
    );
    take([
      session('tiller', '/w/one/sub'), session('early', '/w/one', 50), session('near', '/w/one-more'), session('boss/a4', '/w'), session('boss/a5', '/w'), session('hand', '/w'),
      use('tiller', 1), use('early', 2), use('near', 4), use('boss', 8), use('boss/a4', 16), use('boss/a5', 32), use('hand', 64), use('unseen', 128),
    ]);
    const cost = (): unknown => part.views.cost?.();
    // the last lease of the folder before the session began, else its first one; a verifier of several cards is nobody's; the coordinator is in the total only
    expect(cost()).toMatchObject({ total: { usd: 255 }, calls: 8, today: { v: 255 }, items: [{ item: 'REQ-4', usd: 16 }, { item: 'REQ-1', usd: 2 }, { item: 'REQ-2', usd: 1 }], unattributed: { sessions: 4, usd: 228 }, excluded: { sessions: 0, usd: 0 } });
    const link = (card: string, ref: string, on = true, what: 'session' | 'pr' = 'session'): EventIn => ({ kind: 'link', card, ref: `claude-code:${ref}`, data: { on, by: 'person', what } });
    log.append(link('REQ-1', 'hand', true, 'pr'));
    expect(cost()).toMatchObject({ unattributed: { sessions: 4, usd: 228 } });
    log.append(link('REQ-1', 'hand'));
    expect(cost()).toMatchObject({ total: { usd: 255 }, items: [{ item: 'REQ-1', usd: 66 }, { item: 'REQ-4' }, { item: 'REQ-2' }], unattributed: { sessions: 3, usd: 164 } });
    // the last one counts; taken back, the one before it does; and a lease does not bring back what a person took away
    log.append(link('REQ-3', 'hand'), link('REQ-4', 'boss/a4', false));
    expect(cost()).toMatchObject({ items: [{ item: 'REQ-3', usd: 64 }, { item: 'REQ-1', usd: 2 }, { item: 'REQ-2' }], unattributed: { sessions: 4, usd: 180 } });
    log.append(link('REQ-3', 'hand', false));
    expect(cost()).toMatchObject({ items: [{ item: 'REQ-1', usd: 66 }, { item: 'REQ-2' }] });
    const out = (on: boolean): EventIn => ({ kind: 'excluded', ref: 'claude-code:hand', data: { on, by: 'person', what: 'session' } });
    log.append(out(true));
    expect(cost()).toMatchObject({ total: { usd: 191 }, calls: 7, today: { v: 191 }, items: [{ item: 'REQ-1', usd: 2 }, { item: 'REQ-2' }], excluded: { sessions: 1, usd: 64 } });
    log.append(out(false));
    expect(cost()).toMatchObject({ total: { usd: 255 }, excluded: { sessions: 0 } });
    // seen again in another folder: it stays the session it was
    take([session('near', '/w/one', 900)]);
    expect(log.events('session', { ref: 'claude-code:near' }).map((e) => e.data.cwd)).toEqual(['/w/one-more']);
  });
  test('a session started by hand belongs to the card of its folder\'s branch, unless a lease or a person says otherwise', () => {
    const { take, log } = setup();
    for (const c of ['A-1', 'A-2', 'A-3']) log.append({ kind: 'card', card: c, data: { by: 'person' }, at: time(0) });
    log.append({ kind: 'lease', card: 'A-3', ref: 'A-3.1', at: time(1), data: { role: 'build', by: 'tiller', worktree: '/w/leased' } });
    log.append({ kind: 'link', card: 'A-2', ref: 'acme/web:wip', data: { on: true, by: 'person', what: 'branch' } });
    log.append({ kind: 'link', card: 'A-2', ref: 'codex:said', data: { on: true, by: 'person', what: 'session' } });
    const seen = (ref: string, branch: string, cwd = '/w/x'): EventIn[] => [
      { kind: 'session', ref: `codex:${ref}`, at: time(10), data: { tool: 'codex', cwd } }, { kind: 'link', card: branch, ref: `codex:${ref}`, data: { on: true, by: 'tiller', what: 'session' } },
    ];
    take([...seen('hand', 'a-1-1'), ...seen('leased', 'a-1-1', '/w/leased'), ...seen('said', 'a-1-1'), ...seen('wip', 'wip'), ...seen('other', 'main')], 20);
    take([...seen('hand', 'a-2-1'), ...seen('named', 'A-2')], 30);
    expect(log.events('link').filter((l) => l.data.by === 'tiller').map((l) => [l.ref, l.card])).toEqual([['codex:hand', 'A-1'], ['codex:wip', 'A-2'], ['codex:named', 'A-2']]);
  });
  test('steering and reviewing are accounts of their own: a turn of the coordinator that starts nobody is no session without a card', () => {
    const { log, take, at, options, reader } = setup();
    const part = partOf({ log, clock: options.clock, home: '/none', settings: { ...options.settings, front: { coordinator: { cwd: '/w' } } } } as unknown as Env, reader, upkeep);
    const use = (ref: string, s: number, cwd = '/w'): EventIn[] => [{ kind: 'session', ref: `claude-code:${ref}`, at: time(s), data: { tool: 'claude-code', cwd } }, { kind: 'usage', ref: `claude-code:${ref}`, at: time(s), src: ref, data: { tool: 'claude-code', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 1 } }];
    at(1200);
    for (const [phase, s] of [['started', 100], ['ended', 200]] as const) log.append({ kind: 'turn', ref: 'turn-1', at: time(s), data: { phase } });
    take([...use('before', 50), ...use('elsewhere', 105, '/x'), ...use('turn', 110), ...use('mine', 150), ...use('after', 300), ...use('reviewer', 120, '/none/reviews/1a2b-7')]);
    expect(part.views.cost?.()).toMatchObject({ total: { usd: 6 }, unattributed: { sessions: 4, usd: 4 }, control: { sessions: 1, usd: 1 }, review: { sessions: 1, usd: 1 }, items: [] });
  });
  test('quota: Claude past its reset is unknown, Codex keeps its last number, marked', () => {
    const { take, part, at } = setup();
    const q = (ref: string, model?: string): EventIn => ({ kind: 'reading', ref, at: time(0), data: { ok: true, value: { window: 'week', remaining_pct: 40, resets_at: time(3600), ...(model ? { model } : {}) } } });
    take([q('quota:claude-code:week'), q('quota:claude-code:week:Big One', 'Big One'), q('quota:codex:week')]);
    expect(part.views['cockpit.quota']?.()).toMatchObject({ claude_week: { v: { remaining_pct: 40 } }, claude_week_big_one: { v: { model: 'Big One' } }, claude_5h: { unknown: 'not_connected' } });
    at(14 * 60 + 1); // no Claude number is shown older than 15 minutes (REQ-560)
    expect(part.views['cockpit.quota']?.()).toMatchObject({ claude_week: { unknown: 'stale' } });
    at(3700);
    expect(part.views['cockpit.quota']?.()).toMatchObject({ claude_week: { unknown: 'stale' }, codex_week: { v: { remaining_pct: 40, unused_since: time(0) } } });
  });
  test('nothing was ever read: unknown everywhere, never 0', () => {
    const { part } = setup();
    const got = Object.fromEntries(Object.entries(part.views).map(([k, f]) => [k, (f as () => unknown)()])) as Record<string, Record<string, unknown>>;
    expect(got).toMatchObject({ cost: { today: { unknown: 'not_connected' } }, 'cockpit.runners': { online: { unknown: 'not_connected' } }, 'cockpit.ci': { running: { unknown: 'not_connected' } }, health: { uptime: { unknown: 'not_connected' } }, gateway: { remote: { unknown: 'not_connected' } } });
  });
  test('machines by the names of their runners', () => {
    expect([...hostsOf(['org-ci-A', 'org-ci-A-2', 'org-ci-b-1'])]).toEqual([['org-ci-A', 'A'], ['org-ci-A-2', 'A'], ['org-ci-b-1', 'b-1']]);
  });
  test('runners of two families sit on the machine they are named after', () => {
    const names = ['org-local-Box-A', 'org-local-ci-1', 'org-local-ci-1-2', 'phone-ci-1', 'phone-box-a'];
    expect([...hostsOf(names, ['Box-A', 'ci-1'])].map(([, h]) => h)).toEqual(['Box-A', 'ci-1', 'ci-1', 'ci-1', 'Box-A']);
  });
});
