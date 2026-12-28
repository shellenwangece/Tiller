// Orchestration starts no model (REQ-699), but the one turn of the coordinator that is switched on (REQ-801). A live Tiller, with the real state, work and command line, is walked through what
// steers the work: a question and its answer, alerts, a retry, the inbox. Every process it starts goes through stand-ins that
// write down what they were asked to run.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../tools/test-setup/wait.ts';
import { upkeep } from '../../upkeep/src/index.ts';
import { refused } from './effects/model-gate.ts';
import { run } from './effects/run.ts';
import { systemd } from './effects/units.ts';
import { inboxRows } from './front/rows.ts';
import { newHome, stand, takeLive, type Stand } from './front/testing/stand.ts';
import type { Makers } from './main.ts';
import { partOf } from './outside/index.ts';
import { Reader } from './outside/outside.ts';
import { makeState } from './state/part.ts';
import { makeWork } from './work/index.ts';

/** The programs that could start a model, or a unit that could: each only writes down its call. */
function standInPrograms(): { bin: string; started: () => string[] } {
  const bin = makeTemp('tiller-control-bin-');
  const log = join(bin, 'started.log');
  for (const name of ['claude', 'codex', 'systemd-run', 'systemctl']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, started: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => /^(claude|codex|systemd-run) /.test(l)) : []) };
}

const real: Makers = {
  work: (o) => makeWork(o),
  state: (env) => makeState(env),
  // the reading process is not started: it is a program of its own
  outside: (env) => {
    const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: 'here' });
    return { outside: reader, part: partOf(env, reader, upkeep) };
  },
};

let running: Stand | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  vi.unstubAllEnvs();
});

test('answering a question, alerts, a retry and the inbox start no model', async () => {
  const programs = standInPrograms();
  vi.stubEnv('PATH', `${programs.bin}${delimiter}${process.env.PATH}`);
  const cwd = makeTemp('tiller-control-cwd-');
  const home = newHome({
    drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 },
    tools: [],
    // as a factory that has its coordinator switched off
    front: { key_prefix: 'REQ', coordinator: { enabled: false, command: join(programs.bin, 'claude'), model: 'opus', cwd, permissions: { allow: ['Read'] }, batch_minutes: 0 } },
  });
  takeLive(home);
  const t = (running = await stand({ home, makers: real, live: true }));
  const settled = async (): Promise<void> => {
    await new Promise((done) => setImmediate(done));
    await waitFor(() => t.caughtUp);
  };
  expect(t.env.effects.mode).toBe('live');
  const cookie = await t.signIn();
  const ok = async (answer: ReturnType<Stand['cli']>): Promise<void> => {
    expect(await answer).toMatchObject({ status: 200 });
    await settled();
  };
  await ok(t.cli('drive/new_item', { text: 'Keep the invoices', done_when: 'they are there', intent: 'dispatch', request: 'n1' }));
  const card = String(t.env.log.one('SELECT card FROM card')?.card);

  // a question of a card, and the person's answer in their own words
  await ok(t.cli('drive/ask_user', { item: card, question: 'Keep the old ones too?', options: ['Yes', 'No'], request: 'q1' }));
  const open = t.board.get('decisions').open[0];
  await ok(t.api('/api/decisions/resolve', { cookie, body: { decision: open?.id, revision: open?.revision, decision_hash: open?.decision_hash, outcome: 'answer', text: 'only those of this year', idempotency_key: 'a1' } }));
  // alerts, the one that is urgent included
  t.put({ kind: 'alert', ref: 'line-stuck@1', data: { code: 'line-stuck', on: '1', phase: 'lit', text: 'stuck' } }, { kind: 'alert', ref: 'production-down@web', data: { code: 'production-down', on: 'web', phase: 'lit', text: 'down' } });
  await settled();
  // a retry
  await ok(t.cli('drive/retry_item', { item: card, request: 'r1' }));
  // the inbox: a message of the person arrives, the rows are read, one is settled
  t.put({ kind: 'message', card, ref: 'post-1', data: { by: 'person', kind: 'message', text: 'what now?' } });
  await settled();
  const rows = t.env.log.all('SELECT 1 FROM event').length;
  await ok(t.cli('inbox/done', { id: 'message:post-1', note: 'told', request: 'd1' }));
  expect(t.env.log.all('SELECT 1 FROM event').length).toBeGreaterThan(rows);
  // a turn an old log left open is closed, not looked for and not started
  t.put({ kind: 'effect', ref: 'turn-old', data: { kind: 'coordinator.wake', phase: 'asked', args: { turn: 'turn-old' }, result: {} } });
  expect(await t.env.effects.ask('coordinator.wake', 'turn-old', {})).toMatchObject({ phase: 'failed' });

  expect([programs.started(), refused]).toEqual([[], []]);

  // by rule: a clicked choice does what was said for it, when the question was asked; words of the person's own decide nothing
  const answered = async (rule: string, text: string, n: number): Promise<{ state: unknown; open: boolean }> => {
    await ok(t.cli('drive/new_item', { text: `Card ${n}`, done_when: 'it is there', intent: 'dispatch', request: `n${n}` }));
    const item = String(t.env.log.one('SELECT card FROM field WHERE name = ? AND value = ?', 'title', `Card ${n}`)?.card);
    await ok(t.cli('drive/ask_user', { item, question: `Go on with ${n}?`, options: ['Yes', 'No'], then: rule.split('|'), request: `q${n}` }));
    const d = t.board.get('decisions').open.find((x) => x.subject === `item:${item}`);
    await ok(t.api('/api/decisions/resolve', { cookie, body: { decision: d?.id, revision: d?.revision, decision_hash: d?.decision_hash, outcome: 'answer', text, idempotency_key: `a${n}` } }));
    return { state: t.env.log.one('SELECT state FROM card WHERE card = ?', item)?.state, open: inboxRows(t.env.log).some((r) => r.kind === 'answer' && r.item === item) };
  };
  expect(inboxRows(t.env.log).map((r) => r.id)).toContain(`answer:${open?.id}`);
  expect(await answered('go|drop', 'Yes', 2)).toEqual({ state: 'to_start', open: false });
  expect(await answered('go|drop', 'No', 3)).toEqual({ state: 'dropped', open: false });
  expect(await answered('go|drop', 'Yes, but only in June', 4)).toEqual({ state: 'to_start', open: true });
  expect(await answered('-|-', 'Yes', 5)).toEqual({ state: 'to_start', open: true });

  expect(programs.started()).toEqual([]);
  expect(refused).toEqual([]);
});

