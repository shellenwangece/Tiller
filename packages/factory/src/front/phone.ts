// What the read-only copy shows, on its own port and as the page on the phone's address. It copies named fields only, so a
// field added to a view later never reaches a phone by accident, and every free text goes through publicText. Of a card's
// text only its title and what makes it done leave. Not in it: notes, evidence, sessions, ids of workers, paths, logs,
// money. Pure: views and the fields of the cards in, view out.
import type { Shapes } from '../contract/shapes.ts';
import { publicText } from './public-text.ts';

export type RoView = Shapes['ro'];
type RoStation = RoView['lines'][number]['stations'][number];
type RoItem = RoView['items'][number];
type RoWaits = NonNullable<RoItem['waits']>;
type RoNeed = RoView['needs'][number];
type RoCard = RoView['cards'][string];
type RoWorker = RoView['workers'][number];
type RoTrend = RoView['trends'][number];
type RoRecords = RoView['records'];
/** What people wrote on the cards, by card. A card with a reporter is a customer's: its words stay here. */
export type Known = ReadonlyMap<string, { priority?: string; type?: string; labels?: string[]; verify?: string; reporter?: string }>;

// ---- a view is not trusted to have its shape: a missing or wrong field is empty or null, never an error ----

type Rec = Record<string, unknown>;
const rec = (x: unknown): Rec => (x && typeof x === 'object' ? (x as Rec) : {});
const arr = (x: unknown): Rec[] => (Array.isArray(x) ? x.map(rec) : []);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const int = (x: unknown): number | null => (typeof x === 'number' ? x : null);
/** The value of a readout; null when it is not known. */
const num = (r: unknown): number | null => int(rec(r).v);
const iso = (x: unknown): string | undefined => (typeof x === 'string' && !Number.isNaN(Date.parse(x.slice(0, 24))) ? new Date(Date.parse(x.slice(0, 24))).toISOString() : undefined);
const opt = <K extends string, V>(k: K, v: V | undefined | null | ''): { [P in K]?: V } => (v === undefined || v === null || v === '' ? {} : ({ [k]: v } as { [P in K]?: V }));

const MAX_ITEMS = 300;
const TITLE_MAX = 140;
const ASK_MAX = 500;
/** Cards a customer reported: their words stay here. */
export const CUSTOMER_TITLE = '客户反馈（内容只在本机看）';

// ---- the parts behind a tap: cards, workers, records, curves, the age of backups and certificates ----

type Say = (s: unknown, max?: number) => string;

const DONE_TITLE = 90;
const LONG_TITLE = 600;
const CLAUSE = 220;
const MAX_CLAUSES = 12;
const POINTS = 60;
const LIVE = ['running', 'waiting_machine', 'stalled', 'waiting_you'];
/** Card totals worth a mark. */
const STEPS = [1, 10, 50, 100, 250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10_000];

const finished = (flow: Rec): Rec[] => Object.values(rec(flow.items)).map(rec).filter((i) => i.done === true && !i.dropped && !i.draft && iso(rec(i.entered).done));
const JOB_KINDS = ['test', 'typecheck', 'build', 'deploy', 'e2e', 'lint', 'other', 'unknown'] as const;
/** A job's kind, card and start, only as one of the known words, a card's number and a time: nothing of the command leaves. */
function jobOf(kind: unknown, card: unknown, since: unknown): { what?: (typeof JOB_KINDS)[number]; card?: string; since?: string } {
  const what = JOB_KINDS.find((k) => k === kind);
  return what ? { what, ...(/^[A-Z][A-Z0-9]{1,4}-\d+$/.test(str(card)) ? { card: str(card) } : {}), ...(iso(since) ? { since: iso(since) as string } : {}) } : {};
}

/** When work on a card began: its last way into a work station, else its first work. */
function beganOf(item: Rec, work: ReadonlySet<string>): string | undefined {
  const into = arr(item.timeline).filter((x) => work.has(str(x.station)));
  return iso(into[into.length - 1]?.at) ?? iso(rec(item.entered).first_work);
}
const workStations = (flow: Rec): Set<string> => new Set(arr(flow.lines).flatMap((l) => arr(l.stations)).filter((s) => s.kind === 'work').map((s) => str(s.id)));

