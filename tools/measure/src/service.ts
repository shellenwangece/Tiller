// REQ-709, REQ-722: the memory of the whole service (main.ts + makers.ts and every process it starts) on a made-up log of
// 1000 cards and no repositories, up to the first views and on until every round has run. `node ... service.ts <events>
// <home folder> [user home]`; prints one JSON line. The service is a child of this process, which only watches and does not
// count. The log is written by the service's process, so that counts too. Without a user home the service gets an empty one:
// the reading process reads what the AI tools wrote there, which is not part of a log's size. Linux only.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readServing } from '../../../packages/factory/src/front/home.ts';
import { start } from '../../../packages/factory/src/main.ts';
import { makers } from '../../../packages/factory/src/makers.ts';
import { writeDataset } from './data.ts';

const [events, home, user] = process.argv.slice(2) as [string, string, string?];

async function serve(): Promise<void> {
  const dir = join(home, 'factories/f1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ factory: 'demo', timezone: 'UTC', drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, repos: [], tools: [] }));
  writeDataset(join(dir, 'log.db'), { name: 'service', cards: 1000, events: Number(events) });

  const peak = () => Math.round(process.resourceUsage().maxRSS / 1024);
  const written = peak();
  const began = Date.now();
  const service = await start({ home, factory: { id: 'f1', name: 'demo', dir }, port: 0, version: 'measure', makers });
  await service.ready;
  const ready = peak();
  const health = (await fetch(`${service.url}/api/health`, { headers: { authorization: `Bearer ${readServing(home)?.control_secret}` } })).status;
  while (!service.caughtUp) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 40_000));
  const mib = peak();
  const now = Math.round(process.memoryUsage.rss() / 1048576);
  await service.close();
  console.log(JSON.stringify({ health, seconds: Math.round((Date.now() - began) / 1000), written, ready, mib, now }));
  process.exit(0);
}

/** A process and all below it; one that ended in between is left out. */
function tree(pid: number): number[] {
  try {
    const below = readdirSync(`/proc/${pid}/task`).flatMap((t) => readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').split(' ').filter(Boolean));
    return [pid, ...below.flatMap((c) => tree(Number(c)))];
  } catch {
    return [];
  }
}

/** Name, and in KiB: resident, the part shared with another process, the part its own. */
function memory(pid: number): { name: string; rss: number; shared: number; own: number } | undefined {
  try {
    const text = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
    const kib = (key: string): number => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    const name = (args.findLast((a) => a.endsWith('.ts')) ?? args[0] ?? '?').split('/').slice(-3).join('/');
    return { name, rss: kib('Rss'), shared: kib('Shared_Clean') + kib('Shared_Dirty'), own: kib('Private_Clean') + kib('Private_Dirty') };
  } catch {
    return undefined;
  }
}

function watch(): void {
  const own = resolve(home, 'user');
  mkdirSync(own, { recursive: true });
  // as scripts/tiller starts the service: the flags come from this process (package.json), glibc's settings from here
  const env = { ...process.env, TILLER_MEASURE: 'serve', HOME: user ?? own, MALLOC_ARENA_MAX: '2', MALLOC_TRIM_THRESHOLD_: '131072', MALLOC_MMAP_THRESHOLD_: '131072' };
  const child = spawn(process.execPath, [...process.execArgv, import.meta.filename, events, home], { stdio: ['ignore', 'pipe', 'inherit'], env });
  let out = '';
  child.stdout.on('data', (b: Buffer) => (out += b.toString()));
  /** Peaks in KiB: of all processes at one moment, every page once and summed RSS; and of each alone. */
  let once = 0;
  let summed = 0;
  const each: Record<string, number> = {};
  const timer = setInterval(() => {
    const all = tree(child.pid as number).flatMap((p) => memory(p) ?? []);
    once = Math.max(once, all.reduce((n, p) => n + p.own, 0) + Math.max(0, ...all.map((p) => p.shared)));
    summed = Math.max(summed, all.reduce((n, p) => n + p.rss, 0));
    for (const p of all) each[p.name] = Math.max(each[p.name] ?? 0, p.rss);
  }, 50);
  child.once('close', (code) => {
    clearInterval(timer);
    const mib = (kib: number): number => Math.round(kib / 1024);
    if (code !== 0) process.exitCode = 1;
    else console.log(JSON.stringify({ ...(JSON.parse(out.trim().split('\n').at(-1) as string) as object), all: mib(once), all_rss: mib(summed), each: Object.fromEntries(Object.entries(each).map(([k, v]) => [k, mib(v)])) }));
  });
}

if (process.env.TILLER_MEASURE === 'serve') await serve();
else watch();
