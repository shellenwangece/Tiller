// REQ-706: what the parts of Tiller cost on the log of a dataset. Runs in a process of its own, so that memory is that of this
// dataset alone. The log is opened as the service opens it (in memory, a thread writes the file); the views of the pages, the
// dispatcher and the compatibility files are the real ones. No web server, no readers, no rounds by the clock: nothing goes
// outside, and what the readers of outside show is not measured.
import { createHash } from 'node:crypto';
import { readFileSync, statfsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Kind } from '../../../packages/factory/src/contract/events.ts';
import type { Env, Part, Settings } from '../../../packages/factory/src/contract/ports.ts';
import { makeFront } from '../../../packages/factory/src/front/part.ts';
import { Asked } from '../../../packages/factory/src/front/questions.ts';
import { Board } from '../../../packages/factory/src/front/web.ts';
import { EventLog } from '../../../packages/factory/src/state/log.ts';
import { makeState } from '../../../packages/factory/src/state/part.ts';
import { makeWork } from '../../../packages/factory/src/work/index.ts';
import { NOW, REPO } from './data.ts';

/** `unknown`: this file system does not count what is written to it. */
export type Phase = { wall_ms: number; cpu_ms: number; sql: number; loop_delay_max_ms: number; disk_write_bytes: number | 'unknown'; written_chars: number | 'unknown'; rss_mb: number };
export type Workload = { phases: Record<string, Phase>; rss_peak_mb: number; log_bytes: number; decisions: string };

/** How often the steady phases are done. */
const ROUNDS = 5;
const FILE_WRITES = 2;
const RESOLUTION_MS = 5;
const TMPFS = 0x01021994;

/** Statements that run on the main thread; those of the writer thread are not in it. */
let statements = 0;
function countStatements(): void {
  for (const [proto, names] of [[StatementSync.prototype, ['run', 'get', 'all', 'iterate']], [DatabaseSync.prototype, ['exec']]] as const) {
    const p = proto as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of names) {
      const real = p[name] as (...args: unknown[]) => unknown;
      p[name] = function (this: unknown, ...args: unknown[]) {
        statements++;
        return real.apply(this, args);
      };
    }
  }
}

function io(): { write_bytes: number; wchar: number } | undefined {
  try {
    const text = readFileSync('/proc/self/io', 'utf8');
    const of = (name: string): number => Number(new RegExp(`^${name}: (\\d+)`, 'm').exec(text)?.[1]);
    return { write_bytes: of('write_bytes'), wchar: of('wchar') };
  } catch {
    return undefined;
  }
}
const mb = (bytes: number): number => Math.round((bytes / 1048576) * 10) / 10;
const round = (ms: number): number => Math.round(ms * 10) / 10;

export async function workload(file: string): Promise<Workload> {
  countStatements();
  const home = dirname(file);
  const counted = statfsSync(home).type !== TMPFS;
  const clock = { now: () => NOW };
  const phases: Record<string, Phase> = {};

  async function phase(name: string, work: () => unknown): Promise<void> {
    const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
    delay.enable();
    await sleep(4 * RESOLUTION_MS);
    const [disk, cpu, sql, at] = [io(), process.cpuUsage(), statements, performance.now()];
    await work();
    const wall = performance.now() - at;
    const used = process.cpuUsage(cpu);
    const after = io();
    await sleep(4 * RESOLUTION_MS); // a block that ends now is seen only when the loop turns
    delay.disable();
    phases[name] = {
      wall_ms: round(wall), cpu_ms: round((used.user + used.system) / 1000), sql: statements - sql,
      loop_delay_max_ms: round(Math.max(0, delay.max / 1e6 - RESOLUTION_MS)),
      disk_write_bytes: counted && disk && after ? after.write_bytes - disk.write_bytes : 'unknown',
      written_chars: disk && after ? after.wchar - disk.wchar : 'unknown',
      rss_mb: mb(process.memoryUsage.rss()),
    };
  }
  const turn = (): Promise<void> => new Promise((done) => setImmediate(done));

  let log!: EventLog;
  await phase('start', async () => void (log = await EventLog.open(file, clock)));

  const settings: Settings = {
    factory: 'baseline', timezone: 'UTC', drive: { mode: 'observe', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 },
    repos: [{ id: REPO, aliases: ['web'], path: join(home, 'none'), base: 'main', local: false, production: 'production', test_site: 'staging', gate: 'true', node_bin: dirname(process.execPath), env: {}, allow: { build: ['Edit'], verify: ['Read'], script: [] } }],
    tools: [{ id: 'claude', driver: 'claude-code', model: 'claude-opus-5-6', at_once: 5 }], state: {}, work: {}, outside: {}, front: {},
  };
  const outside = { alive: () => clock.now(), ask: () => Promise.reject(new Error('nothing outside')) };
  const fault = (where: string, e: unknown): never => {
    throw new Error(`${where}: ${String(e)}`);
  };
  let work!: ReturnType<typeof makeWork>;
  let parts: Part[] = [];
  const board = new Board(() => parts, fault);
  const changed = new Set<Kind>();
  log.onChange((kinds) => kinds.forEach((k) => changed.add(k)));
  /** Every view a page reads, made again where an event has changed it, as the service does for an open page. */
  const look = (): void => {
    const names = board.changed(changed);
    changed.clear();
    for (const name of names) JSON.stringify(board.view(name));
  };
  await phase('first', async () => {
    work = makeWork({ home, clock, log, outside, settings, mode: 'withheld', url: '', fault, machine: () => ({ mem_gb: 64, disk_gb: 500 }), uptime: () => 0 });
    const env: Env = { home, clock, log, settings, fault, outside, effects: work.effects, attempts: work.attempts, questions: new Asked(log) };
    const front = makeFront(env, { tillerHome: home, factory: { id: 'baseline', name: 'baseline', dir: home }, look: (key, project) => board.get(key, project), ask: () => Promise.resolve({ status: 404, body: {} }), age: () => ({ ui: 'unknown', code: 'unknown' }), root: home });
    parts = [front, makeState(env), work.part];
    await work.dispatcher.round();
    for (const name of board.changed()) JSON.stringify(board.view(name));
    await log.stored();
  });

  await phase('rounds', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      log.append({ kind: 'field', card: 'A-1', ref: 'title', data: { value: `changed ${i}`, by: 'person' } });
      log.append({ kind: 'reading', ref: 'r:1', data: { ok: true, value: { changed: i } } });
      await log.stored();
      await work.dispatcher.round();
      look();
      await turn();
    }
  });

  const writers = (parts[0]?.rounds ?? []).filter((r) => r.name === 'files' || r.name === 'cards.json');
  await phase('files', async () => {
    for (let i = 0; i < FILE_WRITES; i++) {
      for (const r of writers) await r.run();
      await turn();
    }
  });

  await phase('judge_all', () => log.judgeAll());

  const decisions = createHash('sha256').update(JSON.stringify([work.dispatcher.next(), work.dispatcher.room(), log.all('SELECT card, state FROM card ORDER BY card')])).digest('hex').slice(0, 16);
  await log.close();
  return { phases, rss_peak_mb: Math.round(process.resourceUsage().maxRSS / 102.4) / 10, log_bytes: statSync(file).size, decisions };
}
