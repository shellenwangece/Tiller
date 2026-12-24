// While the disk takes nothing: pages and files show only what is on it, what waits for it has a limit, and the phone hears.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { Alerts } from '../alerts/round.ts';
import type { EventIn } from '../contract/events.ts';
import type { Env, Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import { Asked } from '../front/questions.ts';
import { stand } from '../front/testing/stand.ts';
import { EventLog } from './log.ts';

const clock = { now: () => new Date().toISOString() };
/** Every write of an event fails at once, as on a full disk, until the returned function is called. */
const breakDisk = (file: string): (() => void) => {
  const sql = (text: string): void => {
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA busy_timeout = 5000; ${text}`);
    db.close();
  };
  sql(`CREATE TRIGGER full BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  return () => sql('DROP TRIGGER full');
};
const card = (n: number): EventIn => ({ kind: 'card', card: `A-${n}`, data: { by: 'person' } });

test('while the disk takes nothing, neither a page, a file nor an answer shows what is not on it', async () => {
  const t = await stand();  const cookie = await t.signIn();
  const files = (): string => ['inbox.json', 'stop-gate.json', 'status.json', 'cards.json'].map((f) => join(t.factory.dir, f)).filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
  const talk = async (): Promise<string> => (await t.api('/api/views/talk', { cookie })).text;
  await t.env.log.stored();
  const unlock = breakDisk(join(t.factory.dir, 'log.db'));
  t.put(card(1), { kind: 'field', card: 'A-1', ref: 'title', data: { value: 'NOT-ON-DISK', by: 'person' } }, { kind: 'message', card: 'A-1', ref: 'm1', data: { by: 'person', kind: 'comment', text: 'NOT-ON-DISK' } }, { kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller', unit: 'u' } });
  await waitFor(() => t.env.log.trouble() !== undefined, 'the failed write');
  expect(files()).not.toContain('NOT-ON-DISK');
  expect(await talk()).not.toContain('NOT-ON-DISK');
  expect(JSON.stringify((await t.cli('where?of=A-1')).body)).not.toContain('NOT-ON-DISK');
  unlock();
  await waitFor(async () => (await talk()).includes('NOT-ON-DISK'), 'the page after the disk is back');
  await waitFor(() => files().includes('NOT-ON-DISK'), 'the files after the disk is back');
  await t.close();
});

test('what waits for the disk has a limit: further writes are refused, and the phone still rings', async () => {
  const file = join(makeTemp('log-limit'), 'log.db');
  const log = await EventLog.open(file, clock, { events: 50, bytes: 1e6 });
  const settings = { factory: 'demo', timezone: 'UTC', drive: { mode: 'observe', ceiling: 0, min_mem_gb: 0, min_disk_gb: 0 }, repos: [], tools: [], state: {}, work: {}, outside: {}, front: {} } as Settings;
  const effects = new EffectPort(log, 'live');
  const sent: { title?: unknown; text?: unknown }[] = [];
  effects.register({ 'phone.push': async (a) => (sent.push(a), {}) });
  const faults: string[] = [];
  const env: Env = { home: makeTemp('log-limit-home'), clock, log, settings, effects, questions: new Asked(log), attempts: { start: async () => false, alive: async () => 'no', stop: async () => undefined, tell: () => undefined, whoIs: () => undefined }, outside: { ask: () => Promise.reject(new Error('none')), alive: () => clock.now() }, fault: (w, e) => void faults.push(`${w}: ${String(e)}`) };
  const unlock = breakDisk(file);
  let taken = 0;
  expect(() => {
    for (; taken < 1000; taken++) log.append(card(taken + 1));
  }).toThrow('not stored');
  expect(taken).toBe(50);
  expect(() => log.appendIfNew(card(999))).toThrow('not stored');
  expect(log.one('SELECT count(*) AS n FROM event')?.n).toBe(50);
  expect(log.trouble()).toContain('refused');
  const alerts = new Alerts(env);
  await alerts.round();
  await waitFor(() => sent.length > 0, 'the push');
  expect(sent[0]?.title).toBe('Tiller: tiller-sick');
  expect(String(sent[0]?.text)).toContain('the log');
  // the alarm does not open the door again, and does not grow with every round
  const held = log.one('SELECT count(*) AS n FROM event')?.n;
  await alerts.round();
  expect(log.one('SELECT count(*) AS n FROM event')?.n).toBe(held);
  expect(Number(held)).toBeLessThanOrEqual(53);
  unlock();
  await waitFor(() => log.trouble() === undefined, 'the disk again');
  log.append(card(51));
  await log.close();
});

test('one large batch into an empty queue goes through; the next waits for the disk', async () => {
  const file = join(makeTemp('log-batch'), 'log.db');
  const log = await EventLog.open(file, clock, { events: 10, bytes: 1e6 });
  const unlock = breakDisk(file);
  expect(log.append(...Array.from({ length: 30 }, (_, i) => card(i + 1)))).toBe(30);
  expect(() => log.append(card(31))).toThrow('not stored');
  unlock();
  await waitFor(() => log.trouble() === undefined, 'the disk again');
  await log.close();
});
