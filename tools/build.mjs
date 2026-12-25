// REQ-722: the server as plain JavaScript under .build/, at the same paths, for tools/built.mjs. The service runs that:
// tsx and its compiler in the running process cost memory. scripts/tiller makes it anew before every start.
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
// tsx's own compiler: it is there wherever the sources run
const { transformSync } = createRequire(createRequire(import.meta.url).resolve('tsx'))('esbuild');
rmSync(join(root, '.build'), { recursive: true, force: true }); // nothing of a file that is gone
for (const file of globSync('packages/{factory,upkeep,protocol}/src/**/*.ts', { cwd: root })) {
  if (file.endsWith('.test.ts')) continue;
  const out = join(root, '.build', file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, transformSync(readFileSync(join(root, file), 'utf8'), { loader: 'ts', format: 'esm', target: 'node24', sourcefile: file }).code);
}
