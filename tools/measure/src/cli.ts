// REQ-667: what one dispatch round, the newest reading, the daily report and an idle look at the sources cost. `pnpm measure`.
// Data is made up and in memory; nothing of a factory home is read. `answers` is a digest of what was decided: the same before
// and after a change of the queries. Times are of this machine; statements, listeners and file calls are exact.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EventIn } from '../../../packages/factory/src/contract/events.ts';
import type { Env, Settings } from '../../../packages/factory/src/contract/ports.ts';
import { BuildWatch } from '../../../packages/factory/src/front/age.ts';
import { Asked } from '../../../packages/factory/src/front/questions.ts';
import { EventLog } from '../../../packages/factory/src/state/log.ts';
import { makeState } from '../../../packages/factory/src/state/part.ts';
import { makeWork } from '../../../packages/factory/src/work/index.ts';

const RUNS = 41;
const home = mkdtempSync(join(tmpdir(), 'tiller-measure-'));
const at = Date.parse('2026-12-01T12:00:00.000Z');
const clock = { now: () => new Date(at).toISOString() };

let statements = 0;
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (this: DatabaseSync, ...args: Parameters<typeof prepare>) {
  statements++;
  return prepare.apply(this, args);
};

const repo = (id: string): Settings['repos'][number] => ({ id, aliases: [id.split('/')[1] as string], path: join(home, 'none'), base: 'main', local: false, production: null, test_site: null, gate: 'true', node_bin: dirname(process.execPath), env: {}, allow: { build: ['Edit'], verify: ['Read'], script: [] } });
const settings: Settings = {
  factory: 'measure', timezone: 'UTC', drive: { mode: 'observe', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 },
  repos: [repo('acme/web'), repo('acme/tool')], tools: [{ id: 'claude', driver: 'claude-code', model: 'claude-opus-5-6', at_once: 5 }], state: {}, work: {}, outside: {}, front: {},
};

/** `queued` cards that could start and 250 that are dropped, then 100,000 readings of 100 things. */
function factory(queued: number): { log: EventLog; work: ReturnType<typeof makeWork> } {
  const log = new EventLog(':memory:', clock);
  const events: EventIn[] = [{ kind: 'setting', ref: 'login:claude', data: { by: 'person', value: true } }];
  for (let i = 1; i <= queued + 250; i++) {
    const card = `A-${i}`;
    // by id, by another name, one that nobody lists, and none
    const named = ['acme/web', 'tool', 'elsewhere', ''][i % 4] as string;
    events.push({ kind: 'card', card, data: { by: 'person' } });
    for (const [ref, value] of Object.entries({ title: `card ${i}`, text: 'do it', verify: 'it holds', priority: `P${i % 3}`, ...(named ? { repo: named } : {}) })) events.push({ kind: 'field', card, ref, data: { value, by: 'person' } });
    if (i > queued) events.push({ kind: 'dropped', card, data: { by: 'person', reason: 'not wanted' } });
  }
  for (let i = 0; i < 100_000; i++) events.push({ kind: 'reading', ref: `r:${i % 100}`, data: { ok: true, value: { n: i } } });
  log.alone(() => events.forEach((e) => log.append(e)));
  const none = { alive: () => clock.now(), ask: () => Promise.reject(new Error('nothing outside')) };
  const work = makeWork({ home, clock, log, outside: none, settings, mode: 'live', url: '', fault: (where, e) => { throw new Error(`${where}: ${String(e)}`); }, machine: () => ({ mem_gb: 64, disk_gb: 500 }), uptime: () => 0 });
  return { log, work };
}

const quantiles = (times: number[]): string => {
  const s = [...times].sort((a, b) => a - b);
  return `P50 ${(s[Math.floor(s.length / 2)] as number).toFixed(3)} ms, P95 ${(s[Math.ceil(s.length * 0.95) - 1] as number).toFixed(3)} ms`;
};
async function timed(work: () => unknown): Promise<number[]> {
  const times: number[] = [];
  for (let i = -3; i < RUNS; i++) {
    const t = performance.now();
    await work();
    if (i >= 0) times.push(performance.now() - t);
  }
  return times;
}

async function dispatch(queued: number): Promise<EventLog> {
  const { log, work } = factory(queued);
  await work.dispatcher.round();
  const answers = createHash('sha256').update(JSON.stringify([work.dispatcher.next(), work.dispatcher.room()])).digest('hex').slice(0, 16);
  statements = 0;
  await work.dispatcher.round();
  const calls = statements;
  console.log(`dispatch, ${queued} queued: ${quantiles(await timed(() => work.dispatcher.round()))}, ${calls} statements a round, answers ${answers}`);
  return log;
}

async function newest(log: EventLog): Promise<void> {
  const latest = (log as { latest?: EventLog['events'] extends never ? never : (kind: 'reading', where: { ref: string }) => unknown }).latest?.bind(log);
  const read = latest ? () => latest('reading', { ref: 'r:1' }) : () => log.events('reading', { ref: 'r:1' }).at(-1);
  console.log(`newest of 1,000 readings among 100,000: ${quantiles(await timed(read))}`);
}

function reports(log: EventLog): void {
  let listeners = 0;
  const onChange = log.onChange.bind(log);
  log.onChange = (listener) => {
    listeners++;
    return onChange(listener);
  };
  const env = { home, clock, log, settings, fault: () => {}, questions: new Asked(log), attempts: { refusal: () => undefined, lost: () => false }, effects: { mode: 'withheld' }, outside: { alive: () => undefined } } as unknown as Env;
  const report = makeState(env).commands?.['report/daily'];
  const made = listeners;
  let last = '';
  for (let i = 0; i < 1000; i++) last = JSON.stringify(report?.({ project: 'measure', date: '2026-12-01' }, { by: 'person', from: 'browser' }));
  console.log(`1,000 daily reports: ${listeners - made} listeners more, answers ${createHash('sha256').update(last).digest('hex').slice(0, 16)}`);
}

async function idle(): Promise<void> {
  const root = join(home, 'checkout');
  for (const d of ['.git/refs/heads', 'packages/factory/src', 'packages/ui/src', 'ui']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, '.git/HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(root, '.git/refs/heads/main'), `${'a'.repeat(40)}\n`);
  for (let i = 0; i < 200; i++) writeFileSync(join(root, i % 2 ? 'packages/factory/src' : 'packages/ui/src', `f${i}.ts`), '');
  let calls = 0;
  const real = { stat: fsPromises.stat, readdir: fsPromises.readdir };
  for (const name of ['stat', 'readdir'] as const) (fsPromises as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => (calls++, (real[name] as (...a: unknown[]) => unknown)(...args));
  syncBuiltinESMExports();
  for (const service of [true, false]) {
    const watch = new (BuildWatch as unknown as new (root: string, ui: string, started: undefined, service: boolean) => BuildWatch)(root, join(root, 'ui'), undefined, service);
    await watch.look();
    calls = 0;
    for (let i = 0; i < 100; i++) await watch.look();
    console.log(`idle, ${service ? 'installed service' : 'by hand (development)'}: ${calls / 100} stat and readdir calls of the sources a look`);
  }
}

try {
  await newest(await dispatch(50));
  reports(await dispatch(750));
  await idle();
} finally {
  rmSync(home, { recursive: true, force: true });
}
