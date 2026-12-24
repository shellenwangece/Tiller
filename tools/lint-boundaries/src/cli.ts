import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { checkFile, type Violation } from './rules.ts';

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(p);
  }
}

const root = resolve(process.argv[2] ?? process.cwd());
const files: string[] = [];
walk(join(root, 'packages'), files);
const violations: Violation[] = [];
for (const f of files) {
  violations.push(...checkFile(relative(root, f).split('\\').join('/'), readFileSync(f, 'utf8')));
}
if (violations.length > 0) {
  for (const v of violations) console.error(`${v.file}:${v.line}  boundary rule "${v.rule}": ${v.message}`);
  console.error(`\n${violations.length} boundary violation(s). Rules: tools/lint-boundaries/src/rules.ts`);
  process.exit(1);
}
console.log(`boundaries ok (${files.length} files)`);
