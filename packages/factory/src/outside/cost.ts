// Tokens and money of today, the month and the last days, and how much of each plan is left.
import type * as V from '@tiller/protocol/views';
import type { Data } from '../contract/events.ts';
import type { Log, QuotaValue } from '../contract/ports.ts';
import type { Readout, Shapes } from '../contract/shapes.ts';
import type { Reader } from './outside.ts';
import { cardsOfSessions, turnsOf } from './whose.ts';

type Use = Omit<Data<'usage'>, 'tool' | 'model'>;
const FIELDS = ['input', 'output', 'cache_read', 'cache_create', 'calls', 'usd'] as const;
const MIN = 60_000;
const DAY = 86_400_000;
const none = (): Use => ({ input: 0, output: 0, cache_read: 0, cache_create: 0, calls: 0, usd: 0 });
const plus = (a: Use, b: Use): Use => {
  for (const f of FIELDS) a[f] += b[f];
  return a;
};
const r1 = (x: number): number => Math.round(x * 10) / 10;
const r2 = (x: number): number => Math.round(x * 100) / 100;
/** What one turn of one session used for one reason. */
type OfTurn = { session: string; turn: string; why: string; at: string; tokens: number; usd: number; calls: number; ids: string[] };
type Judged = { all: number; usd: number; turns: Map<string, OfTurn> };
/** Turns listed per reason. */
const LISTED = 20;
/** The session that started this one; only a coordinator has such children. */
const parentOf = (ref: string): string | undefined => (ref.includes('/') ? ref.slice(0, ref.indexOf('/')) : undefined);

/** The factory's day of a time, `2026-12-23`. */
export function dayIn(zone: string): (t: string | number) => string {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const known = new Map<number, string>();
  // every zone is a whole number of quarters away from UTC, so a quarter lies in one day
  return (t) => {
    const q = Math.floor(new Date(t).getTime() / (15 * MIN));
    let d = known.get(q);
    if (!d) known.set(q, (d = f.format(q * 15 * MIN)));
    return d;
  };
}

/** A session lives at a minute when it did something in the quarter of an hour before it. */
const livedIn = (minutes: { ref: string; ago: number }[]): number[] => Array.from({ length: 30 }, (_, i) => new Set(minutes.filter((m) => m.ago >= 29 - i && m.ago <= 44 - i).map((m) => m.ref)).size);

type Cost = { cost: V.CostView & V.CostSummary } & Pick<Shapes, 'cockpit.tokens' | 'cockpit.overhead_pct' | 'cockpit.overhead' | 'cockpit.trend30' | 'cockpit.spend' | 'cockpit.quota'>;

export class CostViews {
  /** day -> session -> what it used. Added to as the log grows, never read twice. */
  private readonly days = new Map<string, Map<string, Use>>();
  private readonly parents = new Set<string>();
  private readonly inLog = new Set<string>();
  private seq = 0;
  /** day -> all tokens that were judged, and the overhead among them by session, turn and reason. */
  private readonly judged = new Map<string, Judged>();
  private judgedSeq = 0;
  private made: { at: number; said: number; v: Cost } | undefined;
  private whose: { said: number; card: Map<string, string>; out: Set<string>; boss: Set<string> } | undefined;
  private readonly day: (t: string | number) => string;

  constructor(private readonly o: { log: Log; reader: Reader; now: () => number; timezone: string; cap?: number; /** The folder of its turns. */ coordinator?: string; /** The folder of the reviews. */ reviews?: string }) {
    this.day = dayIn(o.timezone);
  }

  private add(ref: string, at: string, u: Use, to = this.days): void {
    const d = this.day(at);
    const sessions = to.get(d) ?? new Map<string, Use>();
    to.set(d, sessions.set(ref, plus(sessions.get(ref) ?? none(), u)));
  }

  private read(): void {
    // only the first time looks at the date: later rows are found by their number
    const from = new Date(this.o.now() - 45 * DAY).toISOString();
    for (const e of this.o.log.all(`SELECT seq, at, ref, data FROM event WHERE seq > ? AND kind = 'usage' AND at >= ? ORDER BY seq`, this.seq, from)) {
      const [ref, at, u] = [String(e.ref), String(e.at), JSON.parse(String(e.data)) as Data<'usage'>];
      this.seq = Number(e.seq);
      this.add(ref, at, u);
      this.parents.add(parentOf(ref) ?? '');
      if (Date.parse(at) > this.o.now() - 2 * 3_600_000) this.inLog.add(`${ref} ${u.model} ${at.slice(0, 15)}`);
    }
  }

