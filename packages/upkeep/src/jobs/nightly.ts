// The results of the nightly tests as cards: one per failing test, kept as long as it fails and closed when the test passes; a
// flaky test gets one after three flaky nights and loses it after seven clean ones; a suite that went down gets one too.
import type { EventIn, Stored } from '../../../factory/src/contract/events.ts';
import type { Env } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import type { Reader } from '../../../factory/src/outside/outside.ts';
import { boardOf, startable } from '../../../factory/src/state/decide.ts';
import { plain } from './nightly-read.ts';
import type { JobSettings } from './settings.ts';

type View = NonNullable<Shapes['cockpit.e2e']>;
type Kind = View['items'][number]['kind'];
type Suite = 'e2e' | 'db';
type Night = Stored<'nightly'>;
type Slot = { suite: Suite; kind: Kind; test: string };
const SUITE = '(suite)';
const WORD: Record<Suite, string> = { e2e: 'E2E', db: 'test:db' };
const FLAKY = { nights: 3, days: 14, clean: 7 };
/** The local hour from which the page speaks of the fixes of this morning. */
const MORNING = 7;
const DAY = 86_400_000;

const titleOf = ({ suite, kind, test }: Slot): string => (kind === 'crash' ? (suite === 'e2e' ? 'Nightly E2E suite crashed' : 'Nightly test:db job failed') : `Nightly ${WORD[suite]} ${kind === 'fail' ? 'fails' : 'flaky'}: ${test}`);
/** The titles of today's cards, and those the board before Tiller gave. */
const TITLES: [RegExp, Suite, Kind][] = [
  [/^Nightly E2E suite crashed$|^夜间 E2E 整个套件崩溃$/, 'e2e', 'crash'], [/^Nightly test:db job failed$|^夜间 test:db 任务失败$/, 'db', 'crash'],
  [/^(?:Nightly E2E fails: |夜间 E2E 失败：)/, 'e2e', 'fail'], [/^(?:Nightly E2E flaky: |夜间 E2E 不稳定：)/, 'e2e', 'flaky'], [/^(?:Nightly test:db fails: |夜间 test:db 失败：)/, 'db', 'fail'], [/^Nightly test:db flaky: /, 'db', 'flaky'],
];
const keyOf = (s: Slot): string => `${s.suite}|${s.kind}|${plain(s.test)}`;
type Card = Slot & { card: string; title: string; state: string; merges: number };

export class Nightly {
  constructor(private readonly d: Omit<Env, 'outside'> & { reader: Pick<Reader, 'ask'>; jobs: () => JobSettings }) {}

  private suites(suite: Suite): Night[] {
    return this.d.log.events('nightly').filter((n) => n.data.suite === suite);
  }
  /** The open cards of nightly results by what they stand for; the newest card of a test wins. Accepted work is not open: when the test fails again, that is a new card. */
  private open(): Map<string, Card> {
    const out = new Map<string, Card>();
    for (const r of this.d.log.all(`SELECT c.card, c.state, c.merges, f.value AS title FROM card c JOIN field f ON f.card = c.card AND f.name = 'title' WHERE c.state NOT IN ('done', 'dropped', 'to_release') AND (f.value LIKE 'Nightly %' OR f.value LIKE '夜间 %') ORDER BY c.created`)) {
      const title = String(r.title).trim();
      const [re, suite, kind] = TITLES.find(([t]) => t.test(title)) ?? [];
      if (!re || !suite || !kind) continue;
      const slot = { suite, kind, test: kind === 'crash' ? SUITE : plain(title.replace(re, '')) };
      out.set(keyOf(slot), { ...slot, card: String(r.card), title, state: String(r.state), merges: Number(r.merges) });
    }
    return out;
  }

  /** Asks for the runs nobody read yet, then turns what came into cards. */
  async round(): Promise<void> {
    const { log } = this.d;
    const n = this.d.jobs().github.nightly;
    if (!n) return;
    const runs = [...new Set(log.events('nightly').map((x) => x.ref.slice(x.ref.lastIndexOf(':') + 1)))].slice(-50);
    const tests = [...this.open().values()].filter((c) => c.kind !== 'crash').map((c) => c.test);
    const r = await this.d.reader.ask(`nightly:${n.repo}`, 10 * 60_000, { tests, runs }).catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (!r.ok && r.error) this.d.fault('nightly', r.error);
    if (this.d.effects.mode === 'live') return this.cards();
    // beside the old Tiller its cards come over: these nights are done
    const last = log.latest('nightly');
    if (last && this.marked() !== last.pos) this.mark(last.pos);
  }
  private marked(): string {
    return String(this.d.log.latest('reading', { ref: 'nightly:cards' })?.data.value.pos ?? '');
  }

