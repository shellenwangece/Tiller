// The rules against the reference model (reference.ts): the cases a wrong rule would get through, random sequences, and the
// replay of a record. `judgeAll` cannot find a wrong rule; the last test but one shows it. A copy of a real log is replayed
// too when TILLER_REPLAY names it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { State } from '../contract/states.ts';
import { EventLog, recorded } from './log.ts';
import { replay } from './replay.ts';
import { event, one, START } from './testing/random.ts';
import type { EventRow } from './writer.ts';

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const WEB = 'acme/web';
const API = 'acme/api';
const clock = { now: () => '2026-02-01T00:00:00.000Z' };
const AT = (s: number): string => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();

const repo = (name: string): EventIn => ({ kind: 'setting', ref: `repo:${name}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } });
const card = (id: string): EventIn[] => [{ kind: 'card', card: id, data: { by: 'person' } }, verify('v1', id)];
const verify = (value: string, id = 'A-1'): EventIn => ({ kind: 'field', card: id, ref: 'verify', data: { value, by: 'person' } });
const pull = (name: string, state: 'open' | 'merged', merge: number, cards = ['A-1']): EventIn => ({ kind: 'pull', ref: `${name}#${merge}`, data: { repo: name, state, head: sha(merge + 100), base: 'dev', branch: 'b', cards, ...(state === 'merged' ? { merge: sha(merge) } : {}) } });
const build = (env: string, n: number, name = WEB): EventIn => ({ kind: 'build', ref: env, data: { repo: name, sha: sha(n) } });
const arrived = (env: string, merge: number, n: number, name = WEB): EventIn => ({ kind: 'arrived', ref: env, data: { repo: name, merge: sha(merge), build: sha(n) } });
const pass = (...merges: number[]): EventIn => ({ kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: merges.map(sha), verify: 'v1', pass: true, runner: 'agent', clauses: [] } });
const hold = (value: string | null): EventIn => ({ kind: 'field', card: 'A-1', ref: 'hold', data: { value, by: 'person' } });
const link =(id: string, on: boolean, ref = `${WEB}#1`): EventIn => ({ kind: 'link', card: id, ref, data: { on, by: 'person' } });
const down: EventIn = { kind: 'reading', ref: 'site:staging', data: { ok: false, value: {}, error: 'timeout' } };

const BASE = [repo(WEB), repo(API), ...card('A-1')];
const SHIPPED = [pull(WEB, 'merged', 1), build('staging', 9), arrived('staging', 1, 9)];
/** Events in the order they are stored, one second apart unless they say when, and what the cards are at the end. */
const CASES: Record<string, { events: EventIn[]; states: Record<string, State>; untested?: string[] }> = {
  'an unlinked pull request takes its verdict along': { events: [...SHIPPED, pass(1), link('A-1', false)], states: { 'A-1': 'to_start' } },
  'a build that goes back loses the merge': { events: [...SHIPPED, build('staging', 8)], states: { 'A-1': 'to_verify' }, untested: [sha(1)] },
  'production lacks one of two repositories': { events: [...SHIPPED, pull(API, 'merged', 2), arrived('staging', 2, 7, API), pass(1, 2), build('production', 6), arrived('production', 1, 6)], states: { 'A-1': 'to_release' } },
  'one of two repositories is still open': { events: [pull(API, 'open', 2), ...SHIPPED, pass(1)], states: { 'A-1': 'to_merge' } },
  'open and merged at one time, merged last': { events: [{ ...pull(WEB, 'open', 1), at: AT(50) }, { ...pull(WEB, 'merged', 1), at: AT(50) }], states: { 'A-1': 'to_verify' } },
  'open and merged at one time, open last: a merge is not taken back': { events: [{ ...pull(WEB, 'merged', 1), at: AT(50) }, { ...pull(WEB, 'open', 1), at: AT(50) }], states: { 'A-1': 'to_verify' } },
  'a hold and its release at one time: it stays held': { events: [pull(WEB, 'open', 1), { ...hold('later'), at: AT(50) }, { ...hold(null), at: AT(50) }], states: { 'A-1': 'to_start' } },
  'a merge that the test site does not run': { events: [{ ...pull(WEB, 'merged', 1), data: { ...(pull(WEB, 'merged', 1).data as object), off_site: true } } as EventIn], states: { 'A-1': 'to_verify' }, untested: [] },
  'a source that fails moves nothing': { events: [...SHIPPED, pass(1), down], states: { 'A-1': 'to_release' } },
  'a verdict for another Verify text': { events: [...SHIPPED, pass(1), verify('v2')], states: { 'A-1': 'to_verify' } },
  'a verdict for fewer merges than there are': { events: [...SHIPPED, pass(1), pull(WEB, 'merged', 2)], states: { 'A-1': 'to_verify' } },
  'a pull request changes hands': { events: [...card('A-2'), ...SHIPPED, pass(1), link('A-1', false), link('A-2', true)], states: { 'A-1': 'to_start', 'A-2': 'to_verify' } },
  'a red pull request is nothing to merge': { events: [{ ...pull(WEB, 'open', 1), data: { ...(pull(WEB, 'open', 1).data as object), checks: 'red' } } as EventIn], states: { 'A-1': 'to_start' } },
};

/** The events as a log stores them. */
function rowsOf(events: EventIn[], file = ':memory:'): EventRow[] {
  const log = new EventLog(file, clock);
  log.append(...events.map((e, i) => ({ ...e, at: e.at ?? AT(i + 1) })));
  const rows = log.all('SELECT seq, pos, at, kind, card, ref, data, src FROM event ORDER BY seq').map((r) => Object.values(r) as EventRow);
  void log.close();
  return rows;
}
const run = (events: EventIn[], rules?: string) => replay(rowsOf(events), { steps: events.length + BASE.length, ...(rules ? { rules } : {}) });

describe('the rules say what the reference model says, after every event', () => {
  test.each(Object.entries(CASES))('%s', (_name, { events, states, untested }) => {
    const r = run([...BASE, ...events]);
    expect(r.differences).toEqual([]);
    expect(r.unnoticed).toEqual([]);
    expect(Object.fromEntries(r.cards.map((c) => [c.card, c.state]))).toEqual(states);
    if (untested) expect(r.cards[0]?.untested).toEqual(untested);
  });

  test('random sequences', async () => {
    const property = fc.property(fc.array(one, { minLength: 1, maxLength: 80, size: 'max' }), (events) => {
      const rows = rowsOf([...START, ...events.map(event)]);
      const r = replay(rows, { steps: rows.length });
      expect(r.differences).toEqual([]);
      expect(r.unnoticed).toEqual([]);
    });
    await fc.assert(property, { seed: Number(process.env.TILLER_MODEL_SEED ?? 20261224), numRuns: Number(process.env.TILLER_MODEL_RUNS ?? 80) });
  });
});

/** One rule of states.sql made wrong: what stands there, and what stands there instead. */
const WRONG: [name: string, was: string, is: string][] = [
  ['an unlink is not looked at', 'WHERE NOT EXISTS (SELECT 1 FROM link l WHERE l.card = n.value AND l.ref = p.ref AND l."on" = 0)', 'WHERE 1'],
  ['a verdict stays when its merges leave the card', 'AND (json_array_length(v.data, \'$.merges\') = 0', 'AND (1'],
  ['whatever arrived once still runs', 'ELSE EXISTS (SELECT 1 FROM runs_now a WHERE a.env = s.test_site', 'ELSE EXISTS (SELECT 1 FROM arrived a WHERE a.env = s.test_site'],
  ['one repository in production is enough', 'coalesce((SELECT min(m.in_production) FROM now_merge m WHERE m.card = r.card AND m.now)', 'coalesce((SELECT max(m.in_production) FROM now_merge m WHERE m.card = r.card AND m.now)'],
  ['an open part is not waited for', 'WHEN accepted AND NOT part_open THEN', 'WHEN accepted THEN'],
  ['the Verify text of the verdict is not looked at', "AND v.data ->> 'verify' = coalesce(", "AND coalesce(v.data ->> 'verify', "],
  ['a merge after the verdict is not looked at', "AND m.merge_sha NOT IN (SELECT value FROM json_each(v.data, '$.merges')))", 'AND 0)'],
  ['a red pull request can be merged', "NOT (p.checks = 'red' OR", 'NOT ('],
  ['a merge of one moment can be taken back', "ORDER BY x.data ->> 'state' = 'merged' DESC, x.source_rev DESC, x.data DESC, x.pos LIMIT 1",'ORDER BY x.pos DESC LIMIT 1'],
  ['the later word on a hold of one moment wins', "max(iif(e.data ->> 'value' IN ('', '0', 'false'), NULL, e.data ->> 'value')) AS value, max(e.pos) AS pos", "e.data ->> 'value' AS value, max(e.pos) AS pos"],
  ['a merge off the test site waits for it', 'OR p.off_site = 1 THEN 1', 'THEN 1'],
];

test('a rule made wrong: judging twice finds nothing, the reference model does', () => {
  const rules = readFileSync(new URL('./states.sql', import.meta.url), 'utf8');
  const missed = WRONG.filter(([name, was, is]) => {
    expect(rules.split(was), name).toHaveLength(2);
    const runs = Object.values(CASES).map(({ events }) => run([...BASE, ...events], rules.replace(was, is)));
    expect(runs.flatMap((r) => r.unnoticed), name).toEqual([]);
    return !runs.some((r) => r.differences.length);
  });
  expect(missed.map(([name]) => name)).toEqual([]);
});

test('a record replayed twice gives the same, and is only read', () => {
  const file = join(makeTemp('factory-replay-'), 'log.db');
  rowsOf([...BASE, ...Object.values(CASES).flatMap((c) => c.events)], file);
  const before = readFileSync(file);
  const [first, second] = [replay(recorded(file)), replay(recorded(file))];
  expect(second).toEqual(first);
  expect([first.differences, first.unnoticed, first.changes.length > 0]).toEqual([[], [], true]);
  // without the reference model, as the baseline repeats it (tools/measure/src/baseline.ts)
  expect(replay(recorded(file), { check: false }).digest).toBe(first.digest);
  expect(readFileSync(file).equals(before)).toBe(true);
});

test.runIf(process.env.TILLER_REPLAY)('the record TILLER_REPLAY names: two replays are the same and agree with the reference model', () => {
  const rows = recorded(process.env.TILLER_REPLAY as string);
  const [first, second] = [replay(rows), replay(rows)];
  console.log(`${first.events} events, ${first.cards.length} cards, ${first.changes.length} changes, digest ${first.digest}`);
  expect(second.digest).toBe(first.digest);
  expect(first.differences.slice(0, 5)).toEqual([]);
  expect(first.unnoticed.slice(0, 5)).toEqual([]);
});
