// Vitest globalSetup (REQ-374): a run that leaves a `tiller-*` directory behind in /tmp or /dev/shm fails.
// Test dirs belong in the run root of `temp-root.ts`, which is removed when the worker ends. Named screenshot
// Only one's own counts (REQ-576): a folder that a process of somebody else uses is theirs, and while other tests run on the machine, a new folder may be theirs, so it is named and not red.
// output folders (`tiller-*-shots`) are deliberate and ignored. Set TILLER_ALLOW_TMP_LEFTOVERS=1 to skip the check.
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { leftovers, otherRuns, usedByOther } from './temp-root.ts';

const bases = (): string[] => [...new Set(['/tmp', '/dev/shm', process.env.TILLER_TEST_BASE_TMP ?? tmpdir()])];
const left = (): string[] => bases().flatMap((b) => leftovers(b).filter((n) => !/-shots$/.test(n)).map((n) => `${b}/${n}`));
let before = new Set<string>();
let others = false;

export function setup(): void {
  before = new Set(left());
  others = otherRuns(bases()).length > 0;
}

export async function teardown(): Promise<void> {
  if (process.env.TILLER_ALLOW_TMP_LEFTOVERS) return;
  let added = left().filter((p) => !before.has(p));
  // a leak stays; the working folder of somebody else's command goes when that ends, or a process of theirs names it
  for (let i = 0; i < 10 && added.length > 0; i++) {
    added = added.filter((p) => existsSync(p) && !usedByOther(p));
    if (added.length > 0) await new Promise((r) => setTimeout(r, 300));
  }
  if (added.length === 0) return;
  const what = added.slice(0, 5).join(', ');
  if (others || otherRuns(bases()).length > 0) return console.warn(`new tiller-* temp dir(s), perhaps of other tests that ran meanwhile: ${what}`);
  throw new Error(`tests left ${added.length} tiller-* temp dir(s): ${what}. Make temp dirs with makeTemp (tools/test-setup/temp-root.ts).`);
}
