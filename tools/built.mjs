// `node --import <this file> FILE.ts`: runs what tools/build.mjs made, without tsx. A module keeps the URL of its source,
// so paths relative to it and threads it starts work as before. What was not built, plain Node runs by itself.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// glibc has read these as this process began (scripts/tiller); what the service starts is not to be held to them
for (const name of ['MALLOC_ARENA_MAX', 'MALLOC_TRIM_THRESHOLD_', 'MALLOC_MMAP_THRESHOLD_']) delete process.env[name];

const root = new URL('../', import.meta.url).href;
registerHooks({
  load(url, context, next) {
    if (!url.startsWith(root) || !url.endsWith('.ts') || url.includes('/node_modules/')) return next(url, context);
    const made = new URL(`.build/${url.slice(root.length)}`, root);
    return existsSync(made) ? { format: 'module', source: readFileSync(made), shortCircuit: true } : next(url, context);
  },
});
