import { describe, expect, test } from 'vitest';
import { applyPatch, diff } from './patch.ts';

const rnd = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
function randomDoc(r: () => number, depth = 0): unknown {
  const x = r();
  if (depth > 3 || x < 0.3) return x < 0.1 ? null : x < 0.2 ? Math.round(r() * 100) : `s${Math.round(r() * 5)}`;
  if (x < 0.6) return Array.from({ length: Math.floor(r() * 4) }, () => randomDoc(r, depth + 1));
  const o: Record<string, unknown> = {};
  for (let i = 0; i < Math.floor(r() * 5); i++) o[['a', 'b/c', 'd~e', 'f', 'g'][Math.floor(r() * 5)] as string] = randomDoc(r, depth + 1);
  return o;
}

describe('json patch', () => {
  test('apply(a, diff(a, b)) equals b for random documents', () => {
    const r = rnd(7);
    for (let i = 0; i < 500; i++) {
      const a = { v: randomDoc(r) };
      const b = { v: randomDoc(r) };
      expect(applyPatch(a, diff(a, b))).toEqual(b);
    }
  });
  test('equal documents give no ops; apply does not change its input', () => {
    const a = { x: [1, { y: 2 }] };
    expect(diff(a, JSON.parse(JSON.stringify(a)))).toEqual([]);
    const ops = diff(a, { x: [1, { y: 3 }] });
    expect(ops).toEqual([{ op: 'replace', path: '/x/1/y', value: 3 }]);
    applyPatch(a, ops);
    expect(a.x[1]).toEqual({ y: 2 });
  });
  test('a missing path throws', () => {
    expect(() => applyPatch({}, [{ op: 'replace', path: '/a/b', value: 1 }])).toThrow(/not found/);
  });
});
