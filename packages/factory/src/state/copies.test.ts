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

test('nothing that states.sql reads is missing in the generator above', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('./states.sql', import.meta.url), 'utf8').split('What the page writes beside a state')[0] as string;
  const read = new Set([...sql.matchAll(/kind (?:=|IN) \(?((?:'\w+'(?:, )?)+)/g)].flatMap((m) => [...(m[1] as string).matchAll(/'(\w+)'/g)].map((x) => x[1] as string)));
  expect([...read].filter((k) => !(KINDS as readonly string[]).includes(k) && k !== 'goal')).toEqual([]);
  expect(read.size).toBeGreaterThan(10);
});
