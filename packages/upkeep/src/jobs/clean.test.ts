// The cleaning on a real file system and real git, in copies made for the test. Written before the code: each case is a
// thing that must stay, or a pile that must go.
// why-long: every case runs on the one stand below, a real repository, log and cleaner.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../../../factory/src/contract/events.ts';
import type { RepoSettings } from '../../../factory/src/contract/ports.ts';
import { EffectPort } from '../../../factory/src/effects/port.ts';
import { run as realRun, type Run } from '../../../factory/src/effects/run.ts';
import { EventLog } from '../../../factory/src/state/log.ts';
import { Cleaner } from './clean.ts';
import { PROC } from './clean-read.ts';
import type { CleanSettings } from './settings.ts';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ago = (h: number): Date => new Date(Date.now() - h * 3_600_000);
const old = (h: number, ...paths: string[]): void => paths.forEach((p) => utimesSync(p, ago(h), ago(h)));
const children: ChildProcess[] = [];
const sitIn = async (cwd: string, ...cmd: string[]): Promise<ChildProcess> => {
  const c = spawn(cmd[0] ?? 'sleep', cmd.length ? cmd.slice(1) : ['600'], { cwd, stdio: 'ignore' });
  children.push(c);
  await new Promise((r) => c.once('spawn', r));
  return c;
};
afterEach(() => void children.splice(0).forEach((c) => c.kill('SIGKILL')));

