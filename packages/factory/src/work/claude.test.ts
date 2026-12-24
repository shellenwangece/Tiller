import { writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { RepoSettings } from '../contract/ports.ts';
import { commandsOf } from './brief.ts';
import { claudeArgv, denied, fullModel, outOfPlan, permissionProblem, refusedRun, ruleMatches, RunOutput, sameModel } from './claude.ts';

// the lists of this factory, word for word
const ALLOW = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)', 'Bash(git add *)', 'Bash(git commit *)', 'Bash(git fetch origin *)', 'Bash(git merge *)', 'Bash(git push -u origin HEAD)', 'Bash(gh pr create *)', 'Bash(scripts/gate.sh)', 'Bash(npm run *)'];
const VERIFY = ['Read', 'Glob', 'Grep', 'Bash(tiller verify pass *)', 'Bash(tiller verify check *)', 'Bash(npm run *)'];
const repo = { id: 'acme/web', base: 'dev', local: false, gate: 'scripts/gate.sh', allow: { build: ALLOW, verify: VERIFY, script: [] } } as unknown as RepoSettings;

describe('what a session may do', () => {
  const may = (cmd: string): boolean => ALLOW.some((r) => ruleMatches(r, cmd)) && !denied(repo, 'build').some((r) => ruleMatches(r, cmd));
  test.each(['git push -u origin HEAD', 'git commit -m "x"', 'npm run check'])('%s goes through', (c) => expect(may(c)).toBe(true));
  test.each(['gh pr merge 12', 'git push --force', 'git push -f origin HEAD', 'git push origin dev', 'git push origin HEAD:main', 'git push origin +HEAD', 'gh workflow run x', 'git push'])('%s does not', (c) => expect(may(c)).toBe(false));
  test('a list that covers the brief is fine; one that is too wide, too narrow or empty is named', () => {
    expect([permissionProblem(repo, 'build', commandsOf(repo, 'build')), permissionProblem(repo, 'verify', commandsOf(repo, 'verify'))]).toEqual(['', '']);
    const other = (build: string[]): string => permissionProblem({ ...repo, allow: { ...repo.allow, build } }, 'build', commandsOf(repo, 'build'));
    expect(other([])).toMatch(/is empty/);
    expect(other([...ALLOW, 'Bash(*)'])).toMatch(/lets every command through/);
    expect(other(ALLOW.filter((r) => !r.includes('git push')))).toMatch(/does not cover.*git push/);
    const judge = (more: string): string => permissionProblem({ ...repo, allow: { ...repo.allow, verify: [...VERIFY, more] } }, 'verify', []);
    expect(['Edit', 'Write'].map(judge)).toEqual(['', '']);
    expect(judge('NotebookEdit')).toMatch(/not for a verifier/);
    // whatever the list names: these are refused to the session itself
    for (const c of ['git add -A', 'git commit -m x', 'git push -u origin HEAD', 'gh pr create --title T', 'tiller verify skip A-1']) expect(denied(repo, 'verify').some((r) => ruleMatches(r, c))).toBe(true);
  });
  const verifierMay = (c: string): boolean => !denied(repo, 'verify').some((r) => ruleMatches(r, c));
  test.each(['node -e 1', 'curl -s localhost:3000', 'python3 check.py', 'git log --merges', 'git merge-base main HEAD', 'cat src/env.ts', 'cat .env.example', 'emu up'])('a verifier runs %s, on no list', (c) => {
    expect([verifierMay(c), refusedRun(repo, c)]).toEqual([true, '']);
  });
  test.each([
    'git push', 'git -C /r/web push origin HEAD', 'git merge main', 'git -C /r/web merge x', 'gh pr merge 1', 'pnpm land req-1', 'gh workflow run x', 'vercel --prod', 'heavy npm run deploy', 'npx wrangler deploy',
    'ssh host ls', '/usr/bin/ssh host', 'scp a host:b', 'bash -c "cd /t && ssh host"', 'cat /home/u/.ssh/id_ed25519', 'ls /home/u/.aws', 'cat /home/u/.config/gh/hosts.yml', 'cat .env', 'grep KEY /r/web/.env.local', 'sudo ls',
    // no argument after the last word
    'npm run deploy', 'pnpm run release', 'pnpm release', 'heavy npm run deploy:prod', 'scripts/deploy.sh', './scripts/deploy.sh', 'bash scripts/release.sh',
    'git -C /r/web push', 'git -C /r/web merge', 'git -C /r/web commit', '/usr/bin/ssh', 'sudo ssh',
  ])('a verifier does not run %s', (c) => {
    expect(verifierMay(c)).toBe(false);
    expect(refusedRun(repo, c)).toMatch(/is refused to a verifier/);
  });
  test('a last ` *` matches nothing only when it is the one `*`, as in the CLI', () => {
    expect(['Bash(git push *)', 'Bash(git -* push *)'].map((r) => [ruleMatches(r, 'git push'), ruleMatches(r, 'git -C /a push')])).toEqual([[true, false], [false, false]]);
  });
  test('what stands in front of a command does not hide it; a builder has his list and no more', () => {
    for (const c of ['true; git push', 'FOO=1 timeout 5 ssh host', 'echo $(ssh host)']) expect(refusedRun(repo, c)).not.toBe('');
    const line = (role: 'build' | 'verify'): string[] => claudeArgv({ bin: '/x/claude', repo: { ...repo, path: '/r/web' }, role, model: 'm', dirs: ['/t'], worktree: '/w' });
    expect([line('verify').includes('Bash'), line('verify').includes('Read(~/.ssh/**)')]).toEqual([true, true]);
    expect([line('build').includes('Bash'), line('build').join(' ').includes('ssh')]).toEqual([false, false]);
  });
  test('the command line: the whole name of the model, no question asked, nothing for later', () => {
    const argv = claudeArgv({ bin: '/x/claude', repo, role: 'verify', model: 'claude-opus-5-6', dirs: ['/t'], worktree: '/w/a-1-2', session: 's1' }).join(' ');
    expect(argv).toMatch(/^\/x\/claude -p .*--permission-mode dontAsk --model claude-opus-5-6 .*--resume s1$/);
    for (const x of ['NotebookEdit', 'ScheduleWakeup', 'Monitor']) expect(argv.slice(argv.indexOf('--disallowedTools'))).toContain(x);
    expect(argv).not.toMatch(/dangerously|bypass/);
  });
  test('a verifier changes its own copy and no other, has an emulator and reads the nightly runs; a builder gets none of it', () => {
    const at = { bin: '/x/claude', repo: { ...repo, path: '/r/web' }, model: 'claude-opus-5-6', dirs: ['/t'], worktree: '/w/a-1-2' };
    const [allowed = '', refused = ''] = claudeArgv({ ...at, role: 'verify' }).join(' ').split('--disallowedTools');
    for (const x of ['Edit(//w/a-1-2/**)', 'Bash(git restore *)', 'Bash(emu up)', 'Bash(gh run list *)']) expect(allowed).toContain(x);
    expect(allowed).not.toMatch(/ (Edit|Write)( |$)/);
    expect(refused).toContain('Edit(//r/web/**)');
    expect(refused).toContain('Bash(git commit *)');
    expect(refused).not.toMatch(/ (Edit|Write)( |$)/);
    expect(claudeArgv({ ...at, role: 'build' }).join(' ')).not.toMatch(/emu |Edit\(/);
  });
});

test('names of models', () => {
  expect(['claude-opus-5-6', 'opus', 'claude-opus', undefined].map(fullModel)).toEqual([true, false, false, false]);
  expect(['claude-opus-5-6', 'claude-opus-5-6[1m]', 'claude-opus-5-6-20261101', 'claude-opus-5-5'].map((m) => sameModel('claude-opus-5-6', m))).toEqual([true, true, true, false]);
});

test('a run is testing from the call of a test command until its answer', () => {
  const file = join(makeTemp('factory-out-'), 'out.jsonl');
  const o = new RunOutput(file);
  const call = (id: string, command: string) => `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })}\n`;
  const answer = (id: string) => `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } })}\n`;
  writeFileSync(file, call('1', 'git log --grep vitest') + call('2', 'cat scripts/gate.sh'));
  o.read();
  expect(o.testing).toBe(false);
  for (const [i, command] of ['heavy pnpm check', 'npx vitest run a.test.ts', 'scripts/gate.sh', 'pnpm --filter @tiller/ui test','tiller verify pass --run "heavy pnpm check"'].entries()) {
    appendFileSync(file, call(`t${i}`, command));
    o.read();
    expect(o.testing, command).toBe(true);
    appendFileSync(file, answer(`t${i}`));
    o.read();
    expect(o.testing, command).toBe(false);
  }
});

test('a run that watches CI waits for a machine and is not testing', () => {
  const file = join(makeTemp('factory-out-'), 'out.jsonl');
  writeFileSync(file, '');
  const o = new RunOutput(file);
  for (const [i, command] of ['gh pr checks 3 --watch', 'gh run watch 77'].entries()) {
    appendFileSync(file, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `c${i}`, name: 'Bash', input: { command } }] } })}\n`);
    o.read();
    expect([o.waiting, o.testing], command).toEqual([true, false]);
    appendFileSync(file, `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `c${i}` }] } })}\n`);
    o.read();
    expect(o.waiting, command).toBe(false);
  }
});

test('a test in the background runs until its task ends, also over the end of a turn', () => {
  const file = join(makeTemp('factory-out-'), 'out.jsonl');
  writeFileSync(file, '');
  const o = new RunOutput(file);
  const say = (...lines: object[]): boolean => {
    appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    o.read();
    return o.testing;
  };
  const call = (id: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'heavy pnpm check', run_in_background: true } }] } });
  const sent = (id: string, task: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `Command running in background with ID: ${task}. Output is being written to: /tmp/x` }] }] } });
  expect(say(call('1'), sent('1', 'b1'))).toBe(true);
  expect(say({ type: 'result', result: 'waiting' })).toBe(true);
  expect(say({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' })).toBe(false);
  expect(say(call('2'), sent('2', 'b2'))).toBe(true);
  expect(say({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })).toBe(false);
});

test('a test of Codex runs from the start of its command until it completes', () => {
  const file = join(makeTemp('factory-out-'), 'out.jsonl');
  writeFileSync(file, `${JSON.stringify({ type: 'thread.started', thread_id: 'th-1' })}\n`);
  const o = new RunOutput(file);
  expect(o.read()).toMatchObject({ thread: 'th-1' });
  const item = (type: string, id: string, command: string) => appendFileSync(file, `${JSON.stringify({ type, item: { id, type: 'command_execution', command } })}\n`);
  for (const [i, [command, is]] of ([["bash -lc 'pnpm test'", true], ['/bin/bash -lc "cd web && npx vitest run"', true], ['pytest', true], ["bash -lc 'cat scripts/gate.sh'", false]] as const).entries()) {
    item('item.started', `i${i}`, command);
    o.read();
    expect(o.testing, command).toBe(is);
    item('item.completed', `i${i}`, command);
    o.read();
    expect(o.testing, command).toBe(false);
  }
});

test('the output of a run is read on from where the last look ended, also in the middle of a line and of a letter', () => {
  const file = join(makeTemp('factory-out-'), 'out.jsonl');
  const o = new RunOutput(file);
  expect(o.read()).toMatchObject({ calls: 0 });
  const text = Buffer.from(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'm' })}\n{"type":"result","is_error":true,"result":"完 You've hit your weekly limit","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"node -e 1"}},{"tool_name":"Bash","tool_input":{"command":"node -e 1"}}]}\n`);
  const cut = text.indexOf('完') + 1;
  writeFileSync(file, text.subarray(0, cut));
  expect(o.read()).toMatchObject({ session: 's', model: 'm', turns: 0 });
  appendFileSync(file, text.subarray(cut));
  expect(o.read()).toMatchObject({ turns: 1, failed: true, last: "完 You've hit your weekly limit" });
  expect(o.said.refused).toEqual(['node -e 1']);
  expect(outOfPlan(o.said)).toBe(true);
});

test('a verifier runs what is not on any list, and nothing that does harm', () => {
  const mine = { ...repo, deny: ['Bash(*prod.example*)'] };
  const no = (c: string): boolean => denied(mine, 'verify').some((r) => ruleMatches(r, c));
  for (const c of ['python3 count.py --since x', 'E2E=1 npx playwright test', 'gh run view 1', 'gh workflow view ci']) expect(no(c)).toBe(false);
  for (const c of ['git push', 'git -C /a push origin x', 'gh pr merge 1', 'gh workflow run deploy', 'ssh root@host ls', 'cat /home/a/.ssh/id', 'systemctl --user restart x', 'tiller card drop A-1', 'curl https://prod.example/x']) expect(no(c)).toBe(true);
  expect(refusedRun(mine, 'curl https://prod.example/x')).not.toBe('');
  expect(denied(mine, 'build').some((r) => ruleMatches(r, 'curl https://prod.example/x'))).toBe(false);
});
