import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { asQuota, guardModelStarts } from './model-gate.ts';

test('codex may be asked for its limits, and nothing else is let through that way', { timeout: SPAWN_TIMEOUT }, () => {
  guardModelStarts();
  const run = (args: string[]) => asQuota(() => spawn('/nowhere/codex', args, { stdio: 'ignore' }).on('error', () => undefined));
  expect(() => run(['app-server'])).not.toThrow();
  expect(() => run(['exec', 'hello'])).toThrow('model gate');
  expect(() => spawn('/nowhere/codex', ['app-server'])).toThrow('model gate');
});
