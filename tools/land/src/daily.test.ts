// The checks of once a day, on real git; `pnpm` and `heavy` are stand-ins.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../test-setup/timeouts.ts';
import { due } from './daily.ts';

const NOW = Date.UTC(2026, 11, 23, 12);
const ALL = { 'check:all': 'x' };
const line = (h: number, result: 'green' | 'red' | 'unsettled') => ({ verdict: 'daily', at: new Date(NOW - h * 3_600_000).toISOString(), step: 'check:all', result });

test('once a day; a red one again at once; one that ran out of time says nothing', () => {
  const say = (...l: ReturnType<typeof line>[]) => due(l, ALL, NOW);
  expect(say()).toEqual(['check:all']);
  expect(say(line(2, 'green'))).toEqual([]);
  expect(say(line(25, 'green'))).toEqual(['check:all']);
  expect(say(line(2, 'red'))).toEqual(['check:all']);
  expect(say(line(2, 'unsettled'))).toEqual(['check:all']);
  expect(due([], {}, NOW)).toEqual([]);
});

test('it runs on a copy of main, a red one twice, writes a line for each and leaves nothing', { timeout: SPAWN_TIMEOUT }, () => {
  const root = makeTemp('tiller-daily-');
  const [repo, bin] = [join(root, 'tool'), join(root, 'bin')];
  for (const d of [repo, bin]) mkdirSync(d);
  writeFileSync(join(bin, 'heavy'), '#!/bin/sh\nexec "$@"\n');
  writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho "$1 $SECRET_TOKEN" >> '${root}/calls'\n[ "$1" = check:all ] && { echo "Error: broke"; exit 1; }\nexit 0\n`);
  for (const f of ['heavy', 'pnpm']) chmodSync(join(bin, f), 0o755);
  const env = { ...process.env, HOME: root, SECRET_TOKEN: 'no', PATH: [bin, process.env.PATH].join(delimiter) };
  const git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: ALL }));
  git('add', '-A');
  git('commit', '-qm', 'one');
  const state = join(repo, '.git/tiller-land');
  mkdirSync(state);
  execFileSync(process.execPath, [join(import.meta.dirname, 'daily.ts'), join(repo, '.git'), state], { env, stdio: 'pipe' });
  const lines = readFileSync(join(state, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(lines.map((l) => [l.verdict, l.step, l.result, l.merged === git('rev-parse', 'main')])).toEqual([['daily', 'check:all', 'red', true], ['daily', 'check:all', 'red', true]]);
  expect(lines[0]?.errors).toEqual(['Error: broke']);
  expect(readFileSync(join(root, 'calls'), 'utf8')).toMatch(/^install \ncheck:all \ncheck:all \n$/);
  expect(git('worktree', 'list').split('\n')).toHaveLength(1);
});
