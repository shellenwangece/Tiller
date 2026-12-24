// The vitest config of every package and tool. Each has a one-line `vitest.config.ts` that re-exports this one.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { TEST_TIMEOUT } from './timeouts.ts';

const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));

export default defineConfig({
  test: {
    testTimeout: TEST_TIMEOUT,
    hookTimeout: TEST_TIMEOUT,
    teardownTimeout: TEST_TIMEOUT,
    // tmpfs: temp dirs on RAM and the command guard; rules: which of the two limits a test has, no guarded command
    setupFiles: [here('./tmpfs.ts'), here('./rules.ts')],
    globalSetup: [here('./leak-guard.ts')],
  },
});
