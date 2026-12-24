import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { cardOf, ciKind, commandKind } from './job-kind.ts';
import { heavySlots } from './machines.ts';

test('a command and a CI job are told apart by what they do', () => {
  expect(['npm test', 'pnpm check', 'pnpm --filter @tiller/ui test', 'npx vitest run', 'scripts/test.sh', 'npx tsc --noEmit', 'npm run build', './gradlew assembleRelease', 'npx playwright test', 'biome check .', 'sleep 5'].map(commandKind))
    .toEqual(['test', 'test', 'test', 'test', 'test', 'typecheck', 'build', 'build', 'e2e', 'lint', 'other']);
  expect(['scripts/accept-run.sh e2e/room.mjs', 'node ./e2e/room'].map(commandKind)).toEqual(['e2e', 'e2e']);
  expect(['CI unit tests', 'Deploy test site deploy', 'E2E nightly all', 'CI typecheck', 'Phone build apk', 'Docs spelling'].map(ciKind)).toEqual(['test', 'deploy', 'e2e', 'typecheck', 'build', 'other']);
});

test('a card is read from a folder or branch named after it, else it is not known', () => {
  expect(['req-656-1', 'fix/inc-286-backoff', 'e2e-176-1', 'REQ-474.8', 'run-3066324-1', 'main', 'utf8', 'ui'].map(cardOf)).toEqual(['REQ-656', 'INC-286', 'E2E-176', 'REQ-474', undefined, undefined, undefined, undefined]);
});

test('a slot in use says what its heavy call runs and on which card, never the command', () => {
  const root = makeTemp('jobs-');
  const slots = join(root, 'slots');
  const proc = join(root, 'proc');
  const own = String(process.pid);
  mkdirSync(slots);
  mkdirSync(join(proc, own), { recursive: true });
  mkdirSync(join(root, 'worktrees', 'req-12-1', 'packages'), { recursive: true });
  writeFileSync(join(slots, 'slot.1.lock'), '');
  writeFileSync(join(slots, 'slot.2.lock'), '');
  writeFileSync(join(slots, 'slot.2.meta'), `pid=${own}\nstart=1800000000\n`);
  writeFileSync(join(proc, own, 'cmdline'), 'bash\0/home/x/.local/bin/heavy\0npx\0vitest\0--secret=1\0');
  symlinkSync(join(root, 'worktrees', 'req-12-1', 'packages'), join(proc, own, 'cwd'));
  expect(heavySlots(slots, proc)).toEqual({ heavy_used: 1, heavy_total: 2, heavy_queued: 0, 'heavy_job:2:test:REQ-12': 1800000000 });
  expect(['pnpm lint', 'pnpm e2e', 'pnpm --filter web e2e:nightly'].map(commandKind)).toEqual(['lint', 'e2e', 'e2e']);
});