/** Every open and every finished card. `theirs`: cards a customer reported, which show no words at all. */
function cardsOf(flow: Rec, ck: Rec, known: Known, theirs: ReadonlySet<string>, say: Say, titleOf: (key: string, t: unknown) => string): Record<string, RoCard> {
  const goal = new Map(arr(rec(ck.goals).rows).flatMap((g) => arr(g.items).map((i) => [str(i.key), str(g.key)] as const)));
  const work = workStations(flow);
  const where = rec(ck.items);
  // the time that counts for the day is the one of the done log; a finished card it leaves out has no day of its own
  const log = arr(rec(ck.metrics).done_log).flatMap((d) => (iso(d.at) ? [[str(d.key), iso(d.at) as string] as const] : []));
  const doneAt = new Map(log);
  const logFrom = log.map(([, at]) => at).sort()[0] ?? '~';
  const dayTime = (key: string, at: string | undefined) => doneAt.get(key) ?? (at && at < logFrom ? at : undefined);
  // an accepted card that waits for a release stands at the gate, or at the step the version is at
  const step = new Map(arr(rec(ck.release_journey).batch).filter((b) => b.verified === true && str(b.step)).map((b) => [str(b.key), str(b.step)]));
  const out: Record<string, RoCard> = {};
  const add = (key: string, i: Rec, open: boolean) => {
    const w = rec(where[key]);
    const f = known.get(key) ?? {};
    const label = f.labels?.[0] ?? str(f.type);
    const pr = int(rec(i.links).pr);
    const rounds = Array.isArray(i.rounds) ? i.rounds.length : 0;
    const title = str(w.title) || str(i.title);
    // accepted and not in production: 待放行, wherever it stands on the way
    const unreleased = i.holder === 'release' || i.awaits_release === true;
    const v = open && !theirs.has(key) ?(f.verify ?? '').split('\n').slice(0, MAX_CLAUSES).map((c) => say(c.replace(/^做完时 → /, ''), CLAUSE)).filter(Boolean) : [];
    const entered = new Map(arr(i.timeline).flatMap((x) => (iso(x.at) && !str(x.station).startsWith('before:') ? [[str(x.station), iso(x.at) as string] as const] : [])));
    out[key] = {
      t: open ? titleOf(key, title) : theirs.has(key) ? titleOf(key, title) : say(title, DONE_TITLE),
      ...(open && !theirs.has(key) && title.length > 140 ? { x: say(title, LONG_TITLE) } : {}),
      l: str(w.line) || str(i.line),
      s: open ? str(w.station).replace(/^before:/, '') : unreleased ? (step.get(key) ?? str(rec(i.stage).station)) : 'done',
      h: open ? str(w.holder) : unreleased ? 'release' : 'done',
      ...opt('p', /^P\d$/.exec(str(f.priority))?.[0]),
      ...opt('y', /^(?:type:)?([a-z]{2,12})$/.exec(label)?.[1]),
      ...opt('g', goal.get(key)),
      ...(v.length ? { v } : {}),
      ...opt('b', beganOf(i, work)),
      ...opt('d', open ? undefined : dayTime(str(i.key), iso(rec(i.entered).done))),
      ...(rounds > 1 ? { r: rounds } : {}),
      ...(pr === null ? {} : { q: [pr] }),
      ...(open && entered.size ? { w: [...entered] } : {}),
    };
  };
  for (const key of Object.keys(where)) add(key, rec(rec(flow.items)[key]), true);
  for (const i of finished(flow)) if (!(str(i.key) in out)) add(str(i.key), i, false);
  return out;
}

/** Card keys a session's name mentions: "Accept REQ-505, 519" names two. */
function namedIn(label: string): string[] {
  return [...label.matchAll(/\b([A-Z][A-Z0-9]*)-(\d+)((?:\s*[,+&/、]\s*\d+\b(?!-))*)/g)].flatMap((m) => [`${m[1]}-${m[2]}`, ...[...(m[3] as string).matchAll(/\d+/g)].map((n) => `${m[1]}-${n[0]}`)]);
}

