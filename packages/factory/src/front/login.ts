// Who is at the page: the sign-in link, the browsers that are signed in, and what one without a session gets. A browser
// stays signed in for 90 days after its last use, over restarts, in this folder only. Plain Node runs this file.
// why-long: the two scripts a page runs about its own sign-in stand here, with the doors they ask.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { open, realpath, rename, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { idOf, loginLine, same, type FileId } from './home.ts';
import { fromWords, originOfRequest, type Origin } from './origin.ts';

const ONE_TIME_MS = 10 * 60_000;
export const SESSION_MS = 90 * 24 * 3600_000;
/** How stale the stored time of the last use, and the life of the cookie, may get before both are renewed. */
const RENEW_MS = 3600_000;

export const secret = (): string => randomBytes(32).toString('base64url');
const hashOf = (sid: string): string => createHash('sha256').update(sid).digest('hex');
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
/** Is this the bearer of `key`? */
export const bears = (req: IncomingMessage, key: string): boolean => {
  const auth = req.headers.authorization ?? '';
  return auth.startsWith('Bearer ') && safeEqual(auth.slice(7), key);
};

/** Cookies do not know ports: with one name for all, signing in to a copy on another port would sign out of this one. */
const cookieName = (port: number): string => `tiller_session_${port}`;
const cookie = (port: number, sid: string, seconds: number): string => `${cookieName(port)}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}`;
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

// ---- the file: hashes only, so reading it signs nobody in; and it holds for this folder only, like `.tiller-live` ----

/**
 * `hash`: of the id in the cookie. `used`: the last use. `trusted` false: a sign-in that is not known to be the person's; it
 * only looks. Absent is true: signed in before this was told apart. `refused`: how often it tried to do something.
 */
export type Browser = { hash: string; made: number; used: number; trusted?: boolean; from?: Origin; refused?: number };
/** A sign-in that waits for the person's word. `id` names it on the page and is no key. */
export type Unknown = { id: string; made: number; from: string; refused: number };
const idFor = (b: Browser): string => b.hash.slice(0, 12);
type Stored = { v: 1; home: string; dir: FileId; file: FileId; sessions: Browser[] };
export const SESSION_FILE = 'browser-sessions.json';

/** None when there is no file, when it cannot be read, or when it was not written in this folder. */
export function readBrowsers(home: string): Browser[] {
  const path = join(home, SESSION_FILE);
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as Stored;
    const here = r.v === 1 && r.home === realpathSync(home) && same(r.dir, idOf(statSync(home, { bigint: true }))) && same(r.file, idOf(statSync(path, { bigint: true })));
    return here ? r.sessions.filter((s) => typeof s.hash === 'string' && Number.isFinite(s.made) && Number.isFinite(s.used)) : [];
  } catch {
    return [];
  }
}
async function writeBrowsers(home: string, sessions: Browser[]): Promise<void> {
  const path = join(home, SESSION_FILE);
  await rm(`${path}.tmp`, { force: true });
  const f = await open(`${path}.tmp`, 'wx', 0o600);
  try {
    const r: Stored = { v: 1, home: await realpath(home), dir: idOf(await stat(home, { bigint: true })), file: idOf(await f.stat({ bigint: true })), sessions };
    await f.writeFile(`${JSON.stringify(r)}\n`);
    await f.sync();
  } finally {
    await f.close();
  }
  // a rename keeps the number and the birth time of the file
  await rename(`${path}.tmp`, path);
}
/** With no Tiller running: nobody stays signed in. */
export const forgetBrowsers = (home: string): void => rmSync(join(home, SESSION_FILE), { force: true });

const notStored = (e: unknown): void => console.error(`browser sessions not stored: ${e instanceof Error ? e.message : String(e)}`);

