// `card` is brought up to date only for the cards an event moves (log.ts). Here random events of every kind it rests on, with pull
// requests that change hands and times out of order, and after each one the whole table against judging all cards anew.
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import type { EventIn } from '../contract/events.ts';
import { EventLog } from './log.ts';
import { event, KINDS, one, START } from './testing/random.ts';

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const REPOS = ['acme/web', 'local/tool'];

test('after every event the table of the cards is what judging all of them anew gives', async () => {
  const property = fc.property(fc.array(fc.array(one, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 60, size: 'max' }), (steps) => {
    const log = new EventLog(':memory:', { now: () => '2026-02-01T00:00:00.000Z' });
    log.append(...START);
    log.one('SELECT 1 FROM card');
    for (const step of steps) {
      // some come together, some alone, as readings do
      log.append(...step.map(event));
      expect(log.judgeAll()).toEqual([]);
    }
    void log.close();
  });
  await fc.assert(property, { seed: Number(process.env.TILLER_MODEL_SEED ?? 20261223), numRuns: Number(process.env.TILLER_MODEL_RUNS ?? 60) });
});

// chance does not reach every kind in every run: here each one moves a card by itself
const web = REPOS[0] as string;
const own = (e: Omit<EventIn, 'at'>): EventIn => ({ ...e, at: '2026-01-02T00:00:00.000Z' }) as EventIn;
const pull = (state: 'open' | 'merged', cards = ['A-1']): EventIn => own({ kind: 'pull', ref: `${web}#1`, data: { repo: web, state, head: sha(1), base: 'dev', branch: 'b', cards, ...(state === 'merged' ? { merge: sha(2) } : {}) } });
const repo = (production: string | null): EventIn => own({ kind: 'setting', ref: `repo:${web}`, data: { by: 'tiller', value: { local: false, production, test_site: 'staging' } } });
const lease = own({ kind: 'lease', card: 'A-1', ref: 'w', data: { role: 'build', by: 'tiller' } });
const MOVES: Record<string, [before: EventIn[], event: EventIn]> = {
  card: [[], own({ kind: 'card', card: 'A-3', data: { by: 'person' } })], field: [[], own({ kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'x', by: 'person' } })],
  carried: [[], own({ kind: 'carried', card: 'A-1', data: { closed: true } })], sent_back: [[], own({ kind: 'sent_back', card: 'A-1', data: { by: 'person', reason: '' } })], dropped: [[], own({ kind: 'dropped', card: 'A-1', data: { by: 'person', reason: '' } })],
  lease: [[], lease], lease_end: [[lease], own({ kind: 'lease_end', card: 'A-1', ref: 'w', data: { how: 'nothing' } })], verdict: [[pull('merged')], own({ kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: [sha(2)], verify: '', pass: true, runner: 'agent', clauses: [] } })],
  pull: [[], pull('open')], 'pull that is linked': [[own({ kind: 'link', card: 'A-1', ref: `${web}#1`, data: { on: true, by: 'person' } })], pull('open', [])], 'pull that changes hands': [[pull('open')], pull('open', ['A-2'])],
  link: [[pull('open', [])], own({ kind: 'link', card: 'A-1', ref: `${web}#1`, data: { on: true, by: 'person' } })], review: [[pull('open')], own({ kind: 'review', ref: `${web}#1`, data: { head: sha(1), ok: false, text: '', by: 'coordinator' } })],
  branch: [[], own({ kind: 'branch', ref: `${web}:b`, data: { repo: web, head: sha(3), unmerged: true, cards: ['A-1'] } })], arrived: [[repo('production'), pull('merged')], own({ kind: 'arrived', ref: 'production', data: { repo: web, merge: sha(2), build: sha(4) } })],
  build: [[repo('production'), pull('merged'), own({ kind: 'arrived', ref: 'staging', data: { repo: web, merge: sha(2), build: sha(4) } })], own({ kind: 'build', ref: 'staging', data: { repo: web, sha: sha(5) } })],
  setting: [[repo('production'), pull('merged')], repo(null)],
};
test.each(Object.entries(MOVES))('%s moves its card, and the table knows', (_name, [before, event_]) => {
  const log = new EventLog(':memory:', { now: () => '2026-02-01T00:00:00.000Z' });
  log.append(...START, ...before);
  const was = JSON.stringify(log.all('SELECT * FROM card'));
  log.append(event_);
  expect(JSON.stringify(log.all('SELECT * FROM card'))).not.toBe(was);
  expect(log.judgeAll()).toEqual([]);
  void log.close();
});

/** Every copy, and the rule it is a copy of. A copy that is only made again when its inputs change must not miss one. */
const COPY_OF: Record<string, string> = {
  now_field: 'any_field', now_pr: 'any_pull', now_link: 'any_link', now_card_pull: 'any_card_pull', now_pull: 'own_pull', now_arrived: 'any_arrived', now_runs: 'any_runs',
  now_merge: 'any_merge', now_verdict: 'last_verdict', now_lease: 'any_lease', now_hold: 'hold', now_unmerged: 'unmerged', now_label: 'any_label',
};
test('after every event each copy holds what its rule gives, also the labels when time goes by', async () => {
  const minute = fc.integer({ min: 0, max: 40 });
  const property = fc.property(fc.array(fc.tuple(fc.array(one, { minLength: 1, maxLength: 3 }), minute, fc.boolean()), { minLength: 1, maxLength: 40, size: 'max' }), (steps) => {
    let now = Date.parse('2026-02-01T00:00:00.000Z');
    const log = new EventLog(':memory:', { now: () => new Date(now).toISOString() });
    log.append(...START);
    const rows = (of: string): string[] => log.all(`SELECT * FROM ${of}`).map((r) => JSON.stringify(Object.values(r))).sort();
    const same = (): void => {
      // read as the pages read: this brings the copies up to date, the rules of the lower ones then read right copies
      for (const [copy, rule] of Object.entries(COPY_OF)) expect([copy, rows(copy)]).toEqual([copy, rows(rule)]);
    };
    for (const [step, later, back] of steps) {
      // what was taken back leaves nothing behind
      if (back) {
        expect(() => log.alone(() => {
          log.append(...step.map(event));
          same();
          throw new Error('taken back');
        })).toThrow('taken back');
      } else log.append(...step.map(event));
      same();
      log.append({ kind: 'wait', card: 'A-1', data: { by: 'person', until: new Date(now + 20 * 60_000).toISOString() } });
      now += later * 60_000;
      same();
    }
    void log.close();
  });
  await fc.assert(property, { seed: Number(process.env.TILLER_MODEL_SEED ?? 20261229), numRuns: Number(process.env.TILLER_MODEL_RUNS ?? 25) });
});

test('no copy of states.sql is missing in the list above', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('./states.sql', import.meta.url), 'utf8');
  expect(Object.keys(COPY_OF).sort()).toEqual([...sql.matchAll(/CREATE TEMP TABLE (now_\w+)/g)].map((m) => m[1] as string).sort());
});

test('nothing that states.sql reads is missing in the generator above', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('./states.sql', import.meta.url), 'utf8').split('What the page writes beside a state')[0] as string;
  const read = new Set([...sql.matchAll(/kind (?:=|IN) \(?((?:'\w+'(?:, )?)+)/g)].flatMap((m) => [...(m[1] as string).matchAll(/'(\w+)'/g)].map((x) => x[1] as string)));
  expect([...read].filter((k) => !(KINDS as readonly string[]).includes(k) && k !== 'goal')).toEqual([]);
  expect(read.size).toBeGreaterThan(10);
});
