// The replay of a recorded log: its events go, in the order they were stored, into a log in memory, and at every step the
// cards are held against the reference model (reference.ts). The file is opened for reading only and nothing is done outside.
// The clock is the recorded one, so two replays of one file give the same digest.
import { createHash } from 'node:crypto';
import { reference, type Fact, type Judged } from './reference.ts';
import { EventLog } from './log.ts';
import type { EventRow } from './writer.ts';

/** `by`: the number of the last event of the step in which the card was first seen there. */
type Change = { by: number; card: string; from: string; to: string };
type Difference = { by: number; card: string; rules: Judged | null; reference: Judged | null };
export type Replayed = { events: number; cards: Judged[]; changes: Change[]; differences: Difference[]; unnoticed: ReturnType<EventLog['judgeAll']>; digest: string };

/** The same answer as the reference gives, read from the views. */
function shown(log: EventLog): Judged[] {
  const merges = log.all('SELECT card, merge_sha, in_production, on_test FROM merged ORDER BY merge_sha');
  const byCard = new Map<unknown, typeof merges>();
  for (const m of merges) {
    const had = byCard.get(m.card);
    if (had) had.push(m);
    else byCard.set(m.card, [m]);
  }
  return log.all('SELECT card, state, round FROM card ORDER BY card').map((c) => {
    const own = byCard.get(c.card) ?? [];
    const shas = (of: typeof own): string[] => of.map((m) => String(m.merge_sha));
    return { card: String(c.card), state: c.state as Judged['state'], round: Number(c.round), merges: shas(own), unreleased: shas(own.filter((m) => !m.in_production)), untested: shas(own.filter((m) => !m.on_test)) };
  });
}

function differences(rules: Judged[], ref: Judged[]): Omit<Difference, 'by'>[] {
  const [a, b] = [new Map(rules.map((c) => [c.card, c])), new Map(ref.map((c) => [c.card, c]))];
  return [...new Set([...a.keys(), ...b.keys()])].sort().flatMap((card) => {
    const [x, y] = [a.get(card) ?? null, b.get(card) ?? null];
    return JSON.stringify(x) === JSON.stringify(y) ? [] : [{ card, rules: x, reference: y }];
  });
}

/**
 * `steps`: how often on the way the cards are looked at. `rules`: see `EventLog`. `check: false`: the digest alone, without the
 * reference model and the full judging, which are too slow to repeat often on a large log; `differences` and `unnoticed` stay empty.
 */
export function replay(rows: readonly EventRow[], o: { steps?: number; rules?: string; check?: boolean } = {}): Replayed {
  const check = o.check ?? true;
  let now = '1970-01-01T00:00:00.000Z';
  const log = new EventLog(':memory:', { now: () => now }, o.rules);
  const facts: Fact[] = [];
  const changes: Change[] = [];
  const differs = new Map<string, Difference>();
  const states = new Map<string, string>();
  let cards: Judged[] = [];
  const size = Math.max(1, Math.ceil(rows.length / (o.steps ?? 100)));
  for (let from = 0; from < rows.length; from += size) {
    const step = rows.slice(from, from + size);
    const by = (step.at(-1) as EventRow)[0];
    for (const [seq, pos, at, kind, card, ref, data, , source_rev, cause] of step) {
      if (check) facts.push({ seq, pos, at, kind, card, ref, data: JSON.parse(data), source_rev, cause });
      if (at > now) now = at;
    }
    log.restore(step);
    cards = shown(log);
    for (const c of cards) {
      const was = states.get(c.card) ?? '';
      if (was !== c.state) changes.push({ by, card: c.card, from: was, to: c.state });
      states.set(c.card, c.state);
    }
    // each card once: where it first went apart
    if (check) for (const d of differences(cards, reference(facts))) if (!differs.has(d.card)) differs.set(d.card, { by, ...d });
  }
  const unnoticed = check ? log.judgeAll() : [];
  const rest = log.all('SELECT card, role, priority, goal_rank, created FROM queue');
  const labels = log.all('SELECT card, label, about FROM label ORDER BY card, label, about');
  const digest = createHash('sha256').update(JSON.stringify([cards, changes, rest, labels])).digest('hex');
  void log.close();
  return { events: rows.length, cards, changes, differences: [...differs.values()], unnoticed, digest };
}
