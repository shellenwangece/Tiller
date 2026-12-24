// "看不出" is for a reading that failed. A value that simply does not exist says so instead. A new use has to be added here,
// with the failed reading it stands for.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const src = join(import.meta.dirname, '..');

test('every "看不出" in the pages stands for a failed reading', () => {
  const uses: Record<string, number> = {};
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(f) || /\.test\.|i18n\.ts$/.test(f)) continue;
    const n = readFileSync(join(src, f), 'utf8').split('看不出').length - 1;
    if (n) uses[f] = n;
  }
  // jobs.ts: unreadable process (kind unknown, slot, card), start time not said (run, wait), CPU not read; Drawer.tsx: unreadable process
  expect(uses).toEqual({ 'factory/Drawer.tsx': 1, 'room/jobs.ts': 6 });
});
