// Signed in once, signed in for 90 days: over restarts, in this home only. And what a browser without a session gets.
import { cpSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { notLive } from './home.ts';
import { readBrowsers, SESSION_FILE, SESSION_MS, Sessions } from './login.ts';
import { newHome, stand, takeLive, type Stand } from './testing/stand.ts';

const DAY = 24 * 3600_000;
const open: Stand[] = [];
const go = async (home: string): Promise<Stand> => {
  const t = await stand({ home });
  open.push(t);
  return t;
};
const stop = async (t: Stand): Promise<void> => {
  open.splice(open.indexOf(t), 1);
  await t.close();
};
afterEach(async () => {
  for (const t of [...open]) await stop(t);
});
const HTML = { accept: 'text/html' };
/** The tests take any free port, and a cookie is named after its port. */
const as = (t: Stand, sid: string): { cookie: string } => ({ cookie: `tiller_session_${t.port}=${sid}` });
const sidOf = (cookie: string): string => cookie.split('=')[1] as string;
const linkOf = async (t: Stand): Promise<string> => (await t.cli('login-url', {})).body.url as string;

describe('a browser that signed in', () => {
  test('stays signed in over a restart; the home holds only a hash, mode 600', async () => {
    const home = newHome();
    const a = await go(home);
    const r = await fetch(await linkOf(a), { redirect: 'manual' });
    const cookie = r.headers.get('set-cookie') ?? '';
    const sid = /=([^;]+)/.exec(cookie)?.[1] as string;
    expect(cookie).toBe(`tiller_session_${a.port}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${90 * 86_400}`);
    await stop(a);
    const file = join(home, SESSION_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(sid);
    const b = await go(home);
    expect((await b.api('/api/views/meta', as(b, sid))).status).toBe(200);
    // what the file holds is not a key
    expect((await b.api('/api/views/meta', as(b, readBrowsers(home)[0]?.hash as string))).status).toBe(403);
  });

  test('is signed out 90 days after its last use, not after the first', async () => {
    const home = newHome();
    let now = Date.now();
    let s = new Sessions(home, () => now);
    const sid = (await s.redeem(s.newLink())) as string;
    expect(s.use(sid)).toBe(false);
    for (let i = 0; i < 3; i++) {
      now += SESSION_MS - DAY;
      expect(s.use(sid), 'the cookie gets a new life').toBe(true);
      expect(s.use(sid), 'once an hour').toBe(false);
      await waitFor(() => readBrowsers(home)[0]?.used === now, 'the use on disk');
      s = new Sessions(home, () => now);
    }
    now += SESSION_MS + 1;
    expect(s.valid(sid)).toBe(false);
    expect(new Sessions(home, () => now).list()).toEqual([]);
  });

  test('a link holds for ten minutes and once', async () => {
    let now = Date.now();
    const s = new Sessions(newHome(), () => now);
    const [late, once] = [s.newLink(), s.newLink()];
    expect(await s.redeem(once)).toBeTypeOf('string');
    expect(await s.redeem(once)).toBeUndefined();
    now += 10 * 60_000 + 1;
    expect(await s.redeem(late)).toBeUndefined();
  });

  test('keeps its session when it opens a second link, and an old link only leads to the page', async () => {
    const home = newHome();
    const t = await go(home);
    const cookie = await t.signIn();
    const link = await linkOf(t);
    for (let i = 0; i < 2; i++) {
      const r = await fetch(link, { redirect: 'manual', headers: { cookie } });
      expect([r.status, r.headers.get('location')]).toEqual([302, '/']);
      expect(r.headers.get('set-cookie')).toContain(sidOf(cookie));
    }
    expect(readBrowsers(home)).toHaveLength(1);
  });

  test('is a stranger in every copy of the home, and no copy is live', async () => {
    const home = newHome();
    takeLive(home);
    const t = await go(home);
    const sid = sidOf(await t.signIn());
    expect(notLive(home)).toBeUndefined();
    const root = makeTemp('tiller-sign-in-copies-');
    const copies = { cp: join(root, 'cp'), fileOnly: newHome() };
    cpSync(home, copies.cp, { recursive: true, preserveTimestamps: true });
    rmSync(join(copies.cp, 'daemon.json')); // it names the one of the original, which runs
    // also one that says it is the copy's own path
    for (const f of [SESSION_FILE, '.tiller-live']) writeFileSync(join(copies.cp, f), readFileSync(join(copies.cp, f), 'utf8').replace(home, copies.cp));
    expect(notLive(copies.cp)).toContain('copied or restored');
    cpSync(join(home, SESSION_FILE), join(copies.fileOnly, SESSION_FILE));
    for (const [how, dir] of Object.entries(copies)) {
      const c = await go(dir);
      expect((await c.api('/api/views/meta', as(c, sid))).status, how).toBe(403);
      await stop(c);
    }
    // a backup put back in the same place
    await stop(t);
    renameSync(home, `${home}.old`);
    cpSync(`${home}.old`, home, { recursive: true, preserveTimestamps: true });
    for (const h of [home, `${home}.old`]) {
      expect(readBrowsers(h)).toEqual([]);
      expect(notLive(h)).toBeTypeOf('string');
    }
  });

  test('a signed-out one stays out after a restart, and signing out all ends every one', async () => {
    const home = newHome();
    const a = await go(home);
    const [one, other] = [await a.signIn(), await a.signIn()];
    const out = await a.api('/api/session/logout', { method: 'POST', cookie: one });
    expect([out.status, out.headers.get('set-cookie')]).toEqual([204, `tiller_session_${a.port}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`]);
    await stop(a);
    const b = await go(home);
    expect((await b.api('/api/views/meta', as(b, sidOf(one)))).status).toBe(403);
    expect((await b.api('/api/views/meta', as(b, sidOf(other)))).status).toBe(200);
    expect((await b.cli('browsers')).body.browsers).toHaveLength(1);
    expect((await b.cli('browsers/end', {})).body).toEqual({ ended: 1 });
    expect((await b.api('/api/views/meta', as(b, sidOf(other)))).status).toBe(403);
    expect(readBrowsers(home)).toEqual([]);
  });
});

test('a browser without a session gets the sign-in page, a program its 403', async () => {
  const t = await go(newHome());
  for (const path of ['/', '/api/views/meta', '/auth?t=used']) {
    const r = await t.api(path, { headers: HTML });
    expect(r.status).toBe(403);
    for (const s of ['把这句话发给 Claude', 'Send this to Claude', 'scripts/tiller login']) expect(r.text).toContain(s);
    expect(r.text).not.toContain('/auth?t=');
  }
  expect((await t.api('/')).body).toEqual({ error: expect.stringContaining('tiller login') as string });
  expect((await t.api('/api/session')).body).toEqual({ signed_in: false });
  const cookie = await t.signIn();
  expect((await t.api('/api/session', { cookie })).body).toEqual({ signed_in: true });
});

test('the doors: who is let in, and to what', async () => {
  const calls: unknown[] = [];
  const t = await stand({ stand: { commands: { 'verify/pass': (_b, who) => (calls.push(who), { status: 200, body: {} }), 'verify/skip': () => ({ status: 200, body: {} }), 'drive/mode': (_b, who) => (calls.push(who), { status: 200, body: {} }) } } });
  open.push(t);
  const cookie = await t.signIn();
  const secret = { authorization: `Bearer ${(JSON.parse(readFileSync(join(t.home, 'daemon.json'), 'utf8')) as { control_secret: string }).control_secret}` };
  expect(statSync(join(t.home, 'daemon.json')).mode & 0o777).toBe(0o600);
  const status = async (...a: Parameters<Stand['api']>): Promise<number> => (await t.api(...a)).status;
  // no way to a link, to the list or to a command without the secret of the home, also not for a signed-in page
  for (const p of ['login-url', 'browsers/end', 'drive/mode']) {
    expect(await status(`/api/control/${p}`, { body: {}, cookie }), p).toBe(403);
    expect(await status(`/api/control/${p}`, { body: {}, headers: { authorization: 'Bearer wrong' } }), p).toBe(403);
  }
  expect(await status('/api/control/browsers', { cookie })).toBe(403);
  // a foreign page and a foreign name of this machine
  expect(await status('/api/drive/mode', { body: {}, cookie, headers: { origin: 'http://evil.example' } })).toBe(403);
  expect(await status('/api/health')).toBe(200);
  expect(await status('/api/drive/mode', { body: {} })).toBe(403);
  // the page may, and is the person; the command line may, and is the coordinator
  expect(await status('/api/drive/mode', { body: {}, cookie })).toBe(200);
  expect(await status('/api/control/drive/mode', { body: {}, headers: secret })).toBe(200);
  // a worker's session: its verdict, with its own token, and nothing else
  expect(await status('/api/verify/pass', { body: {}, headers: { authorization: 'Bearer of-the-attempt' } })).toBe(200);
  for (const p of ['verify/skip', 'drive/mode', 'decisions/resolve']) expect(await status(`/api/${p}`, { body: {}, headers: { authorization: 'Bearer of-the-attempt' } }), p).toBe(403);
  expect(calls).toEqual([{ by: 'person', from: 'browser' }, { by: 'coordinator', from: 'cli' }, { by: 'attempt', from: 'cli', token: 'of-the-attempt' }]);
  // what only the person decides is not the command line's, and what the coordinator writes down is not the page's
  for (const p of ['decisions/resolve', 'decisions/accept_change', 'release/start', 'talk/post']) expect(await status(`/api/control/${p}`, { body: {}, headers: secret }), p).toBe(404);
  for (const p of ['drive/record_answer', 'drive/ask_user', 'drive/withdraw_question', 'inbox/reply', 'verify/pass', 'verify/skip']) expect(await status(`/api/${p}`, { body: {}, cookie }), p).toBe(404);
  expect(existsSync(join(t.home, 'daemon.json'))).toBe(true);
});
