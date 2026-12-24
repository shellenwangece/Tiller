// Dead-code gate. Runs knip, fails on findings that are not in baseline.json. `--update` rewrites the baseline.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedFindings, keysOf, newFindings } from './diff.ts';

const here = dirname(fileURLToPath(import.meta.url));
const baselinePath = join(here, '..', 'baseline.json');
const root = join(here, '..', '..', '..');

// pnpm and knip would wait for the disk of the temp folder before they begin: node's compile cache lies there (REQ-507)
const run = spawnSync('pnpm', ['exec', 'knip', '--no-progress', '--reporter', 'json'], { cwd: root, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const start = run.stdout.indexOf('{');
if (start < 0) {
  console.error(run.stderr || run.stdout || 'knip printed nothing');
  process.exit(2);
}
const current = keysOf(JSON.parse(run.stdout.slice(start)));

if (process.argv.includes('--update')) {
  writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
  console.log(`knip baseline written: ${current.length} findings`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as string[];
const added = newFindings(current, baseline);
const fixed = fixedFindings(current, baseline);
if (added.length > 0) {
  for (const k of added) console.error(`knip: new finding ${k.split('|').join('  ')}`);
  console.error(`\n${added.length} new dead-code finding(s). Remove the code, or (decided keep) run: pnpm knip:update`);
  process.exit(1);
}
if (fixed.length > 0) console.log(`knip: ${fixed.length} baseline entries no longer fire; run pnpm knip:update to shrink the baseline`);
console.log(`knip ok (${current.length} baselined findings, none new)`);