  /** Each night becomes cards once, in order. */
  cards(): void {
    const { log } = this.d;
    const mark = this.marked();
    for (const night of log.events('nightly').filter((x) => x.pos > mark)) log.alone(() => {
      this.plan(night);
      this.mark(night.pos);
    });
  }
  private mark(pos: string): void {
    this.d.log.append({ kind: 'reading', ref: 'nightly:cards', data: { ok: true, value: { pos } } });
  }

  private plan(night: Night): void {
    const { data } = night;
    if (data.suite !== 'e2e' && data.suite !== 'db') return;
    const suite: Suite = data.suite;
    const open = this.open();
    const at = (kind: Kind, test: string): Card | undefined => open.get(keyOf({ suite, kind, test }));
    const run = night.ref.slice(night.ref.lastIndexOf(':') + 1);
    const where = `run ${data.url ?? run}, ${data.sha.slice(0, 7)}`;
    /** A card with a merge waits for its verdict: what the night shows is for the verifier, not a way past him. */
    const close = (c: Card | undefined, why: string): void => {
      if (!c || c.merges > 0) return;
      this.d.log.append({ kind: 'dropped', card: c.card, data: { by: 'tiller', reason: `${why} (${where})` }, src: `nightly:${night.ref}:closed:${c.card}` });
      for (const l of this.d.log.all('SELECT attempt FROM lease WHERE card = ? AND end_pos IS NULL', c.card)) void this.d.attempts.stop(String(l.attempt), 'tiller').catch((e: unknown) => this.d.fault('nightly', e));
    };
    const make = (kind: Kind, test: string, what: string): void => {
      if (at(kind, test)) return;
      const slot = { suite, kind, test };
      const n = Number(this.d.log.one(`SELECT max(cast(substr(card, 5) AS INTEGER)) AS n FROM event WHERE kind = 'card' AND card GLOB 'E2E-[0-9]*'`)?.n ?? 0) + 1;
      const card = `E2E-${n}`;
      // each is run by hand today: a card never waits for a night to come
      const verify = kind === 'flaky' ? 'Run the test by hand 10 times without retries on the branch with the fix: it passes each time' : kind === 'crash' ? 'Start the whole suite by hand on the branch with the fix: it runs without a crash' : 'Run the test by hand 5 times without retries on the branch with the fix: it passes each time';
      const text = [what, kind === 'crash' ? '' : `Test: ${test}`, this.note(slot), `Seen in ${where}.`, 'Fix the test or the code it covers. Open the pull request into the test branch; production is not touched.'].filter(Boolean).join('\n');
      const fields = { title: titleOf(slot), text, verify, priority: kind === 'flaky' ? 'P3' : 'P1', repo: data.repo, source: 'e2e' };
      this.d.log.append({ kind: 'card', card, data: { by: 'tiller' }, src: `nightly:${night.ref}:card:${kind}|${test}` }, ...Object.entries(fields).map(([ref, value]): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'tiller' } })));
    };

    if (data.crashed) {
      if (data.full) make('crash', SUITE, suite === 'e2e' ? 'The nightly E2E suite crashed: no report came out.' : 'The nightly test:db job failed.');
      return;
    }
    for (const f of data.failed) make('fail', f.test, `${WORD[suite]} test fails in ${data.full ? 'the nightly' : 'a partial'} run.`);
    for (const test of data.passed_tests) close(at('fail', test), 'the test passed');
    if (!data.full) return; // a part of the suite speaks for its own tests only
    if (suite === 'e2e' || !data.failed.length) close(at('crash', SUITE), 'the suite ran again');
    for (const f of data.flaky) if (this.flakyNights(suite, f.test, night) >= FLAKY.nights) make('flaky', f.test, `${WORD[suite]} test is flaky: it passes only after a retry.`);
    for (const test of data.passed_tests) {
      const c = at('flaky', test);
      const last = this.full(suite, night).slice(-FLAKY.clean);
      const since = c && String(this.d.log.one(`SELECT min(at) AS at FROM event WHERE kind = 'card' AND card = ?`, c.card)?.at);
      if (c && last.length === FLAKY.clean && last.every((x) => x.data.passed_tests.some((p) => plain(p) === plain(test)) && (since as string) <= x.at)) close(c, `${FLAKY.clean} nightly runs in a row without a retry`);
    }
  }

  /** The whole runs of a suite up to this one, oldest first. */
  private full(suite: Suite, upTo?: Night): Night[] {
    return this.suites(suite).filter((n) => n.data.full && !n.data.crashed && (!upTo || n.pos <= upTo.pos));
  }
  private flakyNights(suite: Suite, test: string, upTo?: Night): number {
    const all = this.full(suite, upTo);
    const end = Date.parse(all.at(-1)?.at ?? '');
    return all.filter((n) => end - Date.parse(n.at) <= FLAKY.days * DAY && n.data.flaky.some((f) => plain(f.test) === plain(test))).length;
  }
  /** In how many nights in a row it failed, up to the last time it did. */
  private failedNights(suite: Suite, test: string): number {
    const has = this.full(suite).map((n) => n.data.failed.some((f) => plain(f.test) === plain(test)));
    const last = has.lastIndexOf(true);
    return last < 0 ? 0 : last - has.lastIndexOf(false, last);
  }
  private note({ suite, kind, test }: Slot): string {
    const of = (n: Night): { note: string } | undefined => (kind === 'flaky' ? n.data.flaky : n.data.failed).find((f) => plain(f.test) === plain(test));
    const last = this.suites(suite).findLast((n) => of(n));
    if (!last) return '';
    const day = last.at.slice(0, 10);
    const nights = (n: number): string => `${n} night${n === 1 ? '' : 's'}`;
    const why = of(last)?.note;
    if (kind === 'crash') return `Crashed on ${day}. ${why ?? ''}`.trim();
    if (kind === 'flaky') return `Flaky in ${nights(this.flakyNights(suite, test))} of ${FLAKY.days} days (passed only after a retry), last ${day}.`;
    return `Last failed ${day}, ${nights(Math.max(1, this.failedNights(suite, test)))} in a row.${why ? ` Error: ${why}` : ''}`;
  }

  view(): Shapes['cockpit.e2e'] {
    const { log } = this.d;
    const last = (['e2e', 'db'] as const).flatMap((suite): View['last'] => {
      const n = this.suites(suite).at(-1);
      if (!n) return [];
      const run = n.ref.slice(n.ref.lastIndexOf(':') + 1);
      const branch = log.one(`SELECT data ->> 'branch' AS b FROM event WHERE kind = 'run' AND ref = ? ORDER BY pos DESC LIMIT 1`, `${n.data.repo}:${run}`)?.b;
      const [failed, flaky] = n.data.crashed ? [0, 0] : [n.data.failed.length, n.data.flaky.length];
      return [{ suite, run_id: run, branch: String(branch ?? 'dev'), sha: n.data.sha.slice(0, 7), finished: n.at, full: n.data.full, crashed: n.data.crashed, failed, flaky, ...(n.data.url ? { url: n.data.url } : {}), ...(n.data.crashed ? {} : { counts: { passed: n.data.passed, failed, flaky, skipped: n.data.skipped } }) }];
    });
    if (!last.length) return undefined;
    const effects = this.d.effects.mode === 'live' ? ('live' as const) : ('shadow' as const);
    const labels = new Set(log.all(`SELECT card || ' ' || label AS x FROM label`).map((l) => String(l.x)));
    const can = new Set(startable(boardOf(this.d)).map((n) => n.card));
    const items = [...this.open().values()].sort((a, b) => a.card.length - b.card.length || (a.card < b.card ? -1 : 1)).map((c): View['items'][number] => {
      const fix = c.state === 'working' ? 'working' : c.state === 'to_merge' || c.state === 'to_verify' ? 'in_review' : ['asked_you', 'waits_for_person'].some((l) => labels.has(`${c.card} ${l}`)) ? 'waiting_you' : !can.has(c.card) ? 'held' : effects === 'shadow' ? 'would_start' : 'queued';
      const nights = c.kind === 'fail' ? Math.max(1, this.failedNights(c.suite, c.test)) : c.kind === 'flaky' ? this.flakyNights(c.suite, c.test) : 0;
      return { item: c.card, title: c.title, kind: c.kind, suite: c.suite, test: c.test, nights, note: this.note(c), fix };
    });
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: this.d.settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(this.d.clock.now()));
    const part = (t: string): string => local.find((p) => p.type === t)?.value ?? '00';
    const since = (Number(part('hour')) - MORNING) * 60 + Number(part('minute'));
    const morning = since < 0 ? undefined : { day: `${part('year')}-${part('month')}-${part('day')}`, effects, count: items.length, at: new Date(Date.parse(this.d.clock.now()) - since * 60_000).toISOString() };
    return { last, items, ...(morning ? { morning } : {}) };
  }
}
