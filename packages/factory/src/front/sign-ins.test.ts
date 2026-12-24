// A sign-in the person did not start: it is told on their page with when and from where, it can be put out with one press,
// and nothing it approves counts.
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { originOf } from './origin.ts';
import { BROWSER, newHome, stand, type Stand } from './testing/stand.ts';
import { WATCH_JS } from './login.ts';

const open: Stand[] = [];
const calls: unknown[] = [];
const go = async (home = newHome()): Promise<Stand> => {
  const t = await stand({ home, stand: { commands: { 'drive/mode': (_b, who) => (calls.push(who), { status: 200, body: {} }) } } });
  open.push(t);
  return t;
};
afterEach(async () => {
  calls.length = 0;
  for (const t of open.splice(0)) await t.close();
});

const linkOf = async (t: Stand): Promise<string> => (await t.cli('login-url', {})).body.url as string;
/** A program signs in by itself: with a link it asked for with the secret of the home, and no browser. */
const program = async (t: Stand): Promise<string> => ((await fetch(await linkOf(t), { redirect: 'manual', headers: { 'user-agent': 'curl/8.5.0' } })).headers.get('set-cookie') ?? '').split(';')[0] as string;
const watch = async (t: Stand, cookie: string) => (await t.api('/api/session/watch', { cookie })).body as { yours: boolean; others: { id: string; made: number; from: string; refused: number }[] };
const act = async (t: Stand, cookie: string): Promise<number> => (await t.api('/api/drive/mode', { cookie, body: {} })).status;

describe('a sign-in the person did not start', () => {
  test('is told with when and from where, does nothing, and what it tried is counted', async () => {
    const t = await go();
    const mine = await t.signIn();
    expect(await watch(t, mine)).toEqual({ yours: true, others: [] });
    const before = Date.now();
    const theirs = await program(t);
    expect(await act(t, theirs)).toBe(403);
    expect(calls).toEqual([]);
    const [seen] = (await watch(t, mine)).others;
    expect(seen).toMatchObject({ from: 'curl/8.5.0', refused: 1 });
    expect(seen?.made).toBeGreaterThanOrEqual(before);
    // it still looks, and can neither accept itself nor put the person out
    expect((await t.api('/api/views/meta', { cookie: theirs })).status).toBe(200);
    expect(await watch(t, theirs)).toEqual({ yours: false, others: [] });
    for (const path of ['accept', 'kick']) expect((await t.api(`/api/session/${path}`, { cookie: theirs, body: { id: seen?.id } })).status).toBe(403);
    expect(await act(t, mine)).toBe(200);
  });

  test('one press signs out all others and voids the links not yet used', async () => {
    const t = await go();
    const mine = await t.signIn();
    const theirs = await program(t);
    const later = await linkOf(t);
    expect((await t.api('/api/session/kick', { cookie: mine, body: {} })).body).toEqual({ ended: 1 });
    expect((await t.api('/api/views/meta', { cookie: theirs })).status).toBe(403);
    expect((await fetch(later, { redirect: 'manual' })).status).toBe(403);
    expect(await act(t, mine)).toBe(200);
  });

  test('a second browser waits for the word of the first, and that holds over a restart', async () => {
    const home = newHome();
    const a = await go(home);
    const [mine, second] = [await a.signIn(), await a.signIn()];
    expect(await act(a, second)).toBe(403);
    const id = (await watch(a, mine)).others[0]?.id;
    await open.splice(0)[0]?.close();
    const b = await go(home);
    // a cookie is named after its port
    const as = (c: string): string => c.replace(/_\d+=/, `_${b.port}=`);
    expect(await act(b, as(second))).toBe(403);
    expect((await b.api('/api/session/accept', { cookie: as(mine), body: { id } })).status).toBe(200);
    expect(await act(b, as(second))).toBe(200);
    expect((await watch(b, as(mine))).others).toEqual([]);
  });

  test('a program that signed in first is not the person, and the browser after it is', async () => {
    const t = await go();
    const theirs = await program(t);
    const mine = await t.signIn();
    expect([await act(t, theirs), await act(t, mine)]).toEqual([403, 200]);
  });

  test('a process of this machine that calls itself a browser is named', { timeout: SPAWN_TIMEOUT }, async () => {
    const t = await go();
    const mine = await t.signIn();
    const script = 'fetch(process.argv[1], { redirect: "manual", headers: { "user-agent": process.argv[2] } }).then(() => process.exit(0))';
    // the connection stays open while the server looks for its owner
    const link = await linkOf(t);
    const code = await new Promise((done) => spawn(process.execPath, ['-e', script, link, BROWSER]).once('exit', done));
    expect(code).toBe(0);
    const [seen] = (await watch(t, mine)).others;
    expect(seen?.from).toMatch(process.platform === 'linux' ? /^node \(pid \d+\) · Chrome · Windows$/ : /^Chrome · Windows$/);
  });
});

