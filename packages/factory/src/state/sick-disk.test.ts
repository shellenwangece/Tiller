// While the disk takes nothing: nothing is stored or claimed, the pages keep answering with what is on it, and the phone hears.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import type { EventIn } from '../contract/events.ts';
import { stand } from '../front/testing/stand.ts';
import { EventLog } from './log.ts';

const NEW = { text: 'Keep the invoices', done_when: 'they are there', intent: 'dispatch', request: 'n1' };
const clock ={ now: () => new Date().toISOString() };
const card = (n: number): EventIn => ({ kind: 'card', card: `A-${n}`, data: { by: 'person' } });

/** Holds the file as another writer does: every write of Tiller then fails, as on a full or broken disk. */
function breakDisk(file: string): () => void {
  const other = new DatabaseSync(file);
  other.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  return () => (other.exec('ROLLBACK'), other.close());
}

async function ntfy(): Promise<{ url: string; got: string[]; close(): void }> {
  const got: string[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (d: Buffer) => (text += d.toString()));
    req.on('end', () => (got.push(text), res.end('ok')));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/t`, got, close: () => void server.close() };
}

test('a write the disk does not take throws, stores nothing, and is told until one is taken again', async () => {
  const file = join(makeTemp('log-sick'), 'log.db');
  const log = await EventLog.open(file, clock);
  log.append(card(1));
  const unlock = breakDisk(file);
  expect(() => log.append(card(2))).toThrow('not stored');
  expect(() => log.alone(() => log.append(card(3)))).toThrow('not stored');
  expect(log.trouble()).toContain('the log is not written');
  expect(log.all('SELECT card FROM card')).toEqual([{ card: 'A-1' }]);
  log.probe();
  expect(log.trouble()).toBeDefined();
  unlock();
  log.probe();
  expect(log.trouble()).toBeUndefined();
  log.append(card(2));
  expect(log.all('SELECT card FROM card ORDER BY card')).toHaveLength(2);
  await log.close();
});

test('the disk fails for long: pages and the health check answer, commands are refused, and the phone is pushed again and again', async () => {
  const phone = await ntfy();
  const t = await stand({ alarm: { url: phone.url, troubleMs: 1, againMs: 1 } });
  try {
    t.put(card(1), { kind: 'message', card: 'A-1', ref: 'm1', data: { by: 'person', kind: 'comment', text: 'ON-DISK' } });
    const unlock = breakDisk(join(t.factory.dir, 'log.db'));
    try {
      const refused = await t.cli('drive/new_item', NEW);
      expect(refused.status).toBeGreaterThanOrEqual(500);
      expect(JSON.stringify(refused.body)).toContain('not_done');
      await waitFor(async () => (await t.api('/api/health')).text.includes('not written'), 'the trouble in the health check');
      const page = await t.api('/api/views/talk', { cookie: await t.signIn() });
      expect(page.status).toBe(200);
      expect(page.text).toContain('ON-DISK');
      await waitFor(() => phone.got.length >= 2, 'two pushes');
      expect(phone.got[0]).toContain('not written');
    } finally {
      unlock();
    }
    expect((await t.cli('drive/new_item', NEW)).status).toBe(200);
  } finally {
    await t.close();
    phone.close();
  }
});

test('the main thread stands in a call to the disk: the HTTP thread answers and pushes', { timeout: SPAWN_TIMEOUT }, async () => {
  const phone = await ntfy();
  const t = await stand({ alarm: { url: phone.url, silentMs: 2000, againMs: 60_000 } });
  try {
    // the main thread waits here, as it would in a write on a disk that stands still
    const health = `${t.url}/api/health`;
    const said = execFileSync(process.execPath, ['-e', `setTimeout(async () => console.log(await (await fetch(${JSON.stringify(health)})).text()), 4000)`], { encoding: 'utf8' });
    expect(JSON.parse(said)).toMatchObject({ ok: true, core: { silent_ms: expect.any(Number) } });
    expect((JSON.parse(said) as { core: { silent_ms: number } }).core.silent_ms).toBeGreaterThan(2000);
    // the server of this test lives on the thread that stood: it takes the push now
    await waitFor(() => phone.got.length > 0, 'the push');
    expect(phone.got[0]).toContain('has not turned');
  } finally {
    await t.close();
    phone.close();
  }
});