function stand(o: { mode?: 'live' | 'withheld'; settings?: Partial<CleanSettings>; run?: Run; files?: typeof PROC } = {}) {
  const root = makeTemp('tiller-clean-');
  const at = (...p: string[]): string => join(root, ...p);
  for (const d of ['trees', 'tmp', 'repo', 'home']) mkdirSync(at(d));
  git(at('repo'), 'init', '-q', '-b', 'main');
  const commit = (cwd: string, file: string, text: string): string => {
    writeFileSync(join(cwd, file), text);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', file);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  commit(at('repo'), 'read.me', 'first\n');
  const clock = { now: () => new Date().toISOString() };
  const log = new EventLog(at('home', 'log.db'), clock);
  const effects = new EffectPort(log, o.mode ?? 'live');
  const called: string[][] = [];
  const run: Run = async (cmd, args, opts) => {
    called.push([cmd, ...args]);
    if (cmd === 'docker') return o.run ? o.run(cmd, args, opts) : { exit: 1, out: '', err: 'no docker' };
    return realRun(cmd, args, opts);
  };
  const settings: CleanSettings = { every_min: 30, dry_run: false, temp_roots: [at('tmp')], temp_names: [], repos: [{ repo: at('repo'), base: 'main', worktree_roots: [at('trees')], keep_branches: [] }], limits: {}, max_temp_per_run: 2000, max_worktrees_per_run: 20, max_branches_per_run: 50, leftovers: false, ...o.settings };
  const repos = [{ id: 'local/tool', path: at('repo'), base: 'main', local: true }] as unknown as RepoSettings[];
  const faults: string[] = [];
  const cleaner = new Cleaner({ log, clock, effects, run, home: at('home'), settings: () => settings, repos: () => repos, fault: (w, e) => void faults.push(`${w}: ${String(e)}`), ...(o.files ? { files: o.files } : {}) });
  effects.register({ clean: cleaner.doer }, { clean: cleaner.observer });
  const tree = (branch: string, more: { from?: string; commit?: boolean; merged?: boolean } = {}): string => {
    const p = at('trees', branch);
    git(at('repo'), 'worktree', 'add', '-q', '-b', branch, p, more.from ?? 'main');
    if (more.commit !== false) commit(p, `${branch}.txt`, `${branch}\n`);
    if (more.merged) git(at('repo'), 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch);
    return p;
  };
  /** As if nobody had touched it for hours. */
  const rest = (branch: string, h = 3): void => {
    const d = at('repo/.git/worktrees', branch);
    if (existsSync(d)) old(h, join(d, 'HEAD'), join(d, 'index'), join(d, 'logs/HEAD'), at('trees', branch));
    if (existsSync(at('repo/.git/logs/refs/heads', branch))) old(h, at('repo/.git/logs/refs/heads', branch));
  };
  return {
    at, log, cleaner, called, effects, settings, repos, faults, tree, rest, commit,
    put: (...e: EventIn[]) => log.append(...e),
    branches: () => git(at('repo'), 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    scan: () => log.events('reading', { ref: `janitor:${hostname()}` }).at(-1)?.data.value as { withheld: boolean; stale_temp: number; to_go: Record<string, number>; kept: { what: string; why: string; n: number }[]; leftovers: { name: string; why: string; end: boolean }[]; docker_cache_gb?: number },
    why: (path: string) => cleaner.plan.find((p) => p.name === path || p.name.endsWith(`#${path}`))?.why,
  };
}
type Stand = ReturnType<typeof stand>;
const pull = (s: Stand, branch: string, more: object): void => {
  const head = git(s.at('repo'), 'rev-parse', branch);
  s.put({ kind: 'pull', ref: `acme/web#${branch}`, data: { repo: 'acme/web', state: 'open', head, base: 'main', branch, cards: [], ...more } });
};
/** The repository of the test as one that lives on GitHub. */
const remote = (s: Stand, seen = true): void => {
  Object.assign(s.repos[0] as RepoSettings, { id: 'acme/web', local: false });
  if (seen) s.log.seen({ ref: 'github:acme/web', asked_at: new Date().toISOString(), answered_at: new Date().toISOString(), late_ms: 0, ok: true });
};

describe('worktrees and branches', { timeout: SPAWN_TIMEOUT }, () => {
  test('merged work goes, tree and branch, with its commit written down before; the main checkout stays', async () => {
    const s = stand();
    const p = s.tree('req-1-1', { merged: true });
    const sha = git(p, 'rev-parse', 'HEAD');
    s.rest('req-1-1');
    await s.cleaner.round();
    expect(existsSync(p)).toBe(false);
    expect(s.branches()).toEqual(['main']);
    expect(existsSync(s.at('repo', 'read.me'))).toBe(true);
    expect(s.log.events('effect').filter((e) => e.data.phase === 'asked').map((e) => e.data.args.sha)).toEqual([sha, sha]);
    expect(s.log.events('cleaned').map((e) => [e.ref, e.data.n])).toEqual([['worktree', 1], ['branch', 1]]);
    expect(s.faults).toEqual([]);
  });

  /** Each of them is merged and at rest: only the one thing named here keeps it. */
  const KEEPS: [string, (s: Stand, p: string) => unknown][] = [
    ['an open lease on the worktree', (s, p) => s.put({ kind: 'lease', card: 'REQ-1', ref: 'REQ-1.1', data: { role: 'build', by: 'tiller', worktree: p } })],
    ['an open lease on the branch', (s) => s.put({ kind: 'lease', card: 'REQ-1', ref: 'REQ-1.1', data: { role: 'build', by: 'tiller', branch: 'req-1-1' } })],
    ['a file that is not committed', (_, p) => writeFileSync(join(p, 'req-1-1.txt'), 'changed')],
    ['a file git does not know', (_, p) => writeFileSync(join(p, 'new.txt'), 'new')],
    ['a process that works in it', (_, p) => sitIn(p)],
    ['a process that has a file of it open', (s, p) => sitIn(s.at('home'), 'tail', '-f', join(p, 'read.me'))],
    ['an open pull request', (s) => (remote(s), pull(s, 'req-1-1', {}))],
    ['a lock', (s, p) => git(s.at('repo'), 'worktree', 'lock', '--reason', 'mine', p)],
    ['a lock of a process that lives', (s, p) => git(s.at('repo'), 'worktree', 'lock', '--reason', `agent (pid ${process.pid})`, p)],
  ];
  test.each(KEEPS)('%s keeps it, in the plan and also when it comes only after the plan', async (_, keep) => {
    for (const late of [false, true]) {
      const s = stand();
      const p = s.tree('req-1-1', { merged: true });
      if (!late) await keep(s, p);
      s.rest('req-1-1');
      if (late) {
        const ask = s.effects.ask.bind(s.effects);
        s.effects.ask = async (kind, id, args, card) => {
          if (args.what === 'worktree') await keep(s, p);
          return ask(kind, id, args, card);
        };
      }
      await s.cleaner.round();
      expect([existsSync(p), s.branches()], late ? 'late' : 'before').toEqual([true, ['main', 'req-1-1']]);
      expect(s.log.events('cleaned')).toEqual([]);
    }
  });

  test('a resting tree of Tiller loses what was installed, keeps its files; not while somebody has it', async () => {
    const s = stand();
    const make = (branch: string, leased = false): string => {
      const p = s.at('home', 'worktrees', branch);
      git(s.at('repo'), 'worktree', 'add', '-q', '-b', branch, p, 'main');
      const admin = s.at('repo/.git/worktrees', branch);
      for (const d of ['node_modules', '.next']) {
        mkdirSync(join(p, d));
        writeFileSync(join(p, d, 'x'), 'x');
      }
      writeFileSync(join(p, 'mine.txt'), 'not committed');
      writeFileSync(join(admin, 'tiller-prepared'), 'h');
      old(1, p, join(admin, 'HEAD'), join(admin, 'index'));
      // as git leaves it after expiring reflogs: new, with nobody at work
      utimesSync(join(admin, 'logs/HEAD'), new Date(), new Date());
      if (leased) s.put({ kind: 'lease', card: 'REQ-1', ref: 'REQ-1.1', data: { role: 'build', by: 'tiller', worktree: p } });
      return p;
    };
    const [rests, held] = [make('rests'), make('held', true)];
    await s.cleaner.round();
    expect(['node_modules', '.next', 'mine.txt'].map((n) => existsSync(join(rests, n)))).toEqual([false, false, true]);
    expect(existsSync(s.at('repo/.git/worktrees/rests/tiller-prepared'))).toBe(false);
    expect([existsSync(join(held, 'node_modules')), s.faults]).toEqual([true, []]);
  });

  test('a merged worktree in a folder of Tiller goes within the hour, also when the settings name neither folder nor repository', async () => {
    for (const named of [true, false]) {
      const s = stand(named ? {} : { settings: { repos: [] } });
      const p = s.at('home', 'worktrees', 'req-2-1');
      git(s.at('repo'), 'worktree', 'add', '-q', '-b', 'req-2-1', p, 'main');
      const admin = s.at('repo/.git/worktrees/req-2-1');
      // 40 minutes of rest: with the next round, at most 15 minutes later, still within the hour
      old(2 / 3, p, join(admin, 'HEAD'), join(admin, 'index'), join(admin, 'logs/HEAD'), s.at('repo/.git/logs/refs/heads/req-2-1'));
      await s.cleaner.round();
      expect([existsSync(p), s.faults], `named ${named}`).toEqual([false, []]);
      // of a repository nobody named, no branch is taken
      expect(s.branches()).toEqual(named ? ['main'] : ['main', 'req-2-1']);
    }
  });

  test('what is not merged stays however old it is; what was touched lately stays', async () => {
    const s = stand();
    const [a, b] = [s.tree('open-work'), s.tree('just-now', { merged: true })];
    s.rest('open-work', 24 * 40);
    await s.cleaner.round();
    expect([existsSync(a), existsSync(b), s.branches()]).toEqual([true, true, ['just-now', 'main', 'open-work']]);
    expect([s.why(a), s.why(b)]).toEqual(['unmerged commits, abandoned', 'touched lately']);
  });

  test('given up and 40 days idle: a dropped card or a closed pull request frees tree and branch, and a ref keeps the commits', async () => {
    for (const how of ['dropped', 'closed'] as const) {
      const s = stand();
      if (how === 'closed') remote(s);
      const id = how === 'closed' ? 'acme/web' : 'local/tool';
      const names = ['gone', 'dirty', 'fresh'];
      const trees = names.map((n) => s.tree(n));
      const sha = git(trees[0] as string, 'rev-parse', 'HEAD');
      for (const [i, n] of names.entries()) {
        const card = `REQ-${i + 1}`;
        s.put({ kind: 'card', card, data: { by: 'user' } });
        if (how === 'closed') pull(s, n, { state: 'closed' });
        else {
          s.put({ kind: 'lease', card, ref: `${card}.1`, data: { role: 'build', by: 'tiller', repo: id, branch: n } });
          s.put({ kind: 'lease_end', card, ref: `${card}.1`, data: { how: 'interrupted' } });
          s.put({ kind: 'dropped', card, data: { by: 'user', reason: 'no' } });
        }
      }
      writeFileSync(join(trees[1] as string, 'new.txt'), 'new');
      names.forEach((n) => s.rest(n, n === 'fresh' ? 24 : 24 * 40));
      await s.cleaner.round();
      expect([trees.map((p) => existsSync(p)), s.branches(), s.faults], how).toEqual([[false, true, true], ['dirty', 'fresh', 'main'], []]);
      expect(git(s.at('repo'), 'rev-parse', `refs/tiller/backup/gone/${sha}`), how).toBe(sha);
    }
  });

  test('a card that is open, or work committed after the close, keeps a branch however old', async () => {
    const s = stand();
    s.put({ kind: 'card', card: 'REQ-1', data: { by: 'user' } }, { kind: 'card', card: 'REQ-2', data: { by: 'user' } });
    s.put({ kind: 'dropped', card: 'REQ-1', data: { by: 'user', reason: 'no' } });
    const shared = s.tree('shared');
    s.put({ kind: 'branch', ref: 'local/tool:shared', data: { repo: 'local/tool', head: git(shared, 'rev-parse', 'HEAD'), unmerged: true, cards: ['REQ-1', 'REQ-2'] } });
    s.rest('shared', 24 * 40);
    await s.cleaner.round();
    expect([existsSync(shared), s.why(shared)]).toEqual([true, 'unmerged commits, abandoned']);

    const u = stand();
    remote(u);
    const p = u.tree('went-on');
    pull(u, 'went-on', { state: 'closed' });
    u.commit(p, 'more.txt', 'more');
    u.rest('went-on', 24 * 40);
    await u.cleaner.round();
    expect([existsSync(p), u.why(p)]).toEqual([true, 'unmerged commits, abandoned']);
  });

  test('a squash merge is found, also after the base went on in another file; one that was taken back is not', async () => {
    const s = stand();
    const [a, b] = [s.tree('squashed'), s.tree('reverted')];
    for (const n of ['squashed', 'reverted']) {
      git(s.at('repo'), 'merge', '-q', '--squash', n);
      git(s.at('repo'), 'commit', '-qm', `${n} (#1)`);
    }
    git(s.at('repo'), 'revert', '--no-edit', 'HEAD');
    s.commit(s.at('repo'), 'later.txt', 'later');
    for (const n of ['squashed', 'reverted']) s.rest(n);
    await s.cleaner.round();
    expect([existsSync(a), existsSync(b)]).toEqual([false, true]);
  });

  test('pull requests: merged frees the work, open and unreadable keep it, one that went on after the merge stays', async () => {
    const s = stand();
    remote(s);
    const names = ['merged', 'open', 'went-on', 'into-other'];
    const trees = names.map((n) => s.tree(n));
    pull(s, 'merged', { state: 'merged', merge: 'a'.repeat(40) });
    pull(s, 'open', {});
    pull(s, 'went-on', { state: 'merged', merge: 'b'.repeat(40) });
    pull(s, 'into-other', { state: 'merged', merge: 'c'.repeat(40), base: 'some-feature' });
    s.commit(trees[2] as string, 'more.txt', 'more');
    names.forEach((n) => s.rest(n));
    await s.cleaner.round();
    expect(trees.map((p) => existsSync(p))).toEqual([false, true, true, true]);

    const u = stand();
    remote(u, false);
    const p = u.tree('merged-too', { merged: true });
    u.rest('merged-too');
    await u.cleaner.round();
    expect([existsSync(p), u.why(p)]).toEqual([true, 'pull requests are not known']);
  });

  test('a worktree outside the named folders stays, and so do branches with a protected name', async () => {
    const s = stand({ settings: {} });
    const p = s.at('elsewhere');
    git(s.at('repo'), 'worktree', 'add', '-q', '-b', 'away', p, 'main');
    git(s.at('repo'), 'branch', 'dev');
    old(3, s.at('repo/.git/logs/refs/heads/dev'), s.at('repo/.git/logs/refs/heads/away'));
    await s.cleaner.round();
    expect([existsSync(p), s.branches()]).toEqual([true, ['away', 'dev', 'main']]);
  });

  test('withheld, nothing is asked for and nothing goes; the scan says what would', async () => {
    const s = stand({ mode: 'withheld' });
    const p = s.tree('req-1-1', { merged: true });
    s.rest('req-1-1');
    mkdirSync(s.at('tmp', 'tiller-old-a1'));
    old(3, s.at('tmp', 'tiller-old-a1'));
    await s.cleaner.round();
    expect([existsSync(p), existsSync(s.at('tmp', 'tiller-old-a1')), s.log.events('effect')]).toEqual([true, true, []]);
    expect(s.scan()).toMatchObject({ withheld: true, to_go: { worktree: 1, branch: 1, temp: 1 }, would: [`worktree ${p}: merged`, `branch ${s.at('repo')}#req-1-1: merged`, expect.stringContaining('tiller-old-a1')] });
    // also when somebody calls it past the effects
    await expect(s.cleaner.doer({ what: 'temp', paths: [s.at('tmp', 'tiller-old-a1')] })).rejects.toThrow('switched off');
    expect(existsSync(s.at('tmp', 'tiller-old-a1'))).toBe(true);
  });
});

describe('temp folders', { timeout: SPAWN_TIMEOUT }, () => {
  const leak = (s: Stand, name: string, h = 3): string => {
    const d = s.at('tmp', name);
    mkdirSync(join(d, 'objects'), { recursive: true });
    writeFileSync(join(d, 'objects/o'), 'x');
    chmodSync(join(d, 'objects/o'), 0o444);
    old(h, join(d, 'objects'));
    chmodSync(join(d, 'objects'), 0o555);
    old(h, d);
    return d;
  };
  test('ours go, read-only ones too, a part at a time; young, held, linked, foreign, named and living ones stay', async () => {
    const s = stand({ settings: { max_temp_per_run: 250, temp_names: [{ name: 'route-??????' }, { name: 'tmp????????', only: ['gh'] }] } });
    for (let i = 0; i < 300; i++) leak(s, `tiller-cc-${i}`);
    leak(s, 'route-aB3dE6');
    const stay = ['tiller-young', 'other-thing', 'tiller-alerts-shots', 'tiller-held', 'route-review', 'tmpabcdefgh', `tiller-test-run-${process.pid}-1`].map((n) => leak(s, n, n === 'tiller-young' ? 0.1 : 5));
    symlinkSync(s.at('home'), s.at('tmp', 'tiller-link'));
    await sitIn(s.at('tmp', 'tiller-held'));
    await s.cleaner.round();
    expect(s.scan().stale_temp).toBe(51);
    await s.cleaner.round();
    expect(s.scan().stale_temp).toBe(0);
    expect(stay.filter((p) => !existsSync(p))).toEqual([]);
    expect([existsSync(s.at('tmp', 'tiller-link')), existsSync(s.at('home', 'log.db')), existsSync(s.at('tmp', 'route-aB3dE6'))]).toEqual([true, true, false]);
    expect(s.log.events('cleaned', { ref: 'temp' }).reduce((n, e) => n + e.data.n, 0)).toBe(301);
  });

  // 2026-12-20: about 29,000 leaked folders in /tmp (REQ-374). With the settings as they come, such a pile drains.
  test('29,000 leftover folders all go: two thousand a round, and the rest in one when allowed', async () => {
    const s = stand();
    // one time in the past for all of them, so that making the pile stays quick
    const then = ago(3);
    for (let i = 0; i < 29_000; i++) {
      const d = s.at('tmp', `tiller-cc-${i}`);
      if (i % 1000 === 0) leak(s, `tiller-cc-${i}`);
      else {
        mkdirSync(d);
        utimesSync(d, then, then);
      }
    }
    await s.cleaner.round();
    expect(s.scan().stale_temp).toBe(27_000);
    // fourteen more such rounds would do; one large one looks at the pile far less often
    s.settings.max_temp_per_run = 27_000;
    await s.cleaner.round();
    expect([s.scan().stale_temp, readdirSync(s.at('tmp')), s.faults]).toEqual([0, [], []]);
  });

  test('the one that removes looks again: paths outside the folders, with dots, foreign names and links are refused', async () => {
    const s = stand();
    mkdirSync(s.at('home', 'tiller-precious'));
    mkdirSync(s.at('tmp', 'notes'));
    symlinkSync(s.at('home'), s.at('tmp', 'tiller-link'));
    old(5, s.at('home', 'tiller-precious'), s.at('tmp', 'notes'));
    const paths = [s.at('home', 'tiller-precious'), `${s.at('tmp')}/../home/tiller-precious`, s.at('tmp', 'notes'), s.at('tmp', 'tiller-link'), '/'];
    const r = await s.effects.ask('clean', 'x', { what: 'temp', paths });
    expect(r).toMatchObject({ phase: 'done', result: { n: 0, refused: 5 } });
    expect(existsSync(s.at('home', 'tiller-precious')) && existsSync(s.at('tmp', 'notes'))).toBe(true);
    expect((await s.effects.ask('clean', 'y', { what: 'everything' })).phase).toBe('failed');
  });

  test('a process of ours that cannot be read: nothing goes, somebody is told when it lasts, and one that only ends holds nothing up', async () => {
    let [pid, memory] = [0, true];
    const of = (path: string, file: string): boolean => path === `/proc/${pid}/${file}`;
    const files: typeof PROC = {
      ...PROC,
      list: (path) => {
        if (of(path, 'fd')) throw Object.assign(new Error('not allowed'), { code: 'EACCES' });
        return PROC.list(path);
      },
      text: async (path) => (of(path, 'status') && !memory ? (await PROC.text(path)).replace(/^Vm.*\n/gm, '') : PROC.text(path)),
    };
    const s = stand({ files });
    pid = (await sitIn(s.at('home'))).pid as number;
    const d = leak(s, 'tiller-1');
    for (let i = 0; i < 3; i++) await s.cleaner.round();
    expect([existsSync(d), s.faults]).toEqual([true, [expect.stringContaining(`no folder was removed in 3 rounds: process ${pid} sleep of ours cannot be read`)]]);
    memory = false;
    await s.cleaner.round();
    expect([existsSync(d), s.faults.length]).toEqual([false, 1]);
  });

  test('a process that begins to work in a folder while the ones before it are removed keeps it', async () => {
    const s = stand();
    const [first, second, third] = ['tiller-1', 'tiller-2', 'tiller-3'].map((n) => leak(s, n)) as [string, string, string];
    let looks = 0;
    // the settings are read for each folder: at the first one somebody goes to the second, and the first takes its time
    Object.defineProperty(s.settings, 'temp_names', { get: () => {
      if (++looks === 1) {
        children.push(spawn('sleep', ['600'], { cwd: second, stdio: 'ignore' }));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      }
      return [];
    } });
    expect(await s.effects.ask('clean', 'x', { what: 'temp', paths: [first, second, third] })).toMatchObject({ result: { n: 2, refused: 1 } });
    expect([first, second, third].map((p) => existsSync(p))).toEqual([false, true, false]);
  });

  test('session folders: one that ended a week ago goes; running, young, held ones and one with a checkout stay', async () => {
    const id = (n: number): string => `${String(n).repeat(8)}-1111-1111-1111-111111111111`;
    const s = stand();
    mkdirSync(s.at('sessions'));
    s.settings.scratch = { root: s.at('scratch'), sessions: s.at('sessions') };
    const make = (n: number, h: number, repo = false): string => {
      const d = s.at('scratch/project', id(n));
      mkdirSync(join(d, 'scratchpad', repo ? 'copy/.git' : 'x'), { recursive: true });
      old(h, join(d, 'scratchpad', repo ? 'copy' : 'x'), join(d, 'scratchpad'), d);
      return d;
    };
    const [gone, runs, young, checkout, used, held] = [make(1, 200), make(2, 200), make(3, 20), make(4, 200, true), make(5, 200), make(6, 200)];
    writeFileSync(s.at('sessions/2.json'), JSON.stringify({ pid: process.pid, sessionId: id(2) }));
    s.put({ kind: 'usage', ref: id(5), data: { tool: 't', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } });
    await sitIn(join(held as string, 'scratchpad'));
    await s.cleaner.round();
    expect([gone, runs, young, checkout, used, held].map((p) => existsSync(p as string))).toEqual([false, true, true, true, true, true]);
    // a list that cannot be read says nothing about who runs
    writeFileSync(s.at('sessions/3.json'), '{');
    const again = make(1, 200);
    await s.cleaner.round();
    expect(existsSync(again)).toBe(true);
  });
});

test('a removal whose end nobody saw: what is gone was removed, what stands is left for the next round', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = stand();
  mkdirSync(s.at('tmp', 'stays'));
  const asked = (id: string, path: string): unknown => s.put({ kind: 'effect', ref: id, data: { kind: 'clean', phase: 'asked', args: { what: 'temp', paths: [path] }, result: {} } });
  asked('gone', s.at('tmp', 'gone'));
  asked('stays', s.at('tmp', 'stays'));
  expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done', 'not_done']);
  expect([existsSync(s.at('tmp', 'stays')), s.called]).toEqual([true, []]);
});

test('the build cache is pruned over its cap and only then; without an answer its size is left out', { timeout: SPAWN_TIMEOUT }, async () => {
  let gb = '31.5GB';
  const s = stand({
    settings: { docker: { cap_gb: 20 } },
    run: async (_, a) => (a[0] === 'builder' ? ((gb = '20GB'), { exit: 0, out: '', err: '' }) : { exit: gb ? 0 : 1, out: gb && `{"Type":"Images","Size":"1GB"}\n{"Type":"Build Cache","Size":"${gb}"}\n`, err: '' }),
  });
  await s.cleaner.round();
  await s.cleaner.round();
  expect(s.called.filter((c) => c[1] === 'builder')).toEqual([['docker', 'builder', 'prune', '--force', '--keep-storage', '20GB']]);
  expect(s.scan().docker_cache_gb).toBe(20);
  gb = '';
  await s.cleaner.round();
  expect(s.scan().docker_cache_gb).toBeUndefined();
});

describe('the temporary folders of attempts', { timeout: SPAWN_TIMEOUT }, () => {
  /** An attempt with what a run leaves behind. */
  const attempt = (s: Stand, id: string, ended: boolean): string => {
    const dir = s.at('home', 'attempts', id);
    mkdirSync(join(dir, 'tmp', 'results'), { recursive: true });
    for (const f of ['brief.1.md', 'out.1.jsonl', 'tmp/pr.md', 'tmp/results/trace.zip', 'tmp/cache.bin']) writeFileSync(join(dir, f), 'x');
    s.put({ kind: 'lease', card: 'REQ-1', ref: id, data: { role: 'build', by: 'tiller' } });
    if (ended) s.put({ kind: 'lease_end', card: 'REQ-1', ref: id, data: { how: 'handed_over' } });
    return dir;
  };

  test('a finished one loses its temporary folder but for the notes; a running one and an unknown one keep it', async () => {
    const s = stand();
    const over = attempt(s, 'REQ-1.1', true);
    const running = attempt(s, 'REQ-1.2', false);
    const bare = attempt(s, 'REQ-1.3', true);
    unlinkSync(join(bare, 'tmp', 'pr.md'));
    mkdirSync(s.at('home', 'attempts', 'REQ-9.1', 'tmp'), { recursive: true });
    await s.cleaner.round();
    expect(readdirSync(over).sort()).toEqual(['brief.1.md', 'out.1.jsonl', 'tmp']);
    expect(readdirSync(join(over, 'tmp'))).toEqual(['pr.md']);
    expect(existsSync(join(bare, 'tmp'))).toBe(false);
    expect(existsSync(join(running, 'tmp', 'results', 'trace.zip'))).toBe(true);
    expect(existsSync(s.at('home', 'attempts', 'REQ-9.1', 'tmp'))).toBe(true);
    expect(s.log.events('cleaned').map((e) => [e.ref, e.data.n])).toEqual([['attempt', 2]]);
    expect(s.faults).toEqual([]);
  });

  test('one a process still works in stays', async () => {
    const s = stand();
    const dir = attempt(s, 'REQ-1.1', true);
    await sitIn(join(dir, 'tmp', 'results'));
    await s.cleaner.round();
    expect(existsSync(join(dir, 'tmp', 'results', 'trace.zip'))).toBe(true);
    expect(s.why(join(dir, 'tmp'))).toBe('held open, or not known');
  });
});
