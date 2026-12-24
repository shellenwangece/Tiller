import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { type Answer, loop, NoAnswer, OnlyOne, Refused, send, Source } from './net.ts';

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((c) => c()));
async function server(answer: (n: number, headers: Record<string, unknown>) => { status?: number; headers?: Record<string, string>; body?: string } | undefined): Promise<{ url: string; asked: () => number }> {
  let n = 0;
  const s = createServer((req, res) => {
    const a = answer(++n, req.headers);
    if (!a) return void req.socket.destroy();
    res.writeHead(a.status ?? 200, a.headers).end(a.body ?? '');
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  closing.push(() => s.close());
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/`, asked: () => n };
}

test('an unchanged answer is free and gives the same body', async () => {
  const s = await server((_n, h) => (h['if-none-match'] === 'v1' ? { status: 304 } : { headers: { etag: 'v1' }, body: '[1]' }));
  const source = new Source();
  expect(await source.json({ url: s.url })).toEqual([1]);
  expect(await source.json({ url: s.url })).toEqual([1]);
  expect(source.used()).toEqual({ n: 1, free: 1, refused: 0 });
});

test('a lost connection is tried once more; a server that never answers is no answer', async () => {
  const s = await server((n) => (n === 1 ? undefined : { body: 'ok' }));
  expect((await send({ url: s.url })).body).toBe('ok');
  const dead = await server(() => undefined);
  await expect(send({ url: dead.url })).rejects.toBeInstanceOf(NoAnswer);
  expect(dead.asked()).toBe(2);
});

test('a limit counts the time we ran: an answer that came while we stood still is read', async () => {
  const s = await server(() => ({ body: 'ok' }));
  const start = performance.now();
  const answer = send({ url: s.url, limit_ms: 2000 });
  while (performance.now() - start < 3000);
  expect((await answer).body).toBe('ok');
  expect(s.asked()).toBe(1);
  expect(loop.since(start)).toBeGreaterThan(2000);
});

test('and a limit does end a wait', async () => {
  let over = false;
  loop.limit(300, () => (over = true));
  await waitFor(() => over);
});

test('told to slow down, it stays away as long as it is told; a plain 403 is about rights', async () => {
  let now = 0;
  const answers: Answer[] = [];
  const say = (status: number, headers = {}): void => void answers.push({ status, headers, body: '{}' });
  const source = new Source({ now: () => now, send: async () => answers.shift() as Answer });
  const ask = (): Promise<string> => source.get({ url: 'https://x/' }).then(() => 'ok', (e: Error) => e.message);
  say(403);
  say(200);
  say(429, { 'retry-after': '90' });
  say(200);
  expect([await ask(), await ask(), await ask(), await ask()]).toEqual(['http_403', 'ok', 'http_429', 'cooling']);
  now = 89_000;
  expect(await ask()).toBe('cooling');
  now = 91_000;
  expect(await ask()).toBe('ok');
  expect(source.used().refused).toBe(2);
});

test('GraphQL says with a 200 that nothing is left; and a share of the limit is kept for the others', async () => {
  let now = 0;
  let left = 100;
  const source = new Source({ now: () => now, keep: 50, send: async () => ({ status: 200, headers: { 'x-ratelimit-remaining': String((left -= 30)), 'x-ratelimit-limit': '100', 'x-ratelimit-reset': String(now / 1000 + 3600) }, body: '{}' }) });
  const ask = (): Promise<string> => source.get({ url: 'https://x/', body: 'q' }).then(() => 'ok', (e: Error) => e.message);
  expect([await ask(), await ask(), await ask()]).toEqual(['ok', 'ok', 'budget']);
  now = 3_660_001;
  left = 30;
  expect([await ask(), await ask()]).toEqual(['ok', 'cooling']);
  source.cost(7);
  expect(source.used().n).toBe(7);
});

describe('what all readers of this machine share', () => {
  const GITHUB = '140.82.113.6';
  const shared = (n: string) => ({ only: new OnlyOne(`tiller-test-${process.pid}-${n}`), file: join(makeTemp('budget'), 'rest.json') });
  test('one reads at a time; the next one may when the first is gone', async () => {
    const [a, b] = [shared('a'), shared('a')];
    await new Source({ shared: a }).gate(GITHUB);
    const second = new Source({ shared: b });
    await expect(second.gate(GITHUB)).rejects.toThrow('other_reader');
    a.only.close();
    await second.gate(GITHUB);
    b.only.close();
  });
  test('a stand-in on this machine takes no lock and spends nothing of the real budget', async () => {
    const s = await server(() => ({ body: '{}' }));
    const [a, b] = [shared('b'), shared('b')];
    await new Source({ shared: a }).get({ url: s.url });
    expect(existsSync(a.file)).toBe(false);
    await new Source({ shared: b }).gate(GITHUB);
    b.only.close();
  });
  test('refused by the address that was reached, before anything is sent', async () => {
    const s = await server(() => ({ body: '{}' }));
    const seen: string[] = [];
    await expect(send({ url: s.url, gate: async (address) => (seen.push(address), Promise.reject(new Refused('other_reader'))) })).rejects.toThrow('other_reader');
    expect([seen, s.asked()]).toEqual([['127.0.0.1'], 0]);
  });
  test('the hour that was spent stands after a restart', async () => {
    const both = shared('c');
    let now = 0;
    const make = (): Source => new Source({ now: () => now, shared: both, per_hour: 1, send: async (a) => (await a.gate?.(GITHUB), { status: 200, headers: {}, body: '{}' }) });
    await make().get({ url: 'https://x/' });
    await expect(make().get({ url: 'https://x/' })).rejects.toThrow('budget');
    now = 3_660_001;
    await make().get({ url: 'https://x/' });
    both.only.close();
  });
});

test('its own budget for an hour', async () => {
  let now = 0;
  const source = new Source({ now: () => now, per_hour: 1, send: async () => ({ status: 200, headers: {}, body: '{}' }) });
  await source.get({ url: 'https://x/' });
  await expect(source.get({ url: 'https://x/' })).rejects.toThrow('budget');
  now = 3_660_001;
  await source.get({ url: 'https://x/' });
});
