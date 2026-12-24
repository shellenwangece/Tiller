import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import { EventLog } from './log.ts';

const clock = { now: () => new Date().toISOString() };
const card = (n: number): EventIn => ({ kind: 'card', card: `A-${n}`, data: { by: 'person' } });
const inFile = (file: string): string[] => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare('SELECT seq, card FROM event ORDER BY seq').all().map((r) => `${r.seq} ${r.card}`);
  db.close();
  return rows;
};
const want = (n: number): string[] => Array.from({ length: n }, (_, i) => `${i + 1} A-${i + 1}`);

test('the file has everything in order after stored(), and the next start reads it', async () => {
  const file = join(makeTemp('log-disk'), 'log.db');
  const log = await EventLog.open(file, clock);
  for (let i = 1; i <= 50; i++) log.append(card(i));
  log.seen({ ref: 'site:x', asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true });
  expect(log.all('SELECT card FROM card')).toHaveLength(50); // readers see what was just written
  await log.stored();
  expect(inFile(file)).toEqual(want(50));
  await log.close();
  const again = await EventLog.open(file, clock);
  expect([again.all('SELECT card FROM card').length, again.one('SELECT ok FROM seen')?.ok]).toEqual([50, 1]);
  again.append(card(51));
  expect(() => again.alone(() => (again.append(card(52)), again.append({ ...card(1), card: 'nonsense' })))).toThrow('needs a card');
  again.append(card(52));
  await again.close();
  expect(inFile(file)).toEqual(want(52));
});

test('a file from before `seen` said why a read failed gets the column, and keeps its rows', async () => {
  const file = join(makeTemp('log-old'), 'log.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE seen (ref TEXT PRIMARY KEY, asked_at TEXT NOT NULL, answered_at TEXT, late_ms INTEGER NOT NULL, ok INTEGER NOT NULL, log_at TEXT NOT NULL DEFAULT '') STRICT;
    INSERT INTO seen VALUES ('site:x', 'a', 'b', 0, 1, '')`);
  old.close();
  const log = await EventLog.open(file, clock);
  expect(log.one('SELECT ok, error FROM seen')).toEqual({ ok: 1, error: null });
  log.seen({ ref: 'site:x', asked_at: clock.now(), late_ms: 0, ok: false, error: 'budget' });
  await log.close();
  const again = await EventLog.open(file, clock);
  expect(again.one('SELECT answered_at, ok, error FROM seen')).toEqual({ answered_at: 'b', ok: 0, error: 'budget' });
  await again.close();
});

test('while the file cannot be written: stored() says no, trouble() says why, and everything is there when it can again', async () => {
  const dir = makeTemp('log-locked');
  const file = join(dir, 'log.db');
  const log = await EventLog.open(file, clock);
  log.append(card(1));
  await log.stored();
  const other = new DatabaseSync(file);
  other.exec('BEGIN IMMEDIATE');
  log.append(card(2));
  await expect(log.stored()).rejects.toThrow('database is locked');
  expect(log.trouble()).toContain('database is locked');
  log.append(card(3));
  other.exec('ROLLBACK');
  other.close();
  while (log.trouble()) await log.stored().catch(() => undefined);
  await log.stored();
  expect(inFile(file)).toEqual(want(3));
  await log.close();
});

test('two writers, one number: what differs is not dropped in silence — writing stops and it is told', async () => {
  const file = join(makeTemp('log-twice'), 'log.db');
  const [first, second] = [await EventLog.open(file, clock), await EventLog.open(file, clock)];
  const at = '2026-01-01T00:00:00.000Z';
  first.append({ ...card(1), at });
  await first.stored();
  // the same event under the same number is there already: no fault
  second.append({ ...card(1), at });
  await second.stored();
  expect(second.trouble()).toBeUndefined();
  first.append(card(2));
  await first.stored();
  second.append(card(3));
  await expect(second.stored()).rejects.toThrow('number 2');
  expect(second.trouble()).toContain('number 2');
  // nothing more is written, not even under a free number, and nothing is said to be stored
  expect(() => second.append(card(4))).toThrow('not stored');
  await expect(second.stored()).rejects.toThrow('number 2');
  await second.close();
  await first.close();
  expect(inFile(file)).toEqual(want(2));
});

test('a file that is no log is refused at the start', async () => {
  const dir = makeTemp('log-none');
  await expect(EventLog.open(join(dir, 'not', 'there', 'log.db'), clock)).rejects.toThrow();
});

test('killed at any moment: the file holds a beginning of what was appended, and all that was confirmed', { timeout: SPAWN_TIMEOUT }, async () => {
  const dir = makeTemp('log-killed');
  const script = join(dir, 'append.mts');
  for (let round = 0; round < 3; round++) {
    const file = join(dir, `${round}.db`);
    writeFileSync(script, `
      import { EventLog } from ${JSON.stringify(new URL('./log.ts', import.meta.url).href)};
      const log = await EventLog.open(${JSON.stringify(file)}, { now: () => new Date().toISOString() });
      for (let i = 1; ; i++) {
        log.append({ kind: 'card', card: 'A-' + i, data: { by: 'person' } });
        if (i % 7 === 0) { await log.stored(); process.stdout.write(i + '\\n'); }
      }`);
    const child = spawn(process.execPath, ['--no-warnings', '--import', new URL('../../../../tools/ts.mjs', import.meta.url).href, script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let confirmed = 0;
    await new Promise<void>((resolve) => {
      child.stdout.on('data', (d: Buffer) => {
        confirmed = Number(String(d).trim().split('\n').at(-1));
        if (confirmed > 40 + round * 13) child.kill('SIGKILL');
      });
      child.once('exit', () => resolve());
    });
    renameSync(file, `${file}.kept`);
    for (const end of ['-wal', '-shm']) renameSync(`${file}${end}`, `${file}.kept${end}`);
    const rows = inFile(`${file}.kept`);
    expect(rows.length).toBeGreaterThanOrEqual(confirmed);
    expect(rows).toEqual(want(rows.length));
  }
});
