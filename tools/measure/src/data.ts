// REQ-706: the fixed datasets of the baseline. Made up, the same on every run and every machine: no clock, no chance. A change
// here changes what is measured, so numbers taken before it cannot be compared with numbers taken after it.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checked, type EventIn } from '../../../packages/factory/src/contract/events.ts';
import { EVENT_IN } from '../../../packages/factory/src/state/writer.ts';

/** `events`: the log is filled up to this many with readings, usage and further looks at pull requests. */
export type Dataset = { name: string; cards: number; events?: number };
export const DATASETS: readonly Dataset[] = [
  { name: 'cards-100', cards: 100 },
  { name: 'cards-1000', cards: 1000 },
  { name: 'cards-10000', cards: 10_000 },
  { name: 'events-100k', cards: 1000, events: 100_000 },
  { name: 'events-1m', cards: 1000, events: 1_000_000 },
];

export const REPO = 'acme/web';
/** Where the clock of a measurement stands: after the last event of every dataset. */
export const NOW = '2026-12-01T12:00:00.000Z';
const START = Date.parse('2026-11-01T00:00:00.000Z');

const sha = (n: number): string => n.toString(16).padStart(40, '0');

/** One card as far as its stage goes; a tenth of the cards is in each: see the cases. */
function* card(i: number): Generator<EventIn> {
  const name = `A-${i}`;
  const stage = i % 10;
  yield { kind: 'card', card: name, data: { by: 'person' } };
  for (const [ref, value] of Object.entries({ title: `card ${i}`, text: 'do it', verify: 'it holds', priority: `P${i % 3}`, repo: REPO })) yield { kind: 'field', card: name, ref, data: { value, by: 'person' } };
  if (stage < 3) return;
  if (stage === 8) {
    yield { kind: 'dropped', card: name, data: { by: 'person', reason: 'not wanted' } };
    return;
  }
  yield { kind: 'lease', card: name, ref: `w-${i}`, data: { role: 'build', by: 'tiller', repo: REPO } };
  if (stage === 3) return;
  yield { kind: 'lease_end', card: name, ref: `w-${i}`, data: { how: 'handed_over' } };
  const pull = { repo: REPO, head: sha(i), base: 'main', branch: `b-${i}`, cards: [name], checks: 'green' as const };
  yield { kind: 'pull', ref: `${REPO}#${i}`, data: { ...pull, state: 'open' } };
  if (stage === 4) return;
  const merge = sha(1_000_000 + i);
  yield { kind: 'pull', ref: `${REPO}#${i}`, data: { ...pull, state: 'merged', merge } };
  yield { kind: 'arrived', ref: 'staging', data: { repo: REPO, merge, build: sha(1) } };
  if (stage === 5) return;
  yield { kind: 'verdict', card: name, ref: `v-${i}`, data: { merges: [merge], verify: 'it holds', pass: stage !== 9, runner: 'agent', clauses: [{ clause: 'it holds', pass: stage !== 9 }] } };
  if (stage === 7) yield { kind: 'arrived', ref: 'production', data: { repo: REPO, merge, build: sha(2) } };
}

/** What a factory reads and notes all day, about things that are there. */
function filler(n: number, cards: number): EventIn {
  if (n % 10 === 8) return { kind: 'usage', ref: `s-${n % 50}`, data: { tool: 'claude', input: n, output: n % 1000, cache_read: 0, cache_create: 0, calls: 1, usd: 0.01 } };
  if (n % 10 === 9) {
    const i = (Math.floor(n / 10) % Math.floor(cards / 10)) * 10 + 4; // the pull requests that stay open
    return { kind: 'pull', ref: `${REPO}#${i}`, data: { repo: REPO, state: 'open', head: sha(i), base: 'main', branch: `b-${i}`, cards: [`A-${i}`], checks: n % 20 === 9 ? 'running' : 'green' } };
  }
  return { kind: 'reading', ref: `r:${n % 100}`, data: { ok: true, value: { n } } };
}

function* events(d: Dataset): Generator<EventIn> {
  let n = 0;
  const first: EventIn[] = [
    { kind: 'setting', ref: `repo:${REPO}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } },
    { kind: 'setting', ref: 'login:claude', data: { by: 'person', value: true } },
    { kind: 'build', ref: 'staging', data: { repo: REPO, sha: sha(1) } },
    { kind: 'build', ref: 'production', data: { repo: REPO, sha: sha(2) } },
  ];
  for (const e of first) yield (n++, e);
  for (let i = 1; i <= d.cards; i++) for (const e of card(i)) yield (n++, e);
  while (n < (d.events ?? 0)) yield filler(n++, d.cards);
}

/** Writes the log file of a dataset, one event a second, and returns how many it holds. */
export function writeDataset(file: string, d: Dataset): number {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;');
  db.exec(readFileSync(new URL('../../../packages/factory/src/state/log.sql', import.meta.url), 'utf8'));
  const put = db.prepare(EVENT_IN);
  let seq = 0;
  db.exec('BEGIN');
  for (const e of events(d)) {
    const at = new Date(START + ++seq * 1000).toISOString();
    const { card: of, ref, data } = checked(e);
    put.run(seq, `${at}#${String(seq).padStart(10, '0')}`, at, e.kind, of, ref, JSON.stringify(data), null, null, null);
  }
  db.exec('COMMIT');
  db.close();
  return seq;
}
