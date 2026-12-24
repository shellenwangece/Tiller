// A Tiller for tests and for the checks of the pages: a home of its own, the real server, log and front, and stand-ins for
// the parts that reach outside.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTemp } from '../../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../../contract/events.ts';
import type { Attempts, Command, Doer, Effects, Part, Settings } from '../../contract/ports.ts';
import type { Shapes } from '../../contract/shapes.ts';
import { start, type Makers, type Running, type StartOptions } from '../../main.ts';
import { idOf, readServing, type Factory } from '../home.ts';

export type Stand = Running & { home: string; factory: Factory; calls: string[]; put(...e: EventIn[]): void; signIn(): Promise<string>; api(path: string, o?: { body?: unknown; cookie?: string; headers?: Record<string, string>; method?: string }): Promise<{ status: number; body: Record<string, unknown>; text: string; headers: Headers }>; cli(name: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> };

const SETTINGS: Settings = {
  factory: 'demo', timezone: 'UTC', drive: { mode: 'drive', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 },
  repos: [{ id: 'me/web', aliases: ['web'], path: '/nowhere', base: 'dev', local: false, production: 'production', test_site: 'staging', gate: '', node_bin: '', env: {}, allow: { build: [], verify: [], script: [] } }],
  tools: [{ id: 'claude-code', driver: 'argv', argv: ['true'], at_once: 1 }], state: {}, work: {}, outside: {}, front: { key_prefix: 'REQ' },
};
export const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
export function newHome(settings: Partial<Settings> = {}): string {
  const home = makeTemp('tiller-front-');
  mkdirSync(join(home, 'factories/f1'), { recursive: true });
  writeFileSync(join(home, 'factories/f1/settings.json'), JSON.stringify({ ...SETTINGS, ...settings }));
  return home;
}
/** Makes a temp home the one that was taken live, as the takeover of the old Tiller did. */
export function takeLive(home: string): void {
  const file = join(home, '.tiller-live');
  writeFileSync(file, '');
  const id = (p: string) => idOf(statSync(p, { bigint: true }));
  writeFileSync(file, JSON.stringify({ v: 1, home, dir: id(home), marker: id(file), stores: {} }));
}

/** Parts that do nothing outside: every effect is noted in `calls`, and `views` and `commands` can be given. */
export function standIns(calls: string[], o: { views?: Partial<{ [K in keyof Shapes]: () => Shapes[K] }>; commands?: Record<string, Command>; doer?: Doer } = {}): Makers {
  const attempts: Attempts = { start: async () => false, alive: async () => 'no', stop: async (a) => void calls.push(`stop ${a}`), tell: () => undefined, whoIs: () => undefined };
  return {
    work: ({ mode }) => {
      const doers: Part['doers'] = {};
      const done = new Set<string>();
      const effects: Effects & { register(d: NonNullable<Part['doers']>): void } = {
        mode, register: (d) => void Object.assign(doers, d),
        ask: async (kind, id, args) => {
          calls.push(`${kind} ${id}`);
          if (mode === 'withheld' || done.has(id)) return { id, phase: mode === 'withheld' ? 'withheld' : 'done', result: {} };
          done.add(id);
          return (o.doer ?? doers[kind] ?? (async () => ({})))(args).then((result) => ({ id, phase: 'done' as const, result }), (e: unknown) => ({ id, phase: 'failed' as const, result: { error: String(e) } }));
        },
      };
      return { effects, attempts, part: { name: 'work', views: {}, commands: o.commands ?? {} } };
    },
    state: () => ({ name: 'state', views: o.views ?? {} }),
    outside: () => ({ outside: { ask: () => Promise.reject(new Error('none')), alive: () => undefined }, part: { name: 'outside', views: {} } }),
  };
}

export async function stand(o: Partial<StartOptions> & { home?: string; settings?: Partial<Settings>; stand?: Parameters<typeof standIns>[1] } = {}): Promise<Stand> {
  const calls: string[] = [];
  const home = o.home ?? newHome(o.settings);
  const factory: Factory = { id: 'f1', name: 'demo', dir: join(home, 'factories/f1') };
  const t = await start({ port: 0, version: 'test', gapMs: 0, makers: standIns(calls, o.stand), ...o, home, factory });
  await t.ready;
  const api: Stand['api'] = async (path, x = {}) => {
    const r = await fetch(`${t.url}${path}`, { method: x.method ?? (x.body === undefined ? 'GET' : 'POST'), redirect: 'manual', headers: { ...(x.cookie ? { cookie: x.cookie } : {}), ...(x.body === undefined ? {} : { 'content-type': 'application/json' }), ...x.headers }, ...(x.body === undefined ? {} : { body: JSON.stringify(x.body) }) });
    const text = await r.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // a page
    }
    return { status: r.status, body, text, headers: r.headers };
  };
  const secret = (): Record<string, string> => ({ authorization: `Bearer ${readServing(home)?.control_secret}` });
  return Object.assign(t, {
    home, factory, calls, api,
    put: (...e: EventIn[]) => void t.env.log.append(...e),
    cli: (name: string, body?: unknown) => api(`/api/control/${name}`, { ...(body === undefined ? {} : { body }), headers: secret() }),
    signIn: async () => {
      const link = (await api('/api/control/login-url', { method: 'POST', headers: secret() })).body.url as string;
      // as a person's browser says who it is; fetch alone is a program, whose sign-in only looks
      return ((await fetch(link, { redirect: 'manual', headers: { 'user-agent': BROWSER } })).headers.get('set-cookie') ?? '').split(';')[0] as string;
    },
  });
}
