import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { EFFECTS } from '../contract/events.ts';
import { REPEATABLE, Unsure, type Doer, type EffectKind, type Observed, type Observer } from '../contract/ports.ts';
import { EventLog } from '../state/log.ts';
import { EffectPort } from './port.ts';

const clock = { now: () => new Date().toISOString() };
const open = (): EventLog => new EventLog(join(makeTemp('factory-port-'), 'log.db'), clock);
const all = <T>(make: (kind: EffectKind) => T): Record<EffectKind, T> => Object.fromEntries(EFFECTS.map((k) => [k, make(k)])) as Record<EffectKind, T>;

test('what was asked is on the disk before it is done; when it cannot get there, nothing is done', async () => {
  const log = open();
  const order: string[] = [];
  const port = new EffectPort(log, 'live');
  port.register({ clean: async () => (order.push('done'), {}), 'phone.push': async () => (order.push('rang'), {}) });
  const { stored } = log;
  log.stored = async () => (await stored.call(log), void order.push('stored'));
  await port.ask('clean', 'c1', {});
  expect(order).toEqual(['stored', 'done']);
  log.stored = () => Promise.reject(new Error('no space left'));
  expect(await port.ask('clean', 'c2', {})).toMatchObject({ phase: 'failed', result: { error: 'no space left' } });
  expect(order).toEqual(['stored', 'done']);
  // but that is what the phone has to tell
  expect((await port.ask('phone.push', 'p1', {})).phase).toBe('done');
  expect(order).toEqual(['stored', 'done', 'rang']);
  log.close();
});

/**
 * The reference model of a restart (REQ-696), said anew and not taken from port.ts: what the log holds of an effect, and
 * what the outside says of one without an end, give how asking for it again ends and how often it is then done.
 */
const HARMLESS_TWICE = ['agent.stop', 'self.update', 'phone.push', 'phone.page'];
const HISTORIES = [[], ['asked'], ['asked', 'unsure'], ['asked', 'done'], ['asked', 'failed'], ['asked', 'unsure', 'not_done'], ['withheld']] as const;
const SAYS = { done: ['done', 0], failed: ['failed', 0], not_done: ['not_done', 0], running: ['unsure', 0], unknown: ['unsure', 0], carry_on: ['done', 1] } as const;
function again(kind: EffectKind, had: readonly string[], mode: 'live' | 'withheld', outside: keyof typeof SAYS): readonly [phase: string, done: number] {
  const last = had.at(-1);
  const unfinished = last === 'asked' || last === 'unsure';
  if (last && !unfinished) return [last, 0];
  if (mode === 'withheld') return [unfinished ? 'unsure' : 'withheld', 0];
  if (!unfinished || HARMLESS_TWICE.includes(kind)) return ['done', 1];
  return SAYS[outside];
}

test('after a restart every unfinished or finished effect of every kind ends as the reference model says', async () => {
  for (const mode of ['live', 'withheld'] as const) {
    const log = new EventLog(':memory:', clock);
    const port = new EffectPort(log, mode);
    let done = 0;
    let outside: keyof typeof SAYS = 'done';
    const run = async (): Promise<Record<string, unknown>> => (done++, {});
    const seen = (): Observed => {
      if (outside === 'done') return { is: 'done', result: {} };
      if (outside === 'failed') return { is: 'failed', error: 'no' };
      if (outside === 'unknown') return { is: 'unknown', why: 'no answer' };
      return outside === 'carry_on' ? { is: 'carry_on', run } : { is: outside };
    };
    port.register(all<Doer>(() => run), all<Observer>(() => async () => seen()));
    for (const kind of EFFECTS) {
      for (const had of HISTORIES) {
        for (outside of Object.keys(SAYS) as (keyof typeof SAYS)[]) {
          const id = `${kind} ${had.join(' ')} ${outside}`;
          log.append(...had.map((phase) => ({ kind: 'effect' as const, ref: id, data: { kind, phase } })));
          done = 0;
          const first = await port.ask(kind, id, {});
          const second = await port.ask(kind, id, {});
          const [phase, times] = again(kind, had, mode, outside);
          expect([mode, id, first.phase, second.phase, done]).toEqual([mode, id, phase, phase, times]);
        }
      }
    }
    await log.close();
  }
});

