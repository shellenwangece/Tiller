// REQ-697: Tiller is killed between `asked` and the result of a removal. After the restart the record says what is
// true outside: the real observer looks, and nothing is removed a second time.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { EffectPort } from '../../../factory/src/effects/port.ts';
import { run, type Run } from '../../../factory/src/effects/run.ts';
import { EventLog } from '../../../factory/src/state/log.ts';
import { procStart } from './clean-left.ts';
import { Cleaner } from './clean.ts';
import type { CleanSettings } from './settings.ts';

const clock = { now: () => new Date().toISOString() };
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const file = (f: string): string => new URL(f, import.meta.url).href;

function stand() {
  const root = makeTemp('tiller-clean-kill-');
  const at = (...p: string[]): string => join(root, ...p);
  for (const d of ['trees', 'tmp', 'repo', 'home']) mkdirSync(at(d));
  git(at('repo'), 'init', '-q', '-b', 'main');
  writeFileSync(at('repo', 'read.me'), 'first\n');
  git(at('repo'), 'add', '-A');
  git(at('repo'), 'commit', '-qm', 'first');
  const settings: CleanSettings = { every_min: 30, dry_run: false, temp_roots: [at('tmp')], temp_names: [], repos: [{ repo: at('repo'), base: 'main', worktree_roots: [at('trees')], keep_branches: [] }], limits: {}, max_temp_per_run: 2000, max_worktrees_per_run: 20, max_branches_per_run: 50, leftovers: false };
  return { at, settings, head: () => git(at('repo'), 'rev-parse', 'HEAD') };
}
type Stand = ReturnType<typeof stand>;

/**
 * A Tiller that is killed once `asked` is on the disk: `after` runs what it did first (`cleaner` is the real one), so
 * an empty one is a Tiller that died before it did anything.
 */
async function killed(s: Stand, args: Record<string, unknown>, after: string): Promise<void> {
  const script = `import { appendFileSync, rmSync } from 'node:fs';
    const { EventLog } = await import('${file('../../../factory/src/state/log.ts')}'); const { EffectPort } = await import('${file('../../../factory/src/effects/port.ts')}');
    const { Cleaner } = await import('${file('./clean.ts')}'); const { run } = await import('${file('../../../factory/src/effects/run.ts')}');
    const clock = { now: () => new Date().toISOString() };
    const log = new EventLog(${JSON.stringify(s.at('home', 'log.db'))}, clock);
    const effects = new EffectPort(log, 'live');
    const cleaner = new Cleaner({ log, clock, effects, run, home: ${JSON.stringify(s.at('home'))}, settings: () => (${JSON.stringify(s.settings)}), repos: () => [{ id: 'local/tool', path: ${JSON.stringify(s.at('repo'))}, base: 'main', local: true }], fault: () => {} });
    effects.register({ clean: async (args) => { ${after}; appendFileSync(${JSON.stringify(s.at('did'))}, 'x'); process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); } });
    setInterval(() => 0, 1000);
    await effects.ask('clean', 'c', ${JSON.stringify(args)});`;
  const child = spawn(process.execPath, ['--import', file('../../../../tools/ts.mjs'), '--input-type=module', '-e', script], { stdio: 'inherit' });
  const signal = await new Promise((r) => child.once('exit', (_, how) => r(how)));
  expect(signal).toBe('SIGKILL');
}

/** The next Tiller on the same log: what it records, and how often the removal was run in all. */
async function restarted(s: Stand, outside: Run = run): Promise<{ phase: unknown; times: number }> {
  const log = new EventLog(s.at('home', 'log.db'), clock);
  const effects = new EffectPort(log, 'live');
  const cleaner = new Cleaner({ log, clock, effects, run: outside, home: s.at('home'), settings: () => s.settings, repos: () => [], fault: () => undefined });
  let again = 0;
  effects.register({ clean: async () => (again++, {}) }, { clean: cleaner.observer });
  await effects.settle();
  await effects.settle();
  const phase = log.latest('effect', { ref: 'c' })?.data.phase;
  log.close();
  return { phase, times: readFileSync(s.at('did'), 'utf8').length + again };
}

const DO = 'await cleaner.doer(args)';
const NOTHING = '';

