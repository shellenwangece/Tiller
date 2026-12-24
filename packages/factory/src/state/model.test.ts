// Random sequences of events against the states (state-machine test). The oracle below follows each event as a person would, with
// plain variables; it shares nothing with states.sql. A failure prints the shrunk sequence. TILLER_MODEL_SEED, TILLER_MODEL_RUNS.
import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import type { EventIn } from '../contract/events.ts';
import type { State } from '../contract/states.ts';
import { EventLog } from './log.ts';

const KINDS = ['lease', 'end', 'end_no_code', 'nothing', 'open', 'push', 'red', 'conflict', 'review', 'merge', 'reject', 'test_site', 'production', 'pass', 'fail', 'verify_text', 'send_back', 'drop', 'verifier', 'verifier_end'] as const;
type Kind = (typeof KINDS)[number];
/** `i`: which card; `p`: which of its two pull requests, one in a repository without a remote. */
type Ev = { k: Kind; i: number; p: number };
const WEB = 'acme/web';
const TOOL = 'local/tool';
const sha = (n: number): string => n.toString(16).padStart(40, '0');

type Pull = { state: 'none' | 'open' | 'merged' | 'closed'; head: string; red: boolean; conflict: boolean; refused: boolean; /** When its head came. */ headAt: number; mergedRound: number; merge: string };
class Card {
  round = 1;
  builder = '';
  builderAt = 0;
  /** Since when work counts for this round: its start, or when the builder began who was at work then. */
  since = 0;
  verifier = '';
  noCode = false;
  dropped = false;
  text = 'v1';
  mergedAt = 0;
  pulls: Pull[] = [0, 1].map(() => ({ state: 'none', head: '', red: false, conflict: false, refused: false, headAt: 0, mergedRound: 0, merge: '' }));
  /** The last word of a verifier: what he judged. */
  verdict: { pass: boolean; round: number; text: string; merges: string[] } | undefined;
  live = new Set<string>();

  state(): State {
    if (this.dropped) return 'dropped';
    const open = this.pulls.filter((p) => p.state === 'open');
    const merged = this.pulls.filter((p) => p.state === 'merged' && p.mergedRound === this.round);
    const inProduction = (p: Pull): boolean => this.pulls.indexOf(p) === 1 || this.live.has(p.merge);
    const v = this.verdict;
    if (v?.pass && v.round === this.round && v.text === this.text && merged.every((p) => v.merges.includes(p.merge)) && open.length === 0) {
      const judged = merged.length ? merged : this.pulls.filter((p) => p.state === 'merged' && v.merges.includes(p.merge));
      return judged.every(inProduction) ? 'done' : 'to_release';
    }
    if (merged.length && open.length === 0 && !(this.builder && this.builderAt > this.mergedAt)) return 'to_verify';
    if (this.builder) return 'working';
    if (this.noCode && open.length === 0 && merged.length === 0) return 'to_verify';
    return open.some((p) => p.headAt > this.since && !p.red && !p.conflict && !p.refused) ? 'to_merge' : 'to_start';
  }
}

class World {
  readonly cards = [new Card(), new Card()];
  readonly events: EventIn[] = [];
  private n = 0;
  constructor() {
    const set = (repo: string, local: boolean, production: string | null, test_site: string | null): EventIn => ({ kind: 'setting', ref: `repo:${repo}`, data: { by: 'tiller', value: { local, production, test_site } } });
    this.put(set(WEB, false, 'production', 'staging'), set(TOOL, true, null, null));
    this.cards.forEach((_, i) => this.put({ kind: 'card', card: `A-${i + 1}`, data: { by: 'person' } }, { kind: 'field', card: `A-${i + 1}`, ref: 'verify', data: { value: 'v1', by: 'person' } }));
  }
  private put(...events: EventIn[]): void {
    for (const e of events) this.events.push({ ...e, at: new Date(Date.UTC(2026, 0, 1) + ++this.n * 1000).toISOString() });
  }