type El = { textContent: string; dataset: Record<string, string>; kids: El[]; onclick?: () => unknown; id?: string; append(...e: El[]): void; setAttribute(): void; remove(): void };

test('the bar on the page: when and from where, and its two buttons do what they say', async () => {
  const t = await go();
  const mine = await t.signIn();
  await program(t);
  const body: El[] = [];
  const el = (): El => {
    const e: El = { textContent: '', dataset: {}, kids: [], append: (...k) => void e.kids.push(...k), setAttribute: () => undefined, remove: () => void body.splice(body.indexOf(e), 1) };
    return e;
  };
  const page = {
    document: { createElement: el, body: { append: (e: El) => void body.push(e) }, getElementById: (id: string) => body.find((e) => e.id === id) },
    fetch: (path: string, o: RequestInit = {}) => fetch(`${t.url}${path}`, { ...o, headers: { ...(o.headers as Record<string, string>), cookie: mine } }),
    location: { search: '?lang=en' }, localStorage: { getItem: () => null }, setInterval: () => 0, alert: () => undefined,
  };
  const all = (e: El): El[] => [e, ...e.kids.flatMap(all)];
  const words = (): string => body.flatMap(all).map((e) => e.textContent).join('\n');
  const press = (id: string) => body.flatMap(all).find((e) => e.dataset.testid === id)?.onclick?.();
  new Function(...Object.keys(page), WATCH_JS)(...Object.values(page));
  await waitFor(() => body.length === 1, 'the bar');
  expect(words()).toMatch(/A new sign-in[\s\S]*\d{4}-\d\d-\d\d.* · from curl\/8\.5\.0 · not counted as yours/);
  await press('session-accept');
  await waitFor(() => body.length === 0, 'the bar goes');
  expect((await t.cli('browsers')).body.browsers).toHaveLength(2);
  await program(t).then(() => undefined);
  new Function(...Object.keys(page), WATCH_JS)(...Object.values(page));
  await waitFor(() => body.length === 1, 'the bar again');
  await press('session-kick');
  await waitFor(() => body.length === 0, 'the bar goes');
  expect((await t.cli('browsers')).body.browsers).toHaveLength(1);
});

const GNOME_WEB = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 Epiphany/605.1.15';
const peer = (name: string, ...args: string[]) => ({ name, pid: 1, args: [name, ...args] });

test('who is a person: a browser by what it says and, when it is seen, by what it is', () => {
  // GNOME Web holds its connection in a helper with a name of its own; a browser nobody listed is one too
  for (const [agent, p] of [[BROWSER, undefined], [BROWSER, peer('firefox')], [GNOME_WEB, peer('WebKitNetworkProcess', '7')], [GNOME_WEB, peer('epiphany')], [BROWSER, peer('some-new-browser', 'told to read --headless pages')]] as const) expect(originOf(agent, p).script, p?.name).toBe(false);
  for (const [agent, p] of [['node', undefined], ['', undefined], [BROWSER.replace('Chrome', 'HeadlessChrome'), undefined], [BROWSER, peer('python3.12')], [BROWSER, peer('chrome', '--remote-debugging-port=0')], [GNOME_WEB, peer('WebKitNetworkProcess', '--inspector-pipe')], [BROWSER, peer('firefox', '-juggler-pipe')]] as const) expect(originOf(agent, p).script, p?.name ?? agent).toBe(true);
});

test('the first sign-in of GNOME Web works the board', async () => {
  const t = await go();
  const link = await linkOf(t);
  const cookie = ((await fetch(link, { redirect: 'manual', headers: { 'user-agent': GNOME_WEB } })).headers.get('set-cookie') ?? '').split(';')[0] as string;
  // the test process itself holds this connection, so it is judged by what it calls itself
  expect(await act(t, cookie)).toBe(200);
});