/** The AIs at work: the coordinator apart, and each with the open cards it holds, by the card's holder, its own claim or its name. */
function workersOf(agents: Rec, flow: Rec, cards: Record<string, RoCard>, say: Say): RoWorker[] {
  const held = new Map<string, string[]>();
  for (const i of Object.values(rec(flow.items)).map(rec)) {
    const h = rec(i.holder);
    if (h.kind !== 'ai') continue;
    for (const id of new Set([str(h.session), str(h.attempt)].map((x) => x.replace(/^.*[/:]/, '')).filter(Boolean))) held.set(id, [...(held.get(id) ?? []), str(i.key)]);
  }
  return arr(agents.rows).filter((a) => LIVE.includes(str(a.state))).map((a): RoWorker => {
    const rest = { ...opt('model', say(a.model, 40)), ...opt('tool', say(a.tool, 20)), ...(a.role === 'review' ? { review: true } : {}), ...(a.testing === true ? { testing: true } : {}), state: str(a.state) };
    if (a.role === 'coordinator') return { cards: [], ...rest, ...opt('since', iso(a.started)), lead: true };
    const ids = [str(a.session), str(a.attempt)].map((x) => x.replace(/^.*[/:]/, '')).filter(Boolean);
    const claim = str(a.item).startsWith('DRAFT-') ? '' : str(a.item);
    // the cards it holds; else what it claims or its own name speaks of ("Accept A-5, 19") and an AI has in hand; else its claim
    const holds = ids.flatMap((id) => held.get(id) ?? []);
    const said = [...(claim ? [claim] : []), ...namedIn(str(a.label))].filter((k) => cards[k]);
    const inHand = said.filter((k) => cards[k]?.h === 'ai');
    const mine = [...new Set(holds.length ? holds : inHand.length ? inHand : said.slice(0, 1))].filter((k) => cards[k]).sort();
    const began = mine.flatMap((k) => (cards[k]?.b ? [cards[k]?.b as string] : [])).sort()[0];
    return { cards: mine, ...(mine.length ? {} : opt('title', say(a.label, 90))), ...rest, ...opt('stage', mine.length ? say(rec(a.step).stage, 30) : ''), ...opt('since', began ?? iso(a.started)) };
  });
}

/** What was reached: best day, days in a row, fastest card with a pull request, right the first time in a row, and the marks of the card total. */
function recordsOf(cards: Record<string, RoCard>, timezone: string, nowIso: string, doneToday: number | null): RoRecords {
  // the days count what was accepted, the total and its marks what is 已完成
  const all = Object.entries(cards).filter(([, c]) => c.h === 'done');
  const dated = (xs: [string, RoCard][]) => xs.flatMap(([key, c]) => (c.d ? [{ key, at: c.d, c }] : [])).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
  const done = dated(Object.entries(cards).filter(([, c]) => c.h === 'done' || c.h === 'release'));
  const finished = dated(all);
  const undated = all.length - finished.length;
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'UTC' });
  const days = new Map<string, number>();
  for (const d of done) days.set(f.format(new Date(d.at)), (days.get(f.format(new Date(d.at))) ?? 0) + 1);
  const best = [...days].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  const now = Date.parse(nowIso) || 0;
  const back = (n: number) => f.format(new Date(now - n * 864e5));
  // a day that has only begun does not break the row
  let streak = 0;
  for (let n = days.has(back(0)) ? 0 : 1; days.has(back(n)); n++) streak++;
  const took = done.flatMap(({ key, at, c }) => (c.q && c.b && c.b < at ? [{ key, min: Math.max(1, Math.round((Date.parse(at) - Date.parse(c.b)) / 6e4)) }] : [])).sort((a, b) => a.min - b.min);
  let clean = 0;
  for (let n = done.length - 1; n >= 0 && !done[n]?.c.r; n--) clean++;
  const week = [1, 2, 3, 4, 5, 6].map((n) => days.get(back(n)) ?? 0);
  return {
    ...(best ? { best_day: { day: best[0], n: best[1] } } : {}),
    streak,
    ...(took[0] ? { fastest: took[0] } : {}),
    clean_run: clean,
    total: all.length,
    next: STEPS.find((n) => n > all.length) ?? all.length,
    steps: STEPS.flatMap((n) => (finished[n - undated - 1] ? [{ n, at: finished[n - undated - 1]?.at as string }] : [])).slice(-6),
    avg: done.length ? Math.round(week.reduce((a, b) => a + b, 0) / week.length) : null,
    rank: doneToday ? 1 + week.filter((n) => n > doneToday).length : null,
  };
}