  step({ k, i, p }: Ev): void {
    const c = this.cards[i] as Card;
    const card = `A-${i + 1}`;
    const x = c.pulls[p] as Pull;
    const id = ++this.n;
    const pull = (state: 'open' | 'merged' | 'closed'): void => this.put({ kind: 'pull', ref: p ? `${TOOL}:${card}` : `${WEB}#${i + 1}`, data: { repo: p ? TOOL : WEB, state, head: x.head, base: 'main', branch: card, cards: [card], checks: x.red ? 'red' : 'none', conflict: x.conflict, ...(state === 'merged' ? { merge: x.merge } : {}) } });
    const newRound = (): void => void Object.assign(c, { round: c.round + 1, noCode: false });
    if (k === 'lease' && !c.builder) {
      Object.assign(c, { builder: `b${id}`, builderAt: id, noCode: false });
      this.put({ kind: 'lease', card, ref: c.builder, data: { role: 'build', by: 'tiller' } });
    } else if ((k === 'end' || k === 'end_no_code' || k === 'nothing') && c.builder) {
      this.put({ kind: 'lease_end', card, ref: c.builder, data: { how: k === 'nothing' ? 'nothing' : 'handed_over', no_code: k === 'end_no_code' } });
      // one who was sent home by a new round hands nothing over in it
      Object.assign(c, { noCode: k === 'end_no_code' && this.roundOf(c, c.builderAt) === c.round, builder: '' });
    } else if (k === 'open' && (x.state === 'none' || x.state === 'closed')) {
      Object.assign(x, { state: 'open', head: sha(id), headAt: id, red: false, conflict: false, refused: false });
      pull('open');
    } else if (k === 'push' && x.state === 'open') {
      Object.assign(x, { head: sha(id), headAt: id, red: false, refused: false });
      pull('open');
    } else if ((k === 'red' || k === 'conflict') && x.state === 'open') {
      x[k] = true;
      pull('open');
    } else if (k === 'review' && x.state === 'open') {
      x.refused = true;
      this.put({ kind: 'review', ref: p ? `${TOOL}:${card}` : `${WEB}#${i + 1}`, data: { head: x.head, ok: false, text: 'no', by: 'coordinator' } });
    } else if (k === 'merge' && x.state === 'open') {
      Object.assign(x, { state: 'merged', merge: sha(id), mergedRound: c.round });
      pull('merged');
      c.mergedAt = this.n;
    } else if (k === 'reject' && x.state === 'open') {
      x.state = 'closed';
      pull('closed');
    } else if ((k === 'test_site' || k === 'production') && c.pulls[0]?.state === 'merged') {
      const merge = c.pulls[0].merge;
      if (k === 'production') c.live.add(merge);
      this.put({ kind: 'arrived', ref: k === 'production' ? 'production' : 'staging', data: { repo: WEB, merge, build: sha(id) } });
    } else if (k === 'pass' || k === 'fail') {
      const merges = c.pulls.filter((q) => q.state === 'merged').map((q) => q.merge);
      if (!merges.length && !c.noCode) return;
      this.put({ kind: 'verdict', card, ref: `v${id}`, data: { merges, verify: c.text, pass: k === 'pass', runner: 'agent', clauses: [] } });
      if (k === 'fail') this.turn(c, newRound);
      c.verdict = { pass: k === 'pass', round: c.round, text: c.text, merges };
    } else if (k === 'verify_text') {
      c.text = `v${id}`;
      this.put({ kind: 'field', card, ref: 'verify', data: { value: c.text, by: 'person' } });
    } else if (k === 'send_back') {
      this.put({ kind: 'sent_back', card, data: { by: 'person', reason: 'no' } });
      this.turn(c, newRound);
      c.dropped = false;
    } else if (k === 'drop') {
      this.put({ kind: 'dropped', card, data: { by: 'person', reason: 'no' } });
      c.dropped = true;
    } else if (k === 'verifier' && !c.verifier) {
      c.verifier = `w${id}`;
      this.put({ kind: 'lease', card, ref: c.verifier, data: { role: 'verify', by: 'tiller' } });
    } else if (k === 'verifier_end' && c.verifier) {
      this.put({ kind: 'lease_end', card, ref: c.verifier, data: { how: 'handed_over' } });
      c.verifier = '';
    }
  }
  private readonly starts = new Map<Card, number[]>();
  private turn(c: Card, next: () => void): void {
    this.starts.set(c, [...(this.starts.get(c) ?? []), this.n]);
    c.since = c.builder ? c.builderAt : this.n;
    if (c.dropped) c.dropped = false; // a new round takes the card back
    next();
  }
  private roundOf(c: Card, at: number): number {
    return 1 + (this.starts.get(c) ?? []).filter((s) => s < at).length;
  }
}

const reached = new Map<string, number>();
function run(sequence: Ev[]): void {
  const world = new World();
  const log = new EventLog(':memory:', { now: () => '2026-02-01T00:00:00.000Z' });
  log.append(...world.events);
  for (const e of sequence) {
    const had = world.events.length;
    world.step(e);
    log.append(...world.events.slice(had));
    const rows = log.all('SELECT card, state FROM card ORDER BY card');
    expect(rows.map((r) => `${r.card} ${r.state}`)).toEqual(world.cards.map((c, i) => `A-${i + 1} ${c.state()}`));
    for (const r of rows) reached.set(String(r.state), (reached.get(String(r.state)) ?? 0) + 1);
    for (const q of log.all('SELECT card, role FROM queue')) {
      const c = world.cards[Number(String(q.card).slice(2)) - 1] as Card;
      // nobody is started on a card that somebody has, nor a verifier where the test site lacks the merge
      expect([q.role, q.role === 'build' ? c.builder : c.verifier, c.state()]).toEqual([q.role, '', q.role === 'build' ? 'to_start' : 'to_verify']);
    }
  }
  const late = new EventLog(':memory:', { now: () => '2026-02-01T00:00:00.000Z' });
  late.append(...[...world.events].reverse());
  expect(late.all('SELECT card, state, round FROM card ORDER BY card')).toEqual(log.all('SELECT card, state, round FROM card ORDER BY card'));
  late.close();
  log.close();
}

const one = fc.record({ k: fc.constantFrom(...KINDS), i: fc.integer({ min: 0, max: 1 }), p: fc.integer({ min: 0, max: 1 }) });
const WAY: Kind[] = ['lease', 'open', 'end', 'merge', 'test_site', 'verifier', 'pass', 'verifier_end', 'production'];
const way = fc.record({ i: fc.integer({ min: 0, max: 1 }), p: fc.integer({ min: 0, max: 1 }), n: fc.integer({ min: 1, max: WAY.length }) }).map(({ i, p, n }) => WAY.slice(0, n).map((k): Ev => ({ k, i, p })));

test('random sequences: every state is the one a person would name, and arrival in the opposite order changes nothing', async () => {
  const sequence = fc.array(fc.oneof({ weight: 5, arbitrary: one.map((e) => [e]) }, { weight: 1, arbitrary: way }), { minLength: 1, maxLength: 25, size: 'max' }).map((l) => l.flat());
  await fc.assert(fc.property(sequence, run), { seed: Number(process.env.TILLER_MODEL_SEED ?? 20261223), numRuns: Number(process.env.TILLER_MODEL_RUNS ?? 150) });
  expect([...reached.keys()].sort()).toEqual(['done', 'dropped', 'to_merge', 'to_release', 'to_start', 'to_verify', 'working']);
});
