// The HTTP thread: it owns the public port. By itself it answers the health check, the sign-in (login.ts), the page and its
// files from memory, and the views and their stream from the copy the main thread sends. A command goes to the main thread
// as a message. Until that one takes it, it can be withdrawn, and then the caller is told that nothing was done; once it is
// taken, the caller gets its answer, however long it takes. Plain Node runs this file.
// why-long: one thread, one port: what it answers by itself and what it hands to the main thread stand together.
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import type { Caller } from '../contract/ports.ts';
import { pushDoer } from '../effects/push.ts';
import { every } from '../rounds.ts';
import { BuildWatch, NOTICE_PATH, noticeJs, staleLine, withNotice } from './age.ts';
import { Door, NOT_YOURS, Sessions, WATCH_JS, WATCH_PATH, bears, esc, readCookie, safeEqual, withWatch } from './login.ts';
import { NOT_TAKEN, WAITS, WITHDRAWN, type PatchText, type ThreadData, type ToMain, type ToThread } from './wire.ts';

/** How long a read waits for the newest views before it is answered from the copy. */
const FRESH_MS = 700;
const MAX_BODY = 1024 * 1024;
/** Patches kept for a page that comes back. */
const KEEP = 2000;

if (!parentPort) throw new Error('this file runs as a thread');
const port = parentPort;
const data = workerData as ThreadData;
const TAKE_MS = data.takeMs ?? 25_000;
const tell = (m: ToMain): void => port.postMessage(m);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let publicPort = data.port;
let phonePort: number | undefined;
let lastBeat = Date.now();
let beat: Omit<Extract<ToThread, { t: 'beat' }>, 't'> = { last_tick: null };
let closing = false;

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- the copy of the views ----

let epoch = '';
let rev = 0;
let ready = false;
const texts = new Map<string, string>();
let patches: PatchText[] = [];
const streams = new Set<{ res: ServerResponse; want: Set<string>; phone: boolean }>();
const wakes = new Set<() => void>();
/** True when `done` holds, false after `ms`. */
const until = (done: () => boolean, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (done()) return resolve(true);
    const end = (v: boolean): void => {
      clearTimeout(timer);
      wakes.delete(look);
      resolve(v);
    };
    const look = (): void => {
      if (done()) end(true);
    };
    const timer = setTimeout(() => end(false), ms);
    wakes.add(look);
  });

let syncs = 0;
let synced = 0;
/** The newest of the views `names` gives, or what is there when the main thread is busy. False: nobody waits any more. */
async function fresh(res: ServerResponse, names: () => string[]): Promise<boolean> {
  // while Tiller starts, the first views are on their way
  while (!ready && !res.destroyed && !closing) await until(() => ready || closing, 1000);
  if (!ready || res.destroyed) return false;
  const n = ++syncs;
  tell({ t: 'sync', n, views: names() });
  await until(() => synced >= n, FRESH_MS);
  return !res.destroyed;
}

const frame = (id: number, event: string, text: string): string => `id: ${epoch}.${id}\nevent: ${event}\ndata: ${text}\n\n`;
const tellOpen = (): void => tell({ t: 'open', streams: streams.size, want: [...new Set([...streams].flatMap((s) => [...s.want]))] });
function stream(req: IncomingMessage, res: ServerResponse, url: URL, asked: string[], forPhone = false): void {
  const want = new Set(asked.filter((v) => texts.has(v)));
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 2000\n\n');
  const last = /^([0-9a-f]+)\.(\d+)$/.exec(String(req.headers['last-event-id'] ?? url.searchParams.get('last') ?? '').trim());
  const from = last?.[1] === epoch ? Number(last[2]) : -1;
  const oldest = patches[0]?.rev ?? rev + 1;
  if (from >= 0 && from <= rev && oldest <= from + 1) {
    const missed = patches.filter((p) => p.rev > from && want.has(p.view));
    for (const p of missed) res.write(frame(p.rev, 'patch', p.text));
    if (missed.length === 0) res.write(`id: ${epoch}.${rev}\n\n`); // moves the browser's last id without an event
  } else res.write(frame(rev, 'snapshot', `{"epoch":${JSON.stringify(epoch)},"rev":${rev},"views":{${[...want].map((v) => `${JSON.stringify(v)}:${texts.get(v)}`).join(',')}}}`));
  const me = { res, want, phone: forPhone };
  streams.add(me);
  tellOpen();
  const alive = setInterval(() => res.write(':\n\n'), data.heartbeatMs ?? 25_000);
  res.on('close', () => {
    clearInterval(alive);
    streams.delete(me);
    tellOpen();
  });
}

