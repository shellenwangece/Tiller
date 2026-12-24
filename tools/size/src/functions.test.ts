import { expect, test } from 'vitest';
import { counts, functionOf, sizes } from './functions.ts';

test('what counts as source, and where a file belongs', () => {
  expect(['packages/factory/src/state/states.ts', 'packages/ui/src/style/c34.css'].map(counts)).toEqual([true, true]);
  expect(['packages/factory/src/state/states.test.ts', 'packages/ui/src/readout/fixtures.ts', 'tools/size/src/cli.ts', 'docs/a.md'].map(counts)).toEqual([false, false, false, false]);
  expect(functionOf('packages/factory/src/front/goals.ts').name).toBe('goals');
  expect(functionOf('packages/world/src/world.ts').name).toBe('factory drawing, trucks, rocket');
});
test('lines and characters per function', () => {
  const s = sizes([{ path: 'packages/factory/src/goals/a.ts', text: 'one\ntwo\n' }, { path: 'packages/factory/src/goals/b.ts', text: 'x' }, { path: 'packages/factory/src/goals/b.test.ts', text: 'x\n' }]);
  expect(s.get('goals')).toEqual({ files: 2, lines: 3, chars: 9 });
});
