import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkDesign } from './check.ts';

const root = resolve(process.argv[2] ?? process.cwd());
const problems = checkDesign(readFileSync(resolve(root, 'DESIGN.md'), 'utf8'), readFileSync(resolve(root, 'packages/ui/src/style/c34.css'), 'utf8'));
if (problems.length > 0) {
  for (const p of problems) console.error(`DESIGN.md: ${p}`);
  console.error(`\n${problems.length} design problem(s). Tokens and rules: DESIGN.md. CSS bindings: tools/design-check/src/bindings.ts`);
  process.exit(1);
}
console.log('design ok (lint clean, tokens equal CSS)');
