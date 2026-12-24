import { expect, test } from 'vitest';
import { baseRuns } from './landing.ts';

const M = 'a'.repeat(40);
const line = (n: number, more: object) => ({ at: `2026-12-23T0${n}:00:00.000Z`, branch: 'req-1-1', tip: 'b'.repeat(40), merged: M, verdict: 'green', ...more });

test('of the record of the landing tool, only what was checked on the base itself is a check of the base', () => {
  const got = baseRuns([line(1, {}), line(2, { verdict: 'red' }), line(3, { verdict: 'landed' }), line(4, { branch: 'main', verdict: 'red', ms: 61_000 }), line(5, { branch: 'main', verdict: 'daily', step: 'spec:model', result: 'red' }), line(6, { branch: 'main', verdict: 'daily', step: 'spec:model', result: 'unsettled' })], { id: 'local/tool', base: 'main' });
  expect(got).toEqual([
    { kind: 'run', ref: 'local/tool:2026-12-23T04:00:00.000Z', src: 'gate:local/tool:2026-12-23T04:00:00.000Z', at: '2026-12-23T04:00:00.000Z', data: { repo: 'local/tool', workflow: 'gate', branch: 'main', sha: M, state: 'red', what: 'check', seconds: 61 } },
    expect.objectContaining({ data: expect.objectContaining({ workflow: 'daily spec:model', state: 'red' }) }),
  ]);
});