/** One-time links (in memory) and signed-in browsers (in the home). The id itself is in the cookie and nowhere else. */
export class Sessions {
  private readonly oneTime = new Map<string, number>();
  private readonly kept: Map<string, Browser>;
  /** The last use that is on disk, by hash. */
  private readonly saved = new Map<string, number>();
  private writing: Promise<void> = Promise.resolve();
  private readonly home: string;
  private readonly now: () => number;
  /** When a browser last arrived with a link. */
  lastLogin = 0;

  constructor(home: string, now: () => number = Date.now) {
    this.home = home;
    this.now = now;
    this.kept = new Map(readBrowsers(home).map((s) => [s.hash, s]));
    for (const s of this.kept.values()) this.saved.set(s.hash, s.used);
  }

  newLink(): string {
    const t = secret();
    this.oneTime.set(t, this.now() + ONE_TIME_MS);
    return t;
  }
  /**
   * Spends a link. Gives the id of a session, or undefined. `have`: the browser's own one, kept when it still holds.
   * A new one is the person's only when it is a browser and no other one of theirs is signed in.
   */
  async redeem(token: string, have?: string, from?: Origin): Promise<string | undefined> {
    const until = this.oneTime.get(token);
    this.oneTime.delete(token);
    if (until === undefined || until < this.now()) return undefined;
    this.lastLogin = this.now();
    if (have && this.valid(have)) return have;
    const sid = secret();
    const hash = hashOf(sid);
    const trusted = !from?.script && !this.live().some((b) => b.trusted !== false);
    this.kept.set(hash, { hash, made: this.now(), used: this.now(), trusted, ...(from ? { from } : {}) });
    // a disk that refuses costs the session at the next restart, not the sign-in now
    await this.save().catch(notStored);
    return sid;
  }

  private find(sid: string | undefined): Browser | undefined {
    const s = sid ? this.kept.get(hashOf(sid)) : undefined;
    return s && s.used + SESSION_MS >= this.now() ? s : undefined;
  }
  valid(sid: string | undefined): boolean {
    return this.find(sid) !== undefined;
  }
  /** Is what this one decides the person's decision? */
  trusted(sid: string | undefined): boolean {
    const s = this.find(sid);
    return s !== undefined && s.trusted !== false;
  }
  /** It tried to do something and was not let: that is told to the person. */
  async refused(sid: string): Promise<void> {
    const s = this.find(sid);
    if (!s) return;
    s.refused = (s.refused ?? 0) + 1;
    await this.save().catch(notStored);
  }
  unknown(): Unknown[] {
    return this.live().filter((b) => b.trusted === false).map((b) => ({ id: idFor(b), made: b.made, from: fromWords(b.from), refused: b.refused ?? 0 }));
  }
  /** The person says this one is theirs. */
  async accept(id: string): Promise<boolean> {
    const s = this.live().find((b) => idFor(b) === id);
    if (!s) return false;
    s.trusted = true;
    delete s.refused;
    await this.save();
    return true;
  }
  /** Every other one is signed out, and every link not yet used is void. */
  async endOthers(sid: string): Promise<number> {
    const mine = hashOf(sid);
    const others = this.live().filter((b) => b.hash !== mine);
    for (const b of others) this.kept.delete(b.hash);
    this.oneTime.clear();
    await this.save();
    return others.length;
  }
  /** A request of a signed-in browser. True when its cookie is due for a new life. */
  use(sid: string): boolean {
    const s = this.find(sid);
    if (!s) return false;
    s.used = this.now();
    if (s.used - (this.saved.get(s.hash) ?? 0) < RENEW_MS) return false;
    this.saved.set(s.hash, s.used);
    void this.save().catch(notStored);
    return true;
  }
  /** Rejects when the end is not on disk: the session would be back after a restart. */
  async end(sid: string): Promise<void> {
    this.kept.delete(hashOf(sid));
    await this.save();
  }
  async endAll(): Promise<number> {
    const n = this.list().length;
    this.kept.clear();
    this.oneTime.clear();
    await this.save();
    return n;
  }
  list(): { made: number; used: number; yours: boolean; from?: string }[] {
    return this.live().map(({ made, used, trusted, from }) => ({ made, used, yours: trusted !== false, ...(from ? { from: fromWords(from) } : {}) }));
  }
  private live(): Browser[] {
    for (const s of this.kept.values()) if (s.used + SESSION_MS < this.now()) this.kept.delete(s.hash);
    return [...this.kept.values()];
  }
  /** One write at a time; each writes what holds when its turn comes. */
  private save(): Promise<void> {
    const mine = this.writing.then(async () => {
      const all = this.live().map((s) => ({ ...s }));
      await writeBrowsers(this.home, all);
      this.saved.clear();
      for (const s of all) this.saved.set(s.hash, s.used);
    });
    this.writing = mine.catch(() => undefined);
    return mine;
  }
}