const thin = (xs: number[]): number[] => {
  const step = Math.max(1, Math.ceil(xs.length / POINTS));
  return xs.filter((_, i) => (xs.length - 1 - i) % step === 0).map((v) => Math.round(v * 10) / 10);
};

/** The curves: this machine's last readings, the AIs at work and their output. A curve with fewer than two points is left out. */
function trendsOf(views: Record<string, unknown>, nowIso: string): RoTrend[] {
  const ck = rec(views.cockpit);
  const m = rec(rec(views.machines).trends);
  const now = Date.parse(nowIso) || 0;
  const spark = (id: string, x: unknown): RoTrend => {
    const p = arr(x).filter((q) => int(q.t) !== null && int(q.v) !== null);
    const at = (q?: Rec) => (q ? new Date((q.t as number) * 1000).toISOString() : undefined);
    return { id, points: thin(p.map((q) => q.v as number)), ...opt('from', at(p[0])), ...opt('to', at(p[p.length - 1])) };
  };
  const hourly = arr(rec(rec(ck.metrics).concurrency).hourly);
  const live = hourly.flatMap((h) => (num(h) === null ? [] : [num(h) as number]));
  const out = arr(rec(ck.tokens).series).filter((q) => int(q.v) !== null && iso(q.t));
  return [
    { id: 'ai', points: live, from: new Date(now - hourly.length * 3.6e6).toISOString(), to: nowIso },
    spark('load', m.load1),
    spark('mem', m.mem_avail_gb),
    spark('io', m.iowait_pct),
    { id: 'tokens', points: thin(out.map((q) => q.v as number)), ...opt('from', iso(out[0]?.t)), ...opt('to', iso(out[out.length - 1]?.t)) },
  ].filter((x) => x.points.length > 1);
}

/** Certificates by environment, backups by what they hold: how old the newest one is. */
function safetyOf(views: Record<string, unknown>, nowIso: string, say: Say): { certs: { env: string; days: number | null }[]; backups: { name: string; env?: string; at?: string; ok: boolean | null }[] } {
  const health = rec(views.health);
  const certs = arr(health.envs).map((e) => ({ env: str(e.role) || say(e.name, 30), days: num(e.cert_days) }));
  const envOf = (s: string) => (/prod/i.test(s) ? 'production' : /test|staging/i.test(s) ? 'staging' : undefined);
  const ago = (from: unknown, h: number) => new Date(Date.parse(iso(from) ?? nowIso) - h * 3.6e6).toISOString();
  const known = arr(health.backups).map((b) => ({ name: say(b.label, 40), ...opt('env', envOf(str(b.target))), ...opt('at', num(b.age_h) === null ? undefined : ago(rec(b.age_h).at, num(b.age_h) as number)), ok: typeof rec(b.ok).v === 'boolean' ? (rec(b.ok).v as boolean) : null }));
  // the checks of the connected services that watch a backup: the hours since its last run, or the time of the newest file
  const seen = arr(rec(views.services).services).flatMap((s) =>
    arr(s.rows).filter((r) => r.kind === 'check' && /backup/i.test(`${str(s.label)} ${str(r.label)}`) && num(r.value) !== null).map((r) => {
      const name = /backup/i.test(str(r.label)) ? str(r.label) : str(s.label);
      const v = num(r.value) as number;
      return { name: say(name, 40), ...opt('env', envOf(name)), at: r.unit === 'epoch_ms' ? new Date(v).toISOString() : ago(rec(r.value).at, v), ok: r.status === 'ok' ? true : r.status === 'unknown' ? null : false };
    }),
  );
  return { certs, backups: [...known, ...seen] };
}

