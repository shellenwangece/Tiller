import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { EventLog } from '../state/log.ts';
import { EffectPort } from './port.ts';

const clock = { now: () => new Date().toISOString() };

test('what was asked is on the disk before it is done; when it cannot get there, nothing is done', async () => {
  const log = new EventLog(join(makeTemp('factory-port-'), 'log.db'), clock);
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

test('killed between asked and done: the next Tiller does not do it a second time', { timeout: SPAWN_TIMEOUT }, async () => {
  const dir = makeTemp('factory-port-');
  const file = (f: string): string => new URL(f, import.meta.url).href;
  const script = `import { appendFileSync } from 'node:fs';
    const { EventLog } = await import('${file('../state/log.ts')}'); const { EffectPort } = await import('${file('./port.ts')}');
    const port = new EffectPort(new EventLog('${dir}/log.db', { now: () => new Date().toISOString() }), 'live');
    port.register({ clean: () => { appendFileSync('${dir}/did', 'x'); return new Promise(() => setInterval(() => 0, 1000)); } });
    void port.ask('clean', 'c1', {});`;
  const child = spawn(process.execPath, ['--import', file('../../../../tools/ts.mjs'), '--input-type=module', '-e', script], { stdio: 'inherit' });
  await waitFor(() => existsSync(join(dir, 'did')));
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await gone;
  const log = new EventLog(join(dir, 'log.db'), clock);
  const port = new EffectPort(log, 'live');
  port.register({ clean: async () => (appendFileSync(join(dir, 'did'), 'x'), {}) });
  expect(await port.ask('clean', 'c1', {})).toMatchObject({ phase: 'failed', result: { error: expect.stringContaining('Tiller ended') } });
  expect(readFileSync(join(dir, 'did'), 'utf8')).toBe('x');
  expect(log.events('effect').map((e) => e.data.phase)).toEqual(['asked', 'failed']);
  log.close();
});
