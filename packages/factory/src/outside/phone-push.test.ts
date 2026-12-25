import { describe, expect, test } from 'vitest';
import { phonePush } from './phone-push.ts';
import type { run } from './read.ts';

const NOW = Date.UTC(2026, 0, 2, 12);
const stamp = (secondsAgo: number): string => `@${NOW / 1000 - secondsAgo}`;
const says = (p: Record<string, string>): typeof run => async () => ({ code: 0, err: '', out: Object.entries({ LoadState: 'loaded', ActiveState: 'inactive', Result: 'success', ...p }).map(([k, v]) => `${k}=${v}\n`).join('') });
const ok = async (p: Record<string, string>): Promise<boolean | undefined> => {
  const [e] = await phonePush('u.service', says(p), NOW);
  return e && (e.data as { ok: boolean }).ok;
};

describe('REQ-723: what systemd says of the push', () => {
  test.each([
    ['the last run ended well just now', { ExecMainExitTimestamp: stamp(20) }, true],
    ['the last run failed', { ActiveState: 'failed', Result: 'exit-code', ExecMainExitTimestamp: stamp(20) }, false],
    ['no run for minutes: the timer stopped', { ExecMainExitTimestamp: stamp(300) }, false],
    ['never ran', { ExecMainExitTimestamp: '' }, false],
    ['a run hangs', { ActiveState: 'activating', InactiveExitTimestamp: stamp(300) }, false],
    ['a run is under way', { ActiveState: 'activating', InactiveExitTimestamp: stamp(5) }, undefined],
    ['there is no such unit here', { LoadState: 'not-found' }, undefined],
  ])('%s', async (_name, p, expected) => {
    expect(await ok(p)).toBe(expected);
  });
});
