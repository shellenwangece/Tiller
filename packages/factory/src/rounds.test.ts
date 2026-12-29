// REQ-701: a round that never returns is found out, told, and let go, so that the next one runs.
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import { WAIT_TIMEOUT } from '../../../tools/test-setup/timeouts.ts';
import type { Settings } from './contract/ports.ts';
import { newHome } from './front/testing/stand.ts';
import { start, type Makers } from './main.ts';
import { upkeep } from '../../upkeep/src/index.ts';
import { partOf } from './outside/index.ts';
import { Reader } from './outside/outside.ts';
import { keep, type Line } from './outside/reader.ts';
import { every } from './rounds.ts';
import { EventLog } from './state/log.ts';
import { makeState } from './state/part.ts';
import { makeWork } from './work/index.ts';

test('a source of the reading process that never ends is told and read again', async () => {
  const lines: Line[] = [];
  let n = 0;
  const stop = keep({ source: 'site:prod', every_ms: () => 50, read: () => (++n === 1 ? new Promise<never>(() => undefined) : Promise.resolve([])) }, (l) => lines.push(l), 100);
  const log = new EventLog(join(makeTemp('tiller-rounds-'), 'log.db'), { now: () => new Date().toISOString() });
  try {
    await vi.waitFor(() => expect(lines.some((l) => l.ok)).toBe(true), { timeout: WAIT_TIMEOUT });
    const reader = new Reader({ log, clock: { now: () => new Date().toISOString() }, settings: {} as Settings, home: '', fault: (_, e) => { throw e; }, machine: 'here' });
    for (const l of lines) reader.take(l);
    expect(log.events('self', { ref: 'stuck' }).map((e) => e.data.text)).toEqual([expect.stringMatching(/^reader\/site:prod: started .*over its limit of 0\.1 s/)]);
  } finally {
    stop();
    log.close();
  }
});

test('a task with its own clock that never ends once is told and runs again', async () => {
  let n = 0;
  const stuck: string[] = [];
  const stop = every('web/age', 50, { limit_ms: 100, run: () => (++n === 1 ? new Promise<void>(() => undefined) : undefined) }, (key) => stuck.push(key));
  try {
    await vi.waitFor(() => expect([stuck, n > 1]).toEqual([['web/age'], true]), { timeout: WAIT_TIMEOUT });
  } finally {
    stop();
  }
});

const ROUNDS = [
  'front/files', 'front/cards.json', 'front/waits', 'front/answers', 'front/coordinator', 'front/heartbeat', 'front/update',
  'state/alerts', 'state/idle', 'state/states', 'state/check',
  'work/dispatch', 'work/effects',
  'outside/nightly', 'outside/release', 'outside/merge', 'outside/land', 'outside/review', 'outside/clean', 'outside/idle', 'outside/arrivals', 'outside/batch', 'outside/p0-lane',
];

test('every round that never returns once is alerted after its limit, and the next one runs', async () => {
  const home = newHome();
  // the reading process is not started
  const makers: Makers = { work: (o) => makeWork(o), state: (env) => makeState(env), outside: (env) => {
    const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: 'here' });
    return { outside: reader, part: partOf(env, reader, upkeep) };
  } };
  const calls = new Map<string, number>();
  const running = await start({
    home, factory: { id: 'f1', name: 'demo', dir: join(home, 'factories/f1') }, port: 0, version: 'test', makers,
    tune: (key, r) => ({
      ...r, every_ms: 100, limit_ms: 200,
      run: () => {
        const n = (calls.get(key) ?? 0) + 1;
        calls.set(key, n);
        if (n === 1) return new Promise<void>(() => undefined);
        // the alerts are what tells: that round does its work after the one that hung
        return key === 'state/alerts' ? r.run() : undefined;
      },
    }),
  });
  try {
    await vi.waitFor(() => {
      expect([...calls.keys()].sort()).toEqual([...ROUNDS].sort());
      expect(ROUNDS.filter((k) => (calls.get(k) ?? 0) < 2)).toEqual([]);
      const lit = running.env.log.events('alert').filter((e) => e.data.phase === 'lit').map((e) => e.ref);
      expect(ROUNDS.filter((k) => !lit.includes(`tiller-sick@daemon:stuck:${k}`))).toEqual([]);
      // should the alerts themselves hang again, the phone has rung for them
      expect(running.env.log.events('effect').some((e) => e.ref.startsWith('push:stuck:state/alerts:'))).toBe(true);
    }, { timeout: WAIT_TIMEOUT, interval: 100 });
  } finally {
    await running.close();
  }
});
