import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { heavySlots } from './machines.ts';

test('a live heavy call that no slot file names waits; its subshells, gate probes and other programs do not', () => {
  const root = makeTemp('queue-');
  const slots = join(root, 'slots');
  const proc = join(root, 'proc');
  mkdirSync(slots);
  const call = (pid: number, parent: number, args: string[], env = [`HEAVY_STATE_DIR=${root}`]): void => {
    mkdirSync(join(proc, String(pid)), { recursive: true });
    writeFileSync(join(proc, String(pid), 'environ'), `${env.join('\0')}\0`);
    writeFileSync(join(proc, String(pid), 'cmdline'), `${args.join('\0')}\0`);
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (a) b) S ${parent} ${pid} 0`);
    symlinkSync(root, join(proc, String(pid), 'cwd'));
  };
  const heavy = (...args: string[]): string[] => ['bash', '/home/x/.local/bin/heavy', ...args];
  writeFileSync(join(slots, 'slot.1.lock'), '');
  writeFileSync(join(slots, 'slot.1.meta'), `pid=${process.pid}\n`);
  call(process.pid, 1, heavy('npm', 'test'));
  call(10, process.pid, heavy('npm', 'test')); // a fork of the one that holds the slot
  expect(heavySlots(slots, proc).heavy_queued).toBe(0);
  call(20, 1, heavy('npx', 'tsc'));
  call(21, 20, heavy('npx', 'tsc')); // `heavy` looking whether it may start
  call(22, 21, heavy('npx', 'tsc'));
  call(30, 1, ['/home/x/.local/bin/heavy', 'pnpm', 'build']);
  call(40, 1, heavy('--gate'));
  call(41, 1, ['timeout', '9', 'heavy', 'sleep', '1']); // its `bash` child is the call
  call(42, 1, ['vim', 'heavy', 'notes']);
  expect(heavySlots(slots, proc).heavy_queued).toBe(2);
  // one of them runs on another computer: it does not wait
  mkdirSync(join(root, 'remote'));
  writeFileSync(join(root, 'remote', 'w.1.meta'), 'pid=20\n');
  expect(heavySlots(slots, proc).heavy_queued).toBe(1);
  rmSync(join(root, 'remote'), { recursive: true });
  expect(heavySlots(slots, join(root, 'none'))).not.toHaveProperty('heavy_queued');
  // each waiting call is told apart: its kind, its card and repository from its folder, and since when it waits
  const repo = join(root, 'shop');
  const tree = join(root, 'req-9-1');
  mkdirSync(join(repo, '.git', 'worktrees', 'req-9-1'), { recursive: true });
  mkdirSync(tree);
  writeFileSync(join(tree, '.git'), `gitdir: ${repo}/.git/worktrees/req-9-1\n`);
  rmSync(join(proc, '30', 'cwd'));
  symlinkSync(tree, join(proc, '30', 'cwd'));
  writeFileSync(join(proc, 'stat'), 'cpu 1 2 3\nbtime 1800000000\n');
  writeFileSync(join(proc, '30', 'stat'), `30 (a) S 1 ${'0 '.repeat(17)}6000 0`);
  const n = heavySlots(slots, proc);
  expect(n['heavy_wait:30:build:REQ-9:shop']).toBe(1800000060);
  // its card and repository depend on where the temporary folder lies; its start is not said, its process has none here
  expect(Object.entries(n).flatMap(([k, v]) => (k.startsWith('heavy_wait:20:typecheck:') ? [v] : []))).toEqual([0]);
});

test('only a call that waits for these slots counts: not one with another state folder, as a test starts it', () => {
  const home = makeTemp('queue-home-');
  const state = join(home, '.local/state/heavy');
  const slots = join(state, 'slots');
  const proc = join(home, 'proc');
  mkdirSync(slots, { recursive: true });
  writeFileSync(join(slots, 'slot.1.lock'), '');
  const call = (pid: number, env: string[]): void => {
    mkdirSync(join(proc, String(pid)), { recursive: true });
    writeFileSync(join(proc, String(pid), 'cmdline'), 'bash\0/usr/bin/heavy\0npm\0test\0');
    writeFileSync(join(proc, String(pid), 'environ'), `${env.join('\0')}\0`);
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (bash) S 1 ${pid} 0`);
    symlinkSync(home, join(proc, String(pid), 'cwd'));
  };
  call(10, [`HOME=${home}`]); // no state folder said: the one under its home
  call(11, ['HOME=/nowhere', `HEAVY_STATE_DIR=${state}`]);
  call(12, [`HOME=${home}`, `HEAVY_STATE_DIR=${join(home, 'fake')}`]); // a test's own slots
  call(13, [`HOME=${join(home, 'other')}`]);
  const n = heavySlots(slots, proc);
  expect(n.heavy_queued).toBe(2);
  expect(Object.keys(n).filter((k) => k.startsWith('heavy_wait:')).map((k) => k.split(':')[1])).toEqual(['10', '11']);
});

// The script of this repository, run for real on slots of its own.
const HEAVY = join(import.meta.dirname, '../../../../scripts/heavy');

test('the real `heavy`: a call waiting for a slot or for a quiet machine is counted', { timeout: SPAWN_TIMEOUT }, async () => {
  const root = makeTemp('real-heavy-');
  const slots = join(root, 'slots');
  const proc = join(root, 'proc');
  const meminfo = join(root, 'meminfo');
  writeFileSync(meminfo, 'MemAvailable: 99999999 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  const groups: number[] = [];
  const run = (env: Record<string, string>): void => {
    const child = spawn('bash', [HEAVY, 'sleep', '50'], { detached: true, stdio: 'ignore', env: { ...process.env, HEAVY_HELD: '', HEAVY_STATE_DIR: root, HEAVY_SLOTS: '1', HEAVY_MIN_GB: '0', HEAVY_CPU_GAP: '0', HEAVY_PROC_MEMINFO: meminfo, ...env } });
    groups.push(child.pid as number);
  };
  // only the processes started here: other `heavy` calls of this machine have slots of their own
  const mine = (): string => {
    rmSync(proc, { recursive: true, force: true });
    mkdirSync(proc);
    for (const pid of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        if (groups.includes(Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]))) symlinkSync(`/proc/${pid}`, join(proc, pid));
      } catch {
        // ended meanwhile
      }
    }
    return proc;
  };
  const read = (): number[] => {
    const n = heavySlots(slots, mine());
    return [n.heavy_used ?? -1, n.heavy_queued ?? -1];
  };
  const stop = (): void => {
    for (const g of groups.splice(0)) {
      try {
        process.kill(-g, 'SIGKILL');
      } catch {
        // gone already
      }
    }
  };
  try {
    run({ HEAVY_LOAD_WAIT: '0' });
    await expect.poll(read, { timeout: 20_000 }).toEqual([1, 0]);
    run({ HEAVY_LOAD_WAIT: '0' });
    run({ HEAVY_LOAD_WAIT: '0' });
    await expect.poll(read, { timeout: 10_000 }).toEqual([1, 2]);
    // the same calls seen from this machine's slots, which are others: none of them waits there
    const other = join(root, 'machine', 'slots');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'slot.1.lock'), '');
    expect(heavySlots(other, mine()).heavy_queued).toBe(0);
    stop();
    // a slot is free but the machine counts as busy: `heavy` holds the slot's lock and forks while it measures
    run({ HEAVY_CPU_MAX: '0', HEAVY_CPU_GAP: '5' });
    await expect.poll(() => readdirSync(mine()).length, { timeout: 10_000 }).toBeGreaterThan(2);
    expect(read()).toEqual([0, 1]);
  } finally {
    stop();
  }
});
