// `card` is brought up to date only for the cards an event moves (log.ts). Here random events of every kind it rests on, with pull
// requests that change hands and times out of order, and after each one the whole table against judging all cards anew.
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import type { EventIn, Kind } from '../contract/events.ts';
import { EventLog } from './log.ts';

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const REPOS = ['acme/web', 'local/tool'];
const CARDS = ['A-1', 'A-2', 'A-3'];
const KINDS = ['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'link', 'review', 'branch', 'arrived', 'build', 'setting', 'question', 'answer', 'wait', 'reading'] as const satisfies readonly Kind[];
/** Small numbers that each kind reads as it likes. */
type Ev = { k: (typeof KINDS)[number]; c: number; x: number; y: number; z: number; at: number };

function event({ k, c, x, y, z, at }: Ev): EventIn {
  const card = CARDS[c] as string;
  const some = CARDS.filter((_, i) => (z >> i) & 1);
  const repo = REPOS[x % 2] as string;
  const ref = `${repo}#${y % 2}`; // few of each, so that events meet
  const when = new Date(Date.UTC(2026, 0, 1) + at * 1000).toISOString();
  const of = (): Omit<EventIn, 'at'> => {
    switch (k) {
      case 'card': return { kind: k, card, data: { by: 'person', kind: 'card' } };
      case 'field': return { kind: k, card, ref: ['verify', 'hold', 'deploy', 'title'][x] as string, data: { value: ['', 'none', 'v1', null][y] as string, by: 'person' } };
      case 'carried': return { kind: k, card, data: { closed: x > 0 } };
      case 'sent_back': case 'dropped': return { kind: k, card, data: { by: 'person', reason: 'no' } };
      case 'lease': return { kind: k, card, ref: `w${y % 2}`, data: { role: x ? 'build' : 'verify', by: 'tiller' } };
      case 'lease_end': return { kind: k, card, ref: `w${y % 2}`, data: { how: (['nothing', 'handed_over', 'interrupted', 'handed_over'] as const)[x] as 'nothing', no_code: x === 3 } };
      case 'verdict': return { kind: k, card, ref: 'v', data: { merges: some.map((_, i) => sha(i)), verify: ['', 'none', 'v1', 'v2'][y] as string, pass: x > 0, runner: 'agent', clauses: [] } };
      case 'pull': return { kind: k, ref, data: { repo, state: (['open', 'draft', 'closed', 'merged'] as const)[(x + z) % 4] as 'open', head: sha(z % 2), base: 'dev', branch: 'b', cards: some, checks: z % 3 ? 'none' : 'red', ...((x + z) % 4 === 3 ? { merge: sha(y % 2) } : {}) } };
      case 'link': return { kind: k, card, ref, data: { on: z % 2 === 0, by: 'person' } };
      case 'review': return { kind: k, ref, data: { head: sha(z % 2), ok: x > 1, text: '', by: 'coordinator' } };
      case 'branch': return { kind: k, ref: `${repo}:b${y % 2}`, data: { repo, head: sha(z), unmerged: x > 1, cards: some } };
      case 'arrived': return { kind: k, ref: x ? 'staging' : 'production', data: { repo, merge: sha(y % 2), build: sha(9) } };
      case 'build': return { kind: k, ref: x % 2 ? 'staging' : 'production', data: { repo, sha: sha(y % 2 ? 9 : 8) } };
      case 'setting': return { kind: k, ref: `repo:${repo}`, data: { by: 'tiller', value: { local: x > 1, production: y ? 'production' : null, test_site: z % 2 ? 'staging' : null } } };
      case 'question': return { kind: k, card, ref: 'q', data: { kind: 'answer', by: 'coordinator', text: 'x' } };
      case 'answer': return { kind: k, ref: 'q', data: { by: 'person', outcome: 'answer' } };
      case 'wait': return { kind: k, card, data: { by: 'person', until: when } };
      default: return { kind: 'reading', ref: 'site:x', data: { ok: x > 0, value: {} } };
    }
  };
  return { ...of(), at: when } as EventIn;
}

const START = CARDS.slice(0, 2).map((card): EventIn => ({ kind: 'card', card, data: { by: 'person' }, at: '2025-12-31T00:00:00.000Z' }));
const small = fc.integer({ min: 0, max: 3 });
const one: fc.Arbitrary<Ev> = fc.record({ k: fc.constantFrom(...KINDS, 'pull', 'pull', 'review', 'review', 'review'), c: fc.integer({ min: 0, max: 2 }), x: small, y: small, z: fc.integer({ min: 0, max: 7 }), at: fc.integer({ min: 0, max: 60 }) });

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