  /** The overhead, only from what the reader judged by its turn (docs/overhead.md): who made a call says nothing. */
  private overhead(today: string, days: string[], at: string): { pct: Shapes['cockpit.overhead_pct']; view: NonNullable<Shapes['cockpit.overhead']> } {
    const from = new Date(this.o.now() - 45 * DAY).toISOString();
    for (const e of this.o.log.all(`SELECT seq, at, ref, data FROM event WHERE seq > ? AND kind = 'turn_use' AND at >= ? ORDER BY seq`, this.judgedSeq, from)) {
      this.judgedSeq = Number(e.seq);
      const u = JSON.parse(String(e.data)) as Data<'turn_use'>;
      const day = this.day(String(e.at));
      const d = this.judged.get(day) ?? { all: 0, usd: 0, turns: new Map<string, OfTurn>() };
      this.judged.set(day, d);
      const tokens = u.input + u.output + u.cache_read + u.cache_create;
      d.all += tokens;
      if (!u.why) continue;
      d.usd += u.usd;
      const key = `${String(e.ref)} ${u.turn} ${u.why}`;
      const t = d.turns.get(key) ?? { session: String(e.ref), turn: u.turn, why: u.why, at: String(e.at), tokens: 0, usd: 0, calls: 0, ids: [] };
      d.turns.set(key, { ...t, at: t.at < String(e.at) ? t.at : String(e.at), tokens: t.tokens + tokens, usd: t.usd + u.usd, calls: t.calls + u.calls, ids: [...new Set([...t.ids, ...u.ids])].sort() });
    }
    const of = (wanted: string[]): { all: number; over: number; usd: number; turns: OfTurn[] } => {
      const got = wanted.flatMap((d) => this.judged.get(d) ?? []);
      const turns = got.flatMap((d) => [...d.turns.values()]);
      return { all: got.reduce((n, d) => n + d.all, 0), over: turns.reduce((n, t) => n + t.tokens, 0), usd: got.reduce((n, d) => n + d.usd, 0), turns };
    };
    const share = (x: { all: number; over: number }): Readout<number> => (x.all > 0 ? { v: r1((100 * x.over) / x.all), at } : { unknown: 'no_data_yet' });
    const [now, week] = [of([today]), of(days)];
    // a turn that goes over midnight is one turn
    const merged = new Map<string, OfTurn>();
    for (const t of week.turns) {
      const key = `${t.session} ${t.turn} ${t.why}`;
      const had = merged.get(key);
      merged.set(key, had ? { ...had, at: had.at < t.at ? had.at : t.at, tokens: had.tokens + t.tokens, calls: had.calls + t.calls, ids: [...new Set([...had.ids, ...t.ids])].sort() } : t);
    }
    const reasons = [...new Set([...merged.values()].map((t) => t.why))].map((why) => {
      const turns = [...merged.values()].filter((t) => t.why === why).sort((a, b) => b.tokens - a.tokens || (`${a.session} ${a.turn}` < `${b.session} ${b.turn}` ? -1 : 1));
      const tokens = turns.reduce((n, t) => n + t.tokens, 0);
      return { why, tokens, pct: week.all > 0 ? r1((100 * tokens) / week.all) : 0, n: turns.length, turns: turns.slice(0, LISTED).map(({ session, turn, at: began, tokens: used, calls, ids }) => ({ session, turn, at: began, tokens: used, calls, ids: ids.slice(0, 20) })) };
    }).sort((a, b) => b.tokens - a.tokens || (a.why < b.why ? -1 : 1));
    const known = <T>(x: T): Readout<T> => (now.all > 0 ? { v: x, at } : { unknown: 'no_data_yet' });
    return {
      pct: share(now),
      view: {
        usd_today: known(r2(now.usd)),
        tokens_today: known(now.over),
        days7: days.map((day) => {
          const x = of([day]);
          return { day, usd: r2(x.usd), tokens: x.over };
        }),
        reasons,
        pct7: share(week),
      },
    };
  }

  /** One count serves all its readouts. */
  /** How many sessions lived in each of the last 30 minutes, of those `keep` says yes to. */
  alive(keep: (ref: string) => boolean): number[] {
    const now = this.o.now();
    const minutes = [...this.o.reader.minutes.values()].map((e) => ({ ref: e.ref as string, ago: Math.floor((now - Date.parse(e.at as string)) / MIN) }));
    return livedIn(minutes.filter((m) => keep(m.ref)));
  }

  views(): Cost {
    // what a person just said about a session is on the page at once
    const said = Number(this.o.log.one(`SELECT max(seq) AS n FROM event WHERE kind IN ('link', 'excluded', 'lease', 'session', 'turn')`)?.n ?? 0);
    if (!this.made || this.made.said !== said || this.o.now() - this.made.at > 2000) this.made = { at: this.o.now(), said, v: this.count(said) };
    return this.made.v;
  }

