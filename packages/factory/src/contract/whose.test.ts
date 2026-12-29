// Whose card a session is, looked up by folder, against the plain words of the rule.
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { cardOfSession, type LeaseRow } from './whose.ts';

const plain = (leases: LeaseRow[]) => (ref: string, cwd: string, began: string): string | undefined => {
  const agent = leases.findLast((l) => l.role === 'build' && l.ref === `agent:${ref.slice(ref.lastIndexOf('/') + 1)}`);
  const here = leases.filter((l) => l.folder && (cwd === l.folder || cwd.startsWith(`${l.folder}/`)));
  return (agent ?? here.findLast((l) => l.at <= began) ?? here[0])?.card;
};
const folder = fc.constantFrom('', '/w', '/w/a', '/w/a/b', '/w/ab', '/', 'w');
const at = fc.integer({ min: 1, max: 6 }).map((n) => `2026-01-0${n}T00:00:00.000Z`);
const lease = fc.record({ card: fc.constantFrom('A-1', 'A-2', 'A-3'), ref: fc.constantFrom('x', 'agent:s1', 'agent:s2'), at, role: fc.constantFrom('build', 'verify'), folder }) as unknown as fc.Arbitrary<LeaseRow>;

test('a session is of the last lease of its folder that began before it, or of the first one there', () => {
  fc.assert(fc.property(fc.array(lease, { maxLength: 8 }), fc.constantFrom('s1', 'p/s2', 's3'), fc.oneof(folder, fc.constant('/w/a/b/c'), fc.constant('/w/')), at, (leases, ref, cwd, began) => {
    expect(cardOfSession(leases)(ref, cwd, began)).toBe(plain(leases)(ref, cwd, began));
  }), { seed: 20261229, numRuns: 2000 });
});
