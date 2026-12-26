import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { repoSetting, type EventIn } from '../contract/events.ts';
import type { Settings } from '../contract/ports.ts';
import { siteOf } from '../work/place.ts';
import { EventLog } from './log.ts';
import { placesOf, type LineDef } from './places.ts';

const sha = (c: string): string => c.repeat(40);
const REPO = 'acme/web';
const hotfix = JSON.parse(readFileSync(new URL('../../../../docs/hotfix-line.json', import.meta.url), 'utf8')) as LineDef;
const station = (id: string, kind: string): LineDef['stations'][number] => ({ id, kind, group: 'g' });
const usual: LineDef = { id: 'web', stage_groups: ['g'], stations: [station('registered', 'intake'), station('building', 'work'), station('pr_ci', 'review'), station('dev', 'merge'), station('test_room', 'deploy'), station('verify', 'accept'), station('gate', 'gate'), station('done', 'done')] };
const repo = { id: REPO, aliases: [], base: 'dev', local: false, production: 'production', test_site: 'staging' };
const settings = { repos: [repo], state: { lines: [hotfix, usual] } } as unknown as Settings;

const pull = (state: 'open' | 'merged', more: Record<string, unknown> = {}, n = 1): EventIn =>
  ({ kind: 'pull', ref: `${REPO}#${n}`, data: { repo: REPO, state, head: sha('a'), base: 'main', branch: 'a-1-1', cards: ['A-1'], checks: 'green', ...(state === 'merged' ? { merge: sha('b') } : {}), ...more } }) as EventIn;
const build = (env: string, c: string): EventIn => ({ kind: 'build', ref: env, data: { repo: REPO, sha: sha(c) } });
const arrived = (env: string, c: string, merge = sha('b')): EventIn => ({ kind: 'arrived', ref: env, data: { repo: REPO, merge, build: sha(c) } });
const lease = (role: 'build' | 'verify', n: string): EventIn => ({ kind: 'lease', card: 'A-1', ref: n, data: { role, by: 'tiller' } });
const end = (n: string): EventIn => ({ kind: 'lease_end', card: 'A-1', ref: n, data: { how: 'handed_over' } });
const verdict = (pass: boolean): EventIn => ({ kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: [sha('b')], verify: 'it works', pass, runner: 'agent', clauses: [] } });
const run = (state: 'running' | 'green'): EventIn => ({ kind: 'run', ref: `${REPO}:${state}`, data: { repo: REPO, workflow: 'deploy', branch: 'main', sha: sha('b'), state, what: 'deploy' } });

let n = 0;
function after(events: EventIn[], priority?: string) {
  const log = new EventLog(join(makeTemp('factory-log'), `${n++}.db`), { now: () => '2026-01-02T00:00:00.000Z' });
  const all: EventIn[] = [
    { kind: 'setting', ref: `repo:${REPO}`, data: { by: 'tiller', value: repoSetting(repo, 'main') } },
    { kind: 'card', card: 'A-1', data: { by: 'person' } },
    { kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'it works', by: 'person' } },
    ...(priority ? [{ kind: 'field', card: 'A-1', ref: 'priority', data: { value: priority, by: 'person' } } as EventIn] : []),
    ...events,
  ];
  log.append(...all.map((e, i) => ({ ...e, at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() })));
  const p = placesOf(log, settings).get('A-1') as NonNullable<ReturnType<ReturnType<typeof placesOf>['get']>>;
  return {
    log, state: p.state, line: p.line, station: p.station, holder: p.holder, wait: p.waits?.for, passed: p.steps.map((s) => s.station),
    queue: log.all('SELECT role FROM queue').map((r) => r.role), site: siteOf(log, 'A-1', { ...repo } as never),
  };
}

const BUILT = [lease('build', 'b1'), pull('open'), end('b1')];
const MERGED = [...BUILT, pull('merged')];
const LIVE = [...MERGED, build('production', 'c'), arrived('production', 'c')];
const ACCEPTED = [...LIVE, lease('verify', 'v'), verdict(true), end('v')];