  /** The card of each session, and the sessions that are no work of this factory. */
  private owners(said: number): NonNullable<CostViews['whose']> {
    if (this.whose?.said === said) return this.whose;
    const { log } = this.o;
    const card = cardsOfSessions(log);
    const out = new Set(log.all(`SELECT ref, data ->> 'on' AS yes, max(pos) AS pos FROM event WHERE kind = 'excluded' AND data ->> 'what' = 'session' GROUP BY ref`).filter((e) => e.yes).map((e) => String(e.ref)));
    return (this.whose = { said, card, out, boss: turnsOf(log, this.o.coordinator) });
  }

  /** The sessions that began in the folder of a review Tiller started (jobs/review.ts). */
  private reviewSessions(): Set<string> {
    if (!this.o.reviews) return new Set();
    return new Set(this.o.log.all(`SELECT ref FROM event WHERE kind = 'session' AND instr(data ->> 'cwd', ?) = 1`, `${this.o.reviews}/`).map((s) => String(s.ref)));
  }

  /** The money of a day by whose it is. What steering and reviewing used is no card's and nobody has to look for its card. */
  private summary(day: string, live: Map<string, Map<string, Use>>, said: number): V.CostSummary & { calls: number } {
    const { card, out, boss } = this.owners(said);
    const used = new Map<string, Use>();
    for (const map of [this.days, live]) for (const [ref, u] of map.get(day) ?? []) used.set(ref, plus(used.get(ref) ?? none(), u));
    const items = new Map<string, number>();
    const r = { total: { usd: 0 }, calls: 0, unattributed: { sessions: 0, usd: 0 }, excluded: { sessions: 0, usd: 0 }, review: { sessions: 0, usd: 0 }, control: { sessions: 0, usd: 0 } };
    const reviewing = this.reviewSessions();
    for (const [ref, u] of used) {
      const its = card.get(ref);
      // reviewing and steering are accounts of their own, never a card's work; an agent is of the account that launched it
      const own = [ref, parentOf(ref) ?? ref];
      const account = out.has(ref) ? r.excluded : own.some((x) => boss.has(x)) ? r.control : own.some((x) => reviewing.has(x)) ? r.review : its || this.parents.has(ref) ? undefined : r.unattributed;
      if (account) [account.sessions, account.usd] = [account.sessions + 1, account.usd + u.usd];
      if (account === r.excluded) continue;
      [r.total.usd, r.calls] = [r.total.usd + u.usd, r.calls + u.calls];
      if (its && account !== r.control && account !== r.review) items.set(its, (items.get(its) ?? 0) + u.usd);
    }
    return { ...r, items: [...items].map(([item, usd]) => ({ item, usd })).sort((a, b) => b.usd - a.usd || (a.item < b.item ? -1 : 1)) };
  }

