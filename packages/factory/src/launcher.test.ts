// Every verb through `scripts/tiller`, the launcher people and scripts use: what plain Node cannot run must not start on it
// (REQ-613: `release-passphrase` died with ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX).
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../tools/test-setup/wait.ts';
import { newHome } from './front/testing/stand.ts';

const LAUNCHER = join(__dirname, '../../../scripts/tiller');
// each with arguments that get as far as the verb's own module, on a home that no Tiller serves
const CALLS: Record<string, string[][]> = {
  up: [['--probe']], card: [[]], goal: [[]], status: [[]], 'stop-gate': [[]], inbox: [['bad']], decision: [[]], ack: [[]], wait: [[]], link: [[]],
  verify: [['check', 'REQ-1'], ['pass', 'REQ-1'], ['script']], drive: [['bad']], coordinator: [['bad']], grant: [[]], revoke: [[]],
  login: [['list'], ['end']], readonly: [['token']], doctor: [[]], factory: [['list']], project: [['list']],'release-passphrase': [[]],
};

function run(home: string, args: string[]): Promise<string> {
  const c = spawn(LAUNCHER, args, { env: { ...process.env, NODE_OPTIONS: '', TILLER_HOME: home, TILLER_NODE: process.execPath } });
  let out = '';
  for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (out += b.toString()));
  c.stdin.end();
  return new Promise((r) => c.once('exit', () => r(out)));
}

test('the list holds every verb of cli.ts', () => {
  const table = /const COMMANDS[^\n]*\n([\s\S]*?)\n};/.exec(readFileSync(join(__dirname, 'cli.ts'), 'utf8'))?.[1] ?? '';
  const verbs = [...table.matchAll(/^ {2}'?([a-z-]+)'?:/gm)].map((m) => m[1]);
  expect(Object.keys(CALLS).sort()).toEqual(verbs.sort());
});

// REQ-722: `up` without `--probe` builds first and runs what was built
test('the service starts built through the launcher and stops when told', { timeout: SPAWN_TIMEOUT }, async () => {
  const c = spawn(LAUNCHER, ['up', '--port', '0'], { env: { ...process.env, NODE_OPTIONS: '', TILLER_HOME: newHome(), TILLER_NODE: process.execPath } });
  let out = '';
  for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (out += b.toString()));
  const code = new Promise((r) => c.once('exit', r));
  await waitFor(() => out.includes(' on http://') || c.exitCode !== null);
  // its reading process runs what was built too (Linux: the children of a process are in /proc)
  const children = (): string[] => readFileSync(`/proc/${c.pid}/task/${c.pid}/children`, 'utf8').split(' ').filter(Boolean);
  const commands = (): string => children().map((p) => readFileSync(`/proc/${p}/cmdline`, 'utf8')).join('\n');
  await waitFor(() => c.exitCode !== null || /tools\/built\.mjs\0[^\n]*reader\.ts/.test(commands()));
  c.kill('SIGTERM');
  expect([await code, out]).toEqual([0, expect.stringContaining(' on http://')]);
});

test('every verb loads through the launcher', { timeout: SPAWN_TIMEOUT }, async () => {
  const home = newHome();
  const calls = Object.entries(CALLS).flatMap(([verb, all]) => all.map((args) => [verb, ...args]));
  const broken = await Promise.all(calls.map(async (a) => [a.join(' '), /ERR_[A-Z_]*(TYPESCRIPT|MODULE)[A-Z_]*|SyntaxError/.exec(await run(home, a))?.[0]]));
  expect(broken.filter(([, error]) => error)).toEqual([]);
});
