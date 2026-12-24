// Which calls are the factory's overhead (REQ-669): by trigger and deed, never by who made them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import { didOf, triggerOf, whyOf } from './overhead.ts';
import { Usage } from './usage.ts';

const SESSION = '00000000-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const at = '2026-05-20T12:01:00.000Z';
const say = (uuid: string, content: string, more = {}): object => ({ type: 'user', uuid, message: { content }, ...more });
const call = (id: string, tool?: [string, object, string?]): object => ({ type: 'assistant', sessionId: 's', cwd: '/w', version: '2.1.0', timestamp: at, message: { id, model: 'claude-opus-x', usage: { input_tokens: 10, output_tokens: 1 }, content: tool ? [{ type: 'tool_use', name: tool[0], input: tool[1], id: tool[2] ?? `u-${id}` }] : [{ type: 'text' }] } });
const result = (content: string, is_error = false): object => ({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', content, is_error }] } });
const bash = (command: string): [string, object] => ['Bash', { command }];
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
    expect(didOf('Bash', { command: 'grep -n "card retry" docs' })).toEqual({});
    expect(didOf('Bash', { command: 'T=x/tl.sh; $T inbox done 4 --note "a; b" 2>&1 | tail -2' })).toEqual({ book: true });
    expect(didOf('Bash', { command: 'systemctl restart x; tiller inbox done 4' })).toEqual({ book: true, other: true });
    expect(didOf('Bash', { command: 'git add -A && git commit -m x' })).toEqual({ deliver: true, other: true });
    expect(didOf('Edit', { file_path: '/home/x/.claude/projects/p/memory/a.md' })).toEqual({});
  });
  test('the first rule that holds decides', () => {
    expect(whyOf(undefined, { book: true }, false)).toBe('bookkeeping');
    expect(whyOf(undefined, { deliver: true }, true)).toBe('fault');
    expect(whyOf('notice', { deliver: true }, false)).toBeUndefined();
    expect(whyOf('hook', { deliver: true }, false)).toBe('hook');
    expect(whyOf('notice', {}, false)).toBe('notice');
    expect(whyOf(undefined, {}, false)).toBeUndefined();
  });
  test('a turn Tiller started is the person\'s when it carries their words', () => {
    const brief = 'You are the coordinator of the factory "x", in a fresh turn.\n## What needs you\n';
    expect(triggerOf(`${brief}- pr held`, '', false)).toEqual({ why: 'inbox' });
    expect(triggerOf(`${brief}A message of the user is a request to you, quoted`, '', false)).toEqual({});
  });
  test('words that hand over what an asked-for agent brought are delivery, other words of a notice are not', async () => {
    const done = (id: string): string => `<task-notification><tool-use-id>${id}</tool-use-id></task-notification>`;
    const words = (id: string): object => ({ ...call(id), message: { id, model: 'claude-opus-x', usage: { input_tokens: 10, output_tokens: 1 }, content: [{ type: 'text' }], stop_reason: 'end_turn' } });
    const rows = [say('t1', 'do it'), call('go', ['Agent', {}, 'asked']), say('t2', done('asked')), words('report'), say('t3', done('a-shell')), words('still-waiting')];
    expect(await judge(rows)).toMatchObject({ report: '-', 'still-waiting': 'notice' });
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
      asked: '-', booked: 'bookkeeping', refused: 'fault', again: '-', woken: 'notice', delegate: 'notice', delivers: '-', hooked: 'hook', user2: '-', interrupted: 'notice', after: '-',
      'a-reads': 'notice', 'a-books': 'bookkeeping', 'a-edits': '-',
    });
  });
});
