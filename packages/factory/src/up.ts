// `tiller up`: this process is Tiller, until it is told to end. An error nobody caught is written down; only a burst of
// them ends the process, for the service manager to start a new one.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Call } from './front/cli-words.ts';
import { factoryOf, PORT, writeWhole } from './front/home.ts';
import { start, type Makers } from './main.ts';
import { runsAsService } from './effects/update.ts';

/** This many uncaught errors within a minute: something is deeply wrong. */
const BURST = 5;
/** The longest a stop may take: under the 45 s of the service manager, over the time commands get to finish. */
const STOP_MS = 40_000;

export async function up(c: Call, version: string, makers?: Makers): Promise<number> {
  const probe = c.opt.probe !== undefined;
  if (probe) {
    const dir = join(c.home, 'factories/probe');
    mkdirSync(dir, { recursive: true });
    writeWhole(join(dir, 'settings.json'), JSON.stringify({ factory: 'probe', timezone: 'UTC', drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, repos: [], tools: [] }));
  }
  const f = factoryOf(c.home, c.opt.factory);
  if (typeof f === 'string') return (c.err(f), 2);
  const number = (name: string): number | undefined => {
    const v = c.opt[name];
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`bad --${name} ${String(v)}`);
    return n;
  };
  const phone = number('readonly-port');
  const service = runsAsService();
  let end = (): void => {};
  const ended = new Promise<void>((r) => (end = r));
  const running = await start({
    home: c.home, factory: f, port: probe ? 0 : (number('port') ?? PORT), version, makers: makers ?? (await import('./makers.ts')).makers,
    live: service || c.opt.live !== undefined, ...(service ? { restart: end } : {}), ...(phone === undefined ? {} : { phone: { port: phone, token: readFileSync(join(c.home, 'readonly.token'), 'utf8').trim() } }),
  }).catch((e: unknown) => (c.err(`cannot start: ${e instanceof Error ? e.message : String(e)}`), undefined));
  if (!running) return 1;
  let recent: number[] = [];
  const caught = (kind: string) => (e: unknown): void => {
    recent = [...recent.filter((t) => Date.now() - t < 60_000), Date.now()];
    running.env.fault(kind, e);
    if (recent.length < BURST) return;
    try {
      running.env.log.append({ kind: 'self', ref: 'crash', data: { text: String(e).slice(0, 500) } });
    } finally {
      process.exit(1);
    }
  };
  process.on('uncaughtException', caught('uncaughtException'));
  process.on('unhandledRejection', caught('unhandledRejection'));
  c.log(`tiller ${version} on ${running.url} (this machine only), ${running.env.effects.mode}. Sign in with: tiller login`);
  if (running.phonePort !== undefined) c.log(`read-only copy on http://127.0.0.1:${running.phonePort}/ (token: tiller readonly token)`);
  if (probe) await running.ready;
  else {
    process.once('SIGINT', end);
    process.once('SIGTERM', end);
    await ended;
  }
  // a stop that hangs on a disk that does not answer must still end: what is stored is safe
  setTimeout(() => process.exit(probe ? 0 : 1), STOP_MS).unref();
  await running.close();
  process.exit(0);
}
