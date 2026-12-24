import { expect, test } from 'vitest';
import { lookOnly } from './withheld.ts';

test('with the effects withheld only commands that look are run', async () => {
  const ran: string[] = [];
  const run = lookOnly(async (command, args) => (ran.push([command, ...args].join(' ')), { exit: 0, out: '', err: '' }));
  const looks = ['systemctl --user show x', 'git -C /r rev-parse HEAD', 'nice -n 19 git -C /r -c a=b worktree list', 'docker system df'];
  const acts = [
    'systemctl --user stop x', 'systemd-run --user x', 'git -C /r fetch origin', 'git -C /r worktree remove /t', 'git -C /r push', 'git -C /r merge-tree --write-tree a b',
    'nice -n 19 git -C /r branch -D x', 'docker stop x', 'docker builder prune', 'docker exec x psql', 'ssh a@b true', 'gh auth token', 'bash -c x',
  ];
  for (const line of [...looks, ...acts]) {
    const [command = '', ...args] = line.split(' ');
    expect((await run(command, args)).exit).toBe(acts.includes(line) ? 126 : 0);
  }
  expect(ran).toEqual(looks);
});
