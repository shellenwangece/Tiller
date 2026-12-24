// REQ-332: the three times on 2026-12-23/24 when places stayed empty beside ready cards for more than two minutes.
import { mkdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import type { Effects } from '../contract/ports.ts';
import { run } from '../effects/run.ts';
import { start, type Makers } from '../main.ts';
import { upkeep } from '../../../upkeep/src/index.ts';
import { partOf } from '../outside/index.ts';
import { Reader } from '../outside/outside.ts';
import { idleNow } from '../state/decide.ts';
import { EventLog } from '../state/log.ts';
import { makeState } from '../state/part.ts';
import { makeWork } from './index.ts';
import { freeGb } from './limits.ts';
import { standIn, standRepos, type Stand } from './testing/factory.ts';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, statfsSync: vi.fn(real.statfsSync) };
});

const slow = { timeout: SPAWN_TIMEOUT };
const HANG = 'sleep 100 & wait\n';
const FULL = 'No space left on device';
let s: Stand | undefined;
afterEach(async () => {
  for (const l of s?.work().attempts.open() ?? []) await s?.work().attempts.stop(l.attempt, 'person');
  s?.close();
  s = undefined;
});

// 12-23 15:39:58, 10.2 minutes: the switch from the old Tiller held every dispatch round with `hold.json` (deleted by REQ-616).
test('nothing holds the first dispatch round: a ready card is taken at the start, without a command', slow, async () => {
  const root = makeTemp('factory-start-');
  const { repos, tools } = standRepos(root);
  const home = join(root, 'tiller');
  const dir = join(home, 'factories/f1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ factory: 'f', timezone: 'UTC', drive: { mode: 'drive', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 }, repos, tools }));
  writeFileSync(join(dir, 'hold.json'), '{"why":"left over"}');
  const log = new EventLog(join(dir, 'log.db'), { now: () => new Date().toISOString() });
  log.append({ kind: 'card', card: 'A-1', data: { by: 'person' } }, ...Object.entries({ title: 't', text: 'do it', verify: 'it works', repo: 'local/tool' }).map(([ref, value]): EventIn => ({ kind: 'field', card: 'A-1', ref, data: { value, by: 'person' } })));
  log.close();
  const makers: Makers = { work: (o) => makeWork(o), state: (env) => makeState(env), outside: (env) => {
    const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: 'here' });
    return { outside: reader, part: partOf(env, reader, upkeep) };
  } };
  // not live: what it would start is stored, and nothing runs
  const running = await start({ home, factory: { id: 'f1', name: 'f', dir }, port: 0, version: 'test', makers });
  try {
    await vi.waitFor(() => expect(running.env.log.events('effect', { ref: 'A-1.1:start' }).map((e) => e.data.phase)).toEqual(['withheld']), { timeout: 30_000 });
  } finally {
    await running.close();
  }
});

// 12-23 20:42:13, 3.9 minutes: the fast disk was full. Two cards used up their tries on it, two others were put aside for
// ten minutes and stayed so after there was room again.
describe('a full disk is no card\'s fault', () => {
  test('a preparation that found no room is tried again at once when there is room', slow, async () => {
    const root = makeTemp('factory-full-');
    s = await standIn(root);
    s.plan('build', HANG);
    (s.settings.repos[1] as (typeof s.settings.repos)[number]).prepare = `test -f '${root}/room' || { sleep 0.6; echo 'cp: ${FULL}' >&2; exit 1; }`; // slower than one look for ended workers: the round still waits
    s.card('A-1', 'web');
    for (let i = 0; i < 4; i++) await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual([1, 2, 3, 4].map((n) => `A-1.${n} build interrupted`));
    expect([s.state('A-1'), s.faults.some((f) => f.startsWith('disk: ') && f.includes(FULL))]).toEqual(['to_start', true]);
    writeFileSync(`${root}/room`, '');
    await s.work().dispatcher.round();
    expect(s.leases('A-1').at(-1)).toBe('A-1.5 build open');
  });

  test('a worktree that could not be added for lack of room costs no try', slow, async () => {
    let full = true;
    s = await standIn(makeTemp('factory-full-'), { run: async (command, args, o) => (full && args.includes('worktree') && args.includes('add') ? { exit: 128, out: '', err: `fatal: could not create leading directories: ${FULL}` } : run(command, args, o)) });
    s.plan('build', HANG);
    s.card('A-1', 'tool');
    for (let i = 0; i < 4; i++) await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual([1, 2, 3, 4].map((n) => `A-1.${n} build interrupted`));
    full = false;
    await s.work().dispatcher.round();
    expect(s.leases('A-1').at(-1)).toBe('A-1.5 build open');
  });

  test('a disk without file entries has no room, whatever its free bytes say', () => {
    const at = (ffree: number): number => {
      vi.mocked(statfsSync).mockReturnValueOnce({ type: 0, bsize: 4096, blocks: 1e7, bfree: 1e7, bavail: 1e7, files: 1000, ffree });
      return freeGb('/anywhere');
    };
    expect(at(5)).toBe(0);
    expect(at(500)).toBeGreaterThan(30);
  });
});

// The records of 12-24 from 04:50 on: 15 stretches of 1 to 21 s, each between the end of a worker and the next lease.
test('the hand-over from one worker to the next is no idle time, a start that never comes to a lease is', slow, async () => {
  s = await standIn(makeTemp('factory-handover-'));
  s.plan('build', HANG);
  s.settings.drive.ceiling = 1;
  s.card('A-1', 'tool');
  s.card('A-2', 'tool');
  await s.work().dispatcher.round();
  await s.work().attempts.stop('A-1.1', 'person');
  // the round that sees the end is the one that fills the place
  const all = (): string[] => [...s!.leases('A-1'), ...s!.leases('A-2')];
  await s.until('the place is filled again', () => all().length === 2 && all().some((l) => l === 'A-1.1 build interrupted'));
  expect(s.work().attempts.open()).toHaveLength(1);
  const idle = s.log.events('reading', { ref: 'idle' }).map((e) => (e.data.value as { idle?: boolean }).idle);
  expect(idle.length).toBeGreaterThan(0);
  expect(idle).not.toContain(true);

  s.settings.drive.ceiling = 2;
  const env = { log: s.log, settings: s.settings, effects: { mode: 'live' } as Effects };
  const going = s.work().attempts.start(s.leases('A-2').length ? 'A-1' : 'A-2', 'build');
  expect(idleNow({ ...env, attempts: s.work().attempts })).toMatchObject({ idle: false, free: 0 });
  // without the starts under way, as the alert looks at it
  expect(idleNow(env)).toMatchObject({ idle: true, free: 1 });
  s.clock.up += 61_000;
  expect(s.work().attempts.underWay()).toEqual([]);
  await going;
});

// 12-24 02:26:53, 2.1 minutes: a restart came between the lease and the start, and the card then rested as after a run.
test('a card whose worker never began because Tiller restarted does not rest', slow, async () => {
  s = await standIn(makeTemp('factory-restart-'), { rest_ms: 60_000 });
  s.plan('build', HANG);
  s.card('A-1', 'tool');
  s.log.append({ kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller', repo: 'local/tool', tool: 'stand-in', unit: 'u' } });
  await s.work().attempts.watch();
  expect(idleNow({ log: s.log, settings: s.settings, effects: { mode: 'live' } as Effects })).toMatchObject({ idle: true, ready: 1 });
  await s.work().dispatcher.round();
  expect(s.leases('A-1')).toEqual(['A-1.1 build interrupted', 'A-1.2 build open']);
});
