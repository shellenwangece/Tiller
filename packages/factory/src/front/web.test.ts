// The page, the health check and the views answer while the main thread is busy. A command is either taken and gets its
// answer, or it is told that nothing was done; over a restart too.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { applyPatch, type StreamPatch } from '@tiller/protocol';
import { afterEach, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import type { Command } from '../contract/ports.ts';
import { send } from './cli-words.ts';
import { alive, claimHome, leaveHome, readServing } from './home.ts';
import { newHome, stand, type Stand } from './testing/stand.ts';

const open: Stand[] = [];
const go = async (o: Parameters<typeof stand>[0] = {}): Promise<Stand> => {
  const t = await stand(o);
  open.push(t);
  return t;
};
afterEach(async () => {
  for (const t of open.splice(0)) await t.close();
});

/** Clients in a thread of their own: the test's thread is the main thread of Tiller, which these tests hold. */
const CLIENT = `
const { parentPort, workerData } = require('node:worker_threads');
const { request } = require('node:http');
const { port, headers, asks, flag } = workerData;
const held = new Int32Array(flag);
const ask = ([path, body, upTo]) => new Promise((done) => {
  const r = request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', agent: false, headers: { host: '127.0.0.1:' + port, 'content-type': 'application/json', ...headers } }, (res) => {
    let text = '';
    const end = () => done({ path, status: res.statusCode, text, during: Atomics.load(held, 0) === 1 });
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; if (upTo && text.includes(upTo)) { end(); r.destroy(); } });
    res.on('end', end);
    res.on('error', () => {});
  });
  r.on('error', (e) => done({ path, status: 0, text: e.code }));
  r.end(body ? JSON.stringify(body) : undefined);
});
Atomics.wait(held, 0, 0);
Promise.all(asks.map(ask)).then((r) => { Atomics.store(held, 1, 1); Atomics.notify(held, 1); parentPort.postMessage(r); });
`;
type Got = { path: string; status: number; text: string; during: boolean };
/** Holds this thread until all have their answer. */
async function whileHeld(t: Stand, headers: Record<string, string>, asks: [string, unknown?, string?][]): Promise<Got[]> {
  const flag = new SharedArrayBuffer(8);
  const held = new Int32Array(flag);
  const w = new Worker(CLIENT, { eval: true, workerData: { port: t.port, headers, asks, flag } });
  await new Promise((r) => w.once('online', r));
  const got = new Promise<Got[]>((r) => w.once('message', r));
  Atomics.store(held, 0, 1);
  Atomics.notify(held, 0);
  Atomics.wait(held, 1, 0, 20_000);
  Atomics.store(held, 0, 2);
  const r = await got;
  await w.terminate();
  return r;
}
const note = (done: string[]): Record<string, Command> => ({ 'drive/mode': (b) => (done.push(String(b.request)), { status: 200, body: { ok: true } }) });

test('health, the page, a view and the stream answer while the main thread does not turn; a command that was not taken says so', async () => {
  const uiDir = makeTemp('tiller-ui-');
  mkdirSync(join(uiDir, 'assets'));
  writeFileSync(join(uiDir, 'index.html'), '<html><head></head><body>cockpit</body></html>');
  const done: string[] = [];
  const t = await go({ uiDir, takeMs: 300, stand: { commands: note(done) } });
  const cookie = await t.signIn();
  const [health, page, view, stream, command] = await whileHeld(t, { cookie }, [['/api/health'], ['/'], ['/api/views/meta'], ['/api/stream?views=meta,flow', undefined, 'event: snapshot'], ['/api/drive/mode', { request: 'one' }]]);
  expect([health, page, view, stream, command].map((r) => [r?.status, r?.during])).toEqual([[200, true], [200, true], [200, true], [200, true], [503, true]]);
  expect((JSON.parse(health?.text as string) as { core: { ready: boolean } }).core.ready).toBe(true);
  expect(page?.text).toContain('cockpit');
  expect(view?.text).toContain('"name":"demo"');
  expect(stream?.text).toContain('"flow":{');
  expect(JSON.parse(command?.text as string)).toMatchObject({ code: 'not_taken' });
  // and nothing of it is done later
  expect((await t.api('/api/drive/mode', { body: { request: 'two' }, cookie })).status).toBe(200);
  expect(done).toEqual(['two']);
});

test('a stop finishes what was taken and answers it; the next Tiller takes what comes after, and nothing is done twice', async () => {
  const done: string[] = [];
  let begun = (): void => {};
  let release = (): void => {};
  const started = new Promise<void>((r) => (begun = r));
  const hold = new Promise<void>((r) => (release = r));
  const slow: Record<string, Command> = {
    'drive/mode': async (b) => {
      begun();
      await hold;
      done.push(String(b.request));
      return { status: 200, body: { ok: true } };
    },
  };
  const a = await go({ stand: { commands: slow } });
  const taken = a.cli('drive/mode', { request: 'taken' });
  await started;
  open.splice(0);
  const closing = a.close();
  // sent while it stops: told so, or nobody listens, and `send` tries again until the next one is there
  const late = send(a.home, 'drive/mode', { request: 'late' });
  release();
  expect(await taken).toMatchObject({ status: 200, body: { ok: true } });
  await closing;
  await go({ home: a.home, port: 0, stand: { commands: slow } });
  expect(await late).toMatchObject({ status: 200, body: { ok: true } });
  expect(done).toEqual(['taken', 'late']);
});

test('sent before the log is open: it waits, and is done then', async () => {
  const home = newHome();
  const done: string[] = [];
  const starting = go({ home, stand: { commands: note(done) } });
  await waitFor(() => (readServing(home)?.port ?? 0) > 0, 'the port');
  const r = await send(home, 'drive/mode', { request: 'early' });
  expect([r.status, done]).toEqual([200, ['early']]);
  await starting;
});

test('a command that fails before it stored anything says that nothing was stored', async () => {
  const t = await go({ stand: { commands: { 'drive/mode': () => { throw new Error('disk full'); } } } });
  expect(await t.cli('drive/mode', {})).toMatchObject({ status: 500, body: { code: 'not_done' } });
  expect(await t.cli('drive/nothing', {})).toMatchObject({ status: 404 });
});

test('an open page gets every change as a patch, and one that comes back only what it missed', async () => {
  const t = await go();
  const cookie = await t.signIn();
  const listen = (last?: string): { text: string; end(): void } => {
    const seen = { text: '', end: () => void r.destroy() };
    const r = request({ host: '127.0.0.1', port: t.port, path: '/api/stream?views=talk', headers: { host: `127.0.0.1:${t.port}`, cookie, ...(last ? { 'last-event-id': last } : {}) } }, (res) => {
      res.setEncoding('utf8').on('data', (c: string) => (seen.text += c)).on('error', () => undefined);
    });
    r.on('error', () => undefined);
    r.end();
    return seen;
  };
  const page = listen();
  await waitFor(() => page.text.includes('event: snapshot'), 'the snapshot');
  const post = (n: number) => t.api('/api/talk/post', { cookie, body: { kind: 'message', text: `word ${n}`, request: `r${n}` } });
  await post(1);
  await waitFor(() => page.text.includes('word 1'), 'the first patch');
  const id = [...page.text.matchAll(/^id: (\S+)$/gm)].at(-1)?.[1] as string;
  page.end();
  await post(2);
  const back = listen(id);
  await waitFor(() => back.text.includes('word 2'), 'the missed patch');
  expect(back.text).not.toContain('event: snapshot');
  // the patches lead to the view as it is
  const events = [...(page.text + back.text).matchAll(/^event: (\w+)\ndata: (.*)$/gm)];
  let talk: unknown;
  for (const [, kind, data] of events) talk = kind === 'snapshot' ? (JSON.parse(data as string) as { views: { talk: unknown } }).views.talk : applyPatch(talk, (JSON.parse(data as string) as StreamPatch).ops);
  expect(talk).toEqual((await t.api('/api/views/talk', { cookie })).body);
  back.end();
  // another run of Tiller: its numbers say nothing here
  const other = listen('deadbeef.3');
  await waitFor(() => other.text.includes('event: snapshot'), 'a new snapshot');
  other.end();
});

test('only what a page listens to is made again; another view is made when somebody reads it', async () => {
  let made = 0;
  const t = await go({ stand: { views: { patterns: () => (made++, { rows: [] }) } } });
  const cookie = await t.signIn();
  const atStart = made;
  let text = '';
  const r = request({ host: '127.0.0.1', port: t.port, path: '/api/stream?views=talk', headers: { host: `127.0.0.1:${t.port}`, cookie } }, (res) => {
    res.setEncoding('utf8').on('data', (c: string) => (text += c)).on('error', () => undefined);
  });
  r.on('error', () => undefined);
  r.end();
  await waitFor(() => text.includes('event: snapshot'), 'the snapshot');
  await t.api('/api/talk/post', { cookie, body: { kind: 'message', text: 'a word', request: 'r1' } });
  await waitFor(() => text.includes('a word'), 'the patch');
  expect(made).toBe(atStart);
  expect((await t.cli('views/patterns')).body).toEqual({ rows: [] });
  expect(made).toBe(atStart + 1);
  r.destroy();
});

test('a view that fails keeps what it showed, and the others go on', async () => {
  let broken = false;
  const t = await go({ stand: { views: { patterns: () => { if (broken) throw new Error('no'); return { rows: [] }; }, 'cockpit.lines': () => [{ id: 'web', cards: ['A-1'] }] } } });
  broken = true;
  t.put({ kind: 'setting', ref: 'x', data: { value: 1, by: 'person' } });
  await waitFor(() => t.env.log.one(`SELECT 1 AS x FROM event WHERE kind = 'self' AND ref = 'fault'`) !== undefined || (void t.cli('views/patterns'), false), 'the fault in the log');
  expect((await t.cli('views/patterns')).body).toEqual({ rows: [] });
  expect((await t.cli('views/cockpit')).body).toMatchObject({ lines: [{ id: 'web', cards: ['A-1'] }], needs_you: [], quota: {} });
});

test('one home, one Tiller: a second start is refused while the first lives, and a file left by a dead one is no reason', async () => {
  const t = await go();
  await expect(stand({ home: t.home })).rejects.toThrow('has this home already');
  expect((await t.api('/api/health')).status).toBe(200);
  expect(alive(readServing(t.home))).toBe(true);
  await t.close();
  open.splice(0);
  expect(readServing(t.home)).toBeUndefined();
  writeFileSync(join(t.home, 'daemon.json'), JSON.stringify({ pid: 2 ** 22 + 5, port: 1 }));
  expect(claimHome(t.home, { pid: process.pid, port: 1, started_at: '', control_secret: '', version: '' })).toBe(true);
  expect(JSON.parse(readFileSync(join(t.home, 'daemon.json'), 'utf8'))).toMatchObject({ pid: process.pid });
  leaveHome(t.home);
  // the next one says so in the log; after a clean end there is nothing to say
  const crashes = (x: Stand): number => x.env.log.events('self', { ref: 'crash' }).length;
  writeFileSync(join(t.home, 'daemon.json'), JSON.stringify({ pid: 2 ** 22 + 5, port: 1 }));
  const b = await go({ home: t.home });
  expect(crashes(b)).toBe(1);
  await b.close();
  open.splice(0);
  expect(crashes(await go({ home: t.home }))).toBe(1);
});

test('the read-only copy: GET only, behind its own token, and nothing but its one view', async () => {
  const uiDir = makeTemp('tiller-ui-');
  writeFileSync(join(uiDir, 'index.html'), '<html><head></head><body>phone</body></html>');
  const token = 'a-token-of-the-phone-1234';
  const t = await go({ uiDir, phone: { port: 0, token } });
  const ask = (path: string, o: RequestInit = {}) => fetch(`http://127.0.0.1:${t.phonePort}${path}`, { redirect: 'manual', ...o });
  const mine = { headers: { authorization: `Bearer ${token}` } };
  expect((await ask('/ro/view')).status).toBe(403);
  expect((await ask('/ro/view', { method: 'POST', ...mine })).status).toBe(405);
  const linked = await ask(`/?t=${token}`);
  expect([linked.status, linked.headers.get('location')]).toEqual([302, '/']);
  expect(linked.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict');
  expect(await (await ask('/ro/view', mine)).json()).toMatchObject({ factory: 'demo' });
  const page = await ask('/', mine);
  expect(await page.text()).toContain('tiller-readonly');
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  for (const p of ['/api/views/meta', '/api/health', '/ro/../api/stream']) expect((await ask(p, mine)).status, p).toBe(404);
  for (let i = 0; i < 20; i++) await ask('/ro/view?t=wrong');
  expect((await ask('/ro/view', mine)).status).toBe(429);
});