// ---- the door ----

export type DoorOptions = {
  sessions: Sessions;
  home: string;
  controlSecret: string;
  /** The public port. */
  port: () => number;
  /** Every browser was signed out: end what is still open. */
  onEndAll: () => void;
};
export const NOT_YOURS = '这个登录不算你的：只能看，没有做 · This sign-in is not counted as yours: nothing was done';
const json = (res: ServerResponse, status: number, body: unknown): true => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
  return true;
};

export class Door {
  private readonly o: DoorOptions;
  constructor(o: DoorOptions) {
    this.o = o;
  }
  private sid(req: IncomingMessage): string | undefined {
    return readCookie(req.headers.cookie, cookieName(this.o.port()));
  }
  private life(sid: string): string {
    return cookie(this.o.port(), sid, SESSION_MS / 1000);
  }

  /** True when the request was one of the door's own and is answered. Host and Origin are checked before. */
  async answer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const { sessions, port } = this.o;
    const what = `${req.method ?? 'GET'} ${url.pathname}`;
    const sid = this.sid(req);
    switch (what) {
      case 'POST /api/control/login-url':
      case 'GET /api/control/browsers':
      case 'POST /api/control/browsers/end': {
        if (!bears(req, this.o.controlSecret)) return json(res, 403, { error: 'bad control secret' });
        if (what === 'POST /api/control/login-url') return json(res, 200, { url: `http://127.0.0.1:${port()}/auth?t=${sessions.newLink()}` });
        if (what === 'GET /api/control/browsers') return json(res, 200, { browsers: sessions.list(), last_login: sessions.lastLogin });
        return json(res, 200, { ended: await sessions.endAll().finally(this.o.onEndAll) });
      }
      case 'GET /auth': {
        const got = await sessions.redeem(url.searchParams.get('t') ?? '', sid, await originOfRequest(req));
        // an old link in a browser that is signed in is only a way to the page
        const now = got ?? (sessions.valid(sid) ? sid : undefined);
        if (!now) return this.signedOut(req, res) || json(res, 403, { error: 'login link invalid or already used; run `tiller login` for a new one' });
        res.writeHead(302, { location: '/', 'set-cookie': this.life(now), 'cache-control': 'no-store' });
        res.end();
        return true;
      }
      // what a page without a session may ask: is this browser signed in by now?
      case 'GET /api/session':
        return json(res, 200, { signed_in: sessions.valid(sid) });
      case 'GET /api/session/watch':
        if (!sid || !sessions.valid(sid)) return false;
        return json(res, 200, sessions.trusted(sid) ? { yours: true, others: sessions.unknown() } : { yours: false, others: [] });
      // only the person's own page says which sign-in is theirs, and signs the rest out
      case 'POST /api/session/accept':
      case 'POST /api/session/kick': {
        if (!sid || !sessions.valid(sid)) return false;
        if (!sessions.trusted(sid)) {
          await sessions.refused(sid);
          return json(res, 403, { error: NOT_YOURS });
        }
        if (what === 'POST /api/session/kick') return json(res, 200, { ended: await sessions.endOthers(sid).finally(this.o.onEndAll) });
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) if ((size += (c as Buffer).length) < 1000) chunks.push(c as Buffer);
        const id = /"id"\s*:\s*"([0-9a-f]{12})"/.exec(Buffer.concat(chunks).toString('utf8'))?.[1];
        return id && (await sessions.accept(id)) ? json(res, 200, {}) : json(res, 404, { error: 'no such sign-in' });
      }
      case 'POST /api/session/logout':
        if (!sid || !sessions.valid(sid)) return false;
        await sessions.end(sid);
        res.writeHead(204, { 'set-cookie': cookie(port(), '', 0) });
        res.end();
        return true;
      default:
        return false;
    }
  }

  /** May this signed-in request change something? A refusal is counted, to tell the person of it. */
  async mayAct(req: IncomingMessage): Promise<boolean> {
    const sid = this.sid(req);
    if (this.o.sessions.trusted(sid)) return true;
    if (sid) await this.o.sessions.refused(sid);
    return false;
  }

  /** Has this request a session? It counts as a use, and now and then the answer carries the cookie with a new life. */
  enter(req: IncomingMessage, res: ServerResponse): boolean {
    const sid = this.sid(req);
    if (!sid || !this.o.sessions.valid(sid)) return false;
    if (this.o.sessions.use(sid)) res.setHeader('set-cookie', this.life(sid));
    return true;
  }

  /** A person's browser without a session gets the sign-in page. False: not a page load, the caller refuses. */
  signedOut(req: IncomingMessage, res: ServerResponse): boolean {
    if (req.method !== 'GET' || !(req.headers.accept ?? '').includes('text/html')) return false;
    res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
    res.end(signInPage(loginLine(this.o.home)));
    return true;
  }
}

