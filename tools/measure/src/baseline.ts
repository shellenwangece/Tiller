// REQ-706: the baseline every change of the architecture is held against. `pnpm baseline` makes the fixed datasets (data.ts),
// replays each one many times and holds the digests together, then measures what the parts cost on it (workload.ts).
//   --only NAME,NAME   some datasets          --replays N   how often each is replayed (100)
//   --jobs N           replays at once (4)    --dir DIR     where the logs lie while it runs; on a disk, not in RAM
//   --json FILE        keep the numbers       --against FILE  show them beside numbers kept before
// Exit code 1: two replays of one dataset are not the same, or a digest is not that of `--against`.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { recorded } from '../../../packages/factory/src/state/log.ts';
import { replay } from '../../../packages/factory/src/state/replay.ts';
import { DATASETS, writeDataset, type Dataset } from './data.ts';
import { workload, type Phase, type Workload } from './workload.ts';

type Result = Workload & { name: string; cards: number; events: number; replays: number; digests: string[]; replay_ms: number };
type Kept = { node: string; cpu: string; datasets: Result[] };

const root = join(import.meta.dirname, '../../..');
const run = promisify(execFile);
/** This file again, in a process of its own; its last line is the answer. */
async function child<T>(...args: string[]): Promise<T> {
  const { stdout } = await run(process.execPath, ['--max-semi-space-size=8', '--import', join(root, 'tools/ts.mjs'), join(import.meta.dirname, 'baseline.ts'), ...args], { maxBuffer: 64e6 });
  return JSON.parse(stdout.trimEnd().split('\n').at(-1) as string) as T;
}

/** Each of `count` replays reads the same rows. */
function digests(file: string, count: number): string[] {
  const rows = recorded(file);
  return Array.from({ length: count }, () => replay(rows, { steps: 10, check: false }).digest);
}

async function measure(d: Dataset, dir: string, replays: number, jobs: number): Promise<Result> {
  const file = join(dir, `${d.name}.db`);
  const events = writeDataset(file, d);
  const at = performance.now();
  // shares that differ by one at most
  const processes = Math.min(jobs, replays);
  const shares = Array.from({ length: processes }, (_, i) => Math.floor((replays + i) / processes));
  const found = (await Promise.all(shares.map((n) => child<string[]>('replays', file, String(n))))).flat();
  const replayMs = Math.round(performance.now() - at);
  const measured = await child<Workload>('workload', file);
  return { name: d.name, cards: d.cards, events, replays: found.length, digests: [...new Set(found)], replay_ms: replayMs, ...measured };
}

/** The numbers of one phase that are compared, with their units. */
const COLUMNS: [keyof Phase, string][] = [['wall_ms', 'wall ms'], ['cpu_ms', 'CPU ms'], ['sql', 'SQL'], ['loop_delay_max_ms', 'loop delay ms'], ['disk_write_bytes', 'disk bytes'], ['written_chars', 'written chars'], ['rss_mb', 'RSS MB']];

function report(now: Kept, before: Kept | undefined): void {
  const beside = (value: number | string, was: number | string | undefined): string => (was === undefined ? String(value) : `${value} (was ${was})`);
  console.log(`\nnode ${now.node}, ${now.cpu}${before ? `; against node ${before.node}, ${before.cpu}` : ''}`);
  for (const r of now.datasets) {
    const old = before?.datasets.find((x) => x.name === r.name);
    console.log(`\n### ${r.name}: ${r.cards} cards, ${r.events} events`);
    console.log(`replays: ${r.replays}, ${r.digests.length === 1 ? `all the same, digest ${r.digests[0]}` : `NOT THE SAME: ${r.digests.join(' ')}`}, ${r.replay_ms} ms`);
    console.log(`decisions ${beside(r.decisions, old?.decisions)}; peak RSS MB ${beside(r.rss_peak_mb, old?.rss_peak_mb)}; log bytes ${beside(r.log_bytes, old?.log_bytes)}\n`);
    console.log(`| phase | ${COLUMNS.map(([, title]) => title).join(' | ')} |`);
    console.log(`|---|${COLUMNS.map(() => '---:|').join('')}`);
    for (const [name, p] of Object.entries(r.phases)) console.log(`| ${name} | ${COLUMNS.map(([key]) => beside(p[key], old?.phases[name]?.[key])).join(' | ')} |`);
  }
}

async function main(args: string[]): Promise<number> {
  const { values: o } = parseArgs({ args, options: { only: { type: 'string' }, replays: { type: 'string', default: '100' }, jobs: { type: 'string' }, dir: { type: 'string' }, json: { type: 'string' }, against: { type: 'string' } } });
  const names = o.only?.split(',');
  const unknown = names?.filter((n) => !DATASETS.some((d) => d.name === n)) ?? [];
  const replays = Number(o.replays);
  const jobs = Number(o.jobs ?? Math.min(4, availableParallelism()));
  if (unknown.length || !(replays >= 1) || !(jobs >= 1)) {
    console.error(`usage: pnpm baseline [--only ${DATASETS.map((d) => d.name).join(',')}] [--replays N] [--jobs N] [--dir DIR] [--json FILE] [--against FILE]`);
    return 2;
  }
  const before = o.against ? (JSON.parse(readFileSync(o.against, 'utf8')) as Kept) : undefined;
  const base = o.dir ?? join(root, 'node_modules/.cache');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'tiller-baseline-'));
  const now: Kept = { node: process.version, cpu: `${availableParallelism()} x ${cpus()[0]?.model ?? 'unknown'}`, datasets: [] };
  try {
    for (const d of DATASETS.filter((x) => !names || names.includes(x.name))) {
      console.error(`baseline: ${d.name}`);
      now.datasets.push(await measure(d, dir, replays, jobs));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  report(now, before);
  if (o.json) writeFileSync(o.json, `${JSON.stringify(now, null, 2)}\n`);
  const changed = now.datasets.filter((r) => {
    const old = before?.datasets.find((x) => x.name === r.name);
    return r.digests.length !== 1 || (old && (old.digests[0] !== r.digests[0] || old.decisions !== r.decisions));
  });
  if (changed.length) console.error(`\nnot the same answers: ${changed.map((r) => r.name).join(', ')}`);
  return changed.length ? 1 : 0;
}

const [mode, file, count] = process.argv.slice(2);
if (mode === 'replays') console.log(JSON.stringify(digests(file as string, Number(count))));
else if (mode === 'workload') console.log(JSON.stringify(await workload(file as string)));
else process.exitCode = await main(process.argv.slice(2));