  private count(said: number): Cost {
    this.read();
    const { reader, cap } = this.o;
    const now = this.o.now();
    const at = new Date(now).toISOString();
    const minutes = [...reader.minutes.values()].map((e) => ({ ref: e.ref as string, at: e.at as string, ago: Math.floor((now - Date.parse(e.at as string)) / MIN), u: e.data }));
    // the minutes the log does not have yet
    const live = new Map<string, Map<string, Use>>();
    for (const m of minutes) {
      this.parents.add(parentOf(m.ref) ?? '');
      if (!this.inLog.has(`${m.ref} ${m.u.model} ${m.at.slice(0, 15)}`)) this.add(m.ref, m.at, m.u, live);
    }
    const sum = (days: (d: string) => boolean, who: (ref: string) => boolean = () => true): Use => {
      const out = none();
      for (const map of [this.days, live]) for (const [d, sessions] of map) if (days(d)) for (const [ref, u] of sessions) if (who(ref)) plus(out, u);
      return out;
    };
    const today = this.day(now);
    const last = (n: number): string[] => Array.from({ length: n }, (_, i) => this.day(Date.parse(`${today}T12:00:00Z`) - (n - 1 - i) * DAY));
    const t = sum((d) => d === today);
    const month = sum((d) => d.slice(0, 7) === today.slice(0, 7)).usd;
    const over = this.overhead(today, last(7), at);

    const cost = this.summary(today, live, said);
    const any = this.days.size + live.size > 0;
    const broken = ['agents:claude-code', 'agents:codex'].some((k) => reader.now.get(k)?.ok === false);
    const unknown = { unknown: broken ? ('parser_failed' as const) : ('not_connected' as const) };
    const v = <T>(x: T): Readout<T> => (any && !broken ? { v: x, at } : unknown);
    const five = minutes.filter((m) => m.ago >= 0 && m.ago < 5);
    const rate = (f: (u: Data<'usage'>) => number): Readout<number> => v(r1(five.reduce((n, m) => n + f(m.u), 0) / 300));
    const perMinute = (f: (m: (typeof minutes)[number]) => number): number[] => {
      const bins = Array.from({ length: 30 }, () => 0);
      for (const m of minutes) if (m.ago >= 0 && m.ago < 30) bins[29 - m.ago] = (bins[29 - m.ago] as number) + f(m);
      return bins;
    };
    const fed = t.cache_read + t.input + t.cache_create;
    const alive = livedIn(minutes);
    return {
      cost: { ...cost, today: any ? v(cost.total.usd) : { ...unknown, fix: { label: '在 settings.json 里打开 agents' } } },
      'cockpit.tokens': {
        today: v({ input: t.input, output: t.output, cache_read: t.cache_read, cache_create: t.cache_create, calls: t.calls }),
        out_per_s: rate((u) => u.output), in_per_s: rate((u) => u.input), cache_read_per_s: rate((u) => u.cache_read),
        codex_per_s: [...this.days.values()].some((d) => [...d.keys()].some((r) => r.startsWith('codex:'))) ? rate((u) => (u.tool === 'codex' ? u.output + u.input : 0)) : { unknown: 'not_connected' },
        cache_hit_pct: fed > 0 ? v(r1((100 * t.cache_read) / fed)) : any ? { unknown: 'no_data_yet' } : unknown,
        series: perMinute((m) => m.u.output).map((x, i) => ({ t: new Date(now - (29 - i) * MIN).toISOString(), v: x })),
      },
      'cockpit.overhead_pct': any && !broken ? over.pct : unknown,
      'cockpit.overhead': over.view,
      // turns are judged in steps of ten minutes: there is no line by the minute
      'cockpit.trend30': { live: alive, overhead: [] },
      'cockpit.spend': {
        today: v(r2(t.usd)), month: v(r2(month)), ...(any && (cap || month > 0) ? { frac: Math.min(1, cap ? month / cap : t.usd / month) } : {}), ...(cap ? { cap } : {}),
        days: last(14).map((day) => ({ day, usd: r2(sum((d) => d === day).usd) })),
      },
      'cockpit.quota': this.quota(now),
    };
  }

  /** Claude is asked every few minutes; Codex tells its numbers only while it runs, so its last ones stay, marked. */
  private quota(now: number): V.CockpitView['quota'] {
    const rows = this.o.log.all(`SELECT ref, at, data -> 'value' AS value, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'quota:%' GROUP BY ref`);
    const seen = new Map(rows.map((r) => [String(r.ref), { at: String(r.at), q: JSON.parse(String(r.value)) as QuotaValue }]));
    for (const [ref, x] of this.o.reader.now) if (ref.startsWith('quota:')) seen.set(ref, { at: x.at, q: x.value as QuotaValue });
    const newest = Math.max(0, ...[...seen].filter(([k]) => k.startsWith('quota:claude')).map(([, x]) => Date.parse(x.at)));
    const one = (ref: string): V.CockpitView['quota'][string] => {
      const claude = ref.startsWith('quota:claude');
      const x = seen.get(ref);
      if (!x) return { unknown: 'not_connected', fix: { label: claude ? '在 settings.json 的 agents 里写 claude_quota_file' : '运行 Codex 一次，额度才会出现' } };
      const age = now - Date.parse(x.at);
      const past = x.q.resets_at !== undefined && Date.parse(x.q.resets_at) <= now;
      // one answer names every window of the plan: one that stopped coming is not in it any more
      if (claude && newest - Date.parse(x.at) > 20 * MIN) return { unknown: 'not_supported' };
      // no Claude number on screen is older than 15 minutes (REQ-560); one is left for the view to be sent again
      if (claude && (past || age > 14 * MIN)) return { unknown: 'stale' };
      const { remaining_pct, resets_at, model } = x.q;
      return { v: { remaining_pct, ...(resets_at && !past ? { resets_at } : {}), ...(model ? { model } : {}), ...(!claude && (past || age > DAY) ? { unused_since: x.at } : {}) }, at: x.at };
    };
    const gone = (r: Readout<unknown>): boolean => 'unknown' in r && r.unknown === 'not_supported';
    const models = [...seen.keys()].filter((k) => k.startsWith('quota:claude-code:week:')).map((k) => [`claude_week_${k.slice(23).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, one(k)] as const);
    return { claude_5h: one('quota:claude-code:5h'), claude_week: one('quota:claude-code:week'), ...Object.fromEntries(models.filter(([, r]) => !gone(r)).sort()), codex_5h: one('quota:codex:5h'), codex_week: one('quota:codex:week') };
  }
}
