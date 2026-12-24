// A copy of a live home, with everything its history says was running, must act on nothing outside itself.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import type { Run } from './effects/run.ts';
import { start, type Makers } from './main.ts';
import { upkeep } from '../../upkeep/src/index.ts';
import { partOf } from './outside/index.ts';
import { Reader } from './outside/outside.ts';
import { EventLog } from './state/log.ts';
import { makeState } from './state/part.ts';
import { makeWork } from './work/index.ts';

/** Every command any part of Tiller would have run on this machine. */
const ran = vi.hoisted(() => [] as string[]);
vi.mock('./effects/run.ts', async (original) => ({
  ...(await original<typeof import('./effects/run.ts')>()),
  run: (async (command, args) => {
    ran.push([command, ...args].join(' '));
    return { exit: 0, out: args.includes('show') ? 'active\n' : '', err: '' };
  }) satisfies Run,
}));

const READS = /^(systemctl --user show |git -C \S+ (rev-list|rev-parse|status|log|diff|cat-file|merge-base|for-each-ref|worktree list) |docker (ps|inspect|system df))/;
const head = 'a'.repeat(40);
const reviewName = (ref: string): string => `${createHash('sha256').update(ref).digest('hex').slice(0, 8)}-${ref.split('#')[1]}-${head.slice(0, 12)}`;

/** A home as it stands while Tiller works: a worker, two reviews and a turn of the coordinator run. */
function history(home: string): void {
  const dir = join(home, 'factories/f1');
  mkdirSync(dir, { recursive: true });
  const repo = { id: 'me/web', aliases: ['web'], path: '/nowhere/web', base: 'dev', local: false, production: null, test_site: null, gate: 'true', node_bin: '', env: {}, allow: { build: [], verify: [], script: [] } };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({
    factory: 'f', timezone: 'UTC', drive: { mode: 'drive', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, repos: [repo], tools: [],
    front: { coordinator: { enabled: true, command: 'claude', model: 'opus', cwd: home, permissions: { allow: ['Read'] } } },
    outside: { github: { automerge: { repo: 'me/web', base: 'dev', check: 'ci', review_logins: [], merge: true, review: { command: 'codex' } } } },
  }));
  const log = new EventLog(join(dir, 'log.db'), { now: () => '2026-12-01T00:00:00.000Z' });
  for (const n of [1, 2]) {
    const ref = `me/web#${n}`;
    log.append({ kind: 'reading', ref: `review:${ref}@${head}`, data: { ok: true, value: { state: 'running', pull: ref, head } } });
    // the first was cut off while it started, the second is past its time
    log.append({ kind: 'effect', ref: `pr.review:${ref}:${head}`, data: { kind: 'pr.review', phase: n === 1 ? 'asked' : 'done', args: {}, result: {} } });
    mkdirSync(join(dir, 'reviews', reviewName(ref)), { recursive: true });
  }
  log.append({ kind: 'turn', ref: 'turn-1', data: { phase: 'started', model: 'opus', about: ['message:x'] } });
  // a worker on another model than it was started with: the live Tiller stops it
  log.append({ kind: 'card', card: 'REQ-1', data: { by: 'person' } }, { kind: 'lease', card: 'REQ-1', ref: 'REQ-1.1', data: { role: 'build', by: 'tiller', repo: 'me/web', worktree: '/nowhere/tree', tool: 'claude', unit: 'tiller-f-req-1-1', model: 'claude-opus-5-6' } });
  log.append({ kind: 'effect', card: 'REQ-1', ref: 'REQ-1.1:start', data: { kind: 'agent.start', phase: 'asked', args: {}, result: {} } });
  log.append({ kind: 'effect', card: 'REQ-1', ref: 'REQ-1.1:start', data: { kind: 'agent.start', phase: 'done', args: {}, result: {} } });
  mkdirSync(join(dir, 'attempts/REQ-1.1'), { recursive: true });
  writeFileSync(join(dir, 'attempts/REQ-1.1/out.1.jsonl'), '{"type":"system","subtype":"init","session_id":"s","model":"claude-haiku-5-5"}\n');
  log.close();
}

test('a round of a copy of a live home stops no process, runs no command that changes anything and writes nothing to the network', async () => {
  const live = makeTemp('tiller-live-');
  history(live);
  const home = join(makeTemp('tiller-copy-'), 'home');
  cpSync(live, home, { recursive: true });
  const sent: string[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method && init.method !== 'GET' ? (sent.push(`${init.method} ${url}`), Promise.reject(new Error('no'))) : real(url, init)));
  // the reading process is not started: it only reads
  const makers: Makers = { work: (o) => makeWork(o), state: (env) => makeState(env), outside: (env) => {
    const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: 'here' });
    return { outside: reader, part: partOf(env, reader, upkeep) };
  } };
  const running = await start({ home, factory: { id: 'f1', name: 'f', dir: join(home, 'factories/f1') }, port: 0, version: 'test', makers, live: true, restart: () => undefined });
  try {
    expect(running.env.effects.mode).toBe('withheld');
    await running.ready;
    await new Promise((done) => setTimeout(done, 500));
    await vi.waitFor(() => expect(running.caughtUp).toBe(true), { timeout: 10_000 });
    expect(ran.filter((c) => !READS.test(c))).toEqual([]);
    expect(sent).toEqual([]);
    // the worker on another model is noted in the copy's own log: that is a finding, not a fault of the round
    expect(running.env.log.events('self', { ref: 'fault' }).map((e) => String(e.data.text)).filter((x) => !x.includes(' runs on '))).toEqual([]);
  } finally {
    await running.close();
    vi.unstubAllGlobals();
  }
});
