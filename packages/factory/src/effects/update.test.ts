// The service brings itself to a landed commit: only one the landing tool found green, and nothing that runs is replaced
// before the new code has started on an empty home.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { Run } from './run.ts';
import { LATE, runsAsService, SelfUpdate } from './update.ts';

const SHA = 'a'.repeat(40);
function stand(fail: Record<string, { exit: number; err?: string }> = {}, dirty = '') {
  const root = makeTemp('tiller-update-');
  mkdirSync(join(root, '.git/tiller-land'), { recursive: true });
  mkdirSync(join(root, 'packages/ui/dist'), { recursive: true });
  mkdirSync(join(root, 'packages/ui/node_modules'), { recursive: true });
  writeFileSync(join(root, 'packages/ui/dist/index.html'), 'old');
  const steps: string[] = [];
  const env: Record<string, string>[] = [];
  const run: Run = async (cmd, args, o) => {
    const line = `${cmd} ${args.join(' ')}`;
    const git = args.slice(2);
    if (cmd === 'git') return { exit: 0, err: '', out: git[0] === 'status' ? dirty : git.includes('HEAD') ? SHA : join(root, '.git') };
    const name = line.includes('install') ? 'install' : line.includes('vite') ? 'page' : 'start';
    steps.push(name);
    env.push(o?.env ?? {});
    if (name === 'page' && !fail.page) {
      const next = args.at(-1) as string;
      mkdirSync(next, { recursive: true });
      writeFileSync(join(next, 'index.html'), 'new');
    }
    return { exit: 0, out: '', err: '', ...fail[name] };
  };
  const land = (verdict: string): void => writeFileSync(join(root, '.git/tiller-land/runs.jsonl'), `${JSON.stringify({ verdict, merged: SHA })}\n{"verdict":"green","mer`);
  return { up: new SelfUpdate(root, join(root, 'work'), run), land, steps, env, page: () => readFileSync(join(root, 'packages/ui/dist/index.html'), 'utf8'), left: () => existsSync(join(root, 'packages/ui/node_modules/.tiller-old')) };
}

test('only a commit found green, and only when the checkout is exactly it', async () => {
  const s = stand();
  expect(await s.up.checked()).toBeUndefined();
  s.land('red');
  expect(await s.up.checked()).toBeUndefined();
  s.land('green');
  expect(await s.up.checked()).toBe(SHA);
  const changed = stand({}, ' M packages/factory/src/main.ts');
  changed.land('green');
  expect(await changed.up.checked()).toBeUndefined();
});

test('a board that nobody lands into takes every commit, but not a changed checkout', async () => {
  vi.stubEnv('TILLER_EVERY_COMMIT', '1');
  expect(await stand().up.checked()).toBe(SHA);
  expect(await stand({}, ' M packages/factory/src/main.ts').up.checked()).toBeUndefined();
  vi.unstubAllEnvs();
});

test('the page is swapped after the new code has started; a step that fails changes nothing', async () => {
  process.env.TILLER_HOME = '/live';
  const good = stand();
  expect(await good.up.update({ ui: true, code: true })).toEqual({ restart: true });
  expect([good.steps, good.page(), good.left()]).toEqual([['install', 'page', 'start'], 'new', false]);
  // the trial never sees the home, the secrets or the port of the service
  expect(good.env.map((e) => e.TILLER_HOME)).toEqual([undefined, undefined, expect.stringContaining('probe') as string]);
  delete process.env.TILLER_HOME;
  const page = stand();
  expect(await page.up.update({ ui: true, code: false })).toEqual({ restart: false });
  for (const [fail, says] of [[{ start: { exit: 1, err: 'SyntaxError' } }, 'start: SyntaxError'], [{ page: { exit: 1, err: 'error during build' } }, 'page: error'], [{ install: { exit: 124 } }, LATE]] as const) {
    const s = stand(fail);
    await expect(s.up.update({ ui: true, code: true })).rejects.toThrow(says);
    expect([s.page(), s.left()]).toEqual(['old', false]);
  }
});

test('a Tiller somebody starts by hand inherits the variables of the service and is not it', () => {
  expect(runsAsService({ TILLER_SERVICE: 'tiller.service', SYSTEMD_EXEC_PID: '7' }, 7)).toBe(true);
  expect(runsAsService({ TILLER_SERVICE: 'tiller.service', SYSTEMD_EXEC_PID: '7' }, 8)).toBe(false);
  expect(runsAsService({}, 7)).toBe(false);
});