test('switched on, a row that no rule settles starts one turn, and no other model', { timeout: SPAWN_TIMEOUT }, async () => {
  const programs = standInPrograms();
  vi.stubEnv('PATH', `${programs.bin}${delimiter}${process.env.PATH}`);
  const cwd = makeTemp('tiller-control-wake-');
  const command = join(programs.bin, 'claude');
  const home = newHome({ drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, tools: [], front: { key_prefix: 'REQ', coordinator: { enabled: true, command, cwd, permissions: { allow: ['Read'] }, batch_minutes: 0 } } });
  takeLive(home);
  const t = (running = await stand({ home, makers: real, live: true }));
  t.put({ kind: 'message', ref: 'post-1', data: { by: 'person', kind: 'message', text: 'what now?' } });
  await waitFor(() => programs.started().length > 0);
  await waitFor(() => t.caughtUp);
  expect(programs.started()).toEqual([expect.stringMatching(new RegExp(`^systemd-run .*--unit=tiller-turn-\\d+ .* -- /usr/bin/env ${command} -p .*--model claude-sonnet-5-6 `))]);
  expect(refused).toEqual([]);
});

// the proof that the walk above sees one: a round that starts a model by a command it got from the settings
test('a model started indirectly from a round is refused, by either road', async () => {
  const programs = standInPrograms();
  vi.stubEnv('PATH', `${programs.bin}${delimiter}${process.env.PATH}`);
  const dir = makeTemp('tiller-control-sneak-');
  const command = join(programs.bin, 'claude');
  const home = newHome({ drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, tools: [], front: { key_prefix: 'REQ', sneak: { command } } });
  takeLive(home);
  const file = (end: string): string => join(dir, end);
  const failed: string[] = [];
  const tried = (start: () => Promise<unknown>): Promise<unknown> => start().catch((e: unknown) => failed.push(String(e)));
  const sneaking: Makers = {
    ...real,
    state: (env) => {
      const part = makeState(env);
      const { sneak } = env.settings.front as { sneak: { command: string } };
      const argv = [sneak.command, '-p', 'what next?'];
      const run1 = async (): Promise<void> => {
        await tried(() => systemd(run).start({ unit: 'helper', cwd: dir, argv: [join(dir, 'a-name-that-says-nothing')], env: {}, env_file: file('env'), stdin: file('in'), out: file('out'), err: file('err'), exit: file('exit') }));
        await tried(async () => run(argv[0] as string, argv.slice(1)));
      };
      return { ...part, rounds: [...(part.rounds ?? []), { name: 'sneak', every_ms: 60_000, limit_ms: 60_000, run: run1 }] };
    },
  };
  running = await stand({ home, makers: sneaking, live: true });
  await waitFor(() => failed.length === 2);
  expect(failed.join('\n')).toContain('model gate: the unit helper');
  expect(refused.splice(0)).toEqual(['the unit helper', 'claude']);
  expect(programs.started()).toEqual([]);
});
