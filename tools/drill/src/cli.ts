// `pnpm drill [NAME...]`: the fault drills of the bar, one after the other, each on a stage of its own. Exit 0: all held.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { Bench } from './bench.ts';
import { DRILLS } from './drills.ts';

const [names, keep] = [process.argv.slice(2).filter((a) => !a.startsWith('--')), process.argv.find((a) => a.startsWith('--keep='))?.slice(7)];
const unknown = names.filter((n) => !DRILLS[n]);
if (unknown.length) throw new Error(`no such drill: ${unknown.join(', ')}; there are ${Object.keys(DRILLS).join(', ')}`);
let failed = 0;
let now: Bench | undefined;
// an error of the stage itself must leave no Tiller and no agent behind
for (const e of ['uncaughtException', 'unhandledRejection', 'SIGTERM', 'SIGINT'] as const) process.once(e, (why: unknown) => void (now?.close() ?? Promise.resolve()).finally(() => (console.log(`the stage broke: ${why instanceof Error ? why.stack : String(why)}`), process.exit(2))));
for (const [name, d] of Object.entries(DRILLS).filter(([n]) => !names.length || names.includes(n))) {
  const b = (now = new Bench(d.small));
  const t0 = performance.now();
  try {
    await b.github(true);
    await b.up();
    await d.run(b);
  } catch (e) {
    b.check('the drill ran to its end', false, e instanceof Error ? (e.stack ?? e.message) : String(e));
  }
  const bad = b.checks.filter((c) => !c.ok);
  failed += bad.length ? 1 : 0;
  console.log(`${bad.length ? 'FAIL' : 'PASS'} ${name}: ${d.what} (${Math.round((performance.now() - t0) / 1000)} s, ${b.checks.length} checks)`);
  for (const c of bad) console.log(`  not held: ${c.what}\n    ${c.saw.slice(0, 1200)}`);
  if (bad.length) {
    try {
      for (const r of b.all(`SELECT at, kind, card, ref, data FROM event WHERE kind NOT IN ('field', 'reading') ORDER BY seq DESC LIMIT 25`).reverse()) console.log(`    ${String(r.at).slice(11, 23)} ${r.kind} ${r.card} ${r.ref} ${String(r.data).slice(0, 260)}`);
    } catch (e) {
      console.log(`    the log cannot be read: ${String(e)}`);
    }
    console.log(`    --- its own words:\n${b.log().split('\n').slice(-25).map((l) => `    ${l.slice(0, 300)}`).join('\n')}`);
    if (keep) {
      mkdirSync(keep, { recursive: true });
      execFileSync('cp', ['-a', b.root, `${keep}/${name}-${Date.now()}`]);
    }
  }
  await b.close().catch((e: unknown) => console.log(`  the stage did not close: ${String(e)}`));
}
process.exit(failed ? 1 : 0);
