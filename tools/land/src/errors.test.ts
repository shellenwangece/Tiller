import { expect, test } from 'vitest';
import { firstErrors } from './errors.ts';

test('a type error is named, pnpm repeating it is not', () => {
  const line = `packages/a/src/b.ts(16,10): error TS2459: Module '"./c.ts"' declares 'd' locally, but it is not exported.`;
  expect(firstErrors(`$ pnpm lint && pnpm typecheck\nknip ok\n$ tsc --noEmit\n${line}\n[ELIFECYCLE] Command failed with exit code 1.\n`)).toEqual([line]);
});

test('a failed test comes with its error', () => {
  expect(firstErrors('packages/a test:  FAIL  src/a.test.ts > adds\npackages/a test: AssertionError: expected 1 to be 2\npackages/a test:  Test Files  1 failed\nError: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL')).toEqual([
    'packages/a: src/a.test.ts > adds',
    'packages/a test:  FAIL  src/a.test.ts > adds',
    'packages/a test: AssertionError: expected 1 to be 2',
  ]);
});

test('a check of our own says what it found, not only how many', () => {
  expect(firstErrors('knip: new finding exports  a.ts  x\n\n1 new dead-code finding(s). Remove the code\n[ELIFECYCLE] Command failed with exit code 1.\n')).toContain('knip: new finding exports  a.ts  x');
  expect(firstErrors('packages/a.ts:3  boundary rule "pure": no Date.now\n\n1 boundary violation(s).')).toContain('packages/a.ts:3  boundary rule "pure": no Date.now');
  expect(firstErrors(JSON.stringify({ violations: [{ file: 'a.ts', line: 3, rule: 'llm-import', match: 'x' }] }, null, 1) + '\nFAIL')).toEqual(['a.ts:3  llm-import']);
});