// ---- the built page, in memory ----

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
const uiDir = normalize(data.uiDir);
let files = new Map<string, { mark: string; body: Buffer }>();
let reading: Promise<void> | undefined;
async function readUi(): Promise<void> {
  const next = new Map<string, { mark: string; body: Buffer }>();
  try {
    for (const e of await readdir(uiDir, { withFileTypes: true, recursive: true })) {
      if (!e.isFile()) continue;
      const p = join(e.parentPath, e.name);
      const st = await stat(p);
      const mark = `${st.size}:${st.mtimeMs}:${st.ino}`;
      const old = files.get(p);
      next.set(p, old?.mark === mark ? old : { mark, body: await readFile(p) });
    }
    files = next;
  } catch {
    // no build, or one being written right now: that one is read next time
    if (!existsSync(join(uiDir, 'index.html'))) files = new Map();
  }
}
/** A new build is seen on the next load; when the disk is slow the page in memory is served. Only what was read from the folder can be named. */
async function uiFile(path: string): Promise<{ file: string; body: Buffer } | undefined> {
  const file = normalize(join(uiDir, path === '/' ? 'index.html' : decodeURIComponent(path)));
  reading ??= readUi().finally(() => (reading = undefined));
  if (path === '/' || !files.has(file)) await Promise.race([reading, sleep(path === '/' ? FRESH_MS : 5000)]);
  const f = files.get(file);
  return f && { file, body: f.body };
}
function sendFile(res: ServerResponse, file: string, body: string | Buffer): void {
  const kept = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': kept ? 'private, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

const builds = new BuildWatch(fileURLToPath(new URL('../../../../', import.meta.url)), data.uiDir, data.started, data.service);
let toldAge = '';
async function lookAtBuilds(): Promise<void> {
  try {
    const age = await builds.look();
    if (JSON.stringify(age) !== toldAge) tell({ t: 'age', ...age, ...(builds.started ? { started: builds.started } : {}) });
    toldAge = JSON.stringify(age);
  } catch (e) {
    console.error(`build age: ${String(e)}`);
  }
}

// ---- answers ----

const send = (res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void => {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
};
const json = (res: ServerResponse, status: number, body: unknown): void => send(res, status, 'application/json', JSON.stringify(body), status === 503 ? { 'retry-after': '3' } : {});
const NOT_BUILT = '<!doctype html><meta charset="utf-8"><title>Tiller</title><h1>Tiller</h1><p>The page is not built: run <code>pnpm build</code>.</p>';

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new Refused(413, 'body too large');
    parts.push(c as Buffer);
  }
  let b: unknown;
  try {
    b = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
  } catch {
    throw new Refused(400, 'body is not JSON');
  }
  if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new Refused(400, 'body is not a JSON object');
  return b as Record<string, unknown>;
}

let commands = 0;
type Waiting = { answer: (status: number, body: unknown) => void; /** Takes it back when the main thread has not begun: true, and nothing is done. */ withdraw: () => boolean; res: ServerResponse };
const waiting = new Map<number, Waiting>();
function forFactory(url: URL): void {
  const f = url.searchParams.get('factory') || url.searchParams.get('scope');
  if (f && f !== data.factory.id && f !== data.factory.name && f !== data.factory.key) throw new Refused(404, 'no such factory');
}
/** `view@PROJECT` when the page shows one (`?project=`) and the view differs; the plain name is the whole factory. */
const named = (url: URL, name: string): string => (texts.has(`${name}@${url.searchParams.get('project')}`) ? `${name}@${url.searchParams.get('project')}` : name);
async function command(req: IncomingMessage, res: ServerResponse, url: URL, name: string, who: Caller): Promise<void> {
  forFactory(url);
  const body = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await bodyOf(req);
  if (closing) return json(res, NOT_TAKEN.status, NOT_TAKEN.body);
  const n = ++commands;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const over = (): void => {
    clearTimeout(timer);
    waiting.delete(n);
  };
  const me: Waiting = {
    res,
    answer: (status, b) => (over(), json(res, status, b)),
    withdraw: () => Atomics.compareExchange(flag, 0, WAITS, WITHDRAWN) === WAITS,
  };
  const timer = setTimeout(() => void (me.withdraw() && me.answer(NOT_TAKEN.status, NOT_TAKEN.body)), TAKE_MS);
  waiting.set(n, me);
  // a caller that went away before it was taken wants nothing any more
  res.on('close', () => void (!res.writableEnded && me.withdraw() && over()));
  tell({ t: 'command', n, name: `${req.method === 'GET' ? 'GET ' : ''}${name}`, body, who, flag });
}
async function view(res: ServerResponse, url: URL, name: string): Promise<void> {
  if (!(await fresh(res, () => [named(url, name)]))) return;
  const text = texts.get(named(url, name));
  if (text === undefined) throw new Refused(404, 'no such view');
  send(res, 200, 'application/json', text);
}

