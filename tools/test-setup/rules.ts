// Vitest setup file (REQ-418), rules checked while the tests run:
// - a test that starts a process has SPAWN_TIMEOUT, a test that starts none does not. The first fix gave the long limit
//   to whole files by hand and hit the wrong tests;
// - a test has one of the two limits, however its file wrote another one (own-limits.ts reads the source);
// - no test calls a guarded command (guard.ts).
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { afterEach, beforeEach } from 'vitest';
import { takeGuardHits } from './guard.ts';
import { SPAWN_TIMEOUT, TEST_TIMEOUT } from './timeouts.ts';

type AnyFn = (this: unknown, ...a: unknown[]) => unknown;
const cp = createRequire(import.meta.url)('node:child_process') as Record<string, AnyFn> & { ChildProcess: { prototype: Record<string, AnyFn> } };

let started = 0;
const count = (o: Record<string, AnyFn>, name: string): void => {
  const real = o[name] as AnyFn;
  o[name] = function (...a) {
    started++;
    return real.apply(this, a);
  };
};
count(cp.ChildProcess.prototype, 'spawn'); // under spawn, execFile, exec and fork
for (const name of ['spawnSync', 'execFileSync', 'execSync']) count(cp, name);
syncBuiltinESMExports(); // `import { spawnSync } from 'node:child_process'` sees the counters

beforeEach(() => {
  started = 0;
});
afterEach(({ task }) => {
  const hits = takeGuardHits();
  if (hits.length > 0) throw new Error(`a test must not run the real ${hits.join(' | ')}: use a fake (tools/test-setup/guard.ts)`);
  if (task.result?.state === 'fail') return;
  if (task.timeout !== TEST_TIMEOUT && task.timeout !== SPAWN_TIMEOUT) throw new Error(`this test has a limit of its own, ${task.timeout} ms: use one of tools/test-setup/timeouts.ts`);
  const long = task.timeout === SPAWN_TIMEOUT;
  if (started > 0 && !long) throw new Error(`this test started ${started} process(es): give it { timeout: SPAWN_TIMEOUT } (tools/test-setup/timeouts.ts)`);
  if (started === 0 && long) throw new Error('this test started no process: drop SPAWN_TIMEOUT, the default limit is enough');
});