test('every kind, killed between asked and the result: looked up and done once; only what does no harm twice is done again', { timeout: SPAWN_TIMEOUT }, async () => {
  const dir = makeTemp('factory-port-');
  const file = (f: string): string => new URL(f, import.meta.url).href;
  const script = `import { appendFileSync } from 'node:fs';
    const { EventLog } = await import('${file('../state/log.ts')}'); const { EffectPort } = await import('${file('./port.ts')}');
    const port = new EffectPort(new EventLog('${dir}/log.db', { now: () => new Date().toISOString() }), 'live');
    for (const kind of ${JSON.stringify(EFFECTS)}) {
      port.register({ [kind]: () => { appendFileSync('${dir}/did.' + kind, 'x'); return new Promise(() => setInterval(() => 0, 1000)); } });
      void port.ask(kind, kind, {});
    }`;
  const child = spawn(process.execPath, ['--import', file('../../../../tools/ts.mjs'), '--input-type=module', '-e', script], { stdio: 'inherit' });
  await waitFor(() => readdirSync(dir).filter((f) => f.startsWith('did.')).length === EFFECTS.length);
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await gone;

  const log = new EventLog(join(dir, 'log.db'), clock);
  const port = new EffectPort(log, 'live');
  const did = (kind: string): string => join(dir, `did.${kind}`);
  port.register(all<Doer>((k) => async () => (appendFileSync(did(k), 'x'), {})), all<Observer>((k) => async () => ({ is: existsSync(did(k)) ? 'done' : 'not_done', result: {} })));
  await port.settle();
  await port.settle();
  for (const kind of EFFECTS) {
    expect([kind, readFileSync(did(kind), 'utf8'), log.latest('effect', { ref: kind })?.data.phase]).toEqual([kind, REPEATABLE.has(kind) ? 'xx' : 'x', 'done']);
  }
  log.close();
});

test('not known is not failed: it stays open until the outside says, is never done again, and somebody hears of it', async () => {
  const log = open();
  let now = Date.now();
  const port = new EffectPort(log, 'live', () => new Date(now).toISOString());
  let did = 0;
  let seen: Observed = { is: 'unknown', why: 'no answer' };
  port.register({ 'pr.merge': async () => { did++; throw new Unsure('no answer to the merge'); } }, { 'pr.merge': async () => seen });
  expect((await port.ask('pr.merge', 'm', {})).phase).toBe('unsure');
  expect((await port.ask('pr.merge', 'm', {})).phase).toBe('unsure');
  seen = { is: 'running' };
  expect((await port.settle()).map((r) => r.phase)).toEqual(['unsure']);
  expect(log.events('message')).toEqual([]);
  now += 31 * 60_000;
  await port.settle();
  await port.settle();
  expect(log.events('message').map((m) => m.data.text)).toEqual([expect.stringContaining('It is not done again')]);
  seen = { is: 'not_done' };
  expect((await port.settle()).map((r) => r.phase)).toEqual(['not_done']);
  expect([did, await port.settle(), log.events('effect').map((e) => e.data.phase)]).toEqual([1, [], ['asked', 'unsure', 'not_done']]);
  log.close();
});

test('a lookup that never returns is let go and told, and the next one looks again', async () => {
  const log = open();
  log.append({ kind: 'effect', ref: 'm', data: { kind: 'pr.merge', phase: 'asked' } });
  const port = new EffectPort(log, 'live', clock.now, 100);
  let n = 0;
  port.register({}, { 'pr.merge': () => (++n === 1 ? new Promise<never>(() => undefined) : Promise.resolve({ is: 'done', result: {} })) });
  expect(await port.settle()).toMatchObject([{ phase: 'unsure', result: { why: expect.stringContaining('over its limit of 0.1 s') } }]);
  expect(log.events('self', { ref: 'stuck' }).map((e) => e.data.text)).toEqual([expect.stringMatching(/^effects\/pr\.merge: .*over its limit of 0\.1 s/)]);
  expect((await port.settle()).map((r) => r.phase)).toEqual(['done']);
  log.close();
});

// REQ-701: the round `effects` does not wait for what it carries, so the port tells of one that never returns
test('a doer that never returns is told and told again, is not done twice, and the next round carries the others', async () => {
  const log = open();
  log.append({ kind: 'effect', ref: 'hung', data: { kind: 'phone.push', phase: 'asked' } });
  const port = new EffectPort(log, 'live', clock.now, undefined, 100);
  let n = 0;
  port.register({ 'phone.push': () => (n++, new Promise<never>(() => undefined)), clean: async () => ({}) });
  void port.settle();
  await waitFor(() => log.events('self', { ref: 'stuck' }).length >= 2, 'told twice');
  expect(log.events('self', { ref: 'stuck' })[0]?.data.text).toBe('effects/phone.push: hung is at work over 0.1 s; it is not done a second time');
  log.append({ kind: 'effect', ref: 'next', data: { kind: 'clean', phase: 'asked' } });
  void port.settle();
  await waitFor(() => log.latest('effect', { ref: 'next' })?.data.phase !== 'asked', 'the other one is carried');
  expect(n).toBe(1);
  log.close();
});

test('what a copy holds of the live one is neither looked up nor done', async () => {
  const log = open();
  log.append({ kind: 'effect', ref: 'u', data: { kind: 'worktree.remove', phase: 'asked' } });
  const port = new EffectPort(log, 'withheld');
  port.register({ 'worktree.remove': () => Promise.reject(new Error('never')) });
  expect([await port.settle(), (await port.ask('worktree.remove', 'u', {})).phase, log.events('effect').length]).toEqual([[], 'unsure', 1]);
  log.close();
});