test('the hotfix line goes to main and production first, and back into dev last', () => {
  expect(hotfix.stations.map((s) => s.name)).toEqual(['分诊', '修复', 'PR · CI', '放行门', 'main', '生产构建', '发射', '生产', '验收', '合回 dev', '完成']);
  // none of its steps is one of the release it would share with the main line
  expect(hotfix.stations.filter((s) => s.release)).toEqual([]);
});

describe('a hotfix, step by step', () => {
  test('triage, fix, checks, the gate that waits for the person', () => {
    expect(after([], 'P0')).toMatchObject({ line: 'emergency', station: 'registered' });
    expect(after([lease('build', 'b1')], 'P0')).toMatchObject({ station: 'building' });
    expect(after([lease('build', 'b1'), pull('open', { checks: 'running' }), end('b1')])).toMatchObject({ line: 'emergency', state: 'to_merge', station: 'pr_ci', holder: 'machine' });
    expect(after(BUILT)).toMatchObject({ state: 'to_merge', station: 'gate', holder: 'you', queue: [] });
  });
  test('merged: no test site, no verifier before production runs it', () => {
    expect(after(MERGED)).toMatchObject({ state: 'to_verify', station: 'main', wait: 'production', queue: [], site: 'production' });
    expect(after([...MERGED, arrived('staging', 'c')]).queue).toEqual([]);
    expect(after([...MERGED, run('running')])).toMatchObject({ station: 'cloud_build' });
    expect(after([...MERGED, run('green')])).toMatchObject({ station: 'launch' });
    expect(after(LIVE)).toMatchObject({ state: 'to_verify', station: 'verify', queue: ['verify'] });
    // another version runs there, without it: not to be checked
    expect(after([...LIVE, build('production', 'd')])).toMatchObject({ queue: [], wait: 'production' });
  });
  test('accepted, it waits at the way back; only dev having it finishes it', () => {
    expect(after(ACCEPTED)).toMatchObject({ state: 'to_merge', station: 'backmerge', wait: 'backmerge', queue: [] });
    const back = (state: 'open' | 'merged', branch = 'main') => pull(state, { base: 'dev', branch, ...(state === 'merged' ? { merge: sha('e') } : {}) }, 2);
    // the pull request that brings it back is not the card's own work: no new verdict is asked for
    expect(after([...ACCEPTED, back('open')])).toMatchObject({ state: 'to_merge', station: 'backmerge' });
    expect(after([...ACCEPTED, back('merged')])).toMatchObject({ state: 'done', station: 'done' });
    expect(after([...ACCEPTED, arrived(`base:${REPO}`, 'e')])).toMatchObject({ state: 'done', station: 'done' });
    // merged back before the verdict: accepted is finished at once
    expect(after([...LIVE, back('merged'), lease('verify', 'v'), verdict(true), end('v')]).state).toBe('done');
    expect(after([...ACCEPTED, back('merged')]).passed).not.toContain('test_room');
  });
  test('a failed check sends it back to the fix', () => {
    expect(after([...LIVE, lease('verify', 'v'), verdict(false), end('v')])).toMatchObject({ state: 'to_start', line: 'emergency', queue: ['build'] });
  });
});

describe('what goes through dev is as before', () => {
  const dev = [lease('build', 'b1'), pull('open', { base: 'dev' }), end('b1'), pull('merged', { base: 'dev' })];
  test('a P0 card for dev is on the main line, checked on the test site, then waits for the release', () => {
    for (const priority of ['P0', undefined]) {
      expect(after(dev, priority)).toMatchObject({ line: 'web', state: 'to_verify', station: 'dev', wait: 'staging_batch', site: 'staging' });
      const tested = [...dev, arrived('staging', 'c')];
      expect(after(tested, priority)).toMatchObject({ station: 'test_room', queue: ['verify'] });
      expect(after([...tested, verdict(true)], priority)).toMatchObject({ state: 'to_release', station: 'gate', wait: 'release' });
    }
  });
  test('a release pull request into main makes no card a hotfix', () => {
    expect(after([...dev, pull('merged', { branch: 'release/abc1234', merge: sha('f') }, 9)]).line).toBe('web');
  });
});
