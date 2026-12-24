// `pnpm size [REV]`: lines and characters per function against the budget of the rework (REQ-594), of the working tree or of a commit.
// `--max N` fails when the total is above N; `--strict` fails when a function is above its budget. Characters are shown so that
// long lines cannot hide growth.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { counts, FUNCTIONS, sizes, type Size } from './functions.ts';

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { max: { type: 'string' }, strict: { type: 'boolean' } } });
const git = (...a: string[]): string => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const rev = positionals[0];
const paths = (rev ? git('ls-tree', '-r', '--name-only', rev) : git('ls-files')).split('\n').filter(counts);
const now = sizes(paths.flatMap((path) => {
  try {
    return [{ path, text: rev ? git('show', `${rev}:${path}`) : readFileSync(path, 'utf8') }];
  } catch {
    return []; // removed, not committed yet
  }
}));
const row = (name: string, was: number, s: Size, budget: number) => `${name.padEnd(46)}${String(was).padStart(8)}${String(s.lines).padStart(8)}${String(budget).padStart(8)}${String(s.chars).padStart(11)}${(s.lines ? s.chars / s.lines : 0).toFixed(0).padStart(6)}${s.lines > budget ? '  over' : ''}`;
console.log(`${''.padEnd(46)}${'before'.padStart(8)}${'now'.padStart(8)}${'budget'.padStart(8)}${'characters'.padStart(11)}${'/line'.padStart(6)}`);
const sum = (f: (s: Size) => number) => [...now.values()].reduce((n, s) => n + f(s), 0);
for (const f of FUNCTIONS) console.log(row(f.name, f.was, now.get(f.name) as Size, f.budget));
const total = { files: sum((s) => s.files), lines: sum((s) => s.lines), chars: sum((s) => s.chars) };
console.log(row('total', FUNCTIONS.reduce((n, f) => n + f.was, 0), total, FUNCTIONS.reduce((n, f) => n + f.budget, 0)));
if (o.max && total.lines > Number(o.max)) {
  console.error(`${total.lines} lines, the limit of this step is ${o.max}`);
  process.exitCode = 1;
}
if (o.strict && FUNCTIONS.some((f) => (now.get(f.name) as Size).lines > f.budget)) process.exitCode = 1;
