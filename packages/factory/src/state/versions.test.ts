// REQ-708: an event carries the version of the fact at its source and the event it followed from, beside the order it was
// written in (`seq`) and the time it happened (`at`). Events from before have neither and are read as they were.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { checked, type EventIn } from '../contract/events.ts';
import { EventLog, recorded } from './log.ts';
import { replay } from './replay.ts';

const sha = (c: string): string => c.repeat(40);
const REPO = 'acme/web';
const time = (s: number): string => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
const clock = { now: () => time(3600) };
const start: EventIn[] = [
  { kind: 'setting', ref: `repo:${REPO}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } },
  { kind: 'card', card: 'A-1', data: { by: 'person' } },
  { kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'it works', by: 'person' } },
];
const pull = (state: 'open' | 'merged' | 'closed', more: { at?: string; source_rev?: string } = {}): EventIn =>
  ({ kind: 'pull', ref: `${REPO}#1`, ...more, data: { repo: REPO, state, head: sha('a'), base: 'main', branch: 'a-1-1', cards: ['A-1'], ...(state === 'merged' ? { merge: sha('b') } : {}) } });
const hold = (value: string | null, more: { at?: string; cause?: number } = {}): EventIn => ({ kind: 'field', card: 'A-1', ref: 'hold', ...more, data: { value, by: 'person' } });
const file = (): string => join(makeTemp('versions'), 'log.db');
const shown = (log: EventLog) => ({ state: log.one('SELECT state FROM card')?.state, labels: log.all('SELECT label FROM label ORDER BY label').map((r) => r.label) });

/** The table as it was before the two columns. */
const OLD = `CREATE TABLE event (seq INTEGER PRIMARY KEY AUTOINCREMENT, pos TEXT NOT NULL UNIQUE, at TEXT NOT NULL, kind TEXT NOT NULL,
  card TEXT NOT NULL, ref TEXT NOT NULL, data TEXT NOT NULL CHECK (json_valid(data)), src TEXT UNIQUE) STRICT;`;

describe('a log from before source versions and causes', () => {
  test('replays the same after the upgrade, and reads', () => {
    const path = file();
    const old = new DatabaseSync(path);
    old.exec(OLD);
    const put = old.prepare('INSERT INTO event (pos, at, kind, card, ref, data) VALUES (?, ?, ?, ?, ?, ?)');
    // looks of one moment that differ, and a hold and its release at one moment, among plain events
    const events: [number, EventIn][] = [...start.map((e, i): [number, EventIn] => [i, e]), [10, hold('later')], [10, hold(null)], [20, pull('open')], [20, pull('closed')], [30, pull('merged')]];
    events.forEach(([s, e], i) => put.run(`${time(s)}#${String(i + 1).padStart(10, '0')}`, time(s), e.kind, e.card ?? '', e.ref ?? '', JSON.stringify(checked(e).data)));
    old.close();
    const before = replay(recorded(path));

    const log = new EventLog(path, clock);
    expect(log.events('pull').map((e) => [e.data.state, e.source_rev, e.cause])).toEqual([['open', null, null], ['closed', null, null], ['merged', null, null]]);
    log.close();
    const after = replay(recorded(path));
    expect(after.digest).toBe(before.digest);
    expect(after).toMatchObject({ events: 8, differences: [], unnoticed: [], cards: [{ card: 'A-1', state: 'to_verify' }] });
  });
});

describe('the version of a fact at its source', () => {
  test('an older one that is read late does not cover the newer fact', () => {
    const log = new EventLog(file(), clock);
    log.append(...start, pull('closed', { at: time(10), source_rev: time(9) }));
    const closed = shown(log);
    expect(log.append(pull('open', { at: time(20), source_rev: time(5) }))).toBe(0);
    expect(log.appendIfNew(pull('open', { source_rev: time(5) }))).toBe(false);
    expect(log.events('pull').map((e) => e.data.state)).toEqual(['closed']);
    expect(shown(log)).toEqual(closed);
    // a newer one does
    expect(log.append(pull('open', { at: time(30), source_rev: time(29) }))).toBe(1);
    expect(log.latest('pull')).toMatchObject({ source_rev: time(29), data: { state: 'open' } });
    log.close();
  });
  test('of two looks of one moment the newer version counts, whichever came first, and it is no conflict', () => {
    const two = [pull('open', { at: time(10), source_rev: time(9) }), pull('closed', { at: time(10), source_rev: time(8) })];
    for (const order of [two, [...two].reverse()]) {
      const path = file();
      const log = new EventLog(path, clock);
      log.append(...start, ...order);
      expect(log.one('SELECT state, disputed FROM pull')).toEqual({ state: 'open', disputed: 0 });
      log.close();
      expect(replay(recorded(path)).differences).toEqual([]);
    }
  });
});

describe('cause', () => {
  test('a word on a hold that followed from another of the same moment is the later one', () => {
    const path = file();
    const log = new EventLog(path, clock);
    log.append(...start, hold('later', { at: time(10) }));
    log.append(hold(null, { at: time(10), cause: log.latest('field', { card: 'A-1', ref: 'hold' })!.seq }));
    expect(shown(log)).toEqual({ state: 'to_start', labels: [] });
    log.close();
    expect(replay(recorded(path))).toMatchObject({ differences: [], unnoticed: [] });
  });
  test('the log notes what an event followed from where its kind tells', () => {
    const log = new EventLog(file(), clock);
    log.append(...start, hold('later'), hold(null), { kind: 'lease', card: 'A-1', ref: 'b', data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: 'b', data: { how: 'nothing' } });
    const [first, second] = log.events('field', { ref: 'hold' });
    expect([first!.cause, second!.cause]).toEqual([null, first!.seq]);
    expect(log.latest('lease_end')!.cause).toBe(log.latest('lease')!.seq);
    log.close();
  });
});
