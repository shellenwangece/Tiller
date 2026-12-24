import { defineConfig } from 'vite';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { phoneApp } from './phone-app.ts';
import { SourceHash, UI_INPUTS } from '../factory/src/front/age.ts';

// The daemon serves dist/ at `/`; world sprites are copied from @tiller/world as /spr/.
// `pnpm --filter @tiller/ui dev` proxies the stream to a running daemon (TILLER_URL, default 127.0.0.1:7676).
const repo = fileURLToPath(new URL('../..', import.meta.url));
/** Leave the hash of the sources beside the bundle: the daemon says when the checkout has moved on (REQ-437). */
const stamp = () => {
  let source: string | undefined;
  let out = '';
  return {
    name: 'tiller-build-stamp',
    apply: 'build' as const,
    configResolved: (c: { root: string; build: { outDir: string } }) => void (out = resolve(c.root, c.build.outDir)),
    // taken before the sources are read: an edit during the build makes the bundle stale, never current
    buildStart: async () => void (source = await new SourceHash(repo, UI_INPUTS).read()),
    closeBundle: async () => writeFile(join(out, 'build.json'), `${JSON.stringify({ source })}\n`),
  };
};

export default defineConfig({
  plugins: [stamp(), phoneApp()],
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: fileURLToPath(new URL('../world/assets', import.meta.url)),
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      // phone.js is no page: `tiller readonly snapshot` loads it in Node and calls what it exports (REQ-537)
      input: { index: fileURLToPath(new URL('./index.html', import.meta.url)), phone: fileURLToPath(new URL('./src/readonly/phone.tsx', import.meta.url)) },
      preserveEntrySignatures: 'exports-only',
      output: { entryFileNames: (c) => (c.name === 'phone' ? 'phone.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: { proxy: { '/api': process.env.TILLER_URL ?? 'http://127.0.0.1:7676' } },
});