describe('killed between asked and the result of a removal', { timeout: SPAWN_TIMEOUT }, () => {
  const branch = (s: Stand) => {
    git(s.at('repo'), 'branch', 'old');
    return { what: 'branch', repo: s.at('repo'), branch: 'old', sha: s.head() };
  };
  const tree = (s: Stand) => {
    git(s.at('repo'), 'worktree', 'add', '-q', '-b', 'old', s.at('trees', 'old'));
    return { what: 'worktree', repo: s.at('repo'), path: s.at('trees', 'old'), sha: s.head() };
  };
  const folders = (what: 'temp' | 'scratch') => (s: Stand) => {
    const paths = [s.at('tmp', 'a'), s.at('tmp', 'b')];
    for (const p of paths) mkdirSync(p);
    return { what, paths };
  };
  const drop = 'for (const p of args.paths) rmSync(p, { recursive: true })';

  test.each([
    ['branch', branch, DO],
    ['worktree', tree, DO],
    ['temp', folders('temp'), drop],
    ['scratch', folders('scratch'), drop],
    ['temp, one folder of two', folders('temp'), 'rmSync(args.paths[0], { recursive: true })'],
  ])('%s: removed but not written down is recorded as done', async (_, make, how) => {
    const s = stand();
    // the age rules of the real doer
    s.settings.limits = { worktree_grace_min: 0 };
    const args = make(s);
    await killed(s, args, how);
    if (args.what === 'branch' || args.what === 'worktree') expect(git(s.at('repo'), 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').includes('old')).toBe(args.what === 'worktree');
    if (args.what === 'worktree') expect(existsSync(s.at('trees', 'old'))).toBe(false);
    expect(await restarted(s)).toEqual({ phase: 'done', times: 1 });
  });

  test.each([['branch', branch], ['worktree', tree], ['temp', folders('temp')]])('%s: not yet removed is recorded as not done', async (_, make) => {
    const s = stand();
    await killed(s, make(s), NOTHING);
    expect(await restarted(s)).toEqual({ phase: 'not_done', times: 1 });
  });

  test('a branch that has other commits by now: nobody can say, so it stays open', async () => {
    const s = stand();
    const args = branch(s);
    await killed(s, args, NOTHING);
    git(s.at('repo'), 'commit', '-q', '--allow-empty', '-m', 'more');
    git(s.at('repo'), 'branch', '-f', 'old', 'main');
    expect(await restarted(s)).toEqual({ phase: 'unsure', times: 1 });
  });

  test('a process: ended is done, one that still runs is not done', async () => {
    for (const [end, phase] of [[true, 'done'], [false, 'not_done']] as const) {
      const s = stand();
      const c = spawn('sleep', ['600'], { stdio: 'ignore' });
      await new Promise((r) => c.once('spawn', r));
      const start = (await procStart(c.pid as number))?.start;
      const gone = new Promise((r) => c.once('exit', r));
      await killed(s, { what: 'process', pid: c.pid, start, rule: 'gone' }, end ? "process.kill(args.pid, 'SIGKILL')" : NOTHING);
      if (end) await gone;
      expect(await restarted(s)).toEqual({ phase, times: 1 });
      c.kill('SIGKILL');
    }
  });

  const id = 'a'.repeat(64);
  const box = JSON.stringify([{ Id: id, Name: '/db', State: { Running: true, StartedAt: 't1' }, Config: { Image: 'postgres:16' } }]);
  const docker = (answers: Record<string, string>): Run => async (_, a) => (a[0] !== undefined && a[0] in answers ? { exit: 0, out: answers[a[0]] as string, err: '' } : { exit: 1, out: '', err: 'no answer' });

  test.each([
    ['stopped', { ps: '' }, 'done'],
    ['still running', { ps: `${id}\n`, inspect: box }, 'not_done'],
    ['docker does not answer', {}, 'unsure'],
  ])('a container that is %s', async (_, answers: Record<string, string>, phase) => {
    const s = stand();
    await killed(s, { what: 'container', id, key: `${id}:t1`, sessions: 0 }, NOTHING);
    expect(await restarted(s, docker(answers))).toEqual({ phase, times: 1 });
  });

  test.each([
    ['under its cap', '1GB', 'done'],
    ['over its cap', '30GB', 'not_done'],
    ['not read', undefined, 'unsure'],
  ])('the build cache of docker %s', async (_, size, phase) => {
    const s = stand();
    s.settings.docker = { cap_gb: 20 };
    await killed(s, { what: 'docker' }, NOTHING);
    expect(await restarted(s, docker(size ? { system: JSON.stringify({ Type: 'Build Cache', Size: size }) } : {}))).toEqual({ phase, times: 1 });
    expect(existsSync(s.at('did'))).toBe(true);
  });
});
