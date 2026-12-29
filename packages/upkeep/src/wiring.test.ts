// Release, nightly tests and cleaning beside the core (REQ-712): the running Tiller asks them for the same things at the same
// times as when they were its own, and the reading process still reads the nightly reports.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makers } from '../../factory/src/makers.ts';
import { EventLog } from '../../factory/src/state/log.ts';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../tools/test-setup/timeouts.ts';
import { startReader } from '../../factory/src/outside/read.ts';
import type { Env } from '../../factory/src/contract/ports.ts';
import { partOf } from '../../factory/src/outside/index.ts';
import type { Reader } from '../../factory/src/outside/outside.ts';
import { readings } from '../../factory/src/outside/reader.ts';
import { OutsideSettings } from '../../factory/src/outside/settings.ts';
import { upkeep } from './index.ts';
import { askNightly } from './reader.ts';

const env = { home: '/none', settings: { repos: [], outside: {} } } as unknown as Env;
const part = partOf(env, {} as Reader, upkeep);
const MIN = 60_000;

describe('the rounds, views and effects of release, nightly tests and cleaning', () => {
  test('every round keeps its rhythm, its limit and what wakes it', () => {
    expect(Object.fromEntries((part.rounds ?? []).map((r) => [r.name, [r.every_ms, r.limit_ms, r.on ?? []]]))).toEqual({
      nightly: [15 * MIN, 20 * MIN, []],
      release: [5 * MIN, 30 * MIN, ['build', 'arrived', 'pull', 'run', 'verdict', 'sent_back', 'dropped', 'answer', 'lease_end', 'nightly']],
      clean: [5 * MIN, 240 * MIN, []],
      idle: [5 * MIN, 10 * MIN, []],
      merge: [5 * MIN, 30 * MIN, ['pull', 'answer', 'lease_end']],
      batch: [2 * MIN, 5 * MIN, []],
      'p0-lane': [MIN, 5 * MIN, []],
      land: [5 * MIN, 300 * MIN, ['pull', 'lease_end']],
      review: [5 * MIN, 60 * MIN, ['pull']],
      arrivals: [5 * MIN, 30 * MIN, ['build', 'pull']],
    });
  });

  test('release, cleaning and looking at leftovers come due sooner while something is open', () => {
    const next = (open: boolean, outside: object): Record<string, number | undefined> => {
      const its = partOf({ home: '/none', settings: { repos: [], outside }, log: { one: () => (open ? { x: 1 } : undefined) } } as unknown as Env, {} as Reader, upkeep);
      return Object.fromEntries((its.rounds ?? []).filter((r) => ['release', 'clean', 'idle'].includes(r.name)).map((r) => [r.name, r.next?.()]));
    };
    expect(next(false, {})).toEqual({ release: undefined, clean: undefined, idle: undefined });
    expect(next(true, { janitor: { leftovers: {} } })).toEqual({ release: MIN, clean: MIN, idle: 30_000 });
  });

  test('the pages, the start of a release and the effects are all there', () => {
    for (const view of ['cockpit.e2e', 'cockpit.release', 'cockpit.release_journey', 'cockpit.release_pipeline'] as const) {
      expect(part.views, view).toHaveProperty([view]);
      expect(part.of?.('any'), view).toHaveProperty([view]);
    }
    expect(Object.keys(part.commands ?? {})).toEqual(['release/start']);
    expect(Object.keys(part.doers ?? {})).toEqual(expect.arrayContaining(['clean']));
    expect(Object.keys(part.observers ?? {})).toEqual(expect.arrayContaining(['clean']));
  });

  test('without the settings nothing is cleaned and nothing is looked at', async () => {
    for (const name of ['clean', 'idle']) expect(await part.rounds?.find((r) => r.name === name)?.run(), name).toBeUndefined();
  });

  test('the reading process of this part starts and answers on its input', { timeout: SPAWN_TIMEOUT }, async () => {
    const child = startReader(upkeep.reader);
    const answer = new Promise<string>((resolve) => child.stdout?.once('data', (d) => resolve(String(d))));
    child.stdin?.write(`${JSON.stringify({ ask: 1, source: 'nightly:me/web' })}\n`);
    expect(JSON.parse(await answer)).toMatchObject({ ask: 1, ok: false });
    child.stdin?.end();
  });

  test('the reading process answers the nightly question, and no other one', async () => {
    const settings = OutsideSettings.parse({ github: { nightly: { repo: 'me/web', workflow: 'e2e.yml' } } });
    const asked: string[] = [];
    const json = async <T>(url: string): Promise<T> => (asked.push(url), { workflow_runs: [] } as T);
    const o = { settings, home: makeTemp('tiller-upkeep-'), json };
    await askNightly({ source: 'nightly:me/web' } as Parameters<typeof askNightly>[0], o);
    expect(asked[0]).toContain('me/web/actions/workflows/e2e.yml/runs');
    expect(askNightly({ source: 'nightly:me/other' } as Parameters<typeof askNightly>[0], o)).toBeUndefined();
    // the core alone knows no such question
    await expect(readings({ settings, repos: [], home: o.home, machine: 'here', usage_since: '', pulls_since: {} }).one({ source: 'nightly:me/web' } as never)).rejects.toThrow();
  });
});

describe('the running Tiller as makers.ts puts it together', () => {
  afterEach(() => void vi.unstubAllEnvs());

  test('has release, nightly tests and cleaning, and its nightly round is answered by their reading process', { timeout: SPAWN_TIMEOUT }, async () => {
    const home = makeTemp('tiller-makers-');
    // a `gh` without a login: the reading process gets as far as asking GitHub and no further
    writeFileSync(join(home, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    vi.stubEnv('PATH', home);
    vi.stubEnv('HOME', home);
    const clock = { now: () => new Date().toISOString() };
    const log = new EventLog(join(home, 'log.db'), clock);
    const faults: string[] = [];
    const settings = { factory: 'f', timezone: 'UTC', repos: [], outside: { github: { nightly: { repo: 'me/web', workflow: 'e2e.yml' } } } };
    const env = { home, log, clock, settings, effects: { mode: 'withheld' }, fault: (where: string, e: unknown) => void faults.push(`${where}: ${String(e)}`) } as unknown as Env;
    const made = makers.outside(env);
    try {
      expect(made.part.rounds?.map((r) => r.name)).toEqual(expect.arrayContaining(['nightly', 'release', 'clean', 'idle']));
      expect(Object.keys(made.part.commands ?? {})).toContain('release/start');
      expect(Object.keys(made.part.doers ?? {})).toContain('clean');
      expect(made.part.views).toHaveProperty(['cockpit.release']);
      await made.part.rounds?.find((r) => r.name === 'nightly')?.run();
      // the core's own reading process would say `no such source: nightly:me/web`
      expect(faults).toContain('nightly: no_key');
    } finally {
      await made.close?.();
      log.close();
    }
  });
});
