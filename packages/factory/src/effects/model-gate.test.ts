import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { asQuota, asWake, guardModelStarts, workOnly } from './model-gate.ts';

test('codex may be asked for its limits, and nothing else is let through that way', { timeout: SPAWN_TIMEOUT }, () => {
  guardModelStarts();
  const run = (args: string[]) => asQuota(() => spawn('/nowhere/codex', args, { stdio: 'ignore' }).on('error', () => undefined));
  expect(() => run(['app-server'])).not.toThrow();
  expect(() => run(['exec', 'hello'])).toThrow('model gate');
  expect(() => spawn('/nowhere/codex', ['app-server'])).toThrow('model gate');
});

test('the unit of a coordinator turn starts, and nothing else comes through with it', { timeout: SPAWN_TIMEOUT }, () => {
  guardModelStarts();
  const run = (file: string, args: string[]) => spawn(file, args, { stdio: 'ignore' }).on('error', () => undefined);
  const unit = (name: string) => ['--user', `--unit=${name}`, '--', '/usr/bin/env', 'claude', '-p'];
  asWake('tiller-turn-1', () => {
    expect(() => workOnly('tiller-turn-1')).not.toThrow();
    expect(() => run('/nowhere/systemd-run', unit('tiller-turn-1'))).not.toThrow();
    expect(() => workOnly('tiller-turn-2')).toThrow('model gate');
    expect(() => run('/nowhere/systemd-run', unit('helper'))).toThrow('model gate');
    expect(() => run('/nowhere/claude', ['-p'])).toThrow('model gate');
  });
  // no other name makes a unit a turn
  asWake('helper', () => expect(() => workOnly('helper')).toThrow('model gate'));
  expect(() => workOnly('tiller-turn-1')).toThrow('model gate');
});
