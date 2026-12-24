// REQ-474: the landing command on real git and real processes. `pnpm` is a stand-in: `pnpm check:all` runs the
// merged tree's own `check.sh`, so each branch decides how its gate ends.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { killUnder } from './procs.ts';
import { makeTemp } from '../../test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../test-setup/timeouts.ts';
import { waitFor } from '../../test-setup/wait.ts';

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
const HOOKS = fileURLToPath(new URL('../../../scripts/git-hooks', import.meta.url));
const children: ChildProcess[] = [];
const roots: string[] = [];
// a landing that is killed cannot end its gate, which has a process group of its own (REQ-546)
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const r of roots.splice(0)) killUnder(r);
});

type End = { code: number | null; out: string };

function scratch() {
  const root = makeTemp('tiller-scratch-');
  roots.push(root);
  const repo = join(root, 'tool');
  const bin = join(root, 'bin');
  const calls = join(root, 'calls');
  for (const d of [repo, bin]) mkdirSync(d);
  writeFileSync(calls, '');
  writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho "pnpm $*|$(git rev-parse HEAD)|$HEAVY_HELD|$SECRET_TOKEN" >> '${calls}'\n[ "$1" = install ] && exit 0\nexec sh ./check.sh\n`);
  writeFileSync(join(bin, 'heavy'), '#!/bin/sh\nHEAVY_HELD=1 exec "$@"\n');
  for (const f of ['pnpm', 'heavy']) chmodSync(join(bin, f), 0o755);
  const { HEAVY_HELD: _held, npm_lifecycle_event: _script, ...own } = process.env;
  const env = { ...own, PATH: [bin, process.env.PATH].join(delimiter), HOME: root, SECRET_TOKEN: 'do-not-pass' };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  /** git that may be refused */
  const tryGit = (cwd: string, ...a: string[]) => {
    const r = spawnSync('git', a, { cwd, env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const commit = (cwd: string, files: Record<string, string>) => {
    for (const [n, s] of Object.entries(files)) writeFileSync(join(cwd, n), `${s}\n`);
    execFileSync('git', ['add', ...Object.keys(files)], { cwd, env });
    execFileSync('git', ['commit', '-q', '-m', `change ${Object.keys(files).join(' ')}`], { cwd, env });
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, env, encoding: 'utf8' }).trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  commit(repo, { 'package.json': '{"scripts":{"check:all":"x"}}', 'check.sh': 'exit 0', 'a.txt': 'a', '.gitignore': '*.ign' });
  /** An agent's worktree with a branch and one commit, locked as Claude Code does it. */
  const agent = (name: string, files: Record<string, string>) => {
    const tree = join(root, name);
    git('worktree', 'add', '-q', '-b', name, tree);
    const tip = commit(tree, files);
    git('worktree', 'lock', '--reason', `claude agent ${name} (pid ${process.pid} start 1)`, tree);
    return { tree, tip };
  };
  const start = (branch: string, cwd = repo) => {
    const c = spawn(process.execPath, [CLI, branch], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(c);
    const said = { out: '' };
    for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (said.out += b.toString()));
    const end = new Promise<End>((resolve) => c.once('close', (code) => resolve({ code, out: said.out })));
    return { c, said, end };
  };
  return {
    root, repo, env, git, tryGit, commit, agent, start,
    land: (branch: string, cwd?: string) => start(branch, cwd).end,
    main: () => git('rev-parse', 'main'),
    called: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => l.split('|')),
    checks: () => readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('pnpm check:all|')).length,
    runs: () => readFileSync(join(repo, '.git/tiller-land/runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>),
    left: () => {
      const dir = join(root, '.local/state/tiller-land');
      return existsSync(dir) ? readdirSync(dir).flatMap((d) => readdirSync(join(dir, d))) : [];
    },
  };
}
const TYPE_ERROR = "echo \"src/a.ts(1,2): error TS2322: Type 'x' is not assignable.\"; echo '[ELIFECYCLE] Command failed with exit code 1.'; exit 1";

describe('one landing', { timeout: SPAWN_TIMEOUT }, () => {
  test('green: main is exactly the checked merge; the locked worktree and the branch go; foreign files stay; exit 0 from the removed folder', async () => {
    const s = scratch();
    const a = s.agent('work', { 'b.txt': 'b' });
    s.commit(s.repo, { 'c.txt': 'c' });
    writeFileSync(join(s.repo, 'mine.txt'), 'untracked');
    writeFileSync(join(s.repo, 'a.txt'), 'being edited');
    const r = await s.land('work', a.tree);
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('land: landed work as') });
    const main = s.main();
    // what Tiller reads to know that the branch of a card is merged (REQ-478)
    // and what makes this gate the check of main (REQ-482): only for that commit, not for the branch
    // each step saw the commit that main is now and no secret; the check, the one CI runs, waited in `heavy`
    expect(s.called()).toEqual([['pnpm install --frozen-lockfile --prefer-offline', main, '', ''], ['pnpm check:all', main, '1', '']]);
    expect(readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8')).toContain('run: pnpm check:all\n');
    expect(s.git('show', '--name-only', '--format=', '-m', '--first-parent', 'main')).toBe('b.txt');
    expect(existsSync(a.tree)).toBe(false);
    expect(s.git('for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    expect(s.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(s.left()).toEqual([]);
    expect(s.git('status', '--porcelain')).toBe('M a.txt\n?? mine.txt');
    expect(readFileSync(join(s.repo, 'b.txt'), 'utf8')).toBe('b\n');
  });

  test('red: exit 1, main and the branch stay, the error is printed, and the gate ran once', async () => {
    const s = scratch();
    const a = s.agent('work', { 'check.sh': TYPE_ERROR });
    const before = s.main();
    const r = await s.land('work');
    expect(r.code).toBe(1);
    expect(r.out).toContain("land:   src/a.ts(1,2): error TS2322: Type 'x' is not assignable.\n");
    expect(r.out).not.toContain('ELIFECYCLE');
    expect(s.main()).toBe(before);
    expect(s.checks()).toBe(1);
    expect(existsSync(a.tree)).toBe(true);
    expect(s.left()).toEqual([]);
    expect(s.runs()).toMatchObject([{ verdict: 'red', step: 'check:all', tip: a.tip }]);
  });

  test('a gate that changes the files it checks is not green', async () => {
    const s = scratch();
    s.agent('work', { 'check.sh': 'echo changed > a.txt' });
    expect(await s.land('work')).toMatchObject({ code: 1, out: expect.stringContaining('it changed the files it checked: M a.txt') });
  });

  test('a conflict is named and runs no gate; an unknown branch is wrong use', async () => {
    const s = scratch();
    s.agent('work', { 'a.txt': 'theirs' });
    const before = s.commit(s.repo, { 'a.txt': 'ours' });
    expect(await s.land('work')).toMatchObject({ code: 1, out: expect.stringContaining('conflict with main in a.txt') });
    expect(await s.land('nowhere')).toMatchObject({ code: 2 });
    expect([s.main(), s.checks()]).toEqual([before, 0]);
  });

  test('main as it is: a commit that came another way gets its check, once; nothing moves', async () => {
    const s = scratch();
    const at = s.main();
    expect(await s.land('main')).toMatchObject({ code: 0, out: expect.stringContaining('is green') });
    expect(await s.land('main')).toMatchObject({ code: 0, out: expect.stringContaining('found green before') });
    expect([s.main(), s.checks(), s.git('worktree', 'list').split('\n').length]).toEqual([at, 1, 1]);
    expect(s.runs()).toMatchObject([{ branch: 'main', verdict: 'green', merged: at }]);
    const bad = s.commit(s.repo, { 'check.sh': 'exit 1' });
    expect(await s.land('main')).toMatchObject({ code: 1, out: expect.stringContaining('check:all is red') });
    expect([s.main(), s.runs().at(-1)?.verdict]).toEqual([bad, 'red']);
  });
});

describe('main moves during the gate', { timeout: SPAWN_TIMEOUT }, () => {
  const MOVE = 'cd "$HOME/tool"; echo x >> m.txt; git add m.txt; git commit -q -m moved';
  test('it starts again and lands what was checked last', async () => {
    const s = scratch();
    s.agent('work', { 'check.sh': `[ -e "$HOME/once" ] && exit 0; touch "$HOME/once"; ${MOVE}` });
    const r = await s.land('work');
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('starting again') });
    expect(s.called().at(-1)?.[1]).toBe(s.main());
    expect(s.git('log', '--format=%s', 'main')).toContain('moved');
    expect(s.checks()).toBe(2);
  });
  test('after three tries it gives up', async () => {
    const s = scratch();
    const a = s.agent('work', { 'check.sh': MOVE });
    expect(await s.land('work')).toMatchObject({ code: 1, out: expect.stringContaining('main moved during each of 3 tries') });
    expect(s.checks()).toBe(3);
    expect(s.git('merge-base', 'main', 'work')).not.toBe(a.tip);
  });
  test('red, then green on the newer main: landed, and the red run is named as a flake', async () => {
    const s = scratch();
    s.agent('work', { 'check.sh': `[ -e "$HOME/once" ] && exit 0; touch "$HOME/once"; ${MOVE}; ${TYPE_ERROR}` });
    const r = await s.land('work');
    expect(r).toMatchObject({ code: 0, out: expect.stringMatching(/FLAKE: check:all was red at .* on a newer main: src\/a\.ts/) });
    expect(s.runs().map((x) => [x.verdict, x.same_tree])).toEqual([['red', undefined], ['flake', false], ['green', undefined], ['landed', undefined]]);
  });
});

describe('flakes', { timeout: SPAWN_TIMEOUT }, () => {
  test('a second landing of the same commit that passes names the red run before it', async () => {
    const s = scratch();
    s.agent('work', { 'check.sh': `[ -e "$HOME/once" ] && exit 0; touch "$HOME/once"; ${TYPE_ERROR}` });
    expect((await s.land('work')).code).toBe(1);
    expect(await s.land('work')).toMatchObject({ code: 0, out: expect.stringMatching(/FLAKE: check:all was red at .* on the same files/) });
    expect(s.runs().find((x) => x.verdict === 'flake')).toMatchObject({ same_tree: true, step: 'check:all' });
  });
});

describe('one at a time', { timeout: SPAWN_TIMEOUT }, () => {
  test('the second landing waits for the first, then lands on top of it', async () => {
    const s = scratch();
    const gate = 'echo start >> "$HOME/order"; while [ -d "$HOME" ] && [ ! -e "$HOME/go" ]; do sleep 0.05; done; echo end >> "$HOME/order"';
    s.commit(s.repo, { 'check.sh': gate });
    s.agent('one', { '1.txt': '1' });
    s.agent('two', { '2.txt': '2' });
    const one = s.start('one');
    await waitFor(() => existsSync(join(s.root, 'order')));
    const two = s.start('two');
    await waitFor(() => two.said.out.includes('waiting: one (pid'));
    expect(s.checks()).toBe(1);
    writeFileSync(join(s.root, 'go'), '');
    expect([(await one.end).code, (await two.end).code]).toEqual([0, 0]);
    expect(readFileSync(join(s.root, 'order'), 'utf8')).toBe('start\nend\nstart\nend\n');
    expect(s.git('ls-tree', '--name-only', 'main')).toMatch(/1\.txt\n2\.txt/);
  });

  const HANG = 'echo $$ > "$HOME/pid.tmp"; mv "$HOME/pid.tmp" "$HOME/pid"; while [ -d "$HOME" ] && [ ! -e "$HOME/go" ]; do sleep 0.05; done';
  const alive = (s: ReturnType<typeof scratch>) => {
    try {
      // a zombie has ended
      return !/^State:\s+Z/m.test(readFileSync(`/proc/${readFileSync(join(s.root, 'pid'), 'utf8').trim()}/status`, 'utf8'));
    } catch {
      return false;
    }
  };
  test('a landing killed with -9 leaves no lock; the next one ends its gate and sweeps its folder', async () => {
    const s = scratch();
    s.agent('one', { 'check.sh': HANG });
    s.agent('two', { '2.txt': '2' });
    const one = s.start('one');
    await waitFor(() => existsSync(join(s.root, 'pid')));
    one.c.kill('SIGKILL');
    await one.end;
    expect([alive(s), s.left().length]).toEqual([true, 1]);
    expect((await s.land('two')).code).toBe(0);
    expect([alive(s), s.left()]).toEqual([false, []]);
    expect(s.git('worktree', 'list')).not.toContain('tiller-land');
  });
  test('stopped by a signal: its gate ends, nothing is left, exit 143, also while waiting', async () => {
    const s = scratch();
    const before = s.main();
    s.agent('one', { 'check.sh': HANG });
    s.agent('two', { '2.txt': '2' });
    const one = s.start('one');
    await waitFor(() => existsSync(join(s.root, 'pid')));
    const two = s.start('two');
    await waitFor(() => two.said.out.includes('waiting'));
    two.c.kill('SIGTERM');
    expect((await two.end).code).toBe(143);
    one.c.kill('SIGTERM');
    expect((await one.end).code).toBe(143);
    expect([alive(s), s.left(), s.main()]).toEqual([false, [], before]);
  });
});

describe('work that is not in main stays', { timeout: SPAWN_TIMEOUT }, () => {
  test('uncommitted files in the worktree; a second call cleans up once they are gone', async () => {
    const s = scratch();
    const a = s.agent('work', { 'b.txt': 'b' });
    writeFileSync(join(a.tree, 'notes.txt'), 'new');
    expect(await s.land('work')).toMatchObject({ code: 0, out: expect.stringContaining(`kept ${a.tree}: uncommitted files: ?? notes.txt`) });
    expect([readFileSync(join(a.tree, 'notes.txt'), 'utf8'), s.git('rev-parse', 'work')]).toEqual(['new', a.tip]);
    execFileSync('rm', [join(a.tree, 'notes.txt')]);
    expect(await s.land('work')).toMatchObject({ code: 0, out: expect.stringContaining('is in main already') });
    expect([existsSync(a.tree), s.checks()]).toEqual([false, 1]);
  });
  test('a commit made on the branch during the gate', async () => {
    const s = scratch();
    const a = s.agent('work', { 'check.sh': 'git -C "$HOME/work" commit -q --allow-empty -m later' });
    expect(await s.land('work')).toMatchObject({ code: 0, out: expect.stringContaining('kept work: it has newer commits') });
    expect(s.git('log', '--format=%s', '-1', 'work')).toBe('later');
    expect(s.git('merge-base', 'main', 'work')).toBe(a.tip);
    expect(existsSync(a.tree)).toBe(true);
  });
  test('a worktree that a person locked, one with a process in it, and one that has only just begun', async () => {
    const s = scratch();
    const a = s.agent('locked', { 'b.txt': 'b' });
    s.git('worktree', 'unlock', a.tree);
    s.git('worktree', 'lock', '--reason', 'mine', a.tree);
    expect(await s.land('locked')).toMatchObject({ code: 0, out: expect.stringContaining('locked: mine') });
    const b = s.agent('used', { 'c.txt': 'c' });
    const p = spawn('sleep', ['600'], { cwd: b.tree, detached: true, stdio: 'ignore' });
    children.push(p);
    expect(await s.land('used')).toMatchObject({ code: 0, out: expect.stringContaining(`in use by process ${p.pid}`) });
    s.git('worktree', 'add', '-q', '-b', 'fresh', join(s.root, 'fresh'));
    expect(await s.land('fresh')).toMatchObject({ code: 1, out: expect.stringContaining('left alone') });
    for (const t of [a.tree, b.tree, join(s.root, 'fresh')]) expect(existsSync(t)).toBe(true);
  });
  test("the helper that pnpm runs beside the script does not keep the worktree", async () => {
    const s = scratch();
    const a = s.agent('work', { 'b.txt': 'b' });
    const code = await new Promise((resolve) => {
      const c = spawn('sh', ['-c', `setsid sleep 600 >/dev/null 2>&1 & echo $! > ../helper; npm_lifecycle_event=land '${process.execPath}' '${CLI}' work`], { cwd: a.tree, env: s.env, detached: true, stdio: 'ignore' });
      c.once('exit', resolve);
    });
    process.kill(Number(readFileSync(join(s.root, 'helper'), 'utf8')), 'SIGKILL');
    expect([code, existsSync(a.tree)]).toEqual([0, false]);
  });
  test('untracked, ignored and edited files in the main checkout that the branch also has', async () => {
    const s = scratch();
    const before = s.main();
    s.agent('work', { 'new.txt': 'theirs', 'x.txt': 'x' });
    writeFileSync(join(s.repo, 'new.txt'), 'mine');
    expect(await s.land('work')).toMatchObject({ code: 1, out: expect.stringContaining('this branch changes too: new.txt') });
    s.agent('edit', { 'a.txt': 'theirs' });
    writeFileSync(join(s.repo, 'a.txt'), 'mine');
    expect((await s.land('edit')).code).toBe(1);
    expect(s.checks()).toBe(0);
    // it appears during the gate, and git would overwrite it without a word, since it is ignored
    const c = s.agent('late', { 'check.sh': 'echo mine > "$HOME/tool/l.ign"' });
    writeFileSync(join(c.tree, 'l.ign'), 'theirs');
    s.tryGit(c.tree, 'add', '-f', 'l.ign');
    s.tryGit(c.tree, 'commit', '-qm', 'ignored');
    expect((await s.land('late')).code).toBe(1);
    expect(['new.txt', 'a.txt', 'l.ign'].map((f) => readFileSync(join(s.repo, f), 'utf8').trim())).toEqual(['mine', 'mine', 'mine']);
    expect(s.main()).toBe(before);
  });
});

describe('the hook', { timeout: SPAWN_TIMEOUT }, () => {
  test('refuses every other way into main, and a refused merge changes no file', () => {
    const s = scratch();
    const a = s.agent('ahead', { 'b.txt': 'b' });
    s.git('config', 'core.hooksPath', HOOKS);
    const before = s.main();
    for (const cmd of [['commit', '--allow-empty', '--no-verify', '-m', 'x'], ['merge', 'ahead'], ['merge', '--ff-only', 'ahead'], ['merge', '--no-ff', '-m', 'x', 'ahead'], ['pull', '-q', '.', 'ahead'], ['cherry-pick', 'ahead'], ['update-ref', 'refs/heads/main', a.tip]]) {
      const r = s.tryGit(s.repo, ...cmd);
      expect([cmd.join(' '), r.code === 0, /pnpm land <branch>/.test(r.out)]).toEqual([cmd.join(' '), false, true]);
      expect(s.main()).toBe(before);
      if (cmd[0] === 'cherry-pick') s.tryGit(s.repo, 'reset', '-q', '--hard');
      expect([cmd.join(' '), s.git('status', '--porcelain')]).toEqual([cmd.join(' '), '']);
      expect(existsSync(join(s.repo, '.git/MERGE_HEAD'))).toBe(false);
    }
    expect(s.tryGit(a.tree, 'push', '-q', '.', 'HEAD:main').code).not.toBe(0);
    expect(s.main()).toBe(before);
  });
  test('leaves worktrees, git housekeeping and clones alone, and lets a landing through', async () => {
    const s = scratch();
    const a = s.agent('work', { 'b.txt': 'b' });
    // so that the landing is a true merge, not only a fast-forward to the branch
    s.commit(s.repo, { 'c.txt': 'c' });
    s.git('config', 'core.hooksPath', HOOKS);
    expect(s.tryGit(a.tree, 'commit', '-q', '--allow-empty', '-m', 'x').code).toBe(0);
    expect(s.tryGit(a.tree, 'commit', '-q', '--amend', '--allow-empty', '-m', 'y').code).toBe(0);
    expect(s.tryGit(s.repo, 'pack-refs', '--all').code).toBe(0);
    expect(s.tryGit(s.repo, 'gc', '-q').code).toBe(0);
    const before = s.main();
    expect((await s.land('work')).code).toBe(0);
    expect(s.main()).not.toBe(before);
    expect(s.git('status', '--porcelain')).toBe('');
    const copy = join(s.root, 'copy');
    s.git('clone', '-q', '--no-local', s.repo, copy);
    expect(s.tryGit(copy, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'x').code).toBe(0);
    // the pass was for that one commit
    expect(s.tryGit(s.repo, 'commit', '--allow-empty', '-qm', 'x').code).not.toBe(0);
  });
});

describe('publishing', { timeout: SPAWN_TIMEOUT }, () => {
  test('main goes to the remote `public` only when nothing new is private, a token or an unseen binary', async () => {
    const s = scratch();
    const there = join(s.root, 'public.git');
    s.git('init', '-q', '--bare', '-b', 'main', there);
    s.git('remote', 'add', 'public', there);
    s.git('push', '-q', 'public', 'main');
    s.git('config', 'publish.name', 'p');
    s.git('config', 'publish.email', 'p@p');
    const published = () => s.git('--git-dir', there, 'rev-parse', 'main');
    const first = s.main();
    // without the list of words nothing leaves
    s.agent('one', { 'b.txt': 'b' });
    expect((await s.land('one')).out).toContain('NOT PUBLISHED');
    expect(published()).toBe(first);
    writeFileSync(join(s.repo, '.git/tiller-land/private-words'), 'hush[n]ame\n');
    expect((await s.land('main')).out).toContain('published main');
    const same = () => expect(s.git('--git-dir', there, 'rev-parse', 'main^{tree}')).toBe(s.git('rev-parse', 'main^{tree}'));
    same();
    // one commit of its own on what was there: nothing of the local history
    expect(s.git('--git-dir', there, 'log', '--format=%an %p', '-1', 'main')).toBe(`p ${first.slice(0, 7)}`);
    const before = published();
    s.agent('two', { 'c.txt': 'for Hushname', 'd.bin': '\0' });
    const r = await s.land('two');
    expect(r.code).toBe(0);
    expect(r.out).toContain('c.txt: Hushname');
    expect(r.out).toContain('d.bin: a binary file');
    expect(published()).toBe(before);
    writeFileSync(join(s.repo, '.git/tiller-land/publish-ok'), `Hushname\n${s.git('rev-parse', 'main:d.bin')}\n`);
    expect((await s.land('main')).out).toContain('published main');
    same();
  });
});
