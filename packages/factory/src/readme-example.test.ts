// The `repos` example of the README, read the way `up` reads settings.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { RepoSettings } from './contract/ports.ts';
import { stand } from './front/testing/stand.ts';
import { commandsOf } from './work/brief.ts';
import { permissionProblem } from './work/claude.ts';

const readme = readFileSync(join(__dirname, '../../../README.md'), 'utf8');
const block = /```json\n("repos": \[[\s\S]*?)\n```/.exec(readme)?.[1];

test('the repos example of the README starts a factory, takes a card and lets agents work', async () => {
  const { repos } = JSON.parse(`{${block}}`) as { repos: RepoSettings[] };
  const t = await stand({ settings: { repos } });
  try {
    expect(t.env.log.one(`SELECT 1 AS x FROM event WHERE kind = 'setting' AND ref = 'repo:web'`)).toBeDefined();
    expect(await t.cli('drive/new_item', { text: 'a card', intent: 'note', done_when: 'it works', repo: 'web', request: 'r1' })).toMatchObject({ status: 200 });
    for (const repo of repos) for (const role of ['build', 'verify'] as const) expect(permissionProblem(repo, role, role === 'build' ? commandsOf(repo, role) : [])).toBe('');
  } finally {
    await t.close();
  }
});