// ---- the public port ----

const door = new Door({
  sessions: new Sessions(data.home),
  home: data.home,
  controlSecret: data.controlSecret,
  port: () => publicPort,
  // a page that is open is signed out too, not only the next one
  onEndAll: () => {
    for (const s of streams) if (!s.phone) s.res.destroy();
  },
});

async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${publicPort}`);
  const path = url.pathname;
  const get = req.method === 'GET';
  // Every request: Host must be us (blocks DNS rebinding); a foreign Origin is refused (blocks cross-site calls).
  const hosts = [`127.0.0.1:${publicPort}`, `localhost:${publicPort}`];
  if (!hosts.includes(req.headers.host ?? '')) throw new Refused(403, 'foreign host');
  if (req.headers.origin !== undefined && !hosts.some((h) => req.headers.origin === `http://${h}`)) throw new Refused(403, 'foreign origin');

  // `core`: the thread that holds the facts: how long ago it last turned, and whether the first views are there
  if (get && path === '/api/health') return json(res, 200, { ok: true, version: data.version, uptime_s: Math.round((Date.now() - data.startedAt) / 1000), pid: process.pid, last_tick: beat.last_tick, ...(beat.trouble ? { trouble: beat.trouble } : {}), core: { silent_ms: Math.max(0, Date.now() - lastBeat), ready }, stale: builds.age });
  if (await door.answer(req, res, url)) return;
  // this machine's terminal: the control secret, which only the owner of the home can read, is the proof
  if (path.startsWith('/api/control/')) {
    if (!bears(req, data.controlSecret)) throw new Refused(403, 'bad control secret');
    const name = path.slice('/api/control/'.length);
    if (get && name.startsWith('views/')) return view(res, url, name.slice('views/'.length));
    // the timer of board.example.com still runs the old Tiller's `readonly snapshot` (REQ-613), which asks here
    if (get && name === 'readonly') return forFactory(url), view(res, url, 'ro');
    if (get ||req.method === 'POST') return command(req, res, url, name, { by: 'coordinator', from: 'cli' });
    throw new Refused(404, 'not found');
  }
  // the session of a worker hands in its verdict, with the token Tiller gave that attempt and nothing else
  const auth = req.headers.authorization ?? '';
  if (req.method === 'POST' && /^\/api\/verify\/(check|pass)$/.test(path) && auth.startsWith('Bearer ')) return command(req, res, url, path.slice('/api/'.length), { by: 'attempt', from: 'cli', token: auth.slice(7) });
  if (!door.enter(req, res)) {
    if (door.signedOut(req, res)) return;
    throw new Refused(403, 'no session: sign in with `tiller login`');
  }
  // a sign-in that is not known to be the person's looks and does nothing: what it approves is not their decision
  if (!get && !(await door.mayAct(req))) throw new Refused(403, NOT_YOURS);
  if (get && path === WATCH_PATH) return send(res, 200, 'text/javascript', WATCH_JS);
  if (get && path === NOTICE_PATH) return send(res, 200, 'text/javascript', noticeJs(builds.age, Math.max(0, Date.now() - lastBeat), [beat.trouble], builds.built));
  if (get && (path === '/' || path.startsWith('/assets/') || path.startsWith('/spr/'))) {
    const f = await uiFile(path);
    if (f) return sendFile(res, f.file, path === '/' ? withWatch(withNotice(f.body.toString('utf8'))) : f.body);
    if (path === '/') return send(res, 200, 'text/html', NOT_BUILT);
  } else if (get && (path === '/api/stream' || path.startsWith('/api/views/'))) {
    forFactory(url);
    if (path !== '/api/stream') return view(res, url, path.slice('/api/views/'.length));
    const asked = (url.searchParams.get('views') ?? '').split(',').filter(Boolean);
    const these = (): string[] => (asked.length ? asked : [...texts.keys()].filter((v) => v !== 'ro' && !v.includes('@'))).map((v) => named(url, v));
    if (await fresh(res, these)) stream(req, res, url, these());
    return;
  } else if (path.startsWith('/api/') && (get || req.method === 'POST')) return command(req, res, url, path.slice('/api/'.length), { by: 'person', from: 'browser' });
  throw new Refused(404, 'not found');
}

