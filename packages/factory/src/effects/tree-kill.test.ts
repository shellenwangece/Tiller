// REQ-697: Tiller is killed between `asked` and the result of making a worktree. After the restart the record says
// what is on the disk, and the making is not run again.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { EventLog } from '../state/log.ts';
import { EffectPort } from './port.ts';
import { run, type Run } from './run.ts';
import { treeSeen, type TreeOrder } from './tree.ts';

const clock = { now: () => new Date().toISOString() };
const file = (f: string): string => new URL(f, import.meta.url).href;
const git = (cwd: string, ...a: string[]): void => void execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'ignore' });

/** `after` is what the Tiller did before it was killed; `o` is the order it had. */
async function killed(more: Partial<TreeOrder>, after: string, there?: Run): Promise<unknown> {
  const root = makeTemp('tiller-tree-kill-');
  mkdirSync(join(root, 'repo'));
  git(join(root, 'repo'), 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'repo', 'read.me'), 'first\n');
  git(join(root, 'repo'), 'add', '-A');
  git(join(root, 'repo'), 'commit', '-qm', 'first');
  const o: TreeOrder = { repo: join(root, 'repo'), base: 'main', local: true, path: join(root, 'trees', 'req-1-1'), own: [join(root, 'trees')], branch: 'req-1-1', env: {}, log: join(root, 'prepare.log'), ...more };
  const db = join(root, 'log.db');
  const script = `const { EventLog } = await import('${file('../state/log.ts')}'); const { EffectPort } = await import('${file('./port.ts')}');
    const { makeTree } = await import('${file('./tree.ts')}'); const { run } = await import('${file('./run.ts')}');
    const effects = new EffectPort(new EventLog(${JSON.stringify(db)}, { now: () => new Date().toISOString() }), 'live');
    effects.register({ 'worktree.make': async (o) => { ${after}; process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); } });
    setInterval(() => 0, 1000);
    await effects.ask('worktree.make', 't', ${JSON.stringify(o)});`;
  const child = spawn(process.execPath, ['--import', file('../../../../tools/ts.mjs'), '--input-type=module', '-e', script], { stdio: 'inherit' });
  expect(await new Promise((r) => child.once('exit', (_, how) => r(how)))).toBe('SIGKILL');
  const log = new EventLog(db, clock);
  const effects = new EffectPort(log, 'live');
  let again = 0;
  effects.register({ 'worktree.make': async () => (again++, {}) }, { 'worktree.make': (a) => treeSeen(run, a as TreeOrder & { machine?: string }, there) });
  await effects.settle();
  const phase = log.latest('effect', { ref: 't' })?.data.phase;
  log.close();
  expect(again).toBe(0);
  return phase;
}

const MADE = 'await makeTree(run, o)';

test.each([
  ['made', {}, MADE, 'done'],
  ['not begun', {}, '', 'not_done'],
  ['made and prepared', { prepare: 'true' }, MADE, 'done'],
  ['there, but the preparing did not finish', { prepare: 'false' }, MADE, 'failed'],
])('a worktree that was %s when Tiller was killed', { timeout: SPAWN_TIMEOUT }, async (_, more, after, phase) => {
  expect(await killed(more, after)).toBe(phase);
});

test.each([
  [0, {}, 'done'],
  [0, { prepare: 'true' }, 'unsure'],
  [1, {}, 'not_done'],
  [255, {}, 'unsure'],
])('on another machine, `test -e` ending with %s', { timeout: SPAWN_TIMEOUT }, async (exit, more, phase) => {
  expect(await killed({ ...more, machine: 'm' } as Partial<TreeOrder>, '', async () => ({ exit, out: '', err: '' }))).toBe(phase);
});
