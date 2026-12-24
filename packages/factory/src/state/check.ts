// Once a day every open pull request is asked for again, and what the log said is held against the answer. A difference that is
// older than the delay of a reading is a card the page showed wrong: the top bar counts those. What GitHub did not
// answer for is asked again by the next round; a pull request the log closed in between was read by then and finds nothing.
import type { Env } from '../contract/ports.ts';
import type { EventLog } from './log.ts';
import type { Shapes } from '../contract/shapes.ts';
import type { Cards } from './cards.ts';

type Wrong = { card: string; code: 'landed_unseen'; shown: string; from: string; to: string; min: number };
/** `left` are the pull requests GitHub has not answered for yet: the day is measured when there are none. */
type Found = { n: number; asked: number; rows: Wrong[]; left?: string[] };
type Day = { at: string; ok: boolean; v: Found };
const LIMIT_MIN = 5;
const LATE_LOOP_MS = 200;
export const STATES_REF = 'check:states';
/** How often the round of the daily comparison comes; the first one of a local day measures. */
export const CHECK_EVERY_MS = 30 * 60_000;
/** How old each source may be before the page says so, in seconds; what asks less often has more time. */
const LIMITS: [RegExp, number][] = [[/^(site|machine):/, 120], [/^(github|runs|local):|^usage$/, 300], [/^(runners|monitors)/, 600], [/^cert:/, 43_200]];

export class Check {
  constructor(private readonly env: Omit<Env, 'log'> & { log: Env['log'] & Partial<Pick<EventLog, 'judgeAll'>> }, private readonly cards: Cards) {}

  private get days(): Map<string, Day> {
    return new Map(this.env.log.events('reading', { ref: 'check' }).map((r) => [this.cards.day(r.at), { at: r.at, ok: r.data.ok, v: r.data.value as Found }]));
  }

  async round(): Promise<void> {
    const { log, outside, clock } = this.env;
    if (!outside.alive()) return;
    // a pull request that is linked to an open card and that nobody ever saw: older than our log, or linked by its number alone
    for (const { ref } of log.all(`SELECT DISTINCT l.ref FROM link l JOIN card c ON c.card = l.card WHERE l."on" = 1 AND l.ref GLOB '*/*#[0-9]*' AND c.state NOT IN ('done', 'dropped')
      AND NOT EXISTS (SELECT 1 FROM event p WHERE p.kind = 'pull' AND p.ref = l.ref)`)) await outside.ask(`pull:${ref}`, 30_000).catch(() => undefined);
    const had = this.days.get(this.cards.day(clock.now()));
    if (had?.ok) return;
    const state = (ref: unknown) => log.one('SELECT state, head, merge_sha, checks, merged_at FROM pull WHERE ref = ?', String(ref));
    const left: string[] = [];
    const found: Found = { n: 0, asked: had?.v.asked ?? 0, rows: [...(had?.v.rows ?? [])], left };
    const refs = had?.v.left ?? log.all(`SELECT ref FROM pull WHERE state IN ('open', 'draft') ORDER BY ref`).map((p) => String(p.ref));
    for (const ref of refs) {
      const old = state(ref);
      const cards = log.all(`SELECT c.card, c.state FROM card_pull p JOIN card c ON c.card = p.card WHERE p.ref = ?`, ref);
      const r = await outside.ask(`pull:${ref}`, 30_000).catch(() => undefined);
      if (!r?.ok || !r.answered_at) {
        left.push(ref);
        continue;
      }
      found.asked++;
      const now = state(ref);
      const min = now?.merged_at ? (Date.parse(r.answered_at) - Date.parse(String(now.merged_at))) / 60_000 : 0;
      if (old?.state === now?.state || min < LIMIT_MIN) continue;
      for (const c of cards) found.rows.push({ card: String(c.card), code: 'landed_unseen', shown: String(c.state), from: String(now?.merged_at), to: r.answered_at, min: Math.round(min) });
    }
    found.n = found.rows.length;
    log.append({ kind: 'reading', ref: 'check', data: { ok: left.length === 0, value: found } });
  }

  /** Every ten minutes: is each card where judging all of them anew puts it? Not while the loop is late, it can wait. */
  async states(): Promise<void> {
    const { log, fault } = this.env;
    const start = performance.now();
    await new Promise((done) => setTimeout(done, 20));
    if (performance.now() - start > LATE_LOOP_MS) return;
    const wrong = log.judgeAll?.() ?? [];
    const value = wrong.length ? { cards: wrong.slice(0, 20).map((w) => ({ ...w, last: log.one('SELECT kind, ref, at FROM event WHERE card = ? ORDER BY seq DESC LIMIT 1', w.card) ?? null })), n: wrong.length } : { cards: [], n: 0 };
    if (wrong.length) fault('states', new Error(`${wrong.length} cards stood wrong: ${JSON.stringify(value.cards[0])}`));
    log.appendIfNew({ kind: 'reading', ref: STATES_REF, data: { ok: wrong.length === 0, value } });
  }

  view(): Shapes['check'] {
    const last = [...this.days.values()].findLast((d) => d.ok || d.v.n > 0);
    return {
      ...(last ? { at: last.at, cards: last.v.rows.map((w) => ({ card: w.card, says: 'to_verify', from: 'pull request' })) } : {}),
      sources: this.env.log.all('SELECT ref, answered_at AS at FROM seen ORDER BY ref').flatMap((s) => {
        const limit = LIMITS.find(([re]) => re.test(String(s.ref)))?.[1];
        return limit ? [{ id: String(s.ref), ...(s.at ? { at: String(s.at) } : {}), limit_s: limit }] : [];
      }),
    };
  }
}