// ---- the bar on the page that tells of a sign-in that is not known to be the person's, with the two answers to it. A
// script of its own, like the bar of an old build: it stands over every page, also an old one. ----

export const WATCH_PATH = '/session-watch.js';
export const withWatch = (html: string): string => html.replace('</body>', `  <script src="${WATCH_PATH}" defer></script>\n  </body>`);
export const WATCH_JS = `(() => {
  const lang = () => (new URLSearchParams(location.search).get('lang') || localStorage.getItem('tiller.lang') || 'zh') === 'en' ? 'en' : 'zh';
  const WORDS = {
    zh: { new: '有一个新登录，不是这个浏览器发起的', from: '从', not: '它还不算你的：只能看', clicked: (n) => '它点过 ' + n + ' 次同意或操作，都不算你的决定', kick: '踢掉别的，只留我', mine: '这是我', you: '这个登录不算你的：只能看，这里点的“同意”不算数。到你原来的页面点“这是我”；原来的页面没了，让 Claude 运行 tiller login end，再运行 tiller login。', failed: '没做成，再点一次' },
    en: { new: 'A new sign-in that this browser did not start', from: 'from', not: 'not counted as yours: view only', clicked: (n) => 'it clicked approve or another action ' + n + ' time(s): none counts as your decision', kick: 'Sign out all others', mine: 'That was me', you: 'This sign-in is not counted as yours: view only, an approval here does not count. Press “That was me” on your own page; if that is gone, have Claude run tiller login end, then tiller login.', failed: 'Not done, press again' },
  };
  let shown = '';
  const el = (tag, text, css) => Object.assign(document.createElement(tag), { textContent: text, ...(css ? { style: css } : {}) });
  async function act(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
    if (!r || !r.ok) alert(WORDS[lang()].failed);
    shown = '';
    await look();
  }
  function button(text, on, id) {
    const b = el('button', text, 'font:700 12px/1 Geist,system-ui,sans-serif;padding:8px 12px;border:0;border-radius:8px;cursor:pointer;background:var(--ink-dark,#1c2233);color:var(--white,#fff)');
    b.type = 'button';
    b.dataset.testid = id;
    b.onclick = on;
    return b;
  }
  async function look() {
    const r = await fetch('/api/session/watch', { cache: 'no-store' }).catch(() => undefined);
    if (!r || !r.ok) return;
    const w = await r.json();
    const mark = JSON.stringify([w, lang()]);
    if (mark === shown) return;
    shown = mark;
    document.getElementById('session-watch')?.remove();
    if (w.yours && !w.others.length) return;
    const t = WORDS[lang()];
    const bar = el('div', '', 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483001;width:max-content;max-width:min(900px,calc(100vw - 48px));padding:12px 16px;border-radius:12px;background:var(--orange,#f59a23);color:var(--ink-dark,#1c2233);font:600 14px/20px Geist,system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35)');
    bar.id = 'session-watch';
    bar.setAttribute('role', 'alert');
    if (!w.yours) bar.append(el('div', t.you));
    else {
      bar.append(el('div', t.new, 'font-weight:700'));
      for (const o of w.others) {
        const row = el('div', '', 'display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:8px');
        const at = new Date(o.made).toLocaleString(lang() === 'en' ? 'en-CA' : 'zh-CN', { hour12: false });
        row.append(el('span', at + ' · ' + t.from + ' ' + o.from + ' · ' + (o.refused ? t.clicked(o.refused) : t.not)), button(t.mine, () => act('/api/session/accept', { id: o.id }), 'session-accept'));
        bar.append(row);
      }
      const last = el('div', '', 'margin-top:12px');
      last.append(button(t.kick, () => act('/api/session/kick', {}), 'session-kick'));
      bar.append(last);
    }
    document.body.append(bar);
  }
  void look();
  setInterval(look, 3000);
})();
`;

