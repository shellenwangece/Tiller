// A branch on top of another, on a real repository whose base takes branches in squashed.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { namedIn, ownWork } from './own.ts';

function repo() {
  const path = makeTemp('own');
  let clock = Date.parse('2026-01-01T00:00:00Z') / 1000;
  const git = (...a: string[]): string => {
    const date = `${(clock += 60)} +0000`;
    return execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).trim();
  };
  const commit = (file: string, message: string): string => {
    appendFileSync(join(path, file), `${message}\n`);
    git('add', '.');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  commit('base', 'start');
  const on = (branch: string, from?: string): void => void (from ? git('checkout', '-q', '-b', branch, from) : git('checkout', '-q', branch));
  const held = async (squashed: string[] = [], ...branches: string[]): Promise<string[]> => [...(await ownWork(path, 'main', new Map(branches.map((b) => [b, [git('rev-parse', b)]])), async () => new Set(squashed))).keys()];
  return { path, git, commit, on, held };
}

test.each([['named', 'A-1: '], ['not named', '']])('B on top of A, commits %s: B has work only with a commit of its own', { timeout: SPAWN_TIMEOUT }, async (_name, prefix) => {
  const r = repo();
  r.on('a-1-1', 'main');
  const a1 = r.commit('a', `${prefix}one`);
  r.on('a-2-1', 'a-1-1');
  // A is not merged: its commit is no work of B
  expect(await r.held([], 'a-1-1', 'a-2-1')).toEqual(['a-1-1']);
  // A went on, so B holds less than A and still nothing of its own
  r.on('a-1-1');
  const a2 = r.commit('a', `${prefix}two`);
  expect(await r.held([], 'a-1-1', 'a-2-1')).toEqual(['a-1-1']);
  // A is squashed, the base goes on in the same file, and B takes the base in with a conflict
  r.on('main');
  r.git('merge', '-q', '--squash', 'a-1-1');
  r.git('commit', '-q', '-m', 'A-1: all of it (#1)');
  r.commit('a', 'something else');
  r.on('a-2-1');
  r.git('merge', '-q', '-X', 'ours', '--no-edit', 'main');
  expect(await r.held([a1, a2], 'a-1-1', 'a-2-1')).toEqual([]);
  r.commit('b', 'work of its own');
  expect(await r.held([a1, a2], 'a-1-1', 'a-2-1')).toEqual(['a-2-1']);
});

test('the branch below is known only from the server, or is another try of the same card', { timeout: SPAWN_TIMEOUT }, async () => {
  const r = repo();
  r.on('a-1-1', 'main');
  r.commit('a', 'one');
  const head = r.git('rev-parse', 'HEAD');
  r.on('a-1-2', 'a-1-1');
  expect(await r.held([], 'a-1-1', 'a-1-2')).toEqual(['a-1-1', 'a-1-2']);
  r.on('a-2-1', 'a-1-1');
  r.commit('b', 'two');
  const got = await ownWork(r.path, 'main', new Map([['a-2-1', [r.git('rev-parse', 'a-2-1')]], ['a-3-1', [head]]]));
  expect([...got.keys()]).toEqual(['a-2-1', 'a-3-1']);
  // a commit that names another card whose branch is nowhere is work of the branch that holds it
  r.on('a-4-1', 'main');
  r.commit('c', 'A-9: x');
  expect(await r.held([], 'a-4-1')).toEqual(['a-4-1']);
});

test('the time is that of its own newest commit', { timeout: SPAWN_TIMEOUT }, async () => {
  const r = repo();
  r.on('a-2-1', 'main');
  r.commit('b', 'A-2: mine');
  const mine = new Date(Number(r.git('log', '-1', '--format=%ct')) * 1000).toISOString();
  r.on('a-1-1', 'main');
  r.commit('a', 'A-1: later');
  r.on('a-2-1');
  r.git('merge', '-q', '--no-edit', 'a-1-1');
  expect((await ownWork(r.path, 'main', new Map(['a-1-1', 'a-2-1'].map((b) => [b, [r.git('rev-parse', b)]])))).get('a-2-1')).toBe(mine);
});

test('the card a commit names', () => {
  const of = ['REQ-1: Do it', 'REQ-1, REQ-2: Do it', 'Do it (REQ-3)', 'Do it (REQ-3) (#12)', 'Undo what REQ-4 did', 'Fix utf-8: it broke', 'Do it (see REQ-5 below)', "Merge branch 'req-6-1'"].map(namedIn);
  expect(of).toEqual([['REQ-1'], ['REQ-1', 'REQ-2'], ['REQ-3'], ['REQ-3'], [], [], [], []]);
});
