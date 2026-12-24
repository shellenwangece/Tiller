import { describe, expect, it } from 'vitest';
import { fixedFindings, keysOf, newFindings } from './diff.ts';

describe('knip baseline diff', () => {
  const report = {
    issues: [
      { file: 'a.ts', exports: [{ name: 'x' }], types: [{ name: 'T' }] },
      { file: 'b.ts', files: [{ name: 'b.ts' }] },
      { file: 'package.json', devDependencies: [{ name: 'zod' }] },
    ],
  };
  it('makes one stable key per finding', () => {
    expect(keysOf(report)).toEqual(['devDependencies|package.json|zod', 'exports|a.ts|x', 'files|b.ts|', 'types|a.ts|T']);
  });
  it('flags only findings that are not in the baseline', () => {
    const keys = keysOf(report);
    expect(newFindings(keys, keys)).toEqual([]);
    expect(newFindings([...keys, 'exports|c.ts|y'], keys)).toEqual(['exports|c.ts|y']);
  });
  it('lists baseline entries that no longer fire', () => {
    expect(fixedFindings(['exports|a.ts|x'], ['exports|a.ts|x', 'exports|c.ts|y'])).toEqual(['exports|c.ts|y']);
  });
});
