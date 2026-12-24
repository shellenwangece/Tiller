import { expect, test } from 'vitest';
import { PACKAGE } from './index.ts';

test('ui package loads', () => {
  expect(PACKAGE).toBe('ui');
});
