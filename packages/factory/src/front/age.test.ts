// REQ-667: the installed service looks at its sources only after a commit moved; development looks every time.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { BuildWatch } from './age.ts';

function checkout() {
  const root = makeTemp('tiller-age-');
  // a worktree: `.git` is a file, its refs lie in the folder of the repository
  for (const d of ['git/worktrees/w', 'git/refs/heads', 'packages/factory/src', 'ui']) mkdirSync(join(root, d), { recursive: true });
  const write = (file: string, text: string): void => writeFileSync(join(root, file), text);
  write('.git', `gitdir: ${join(root, 'git/worktrees/w')}\n`);
  write('git/worktrees/w/HEAD', 'ref: refs/heads/main\n');
  write('git/worktrees/w/commondir', '../..\n');
  write('git/packed-refs', `# pack-refs\n${'a'.repeat(40)} refs/heads/main\n`);
  write('packages/factory/src/main.ts', 'one');
  write('ui/index.html', '<html></html>');
  return { root, write, ui: join(root, 'ui'), land: (sha: string) => write('git/refs/heads/main', `${sha.repeat(40)}\n`) };
}

test('the installed service sees new code when a commit lands, and reads no source before that', async () => {
  const c = checkout();
  const watch = new BuildWatch(c.root, c.ui, undefined, true);
  expect((await watch.look()).code).toBe('current');
  // had the sources been looked at, this would show
  c.write('packages/factory/src/main.ts', 'two, and longer');
  expect((await watch.look()).code).toBe('current');
  c.land('b');
  expect((await watch.look()).code).toBe('stale');
});

test('a page built anew is seen without a commit', async () => {
  const c = checkout();
  mkdirSync(join(c.root, 'packages/ui/src'), { recursive: true });
  c.write('packages/ui/src/app.ts', 'page');
  const watch = new BuildWatch(c.root, c.ui, undefined, true);
  expect((await watch.look()).ui).toBe('stale');
  const by = new BuildWatch(c.root, c.ui);
  await by.look();
  const { SourceHash, UI_INPUTS } = await import('./age.ts');
  c.write('ui/build.json', JSON.stringify({ source: await new SourceHash(c.root, UI_INPUTS).read() }));
  expect((await watch.look()).ui).toBe('current');
});

test('in development a changed source shows without a commit', async () => {
  const c = checkout();
  const watch = new BuildWatch(c.root, c.ui);
  await watch.look();
  c.write('packages/factory/src/main.ts', 'two, and longer');
  expect((await watch.look()).code).toBe('stale');
});