// ---- the page without a session. The person has it and the chat with their assistant, no terminal: the one way in is a
// message to send there. The command in it opens the person's own browser, signed in, and this page follows by itself. ----

const SCRIPT = `
const text = document.getElementById('msg').textContent;
const button = document.querySelector('button');
button.onclick = async () => {
  try { await navigator.clipboard.writeText(text); button.textContent = '已复制 · Copied'; }
  catch { getSelection().selectAllChildren(document.getElementById('msg')); }
};
setInterval(async () => {
  try {
    const r = await fetch('/api/session', { cache: 'no-store' });
    if (r.ok && (await r.json()).signed_in) location.pathname === '/auth' ? location.replace('/') : location.reload();
  } catch {}
}, 2000);
`;
const CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`;
export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const signInPage = (line: string): string => `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 Tiller · Sign in</title>
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#12161f;color:#e8ecf4;font:16px/1.5 Geist,system-ui,"Microsoft YaHei",sans-serif}
main{width:min(560px,calc(100vw - 48px))}
h1{font-size:28px;line-height:1.25;margin:0 0 20px}
p{margin:0 0 4px} [lang=en]{color:#a9b3c6}
#msg{margin:20px 0 12px;padding:16px;border-radius:10px;background:#1d2432;font:14px/1.6 ui-monospace,Consolas,monospace;overflow-wrap:anywhere;user-select:all}
button{font:inherit;font-weight:600;line-height:1;padding:14px 20px;border:0;border-radius:10px;background:#f2c94c;color:#1c2233;cursor:pointer}
button:focus-visible{outline:3px solid #e8ecf4;outline-offset:2px}
</style></head><body><main>
<h1>登录 Tiller<br><span lang="en">Sign in to Tiller</span></h1>
<p>把这句话发给 Claude，看板会自己打开。</p>
<p lang="en">Send this to Claude. The board then opens by itself.</p>
<div id="msg">请帮我登录 Tiller（sign me in），运行：${esc(line)}</div>
<button type="button">复制 · Copy</button>
</main><script>${SCRIPT}</script></body></html>`;
