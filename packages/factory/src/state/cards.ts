// What the pages draw of the cards: the lines with their stations, the lists behind the lamps, the waits. Counts only what
// places.ts says; the goals are in goals.ts, the efficiency numbers in metrics.ts.
import { placeNames, type CardFace } from '@tiller/protocol';
import type { Env, Log } from '../contract/ports.ts';
import { memberOf, projectFinder, type Membership } from '../contract/projects.ts';
import type { Shapes } from '../contract/shapes.ts';
import { bucketsOf, standsOf, type Bucket } from './buckets.ts';
import { dayOf, lastDays, median, r1 } from './days.ts';
import { boardOf, startable, type Board } from './decide.ts';
import { linesOf, placesOf, type LineDef, type Place } from './places.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Read<T> = { v: T; at: string } | { unknown: 'no_data_yet' };
type Row = Shapes['cockpit.lists']['all'][number];
type Stats = NonNullable<Shapes['cockpit.stations']>[string][string];
type Dot = NonNullable<Shapes['cockpit.waits']>['dots'][number];
const byKey = (a: { key: string }, b: { key: string }): number => a.key.localeCompare(b.key, 'en', { numeric: true });

/** After these a card can stand elsewhere. */
export const MOVES = ['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'branch', 'link', 'review', 'arrived', 'build', 'run', 'question', 'answer', 'message', 'wait', 'wait_end', 'setting'] as const;

/** The places of all cards, made again when something happened or a minute went by: some labels change with the clock. */
export class Cards {
  private made = '';
  private all = new Map<string, Place>();
  private moved = 0;
  readonly log: Log;
  /**
   * `of`: only the cards of one project, taken from the places of `whole`, so that they are made once. Those of a project
   * listen to nothing: the whole ones hear of the moves for them.
   */
  constructor(private readonly env: Env, private readonly of?: { project: string; whole: Cards }) {
    this.log = env.log;
    if (!of) this.log.onChange((kinds) => void (this.moved += MOVES.some((k) => kinds.has(k)) ? 1 : 0));
  }
  /** Goes up when something happened after which a card can stand elsewhere. */
  get moves(): number {
    return this.of ? this.of.whole.moves : this.moved;
  }
  get settings(): Env['settings'] {
    return this.env.settings;
  }
  /** Who may start, as the dispatcher has it (decide.ts). */
  get board(): Board {
    return boardOf({ log: this.log, settings: this.env.settings, attempts: this.env.attempts });
  }
  get now(): string {
    return this.env.clock.now();
  }
  get timezone(): string {
    return this.env.settings.timezone;
  }
  /**
   * The lines of all, or those of one project: a line that can take a card of one of its repositories, or has one of its open
   * cards on it. Without a repository that releases, no release steps; a stage group without a station goes too.
   */
  get lines(): LineDef[] {
    const all = linesOf(this.env.settings);
    const member = this.member;
    if (!member) return all;
    const named = (r: Membership['repos'][number], l: LineDef): boolean => !!l.repos?.some((w) => w === r.id || r.aliases.includes(w));
    const unnamed = member.repos.some((r) => !all.some((l) => named(r, l)));
    const held = new Set(this.open().map((p) => p.line));
    const kept = all.filter((l) => held.has(l.id) || (l.repos ? member.repos.some((r) => named(r, l)) : unnamed));
    // there is always a line to draw: a project with nothing of its own shows the first one, empty
    return (kept.length ? kept : all.slice(0, 1)).map((l) => {
      const stations = member.production ? l.stations : l.stations.filter((s) => !s.release);
      return { ...l, stations, stage_groups: l.stage_groups.filter((g) => stations.some((s) => s.group === g)) };
    });
  }
  /** What the project of these cards has; none for the whole factory. */
  get member(): Membership | undefined {
    return this.of && memberOf(this.env.settings, this.of.project);
  }
  /** Which cards are shown here: all for the whole factory, else those of the project. */
  shown(): (card: string) => boolean {
    if (!this.of) return () => true;
    const find = projectFinder(this.log, this.env.settings);
    const { project } = this.of;
    return (card) => find(card) === project;
  }
  get places(): Map<string, Place> {
    const key = `${this.moves} ${this.now.slice(0, 16)} ${this.of ? JSON.stringify([this.env.settings.name, this.env.settings.projects]) : ''}`;
    if (key !== this.made) [this.all, this.made] = [this.of ? this.mine(this.of) : placesOf(this.log, this.env.settings), key];
    return this.all;
  }
  private mine({ project, whole }: { project: string; whole: Cards }): Map<string, Place> {
    const find = projectFinder(this.log, this.env.settings);
    return new Map([...whole.places].filter(([card]) => find(card) === project));
  }
  /** A goal belongs where it has cards; one without any card at all is shown in every project. */
  ofGoal(goal: string, here: number): boolean {
    return !this.of || here > 0 || ![...this.of.whole.places.values()].some((p) => p.goal === goal && p.state !== 'dropped');
  }
  /** The cards a worker could begin to build now. */
  canBuild(): Set<string> {
    return new Set(startable(this.board).filter((n) => n.role === 'build').map((n) => n.card));
  }
  list(): Place[] {
    return [...this.places.values()].filter((p) => p.state !== 'dropped');
  }
  /** Not accepted yet. */
  open(): Place[] {
    return this.list().filter((p) => p.state !== 'done' && p.state !== 'to_release');
  }
  over(): Place[] {
    return this.list().filter((p) => p.done_at);
  }
  day(t: string | number): string {
    return dayOf(t, this.timezone);
  }
  days(n: number): ReturnType<typeof lastDays> {
    return lastDays(Date.parse(this.now), this.timezone, n);
  }
  read<T>(v: T | undefined): Read<T> {
    return v === undefined || this.places.size === 0 ? { unknown: 'no_data_yet' } : { v, at: this.now };
  }
}

export const nameOf = (p: Place, s: Bucket): Pick<Row, 'key' | 'title' | 'station' | 'line' | 'holder'> => ({ key: p.key, title: p.title, station: p.station, line: p.line, holder: s.list });

/** Each card as `tiller status` shows it: the facts of its row in the lists, the names of its line and station. */
export const facesOf = (c: Cards): Map<string, CardFace> => {
  const stands = standsOf(c);
  return new Map(c.list().map((p) => [p.key, { holder: (stands.get(p.key) as Bucket).list, priority: p.priority, ...placeNames(c.lines, p.line, p.station) }]));
};

/** The cards that stand at a station now: the open ones, those accepted that wait for a release, and what was finished in the last 24 hours. A station's number and its list are both this. */
const standing = (c: Cards): Place[] => [...c.open(), ...c.over().filter((p) => p.state === 'to_release' || Date.parse(c.now) - Date.parse(p.live_at ?? (p.done_at as string)) <= DAY)];

function stationsOf(c: Cards): NonNullable<Shapes['cockpit.stations']> {
  const now = Date.parse(c.now);
  const stays = new Map<string, number[]>();
  for (const p of c.list()) {
    p.steps.forEach((s, i) => {
      const next = p.steps[i + 1];
      if (next && now - Date.parse(next.at) <= 14 * DAY) stays.set(`${p.line}/${s.station}`, [...(stays.get(`${p.line}/${s.station}`) ?? []), (Date.parse(next.at) - Date.parse(s.at)) / MIN]);
    });
  }
  const blank = (line: string, id: string): Stats => {
    const m = median(stays.get(`${line}/${id}`) ?? []);
    return { count: 0, ai: 0, you: 0, wait_min: 0, bottleneck: false, median_dwell_min: c.read(m === undefined ? undefined : r1(m)), items: [] };
  };
  const out = Object.fromEntries(c.lines.map((l) => [l.id, Object.fromEntries(l.stations.map((s) => [s.id, blank(l.id, s.id)]))])) as NonNullable<Shapes['cockpit.stations']>;
  const waits = new Map(waitRows(c).map((w) => [w.key, w]));
  const stands = standsOf(c);
  for (const p of standing(c)) {
    const s = ((out[p.line] ??= {})[p.station] ??= blank(p.line, p.station));
    const age = Math.max(0, Math.round((now - Date.parse(p.since)) / MIN));
    const w = waits.get(p.key);
    const { list, waits: on } = stands.get(p.key) as Bucket;
    s.count++;
    if (list === 'ai') s.ai++;
    if (list === 'you') s.you++;
    // only what the factory itself lets wait: not a person, not another card, not what nobody has begun or what is over
    if (list === 'machine' || list === 'queued' || list === 'ci' || list === 'merge' || list === 'deploy' || list === 'ship' || list === 'step' || list === 'stuck' || list === 'none') s.wait_min += age;
    s.items.push({ key: p.key, title: p.title, holder: list, age_min: age, ...(w ? { wait: { check_at: w.at, status: w.status, unmet: 0 } } : {}), ...(on && !p.done_at ? { waits: on } : {}) });
  }
  for (const row of Object.values(out)) {
    for (const s of Object.values(row)) s.items.sort((a, b) => (b.age_min ?? -1) - (a.age_min ?? -1) || byKey(a, b));
    const top = Object.values(row).reduce<Stats | undefined>((m, s) => (s.wait_min > (m?.wait_min ?? 0) ? s : m), undefined);
    if (top) top.bottleneck = true;
  }
  return out;
}

function listsOf(c: Cards): Shapes['cockpit.lists'] {
  const lists: Shapes['cockpit.lists'] = { you: [], outside: [], ai: [], machine: [], queued: [], ci: [], merge: [], deploy: [], ship: [], step: [], stuck: [], parked: [], none: [], backlog: [], release: [], done: [], all: [], p0: [] };
  const stands = standsOf(c);
  const row = (p: Place): Row => {
    const s = stands.get(p.key) as Bucket;
    return { ...nameOf(p, s), ...(p.priority ? { priority: p.priority } : {}), ...(p.type ? { type: p.type } : {}), ...(p.goal ? { goal: p.goal } : {}), ...(s.waits && !p.done_at ? { waits: s.waits } : {}) };
  };
  const rank = (r: Row): number => (/^P\d$/.test(r.priority ?? '') ? Number(r.priority?.slice(1)) : 9);
  for (const p of c.open()) lists[(stands.get(p.key) as Bucket).list].push(row(p));
  for (const l of Object.values(lists)) l.sort((a, b) => rank(a) - rank(b) || byKey(a, b));
  const open = Object.values(lists).flat().sort((a, b) => rank(a) - rank(b) || byKey(a, b));
  const over = c.over().sort((a, b) => ((a.done_at as string) < (b.done_at as string) ? -1 : 1));
  // accepted and not in production yet: the longest wait first; finished ones the newest first
  lists.release = over.filter((p) => p.state === 'to_release').map(row);
  lists.done = over.filter((p) => p.state === 'done').reverse().map(row);
  lists.all = [...open, ...lists.release, ...lists.done];
  lists.p0 = open.filter((r) => r.priority === 'P0');
  return lists;
}

/** One row for every card of the list `machine` (等时间), at the time that list gives it. */
function waitRows(c: Cards): Dot[] {
  const now = Date.parse(c.now);
  const today = c.day(now);
  const notes = new Map(c.log.all(`SELECT card, note FROM wait WHERE kind = 'wait'`).map((w) => [String(w.card), w.note]));
  return bucketsOf(c).flatMap(([p, b]): Dot[] => {
    if (b.list !== 'machine') return [];
    const at = b.waits?.at as string;
    const ahead = Date.parse(at) - now;
    const note = notes.get(p.key);
    return [{
      key: p.key, title: p.title, at, offset_h: Math.round((Math.max(0, ahead) / HOUR) * 100) / 100, group: ahead < HOUR ? 'hour' : c.day(at) === today ? 'today' : 'later',
      on: { kind: 'time' }, status: 'waiting', unmet: 0, ...(note ? { then: String(note) } : {}),
    }];
  }).sort((a, b) => a.at.localeCompare(b.at) || byKey(a, b));
}

function waitsOf(c: Cards): NonNullable<Shapes['cockpit.waits']> {
  const rows = waitRows(c);
  const now = Date.parse(c.now);
  const near = (w: Dot): boolean => Date.parse(w.at) - now <= DAY;
  const short = (p: Place): { key: string; title: string } => ({ key: p.key, title: p.title });
  const open = c.open().sort(byKey);
  const stands = standsOf(c);
  const can = c.canBuild();
  const running = c.log.all(`SELECT p.card, r.ref, r.data ->> 'host' AS host, r.at, max(r.pos) AS pos FROM event r JOIN card_pull p ON p.head = r.data ->> 'sha' WHERE r.kind = 'run' AND p.state IN ('open', 'draft') GROUP BY p.card, r.ref HAVING r.data ->> 'state' = 'running'`);
  return {
    count: rows.length, dots: rows.filter(near), later: rows.filter((w) => !near(w)),
    parked: open.filter((p) => stands.get(p.key)?.list === 'parked').map((p) => ({ ...short(p), on: p.waits?.on ?? [] })),
    ci_running: running.flatMap((r) => {
      const p = c.places.get(String(r.card));
      return p ? [{ ...short(p), run: String(r.ref), where: String(r.host ?? 'github'), elapsed_min: Math.max(0, Math.round((now - Date.parse(String(r.at))) / MIN)) }] : [];
    }),
    outside: c.log.all(`SELECT card, person, at, coalesce(check_at, until) AS check_at FROM wait WHERE kind = 'wait' AND person IS NOT NULL ORDER BY card`).flatMap((w) => {
      const p = c.places.get(String(w.card));
      return !p || p.done_at || p.state === 'dropped' ? [] : [{ ...short(p), person: String(w.person), asked: String(w.at), ...(w.check_at ? { check_at: String(w.check_at) } : {}), due: !!w.check_at && String(w.check_at) <= c.now }];
    }),
    can_start: open.filter((p) => can.has(p.key) && p.waited).map(short),
  };
}

type Counts = { stations: Record<string, Record<string, number>>; groups: Record<string, number> };
/** How many stand where (`standing`); the groups count the open ones. */
function countsOf(c: Cards): Counts {
  const stations: Counts['stations'] = Object.fromEntries(c.lines.map((l) => [l.id, {}]));
  const groups: Counts['groups'] = Object.fromEntries((c.lines[0]?.stage_groups ?? []).map((g) => [g, 0]));
  const put = (p: Place): void => {
    const at = (stations[p.line] ??= {});
    at[p.station] = (at[p.station] ?? 0) + 1;
  };
  for (const p of standing(c)) put(p);
  for (const p of c.open()) {
    const line = c.lines.find((l) => l.id === p.line);
    // "before" a station: it still belongs to the one in front of it
    const i = line?.stations.findIndex((s) => p.station === s.id || p.station === `before:${s.id}`) ?? -1;
    const group = line?.stations[p.station.startsWith('before:') ? Math.max(0, i - 1) : i]?.group;
    if (group) groups[group] = (groups[group] ?? 0) + 1;
  }
  return { stations, groups };
}

const signOf = (l: LineDef): { id: string; name?: string; rule?: string } => ({ id: l.id, ...(l.name ? { name: l.name } : {}), ...(l.rule ? { rule: l.rule } : {}) });

export function cardViews(c: Cards) {
  const inWork = (): number => c.open().filter((p) => p.state !== 'to_start' || p.begun).length;
  const doneOn = (daysAgo: number): number => {
    const day = c.days(2)[1 - daysAgo]?.day;
    return c.over().filter((p) => c.day(p.done_at as string) === day).length;
  };
  const recent = (): Place[] => c.over().filter((p) => Date.parse(c.now) - Date.parse(p.done_at as string) <= 30 * DAY);
  const lead = (): number | undefined => {
    const m = median(recent().flatMap((p) => (p.first_work && p.first_work <= (p.done_at as string) ? [(Date.parse(p.done_at as string) - Date.parse(p.first_work)) / MIN] : [])));
    return m === undefined ? undefined : r1(m);
  };
  const firstTime = (): number | undefined => {
    const all = recent();
    return all.length ? r1((100 * all.filter((p) => p.rounds === 1).length) / all.length) : undefined;
  };
  const flowLine = ({ repos: _r, p0: _p, ...l }: LineDef): LineDef => l;
  const main = (): LineDef => c.lines.find((l) => !l.repos && !l.p0) ?? (c.lines[0] as LineDef);
  const flow = (): Shapes['flow'] => {
    const own = c.list().filter((p) => p.line === main().id);
    const counts: Record<string, number> = Object.fromEntries(main().stations.map((s) => [s.id, 0]));
    const groups: Record<string, number> = Object.fromEntries(main().stage_groups.map((g) => [g, 0]));
    for (const p of own) {
      counts[p.station] = (counts[p.station] ?? 0) + 1;
      const g = main().stations.find((s) => s.id === p.station.replace('before:', ''))?.group;
      if (g) groups[g] = (groups[g] ?? 0) + 1;
    }
    const stands = standsOf(c);
    return {
      line: flowLine(main()), lines: c.lines.map(flowLine), station_counts: counts, group_counts: groups, in_progress: inWork(), done_today: c.read(doneOn(0)), lead_time_median_min: c.read(lead()), first_time_right_pct: c.read(firstTime()),
      items: Object.fromEntries([...c.places.values()].map((p) => [p.key, { key: p.key, title: p.title, line: p.line, stage: { station: p.station, since: p.since, round: p.rounds }, holder: stands.get(p.key)?.list ?? ('none' as const), done: !!p.done_at, dropped: p.state === 'dropped', draft: false, ...(p.done_at ? { entered: { done: p.done_at } } : {}) }])),
    };
  };
  const seenEnvs = (): Set<string> => new Set(c.log.all(`SELECT DISTINCT ref FROM event WHERE kind = 'build'`).map((r) => String(r.ref)));
  const views = {
    flow,
    'cockpit.items': () => Object.fromEntries(bucketsOf(c).map(([p, b]) => [p.key, { line: p.line, station: p.station, holder: b.list, title: p.title, since: p.since, ...(b.waits ? { waits: b.waits } : {}) }])),
    // a line's number is its length, on the desk and the phone: the same cards its steps count
    'cockpit.lines': () => {
      const on = standing(c);
      return c.lines.map((l) => ({ id: l.id, cards: on.filter((p) => p.line === l.id).map((p) => p.key) }));
    },
    'cockpit.stations': () => stationsOf(c),
    'cockpit.line_signs': () => c.lines.map(signOf),
    'cockpit.group_counts': () => countsOf(c).groups,
    'cockpit.line_station_counts': () => countsOf(c).stations,
    // a step with a hint what to set up stays dark until its environment was seen
    'cockpit.step_sources': () => {
      const seen = seenEnvs();
      return Object.fromEntries(c.lines.flatMap((l) => {
        const own = l.stations.flatMap((s) => (s.setup ? [[s.id, s.env && seen.has(s.env) ? { connected: true, env: s.env } : { connected: false, setup: s.setup, ...(s.env ? { env: s.env } : {}) }]] : []));
        return own.length ? [[l.id, Object.fromEntries(own)]] : [];
      }));
    },
    'cockpit.lists': () => listsOf(c),
    'cockpit.waits': () => waitsOf(c),
    'cockpit.nobody': () => c.read(bucketsOf(c).filter(([, b]) => b.list === 'none').length),
    'cockpit.p0_open': () => c.read(c.open().filter((p) => p.priority === 'P0').length),
    'cockpit.in_progress': () => c.read(inWork()),
    'cockpit.done_today': () => c.read(doneOn(0)),
    'cockpit.done_yesterday': () => c.read(doneOn(1)),
    'cockpit.lead_time_median_min': () => c.read(lead()),
    'cockpit.first_time_right_pct': () => c.read(firstTime()),
  };
  return views satisfies Partial<{ [K in keyof Shapes]: () => Shapes[K] }>;
}
