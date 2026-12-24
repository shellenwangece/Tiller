// REQ-709: the peak RSS of the whole service (main.ts + makers.ts) on a made-up log of 1000 cards and no repositories, up to
// the first views and on until every round has run. `node ... service.ts <events> <home folder>`; prints one JSON line. The log
// is written by this process, so that counts too.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readServing } from '../../../packages/factory/src/front/home.ts';
import { start } from '../../../packages/factory/src/main.ts';
import { makers } from '../../../packages/factory/src/makers.ts';
import { writeDataset } from './data.ts';

const [events, home] = process.argv.slice(2) as [string, string];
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