const serve = (handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): Server =>
  createServer((req, res) => {
    handler(req, res).catch((e: unknown) => {
      if (!(e instanceof Refused)) console.error('http thread', e);
      const [status, message] = e instanceof Refused ? [e.status, e.message] : [500, 'internal error'];
      if (res.headersSent) return void res.destroy();
      if ((req.headers.accept ?? '').includes('text/html')) return send(res, status, 'text/html', `<!doctype html><meta charset="utf-8"><title>${status}</title><h1>${status}</h1><p>${esc(message)}</p>`);
      json(res, status, { error: message });
    });
  });

// ---- the read-only copy: a phone or a second screen, reached through a reverse proxy (scripts/readonly-proxy). It
// answers GET and HEAD only, behind a token of its own, and holds one view, cut down for it (phone.ts). ----

const COOKIE = 'tiller_ro';
const SAFE = { 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'cross-origin-resource-policy': 'same-origin' };
const PHONE_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
let fails: number[] = [];
async function phone(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const o = data.phone as NonNullable<ThreadData['phone']>;
  const say = (status: number, body: string, headers: Record<string, string> = {}, type = 'text/plain'): void => send(res, status, type, body, { ...SAFE, ...headers });
  if (req.method !== 'GET' && req.method !== 'HEAD') return say(405, 'read-only', { allow: 'GET, HEAD' });
  if (o.allowHosts?.length && !o.allowHosts.includes((req.headers.host ?? '').toLowerCase())) return say(403, 'forbidden');
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  if (path === '/ro/ping') return say(200, '{"ok":true}', {}, 'application/json');
  fails = fails.filter((t) => Date.now() - t < 60_000);
  if (fails.length >= 20) return say(429, 'too many tries', { 'retry-after': '60' });
  const linked = url.searchParams.get('t');
  const auth = req.headers.authorization ?? '';
  const own = req.headers['x-tiller-token'];
  const token = linked || (auth.startsWith('Bearer ') ? auth.slice(7) : typeof own === 'string' ? own : readCookie(req.headers.cookie, COOKIE));
  if (!token || !safeEqual(token, o.token)) {
    fails.push(Date.now());
    return say(403, 'forbidden');
  }
  // a link with the token sets the cookie and goes to the page without the token in its address
  if (linked) {
    url.searchParams.delete('t');
    const rest = url.searchParams.toString();
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return say(302, '', { location: `${path === '/ro/view' || path === '/ro/stream' ? path : '/'}${rest ? `?${rest}` : ''}`, 'set-cookie': `${COOKIE}=${o.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}` });
  }
  if (path === '/ro/view' || path === '/ro/stream') {
    if (!(await fresh(res, () => [named(url, 'ro')]))) return;
    return path === '/ro/view' ? say(200, texts.get(named(url, 'ro')) as string, {}, 'application/json') : stream(req, res, url, [named(url, 'ro')], true);
  }
  const f = path === '/' || path.startsWith('/assets/') ? await uiFile(path) : undefined;
  if (!f) return say(404, path === '/' ? 'not built' : 'not found');
  if (path !== '/') return sendFile(res, f.file, f.body);
  const stale = staleLine(builds.age);
  const bar = stale ? `<div role="status" id="build-notice" style="position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;padding:8px 14px;border-radius:8px;background:#f2c94c;color:#1c2233;font:600 14px/20px system-ui,sans-serif">${stale}</div>\n  </body>` : '</body>';
  say(200, f.body.toString('utf8').replace('<head>', '<head>\n    <meta name="tiller-readonly" content="1" />').replace('</body>', bar), { 'content-security-policy': PHONE_CSP }, 'text/html');
}

// ---- start and end ----

