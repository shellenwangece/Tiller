// The command line as the scripts, the hooks and the coordinator call it: on plain Node, on a running Tiller, over a
// restart, and with none at all.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../tools/test-setup/wait.ts';
import { newHome, stand, takeLive, type Stand } from './front/testing/stand.ts';
import { readBrowsers } from './front/login.ts';

const CLI = join(__dirname, 'cli.ts');
type Ran = { code: number | null; out: string };
function tiller(home: string, args: string[], o: { stdin?: string; path?: string } = {}): Promise<Ran> {
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { ...process.env, NODE_OPTIONS: '', TILLER_HOME: home, PATH: `${o.path ?? ''}${delimiter}${process.env.PATH}` } });
  let out = '';
  for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (out += b.toString()));
  c.stdin.end(o.stdin ?? '');
  return new Promise((r) => c.once('exit', (code) => r({ code, out })));
}

describe('tiller', { timeout: SPAWN_TIMEOUT }, () => {
  let home: string;
  let t: Stand;
  beforeEach(async () => {
    home = newHome();
    t = await stand({ home });
  });
  afterEach(() => t.close());

  test('card, goal, inbox, status, stop-gate and wait, as tl.sh calls them', async () => {
    const run = (...a: string[]) => tiller(home, [...a, '--factory', 'f1', '--i-know-this-is-live']);
    expect(await run('goal', 'new', '--title', 'Launch', '--done-when', 'a shop works')).toEqual({ code: 0, out: 'G-01 created: Launch\n' });
    expect((await run('goal', 'order', 'G-01')).out).toBe('order changed: 0 goal(s) have a new place\n');
    const made = await run('card', 'new', '--text', 'Print it', '--verify', 'it prints', '--goal', 'G-01', '--priority', 'P1');
    expect(made).toEqual({ code: 0, out: 'REQ-1 created: Print it\nnothing starts it: the factory is in shadow\n' });
    expect((await run('card', 'change', 'REQ-1', '--priority', 'P0')).out).toBe('REQ-1 changed: priority\n');
    expect(await run('card', 'change', 'REQ-1', '--state', 'done')).toMatchObject({ code: 2, out: expect.stringContaining('no command sets a state') as string });
    expect(await run('card', 'drop', 'REQ-9', '--reason', 'x')).toMatchObject({ code: 1, out: expect.stringContaining('refused: no card "REQ-9"') as string });
    expect((await run('wait', 'set', 'REQ-1', '--on', 'time:2099-01-01T00:00:00Z')).out).toBe('REQ-1 waits on time:2099-01-01T00:00:00Z, next check 2099-01-01T00:00:00.000Z\n');
    expect((await run('wait', 'clear', 'REQ-1')).out).toBe('REQ-1 wait cleared\n');
    // a message of the user: `inbox wait` ends, and its reply comes from standard input as it was written
    const cookie = await t.signIn();
    await t.api('/api/talk/post', { cookie, body: { kind: 'message', text: 'How far?', request: 'm' } });
    const box = await tiller(home, ['inbox', 'wait']);
    expect(box.code).toBe(0);
    expect(box.out).toMatch(/^1 thing\(s\) need the coordinator \(demo\)\n1\. message:post-m\n/);
    expect(box.out).toContain("inbox reply message:post-m --factory demo <<'REPLY'");
    expect((await tiller(home, ['inbox', 'reply', 'message:post-m', '--factory', 'demo'], { stdin: 'It\'s "half" done\n第二行\n' })).out).toBe('replied: post-m\n');
    expect(t.env.log.events('message').at(-1)?.data.text).toBe('It\'s "half" done\n第二行');
    expect(JSON.parse((await tiller(home, ['stop-gate'])).out)).toEqual({ allow: true, reasons: [] });
    await waitFor(() => existsSync(join(t.factory.dir, 'status.json')), 'the status file');
    expect((await tiller(home, ['status', '--lang', 'en'])).out).toMatch(/^daemon runs · data of .*\nAgent working 0\nNeeds you 0\n/);
    expect((await tiller(home, ['status', 'REQ-1'])).out).toContain('待开工');
    expect((await tiller(home, ['drive'])).out).toContain('dispatch on (shadow), ceiling 3');
    expect((await tiller(home, ['coordinator'])).out).toContain('no coordinator section');
  });

  test('over a restart a command waits, and is done once', async () => {
    await t.close();
    const waiting = tiller(home, ['card', 'new', '--text', 'x', '--verify', 'y']);
    await new Promise((r) => setTimeout(r, 1500));
    t = await stand({ home });
    expect((await waiting).out).toContain('REQ-1 created');
    expect(t.env.log.events('card')).toHaveLength(1);
  });

  test('login opens the browser signed in and prints no link; list and end show and end the sessions', async () => {
    const bin = join(makeTemp('tiller-opener-'), 'bin');
    mkdirSync(bin);
    const [link, args] = [join(bin, 'link'), join(bin, 'args')];
    writeFileSync(join(bin, 'powershell.exe'), `#!/bin/sh\necho "$*" > '${args}'\ncat > '${link}.part'\nmv '${link}.part' '${link}'\n`);
    writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho > '${args}'\necho "$1" > '${link}.part'\nmv '${link}.part' '${link}'\n`);
    for (const f of ['powershell.exe', 'xdg-open']) chmodSync(join(bin, f), 0o755);
    const run = tiller(home, ['login'], { path: bin });
    await waitFor(() => existsSync(link), 'the opener is called');
    const url = readFileSync(link, 'utf8').trim();
    const token = new URL(url).searchParams.get('t') as string;
    expect(readFileSync(args, 'utf8')).not.toContain(token);
    const sid = /=([^;]+)/.exec((await fetch(url, { redirect: 'manual' })).headers.get('set-cookie') ?? '')?.[1] as string;
    const r = await run;
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('signed in') as string });
    const list = await tiller(home, ['login', 'list']);
    expect(list.out).toMatch(/^1 browser\(s\) signed in\n {2}since \d{4}-.*, last used \d{4}-/);
    for (const s of [token, sid, readBrowsers(home)[0]?.hash as string]) expect(r.out + list.out).not.toContain(s);
    expect(await tiller(home, ['login', 'end'])).toEqual({ code: 0, out: 'signed out 1 browser(s)\n' });
  });

  test('a live home refuses what writes without the flag; a command of the Tiller before this one is unknown', async () => {
    takeLive(home);
    expect(await tiller(home, ['card', 'drop', 'REQ-1', '--reason', 'x'])).toMatchObject({ code: 2, out: expect.stringContaining('--i-know-this-is-live') as string });
    expect((await tiller(home, ['status', 'REQ-1'])).code).toBe(1);
    expect(await tiller(home, ['takeover', 'status'])).toMatchObject({ code: 2, out: expect.stringContaining('unknown command: takeover') as string });
    expect((await tiller(home, ['up', '--help'])).out).toContain('usage: tiller up');
    expect((await tiller(home, ['nonsense'])).code).toBe(2);
    expect(await tiller(home, ['card', 'new'])).toMatchObject({ code: 2 });
  });
});

test('with no Tiller: the stop gate lets the turn end and says why, a command says that none runs', { timeout: SPAWN_TIMEOUT }, async () => {
  const home = newHome();
  const gate = await tiller(home, ['stop-gate']);
  expect(gate.code).toBe(0);
  expect(JSON.parse(gate.out.trim().split('\n').at(-1) as string)).toMatchObject({ allow: true, error: expect.stringContaining('no state') as string });
  expect(await tiller(home, ['goal', 'order', 'G-1'])).toMatchObject({ code: 1, out: expect.stringContaining('no Tiller runs on') as string });
  expect((await tiller(home, ['login', 'list'])).out).toBe('no browser is signed in\n');
});

test('tiller up on an empty home comes up, shows its first views and ends (what a new version is tried with)', { timeout: SPAWN_TIMEOUT }, async () => {
  const c = spawn(process.execPath, ['--import', join(__dirname, '../../../tools/ts.mjs'), CLI, 'up', '--probe'], { env: { ...process.env, NODE_OPTIONS: '', TILLER_HOME: makeTemp('tiller-probe-') } });
  let out = '';
  for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (out += b.toString()));
  const code = await new Promise((r) => c.once('exit', r));
  expect(out).toContain('withheld');
  expect(code, out).toBe(0);
});