/** The version line: short commits, and every title through the same door as a card's. */
function versionsOf(x: unknown, titleOf: (key: string, t: unknown) => string, say: Say): { versions: NonNullable<RoView['versions']> } | undefined {
  if (!x) return undefined;
  const v = rec(x);
  const points = ['production', 'main', 'test', 'dev'].flatMap((id) => {
    const p = rec(v[id]);
    return str(p.sha) ? [[id, { sha: str(p.sha).slice(0, 7), ...opt('at', iso(p.at)) }]] : [];
  });
  const cards = (xs: unknown) => arr(xs).map((c) => ({ key: str(c.key), title: titleOf(str(c.key), c.title), ...opt('kind', c.kind === 'fix' || c.kind === 'new' ? c.kind : undefined) }));
  const names = rec(v.names);
  return { versions: { auto: v.auto === true, ...opt('production_at', /^\d\d:\d\d$/.exec(str(v.production_at))?.[0]), names: { main: say(names.main, 30), dev: say(names.dev, 30) }, ...Object.fromEntries(points), tonight: cards(v.tonight), ready: cards(v.ready), verifying: cards(v.verifying), queued: cards(v.queued) } };
}

// ---- the view ----

/** A disk by what a person calls it: a mount is a path. */
const diskName = (mount: string): string | undefined => (mount === '/' ? '/' : (/^\/mnt\/([a-z])$/.exec(mount)?.[1]?.toUpperCase().concat(':') ?? undefined));
/** What an alert is about, when naming it says nothing private: never a session, a worktree or a file. */
const aboutOf = (kind: string, ref: string): string => (kind === 'pr' ? (/#\d+$/.exec(ref)?.[0] ?? '') : ['item', 'goal', 'machine', 'day', 'daemon', 'env', 'service', 'runner'].includes(kind) ? publicText(ref, 40) : '');

/** The next deploy of the test site, as flags and a count: no card, title or commit of it. */
function testOf(x: unknown): { test?: NonNullable<RoView['release']['test']> } {
  const site = rec(x);
  if (!Array.isArray(site.waiting)) return {};
  const reason = str(rec(site.decision).reason);
  return { test: { waiting: site.waiting.length, ...(site.building === true ? { building: true } : {}), ...(site.deploying === true ? { deploying: true } : {}), ...(site.built === true ? { built: true } : {}), ...(/^[a-z_]{1,30}$/.test(reason) ? { reason } : {}) } };
}

/** The two frames of the drawing, where there are two: counts and times only. */
function framesOf(gate: Rec): Pick<NonNullable<RoView['release']['gate']>, 'web' | 'phone'> {
  const frame = (x: unknown) => ({ waiting: int(rec(x).waiting) ?? 0, ...opt('since', iso(rec(x).since)) });
  return gate.web && gate.phone ? { web: frame(gate.web), phone: frame(gate.phone) } : {};
}

export function roView(views: Record<string, unknown>, nowIso: string, known: Known = new Map()): RoView {
  const flow = rec(views.flow);
  const ck = rec(views.cockpit);
  const metrics = rec(ck.metrics);
  const flowItems = rec(flow.items);
  const reporters = new Map([...known].flatMap(([k, f]) => (f.reporter?.trim() ? [[k, f.reporter.trim()] as const] : [])));
  const names = [...new Set(reporters.values())].filter((n) => n.length > 1).sort((a, b) => b.length - a.length);
  const say = (s: unknown, max = TITLE_MAX) => publicText(str(s), max, names);
  const titleOf = (key: string, title: unknown) => (reporters.has(key) ? CUSTOMER_TITLE : say(title));

  const main = str(rec(flow.line).id) || str(arr(flow.lines)[0]?.id);
  const journey = rec(ck.release_journey);
  const steps = new Map(arr(journey.stages).map((x) => [str(x.id), x]));
  const counts = rec(ck.line_station_counts);
  const lines = (arr(flow.lines).length ? arr(flow.lines) : [rec(flow.line)]).filter((l) => str(l.id)).map((l) => {
    const c = rec(counts[str(l.id)]);
    const src = rec(rec(ck.step_sources)[str(l.id)]);
    const stations = arr(l.stations).filter((s) => str(s.id)).map((s): RoStation => {
      const j = s.release && str(l.id) === main ? steps.get(str(s.id)) : undefined;
      const counted = j && rec(s.release).source === 'env' ? arr(journey.shipped) : s.kind === 'done' ? arr(rec(rec(rec(ck.stations)[str(l.id)])[str(s.id)]).items) : [];
      return { id: str(s.id), name: say(s.name, 40) || str(s.id), count: j ? (int(j.count) ?? 0) : (int(c[str(s.id)]) ?? 0) + (int(c[`before:${str(s.id)}`]) ?? 0), ...(counted.length ? { cards: counted.map((x) => str(x.key)) } : {}), kind: str(s.kind),...opt('release', str(rec(s.release).source)), ...opt('state', str(j?.state)), ...(j?.state === 'not_connected' || rec(src[str(s.id)]).connected === false ? { off: true } : {}) };
    });
    const own = arr(ck.lines).find((x) => str(x.id) === str(l.id))?.cards;
    return { id: str(l.id), name: say(l.name, 40) || str(l.id), cards: Array.isArray(own) ? own.map(String) : [], stations };
  });

  const listed = new Map(arr(rec(ck.lists).all).map((r) => [str(r.key), r]));
  const waitsOf = (key: string, x: unknown): RoWaits | undefined => {
    const w = rec(x);
    const wait = rec(rec(flowItems[key]).wait);
    const out = { ...opt('for', str(w.for)), ...(Array.isArray(w.on) && w.on.length ? { on: w.on.map(String) } : {}), ...opt('at', iso(w.at) ?? iso(wait.check_at)), ...opt('words', reporters.has(key) ? '' : say(wait.note ?? w.hand, 60)) };
    return Object.keys(out).length ? out : undefined;
  };
  const items = Object.entries(rec(ck.items)).slice(0, MAX_ITEMS).map(([key, x]): RoItem => {
    const w = rec(x);
    return { key, title: titleOf(key, w.title ?? rec(flowItems[key]).title), line: str(w.line), station: str(w.station).replace(/^before:/, ''), holder: str(w.holder), ...opt('priority', str(listed.get(key)?.priority)), ...opt('since', iso(w.since)), ...opt('waits', waitsOf(key, w.waits)) };
  });

  const decisions = arr(rec(views.decisions).open);
  const byId = new Map(decisions.map((d) => [str(d.id), d]));
  const queue = Array.isArray(ck.needs_you) ? arr(ck.needs_you) : decisions.map((d): Rec => ({ id: d.id, kind: 'decision', title: d.title, since: d.raised_at }));
  const needs = queue.map((q): RoNeed => {
    const d = byId.get(str(q.id));
    const since = opt('since', iso(q.since));
    const alert = /^alert:([^@]+)@([^:]+):(.+)$/.exec(str(d?.subject));
    if (alert) return { kind: 'alert', ...since, alert: { code: alert[1] as string, on: aboutOf(alert[2] as string, alert[3] as string) } };
    if (d?.kind === 'release') return { kind: 'release', ...since, release: { env: say(rec(d.target).env, 30), changes: arr(rec(d.scope).changes).length } };
    const key = str(q.item) || (str(d?.subject).startsWith('item:') ? str(d?.subject).slice(5) : '');
    const theirs = reporters.has(key);
    const options = theirs || !Array.isArray(d?.options) ? [] : d.options.map((o) => say(o, 80));
    return { kind: d ? str(d.kind) : str(q.kind), ...opt('key', key), title: titleOf(key, q.title), ...since, ...opt('ask', theirs ? '' : say(str(d?.question), ASK_MAX)), ...(options.length ? { options } : {}) };
  });

  const av = rec(ck.alerts);
  const cards = cardsOf(flow, ck, known, new Set(reporters.keys()), say, titleOf);
  const workers = workersOf(rec(views.agents), flow, cards, say);
  const quota = rec(ck.quota);
  const release = rec(ck.release);
  const health = rec(views.health);
  const last = rec(rec(ck.ci).last);
  const days = arr(metrics.throughput).flatMap((d) => (int(d.v) === null ? [] : [{ day: str(d.day), n: d.v as number }]));
  const over = (g: Rec) => g.archived === true || g.status === 'done' || g.status === 'archived';
  const goals = arr(rec(ck.goals).rows).filter((g) => str(g.key) && (!over(g) || int(g.total)));
  const members = (g: Rec) => arr(g.items).map((i) => str(i.key)).filter((k) => cards[k]);
  const lastDone = (keys: string[]) => keys.map((k) => cards[k]?.d ?? '').sort().pop();
  const tile = (id: string) => arr(metrics.tiles).find((x) => x.id === id);

  return {
    factory: str(rec(rec(views.meta).factory).name),
    at: nowIso,
    ...(int(rec(rec(views.agents).split).cards) === null ? {} : { split: Object.fromEntries(['cards', 'no_card', 'shared', 'unseen', 'other'].map((k) => [k, int(rec(rec(views.agents).split)[k]) ?? 0])) as NonNullable<RoView['split']> }),
    counts: {
      in_progress: int(flow.in_progress),
      done_today: num(ck.done_today) ?? num(flow.done_today),
      done_yesterday: num(ck.done_yesterday),
      waiting_for_you: Array.isArray(ck.needs_you) || Array.isArray(rec(views.decisions).open) ? needs.length : null,
      waits: ck.items ? items.filter((i) => i.holder === 'machine').length : null,
      ai_cards: ck.items ? items.filter((i) => i.holder === 'ai').length : null,
      agents_running: Array.isArray(rec(views.agents).rows) ? workers.filter((w) => !w.lead).length : null,
      benches: num(rec(metrics.concurrency).ceiling),
      alerts_open: int(av.unacked),
      alerts_assigned: int(av.assigned),
      alerts_acked: int(av.acked),
      p0_open: num(ck.p0_open),
      per_day: num(tile('throughput')?.value),
      lead_min: num(ck.lead_time_median_min),
      first_right_pct: num(ck.first_time_right_pct),
    },
    needs,
    // the ones handed to the person stand in `needs`
    alerts: arr(av.alerts).filter((a) => a.state !== 'asked' && a.sev !== 'info').map((a) => ({ code: str(a.code), on: aboutOf(str(rec(a.on).kind), str(rec(a.on).ref)), sev: str(a.sev), state: str(a.state), ...opt('since', iso(a.since) ?? iso(a.raised_at)) })),
    workers,
    main,
    lines,
    items,
    backlog: arr(rec(ck.lists).backlog).map((r) => str(r.key)),
    cards,
    goals: goals.map((g) => ({ key: str(g.key), title: say(g.title), done: int(g.done) ?? 0, total: int(g.total) ?? 0, pct: int(g.pct), ai: int(rec(g.chips).ai) ?? 0, you: (int(rec(g.chips).you) ?? 0) + (int(rec(g.chips).outside) ?? 0), ...opt('group', say(g.group, 30)), ...opt('eta', str(g.eta)), ...opt('when', say(g.done_when, 400)), ...(over(g) ? { over: true, ...opt('on', iso(g.done_on) ?? lastDone(members(g))) } : {}), cards: members(g) })),
    // the groups as the goals page adds them up
    groups: arr(rec(ck.goals).groups).map((g) => ({ name: say(g.name, 30), goals: arr(g.goals).map((x) => str(x.key)), done: int(g.done) ?? 0, total: int(g.total) ?? 0, pct: int(g.pct), working: int(g.working) ?? 0, waiting: int(g.waiting) ?? 0 })),
    done: arr(metrics.done_log).slice(0, 12).flatMap((d) => (iso(d.at) ? [{ key: str(d.key), title: titleOf(str(d.key), d.title), at: iso(d.at) as string }] : [])),
    ...versionsOf(journey.versions, titleOf, say),
    records: recordsOf(cards, str(rec(views.meta).timezone), nowIso, num(ck.done_today)),
    trends: trendsOf(views, nowIso),
    patrol: { ...opt('last', iso(rec(av.patrol).last_tick)), stopped: rec(av.patrol).stopped === true },
    days,
    release: {
      ahead: num(release.commits),
      envs: arr(health.envs).map((e) => ({ name: str(e.name), role: str(e.role), label: say(str(e.label).includes('://') ? e.name : e.label, 30), status: rec(e.ok).v === true ? 'ok' : rec(e.ok).v === false ? 'error' : 'unknown', ...opt('version', str(rec(e.version).v).slice(0, 7)), ms: num(e.p95_ms) })),
      runs: ['check', 'deploy', 'e2e'].flatMap((id) => (iso(rec(last[id]).at) ? [{ id, ok: rec(last[id]).conclusion === 'success', at: iso(rec(last[id]).at) as string }] : [])),
      ci_running: num(rec(ck.ci).running),
      ...testOf(rec(ck.release_pipeline).test_site),
      ...(steps.size && journey.gate ? { gate: { waiting: int(rec(journey.gate).waiting) ?? 0, held: int(rec(journey.gate).held) ?? 0, ...opt('since', iso(rec(journey.gate).since)), ...framesOf(rec(journey.gate)) } } : {}),
      steps: (lines.find((l) => l.id === main)?.stations ?? []).filter((s) => s.release && s.release !== 'gate').map((s) => ({ id: s.id, name: s.name, state: str(steps.get(s.id)?.state), ...opt('at', iso(steps.get(s.id)?.at)) })),
      ...(iso(rec(journey.landed).at) ? { landed: { version: str(rec(journey.landed).sha).slice(0, 7), at: iso(rec(journey.landed).at) as string, cards: Array.isArray(rec(journey.landed).cards) ? (rec(journey.landed).cards as unknown[]).length : 0 } } : {}),
    },
    quota: Object.keys(quota).flatMap((id) => {
      const r = rec(quota[id]);
      const q = rec(r.v);
      if (r.unknown === 'not_supported') return [];
      return [{ id, left: int(q.remaining_pct), ...opt('model', say(q.model, 20)), ...opt('at', iso(r.at)), ...opt('resets_at', iso(q.resets_at)), ...opt('unused_since', iso(q.unused_since)) }];
    }),
    runners: { online: num(rec(ck.runners).online), busy: num(rec(ck.runners).busy), total: int(rec(ck.runners).total) ?? 0, rows: arr(rec(ck.runners).rows).map((r) => ({ name: say(r.name, 40), host: say(r.host, 40), online: r.online === true, busy: r.busy === true, ...opt('at', iso(r.at)), ...jobOf(r.what, r.card, r.since), ...(r.unread ? { unread: say(r.unread, 40) } : {}) })) },
    ...safetyOf(views, nowIso, say),
    machines: arr(rec(views.machines).machines).map((m) => {
      const h = rec(rec(m.heavy).v);
      const ai = arr(rec(views.agents).rows).filter((a) => a.machine === m.name && a.state === 'running').length;
      return { ...(ai ? { ai } : {}), name: say(m.name, 30), fresh: str(m.freshness), cpu: num(m.cpu_pct), mem: num(m.mem_used_pct), io: num(m.iowait_pct), ...(int(h.total) === null ? {} : { heavy: { used: int(h.used) ?? 0, total: h.total as number, ...(int(h.queued) === null ? {} : { queued: h.queued as number }), ...(arr(h.jobs).length ? { jobs: arr(h.jobs).flatMap((j) => { const o = jobOf(j.kind, j.card, j.since); return o.what && int(j.slot) !== null ? [{ slot: j.slot as number, kind: o.what, ...(o.card ? { card: o.card } : {}), ...(o.since ? { since: o.since } : {}) }] : []; }) } : {}), ...(arr(h.waiting).length ? { waiting: arr(h.waiting).flatMap((j) => { const o = jobOf(j.kind, j.card, j.since); return o.what ? [{ kind: o.what, ...(o.card ? { card: o.card } : {}), ...(o.since ? { since: o.since } : {}) }] : []; }) } : {}) } }), disks: arr(m.disks).flatMap((d) => (diskName(str(d.mount)) ? [{ name: diskName(str(d.mount)) as string, pct: num(d.used_pct), free: num(d.free_gb) }] : [])) };
    }),
    targets: arr(metrics.tiles).flatMap((x) => (typeof x.met === 'boolean' && num(x.value) !== null ? [{ id: str(x.id), unit: str(x.unit), v: num(x.value) as number, met: x.met }] : [])),
    lamps: [...arr(health.rows).filter((r) => !/^(env:|cert:|backup:|staging_ready$)/.test(str(r.key))), ...arr(rec(views.services).services)].filter((r) => str(r.label)).map((r) => ({ label: say(r.label, 40), status: str(r.status) || 'unknown', ...opt('kind', str(arr(r.rows)[0]?.kind)) })),
  };
}
