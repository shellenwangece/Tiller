// Which calls are the factory's overhead (REQ-669): by trigger and deed, never by who made them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import { codexRunOf, didOf, isTillerReview, REVIEW_BRIEF,triggerOf, whyOf } from './overhead.ts';
import { Usage } from './usage.ts';

const SESSION = '00000000-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const at = '2026-05-20T12:01:00.000Z';
const say = (uuid: string, content: string, more = {}): object => ({ type: 'user', uuid, message: { content }, ...more });
const call = (id: string, tool?: [string, object, string?]): object => ({ type: 'assistant', sessionId: 's', cwd: '/w', version: '2.1.0', timestamp: at, message: { id, model: 'claude-opus-x', usage: { input_tokens: 10, output_tokens: 1 }, content: tool ? [{ type: 'tool_use', name: tool[0], input: tool[1], id: tool[2] ?? `u-${id}` }] : [{ type: 'text' }] } });
const result = (content: string, is_error = false): object => ({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', content, is_error }] } });
const bash = (command: string): [string, object] => ['Bash', { command }];
const queued = (prompt: string): object => ({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt } });
const lines = (rows: object[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

/** The reason of every call, after the ten minutes are over. */
async function judge(main: object[], agent?: object[]): Promise<Record<string, string>> {
  const dir = makeTemp('overhead');
  const sub = join(dir, 'p', SESSION, 'subagents');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(dir, 'p', `${SESSION}.jsonl`), lines(main));
  if (agent) {
    writeFileSync(join(sub, 'agent-x1.jsonl'), lines(agent));
    writeFileSync(join(sub, 'agent-x1.meta.json'), JSON.stringify({ toolUseId: 'launch' }));
  }
  const usage = new Usage({ home: dir, since: '', prefixes: [], tools: ['claude-code'], roots: { 'claude-code': dir, codex: '' }, now: () => Date.parse('2026-05-20T12:30:00.000Z') });
  const got: EventIn[] = [];
  for (let i = 0; i < 4; i++) got.push(...(await usage.read()));
  return Object.fromEntries(got.flatMap((e) => (e.kind === 'turn_use' ? e.data.ids!.map((id) => [id, e.data.why ?? '-']) : [])));
}

describe('overhead', () => {
  test('what a command does', () => {
    expect(didOf('Bash', { command: 'cd /w && tiller inbox done 4 --note x' })).toEqual({ book: true });
    expect(didOf('Bash', { command: 'tiller goal new --title x' })).toEqual({ other: true });
    expect(didOf('Bash', { command: './tl.sh card change REQ-6 --hold "later"' })).toEqual({ book: true });
    // looking at the code or CI beside a command of the books does not make it other work
    expect(didOf('Bash', { command: "tiller card change REQ-6 --depends-on REQ-7\nghc --caller REQ-6 run 51 | python3 -I -c 'import json, sys'\ngit diff --stat a b | tail -3" })).toEqual({ book: true });
    expect(didOf('Bash', { command: 'grep -n "card retry" docs' })).toEqual({});
    expect(didOf('Bash', { command: 'T=x/tl.sh; $T inbox done 4 --note "a; b" 2>&1 | tail -2' })).toEqual({ book: true });
    expect(didOf('Bash', { command: 'systemctl restart x; tiller inbox done 4' })).toEqual({ book: true, other: true });
    expect(didOf('Bash', { command: 'git add -A && git commit -m x' })).toEqual({ deliver: true, other: true });
    expect(didOf('Bash', { command: 'gh pr merge 43 --squash' })).toEqual({ deliver: true, other: true, ship: true });
    expect(didOf('Bash', { command: 'cd /w/tiller-worktrees/req-637-5 && cat a.ts' })).toEqual({ card: 'REQ-637' });
    expect(didOf('Edit', { file_path: '/home/x/.claude/projects/p/memory/a.md' })).toEqual({});
  });
  test('the first rule that holds decides', () => {
    expect(whyOf(undefined, { book: true }, false)).toBe('bookkeeping');
    expect(whyOf(undefined, { deliver: true }, true)).toBe('fault');
    // code for the factory's own matter counts; a result brought to its place, and work on the person's card, do not
    expect(whyOf('inbox', { deliver: true }, false)).toBe('inbox');
    expect(whyOf('inbox', { deliver: true, ship: true }, false)).toBeUndefined();
    expect(whyOf('inbox', { deliver: true }, false, true)).toBeUndefined();
    expect(whyOf('hook', { deliver: true }, false)).toBe('hook');
    expect(whyOf('notice', {}, false)).toBe('notice');
    expect(whyOf(undefined, {}, false)).toBeUndefined();
  });
  test('a turn Tiller started is the person\'s when it carries their words', () => {
    const brief = 'You are the coordinator of the factory "x", in a fresh turn.\n## What needs you\n';
    expect(triggerOf(`${brief}- pr held`, '', false)).toEqual({ why: 'inbox' });
    expect(triggerOf(`${brief}A message of the user is a request to you, quoted`, '', false)).toEqual({});
  });
  test('a notice has the cause of what launched it', async () => {
    const done = (id: string): string => `<task-notification><tool-use-id>${id}</tool-use-id></task-notification>`;
    const rows = [
      say('t1', 'do it'), call('go', ['Agent', {}, 'asked']), call('watch', ['Bash', { command: 'sleep 9; x/inbox-watch.sh', run_in_background: true }, 'watcher']),
      say('t2', done('asked')), call('report'),
      say('t3', done('watcher')), call('woken'), call('again', ['Bash', { command: 'sleep 9', run_in_background: true }, 'later']),
      say('t4', done('later')), call('chained'),
      say('t5', done('never-read')), call('unknown'),
      say('t6', 'now this'), call('person'), queued(done('watcher')), call('mid'), call('triage', ['Agent', {}, 'launch']), queued(done('asked')), call('back'),
    ];
    // what a woken turn launches is the inbox's too, however many calls after the notice
    expect(await judge(rows, [say('a1', 'triage', { isSidechain: true }), call('triaged')])).toMatchObject({ report: '-', woken: 'inbox', chained: 'inbox', unknown: 'notice', person: '-', mid: 'inbox', triage: 'inbox', triaged: 'inbox', back: 'inbox' });
    // the end of other work does not take a turn from the person, whoever launched it
    const mixed = [say('t1', 'x'), call('w', ['Bash', { command: 'x/inbox-watch.sh', run_in_background: true }, 'watcher']), say('t2', done('watcher')), call('g', ['Agent', {}, 'by-inbox']), say('t3', 'and this'), queued(done('by-inbox')), call('mine')];
    expect(await judge(mixed)).toMatchObject({ g: 'inbox', mine: '-' });
  });
  test('the same reading has the same reason, whoever does it and however the task is worded', async () => {
    const notice = say('t2', '<task-notification>done</task-notification>');
    for (const brief of ['Card REQ-1. read', 'card REQ-1. read', 'read the code of REQ-1']) {
      const got = await judge([say('t1', 'go'), notice, call('mine', bash('cat a.ts')), call('d', ['Agent', {}, 'launch'])], [say('a1', brief, { isSidechain: true }), call('theirs', bash('cat a.ts'))]);
      expect(got).toMatchObject({ mine: 'notice', theirs: 'notice' });
    }
  });
  test('a command that starts a Codex run, and its folder', () => {
    expect(codexRunOf({ command: 'codex exec "review it"' }, '/w')).toEqual({ dir: '/w' });
    expect(codexRunOf({ command: 'cd /r && timeout 600 codex exec -s read-only -C sub - < brief' }, '/w')).toEqual({ dir: '/r/sub' });
    expect(codexRunOf({ command: 'codex exec -C "$TREE" -' }, '/w')).toEqual({ dir: undefined });
    expect(codexRunOf({ command: 'grep "codex exec" notes' }, '/w')).toBeUndefined();
    expect(codexRunOf({ command: 'e2e/codex-review.sh 828 repo "the fee" 2>&1' }, '/w')).toEqual({ names: ['828'] });
    expect(codexRunOf({ command: 'cat e2e/codex-review.sh' }, '/w')).toBeUndefined();
    expect(isTillerReview(`${REVIEW_BRIEF}o/r#1, head abc`)).toBe(true);
    expect(isTillerReview(`${REVIEW_BRIEF}828 (head abc)`)).toBe(false);
  });
  test('a Codex run has the matter of the call that started it', async () => {
    const dir = makeTemp('overhead-codex');
    const [claude, codex] = [join(dir, 'c'), join(dir, 'x')];
    mkdirSync(join(claude, 'p'), { recursive: true });
    mkdirSync(codex);
    writeFileSync(join(claude, 'p', `${SESSION}.jsonl`), lines([say('t1', '<task-notification>done</task-notification>'), call('mine', bash('cat a.ts')), call('start', bash('codex exec "review the diff"'))]));
    const row = (type: string, payload: object): object => ({ type, timestamp: at, payload });
    // both ways a rollout tells what it was told
    const rollout = (id: string, cwd: string, message: string): void =>
      writeFileSync(join(codex, `rollout-${id}.jsonl`), lines([row('session_meta', { id, cwd }), row('event_msg', id === 'started' ? { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: message }] } } : { type: 'user_message', message }),row('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'cat a.ts'] }) }), row('token_usage_record', { response_id: id, usage: { input_tokens: 10, output_tokens: 1 } })]));
    rollout('started', '/w', 'review the diff');
    rollout('elsewhere', '/other', 'review the diff');
    rollout('tillers', '/w', `${REVIEW_BRIEF}o/r#1, head abc`);
    const usage = new Usage({ home: dir, since: '', prefixes: [], tools: ['claude-code', 'codex'], roots: { 'claude-code': claude, codex }, now: () => Date.parse('2026-05-20T12:30:00.000Z') });
    const got: EventIn[] = [];
    for (let i = 0; i < 4; i++) got.push(...(await usage.read()));
    const why = Object.fromEntries(got.flatMap((e) => (e.kind === 'turn_use' ? e.data.ids!.map((id) => [id, e.data.why ?? '-']) : [])));
    expect(why).toMatchObject({ mine: 'notice', started: 'notice', elsewhere: '-', tillers: '-' });
    expect([...usage.launched()]).toEqual(['codex:started']);
  });
  test('a script that writes a file, and the commands in a Codex script', () => {
    expect(didOf('Bash', { command: "cd /w && python3 -I - <<'E'\nopen(f,'w').write(s)\nE" })).toMatchObject({ deliver: true });
    expect(didOf('Bash', { command: "python3 - <<'E'\nprint(open(f).read())\nE" })).toEqual({ other: true });
    expect(didOf('exec', { command: 'text(await tools.exec_command({cmd:"tiller verify pass X-1 --sha a"}))\n' })).toEqual({ book: true });
    expect(didOf('exec', { command: 'text(await tools.exec_command({cmd:`rg -n "a|b" src`}))' })).toEqual({ other: true });
    expect(didOf('exec', { command: 'text(await tools.apply_patch(patch))' })).toEqual({ deliver: true });
    expect(didOf('Bash', { command: 'stat src/tools.ts' })).toEqual({ other: true });
  });
  test('by the trigger and the deed, the same for an agent as for the one who launched it', async () => {
    const rows = [
      say('t1', 'make a goal'), call('asked', bash('tiller goal new --title x')), result('ok'), call('booked', bash('tiller inbox done 1')),
      result('PreToolUse:Bash hook error: refused', true), call('refused'), result('ok'), call('again'),
      say('t2', '<task-notification>done</task-notification>'), call('woken'), call('delegate', ['Agent', {}, 'launch']), call('delivers', bash('git merge x')),
      say('t3', 'Stop hook feedback:\nwork left', { isMeta: true }), call('hooked'),
      say('t4', 'and this'), call('user2'), { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification' } }, call('interrupted'), call('after'),
    ];
    const agent = [say('a1', 'do the thing', { isSidechain: true }), call('a-reads'), call('a-books', bash('tiller verify pass X-1')), call('a-edits', ['Edit', { file_path: '/w/a.ts' }])];
    expect(await judge(rows, agent)).toEqual({
      asked: '-', booked: 'bookkeeping', refused: 'fault', again: '-', woken: 'notice', delegate: 'notice', delivers: '-', hooked: 'hook', user2: '-', interrupted: '-', after: '-',
      'a-reads': 'notice', 'a-books': 'bookkeeping', 'a-edits': 'notice',
    });
  });
  test('an agent has the matter of whoever gave it its task', async () => {
    const woken = say('t2', '<task-notification>done</task-notification>');
    const agent = (rows: object[] = []): object[] => [say('a1', 'brief', { isSidechain: true }), call('before'), ...rows, call('edits', ['Edit', { file_path: '/w/a.ts' }])];
    const launch = (description: string): object => call('d', ['Agent', { description }, 'launch']);
    // the card in a task name says nothing: the coordinator has no task name, so it cannot count for an agent only
    expect(await judge([say('t1', 'ship req-7', { origin: { kind: 'human' } }), woken, launch('REQ-7 acceptance')], agent())).toMatchObject({ d: 'notice', before: '-', edits: '-' });
    // a card nobody asked for leaves the agent the factory's
    expect(await judge([say('t1', 'ship req-7', { origin: { kind: 'human' } }), woken, launch('REQ-8 acceptance')], agent())).toMatchObject({ before: 'notice', edits: 'notice' });
    // a message of the person's turn makes the agent theirs from there on; one of a woken turn does not
    const sent = { type: 'attachment', uuid: 'm', attachment: { type: 'queued_command', prompt: 'also ship it', origin: { kind: 'coordinator' } } };
    const send = call('s', ['SendMessage', { to: 'x1', message: 'also ship it' }]);
    expect(await judge([woken, launch('triage'), say('t3', 'and release'), send], agent([sent]))).toMatchObject({ before: 'notice', edits: '-' });
    expect(await judge([woken, launch('triage'), send], agent([sent]))).toMatchObject({ before: 'notice', edits: 'notice' });
  });
  test('work on an asked card: alike for coordinator and reviewer; an agent sent to the card is always theirs', async () => {
    const triggers = { notice: '<task-notification>done</task-notification>', hook: 'Stop hook feedback:\nwork left' };
    const copy = '/w/req-7-1';
    const deeds: [string, string, boolean][] = [['/w', 'cat a.ts', false], ['/w', `cat ${copy}/a.ts`, true], [copy, 'cat a.ts', true], [copy, 'git push', true]];
    const row = (type: string, payload: object): object => ({ type, timestamp: at, payload });
    for (const [why, text] of Object.entries(triggers)) {
      for (const [cwd, command, theirs] of deeds) {
        const dir = makeTemp('overhead-who');
        const [claude, codex] = [join(dir, 'c'), join(dir, 'x')];
        const sub = join(claude, 'p', SESSION, 'subagents');
        mkdirSync(sub, { recursive: true });
        mkdirSync(codex);
        const does = (id: string): object => ({ ...call(id, bash(command)), cwd });
        writeFileSync(join(claude, 'p', `${SESSION}.jsonl`), lines([say('t1', 'ship req-7', { origin: { kind: 'human' } }), say('t2', text), does('coordinator'), call('d', ['Agent', { description: 'REQ-7 chores' }, 'launch']), call('run', bash(`codex exec -C ${cwd} "review it"`))]));
        writeFileSync(join(sub, 'agent-x1.jsonl'), lines([say('a1', 'brief', { isSidechain: true }), does('agent')]));
        writeFileSync(join(sub, 'agent-x1.meta.json'), JSON.stringify({ description: 'REQ-7 chores', toolUseId: 'launch' }));
        writeFileSync(join(codex, 'rollout-r.jsonl'), lines([row('session_meta', { id: 'r', cwd }), row('event_msg', { type: 'user_message', message: 'review it' }), row('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', command] }) }), row('token_usage_record', { response_id: 'reviewer', usage: { input_tokens: 10, output_tokens: 1 } })]));
        const usage = new Usage({ home: dir, since: '', prefixes: [], tools: ['claude-code', 'codex'], roots: { 'claude-code': claude, codex }, now: () => Date.parse('2026-05-20T12:30:00.000Z') });
        const got: EventIn[] = [];
        for (let i = 0; i < 4; i++) got.push(...(await usage.read()));
        const judged = Object.fromEntries(got.flatMap((e) => (e.kind === 'turn_use' ? e.data.ids!.map((id) => [id, e.data.why ?? '-']) : [])));
        const want = why === 'hook' ? 'hook' : theirs ? '-' : 'notice';
        expect({ why, cwd, command, coordinator: judged.coordinator, agent: judged.agent, reviewer: judged.reviewer }).toEqual({ why, cwd, command, coordinator: want, agent: '-', reviewer: want });
      }
    }
  });
  test('a card is the person\'s from when they ask for it, whichever file is read first', async () => {
    const woken = say('t1', '<task-notification>done</task-notification>');
    const work = { ...call('early', bash('cat a.ts')), cwd: '/w/req-7-1', timestamp: '2026-05-20T11:00:00.000Z' };
    const asks = say('t2', 'ship req-7', { origin: { kind: 'human' }, timestamp: at });
    expect(await judge([woken, call('d', ['Agent', {}, 'launch']), asks], [say('a1', 'brief', { isSidechain: true }), work])).toMatchObject({ early: 'notice' });
  });
  test('a report cut with --until reads the same after the files have grown', { timeout: SPAWN_TIMEOUT }, () => {
    const home = makeTemp('overhead-until');
    const project = join(home, '.claude/projects/p');
    mkdirSync(project, { recursive: true });
    const file = join(project, `${SESSION}.jsonl`);
    const report = (): string => execFileSync(process.execPath, ['--import', './tools/ts.mjs', 'packages/factory/src/outside/overhead-report.ts', SESSION, '--until', '2026-05-21'], { cwd: join(import.meta.dirname, '../../../..'), env: { ...process.env, HOME: home }, encoding: 'utf8' });
    const big = { type: 'assistant', sessionId: 's', cwd: '/w', version: '2.1.0', timestamp: at, message: { id: 'one', model: 'claude-opus-x', usage: { input_tokens: 2_000_000, output_tokens: 1 }, content: [] } };
    const rows = [say('t1', 'go'), big];
    writeFileSync(file, lines(rows));
    utimesSync(file, new Date(at), new Date(at));
    const first = report();
    expect(first).toContain('all tokens\t2.00M');
    // the session goes on two months later: its file is newer, the rows before the cut are the same
    writeFileSync(file, lines([...rows, { ...call('two'), timestamp: '2026-07-20T12:00:00.000Z' }]));
    expect(report()).toBe(first);
  });
});