// A disk that fails takes no alert, and one that stands holds the main thread. So the push for it goes from here, past the log and
// the effects port: the one call out that is stored nowhere. To ring twice does no harm.
function watchDisk({ url, troubleMs = 30_000, silentMs = 3 * 60_000, againMs = 30 * 60_000 }: NonNullable<ThreadData['alarm']>): () => void {
  const push = pushDoer(url);
  let since: number | undefined;
  let next = 0;
  let ringing = false;
  const timer = setInterval(() => {
    const now = Date.now();
    const silent = now - lastBeat;
    const why = silent > silentMs ? `the core has not turned for ${Math.round(silent / 1000)} s: the disk may stand still` : beat.trouble;
    if (why === undefined) return void (since = undefined);
    since ??= now;
    // a silence has lasted its time already
    if (ringing || now < next || (silent <= silentMs && now - since < troubleMs)) return;
    ringing = true;
    push({ title: 'Tiller: tiller-sick', text: why })
      .then(() => (next = Date.now() + againMs))
      .catch((e: unknown) => {
        console.error('disk alarm', e);
        next = Date.now() + Math.min(againMs, 60_000);
      })
      .finally(() => (ringing = false));
  }, Math.min(1000, troubleMs, silentMs));
  return () => clearInterval(timer);
}

const servers = [serve(answer), ...(data.phone ? [serve(phone)] : [])];
const stopAlarm = data.alarm ? watchDisk(data.alarm) : () => undefined;
const stopAges = every('web/age', 3_000, { limit_ms: 60_000, run: lookAtBuilds }, (key, text) => tell({ t: 'stuck', key, text }));

async function close(): Promise<void> {
  closing = true;
  for (const w of [...wakes]) w();
  // what was not taken is told so; of what was taken and did not end in time the connection breaks, and the same
  // command sent again after the start gives its answer
  for (const c of [...waiting.values()]) {
    if (c.withdraw()) c.answer(NOT_TAKEN.status, NOT_TAKEN.body);
    else c.res.destroy();
  }
  stopAges();
  stopAlarm();
  for (const s of streams) s.res.destroy();
  for (const s of servers) s.close();
  await sleep(100);
  for (const s of servers) s.closeAllConnections();
  port.close();
}

port.on('message', (m: ToThread) => {
  lastBeat = Date.now();
  if (m.t === 'beat') beat = m;
  else if (m.t === 'answer') waiting.get(m.n)?.answer(m.status, m.body);
  else if (m.t === 'synced') synced = Math.max(synced, m.n);
  else if (m.t === 'close') return void close();
  else {
    if (m.full) {
      texts.clear();
      patches = [];
      // the patches between are gone: an open page takes a new snapshot when it comes back
      for (const s of streams) s.res.destroy();
    }
    epoch = m.epoch;
    rev = m.rev;
    ready = true;
    for (const [v, text] of Object.entries(m.views)) texts.set(v, text);
    patches.push(...m.patches);
    if (patches.length > KEEP) patches = patches.slice(-KEEP);
    for (const p of m.patches) for (const s of streams) if (s.want.has(p.view)) s.res.write(frame(p.rev, 'patch', p.text));
  }
  for (const w of [...wakes]) w();
});

/** systemd holds the port over a restart (tiller-next.socket), so nobody is refused in between. */
const held = process.env.LISTEN_PID === String(process.pid) && Number(process.env.LISTEN_FDS) >= 1;
const listen = (s: Server, at: number, fd?: number): Promise<number> =>
  new Promise((resolve, reject) => {
    s.once('error', reject);
    s.listen(fd === undefined ? { port: at, host: '127.0.0.1' } : { fd }, () => {
      const a = s.address();
      resolve(typeof a === 'object' && a ? a.port : at);
    });
  });
try {
  publicPort = await listen(servers[0] as Server, data.port, held ? 3 : undefined);
  if (servers[1] && data.phone) phonePort = await listen(servers[1], data.phone.port);
  tell({ t: 'ready', port: publicPort, ...(phonePort === undefined ? {} : { phone: phonePort }) });
  reading = readUi().finally(() => (reading = undefined));
  void lookAtBuilds();
} catch (e) {
  tell({ t: 'failed', code: (e as NodeJS.ErrnoException).code, message: (e as Error).message });
  for (const s of servers) s.close();
  stopAges();
  stopAlarm();
  port.close();
}
