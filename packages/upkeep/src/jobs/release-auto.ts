// The release nobody starts (REQ-650): where `release.auto` is set, the test branch goes into production's branch up to
// the newest build that has nothing unaccepted in it and that the nightly tests passed. A person's no and a release that
// failed hold it until a person acts. Where `release.rollback` names a workflow, what went out is watched and taken back
// when it breaks (REQ-582). Each day has one line: what went out, or why nothing did. Where production deploys on a daily
// schedule (`release.deploy_on`, REQ-726) a release is through once it is merged; production is looked at when it took it.
import type { Data, Stored } from '../../../factory/src/contract/events.ts';
import type { Env, Log } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import { buildsOf, checksOn, fits, recordOf, type Proposal, type Target } from './release-gate.ts';
import type { History } from './release-git.ts';
import { runsOf, type Run } from './release-road.ts';
import type { JobSettings } from './settings.ts';

const MIN = 60_000;
/** How long production may say it is unwell, or say nothing, before it is taken back. */
const BAD_MS = 2 * MIN;
const SILENT_MS = 5 * MIN;
const ROLLBACK_MS = 45 * MIN;
const NEVER_STARTED_MS = 5 * MIN;
/** How long after its hour the daily deploy may take to show in production: a late start of the schedule and the build. */
const DEPLOY_MS = 120 * MIN;
const UNDER_WAY = ['releasing', 'watching', 'rolling_back'];
const TAKEN_BACK = ['rolling_back', 'rolled_back', 'rollback_failed'];

type Line = Data<'auto'>;
type Batch = Proposal['batches'][number];
type Day = NonNullable<NonNullable<Shapes['cockpit.release_pipeline']>['days']>[number];
export type AutoDeps = Pick<Env, 'log' | 'clock' | 'effects' | 'outside' | 'settings' | 'fault'> & { history: History; jobs: () => JobSettings; question: string };

/**
 * The nightly tests passed on something that holds `sha`: per suite that ever reported, the newest whole run is green, no
 * part run after it is red, and what it ran on has `sha` in its history. No report is not green.
 */
export async function nightlyPassed(log: Log, history: History, repo: string, sha: string): Promise<boolean> {
  const nights = log.events('nightly')
    .filter((n) => n.data.repo === repo && (n.data.suite === 'e2e' || n.data.suite === 'db'))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  const suites = [...new Set(nights.map((n) => n.data.suite))];
  for (const suite of suites) {
    const own = nights.filter((n) => n.data.suite === suite);
    const from = own.findLastIndex((n) => n.data.full);
    if (from < 0 || own.slice(from).some((n) => n.data.crashed || n.data.failed.length)) return false;
    if ((await history.has((own[from] as (typeof own)[number]).data.sha, sha)) !== true) return false;
  }
  return suites.length > 0;
}

/** A person said no, or later, to exactly this version. */
function refused(log: Log, question: string, sha: string): boolean {
  const asked = log.events('question', { ref: question });
  return log.events('answer', { ref: question }).some((a) => (a.data.outcome === 'send_back' || a.data.outcome === 'defer') && (asked.findLast((q) => q.pos < a.pos)?.data.about as { version?: string } | undefined)?.version === sha);
}

/** Why a version is left for a person's click. */
const FOR_A_PERSON = ['irreversible', 'deletes_data'];

/** Nothing goes by itself now, because what waits needs a person's click. */
export function waitsForClick(log: Log, branch: string): boolean {
  // a line of an earlier release that moves on says nothing about what waits now
  const last = log.events('auto').findLast((e) => e.data.state === 'not_released' || e.data.state === 'releasing');
  if (!FOR_A_PERSON.includes(last?.data.why ?? '')) return false;
  // the person's click may have been given outside Tiller: the version it waited with is merged already
  return !log.one(`SELECT 1 AS x FROM pull p JOIN event e ON e.pos = p.pos WHERE p.state = 'merged' AND p.head = ? AND e.data ->> 'base' = ?`, last?.data.candidate ?? '', branch);
}

/** A live release started after this one: production is that one's now, and nothing is taken back under it. */
const releasedSince = (d: AutoDeps, run: Run): boolean => runsOf(d.log).some((r) => r.mode === 'live' && r.started_at > run.started_at);

/** A release was taken back: nothing more goes by itself until a person released after that. */
export function takenBack(log: Log): boolean {
  const all = log.events('auto').filter((e) => TAKEN_BACK.includes(e.data.state));
  const first = all.find((e) => e.data.run === all.at(-1)?.data.run);
  return !!first && !runsOf(log).some((r) => r.mode === 'live' && r.started_at > first.at);
}

/** What cannot be undone by putting the old build back waits for a person's click. */
function irreversible(b: Batch, o: JobSettings['release']): boolean {
  const files = b.range.ok ? b.range.files : [];
  return o.risk.some((r) => r.irreversible && files.some((f) => r.paths.some((g) => fits(f, g))));
}

/** The version to release now by itself; without one, why, and the next round looks again. */
async function candidate(d: AutoDeps, t: Target, p: Proposal): Promise<{ go: Batch } | { why: string; held?: Batch }> {
  const { log } = d;
  const o = d.jobs().release;
  const runs = runsOf(log);
  if (runs.some((r) => r.outcome === 'running')) return { why: 'run_in_progress' };
  if (runs.find((r) => r.mode === 'live')?.outcome === 'failed') return { why: 'release_failed' };
  if (takenBack(log)) return { why: 'taken_back' };
  let waits: { why: string; held: Batch } | undefined;
  let untested: Batch | undefined;
  // merged and not deployed yet: production's branch holds it, and it is not released a second time
  const sent = o.deploy_on === 'schedule' ? runs.find((r) => r.mode === 'live' && r.outcome === 'done')?.candidate : undefined;
  let held = 0;
  for (const b of p.batches) {
    if (sent && (await d.history.has(sent, b.sha)) === true) continue;
    held++;
    if (!b.range.ok || !b.changes.every((c) => c.approved)) continue;
    if (!(await nightlyPassed(log, d.history, t.repo.id, b.sha))) {
      untested ??= b;
      continue;
    }
    // an older version without it may still go
    const click = irreversible(b, o) ? 'irreversible' : (await d.history.deletes((p.base as { sha: string }).sha, b.sha)) ? 'deletes_data' : undefined;
    if (click) {
      waits ??= { why: click, held: b };
      continue;
    }
    // What shuts the button shuts this too. Not `staging`: the test site may be further on, with what is not accepted yet.
    const shut = recordOf(log, { ...p, pick: b }, t, o, Date.parse(d.clock.now()))?.evidence?.some((e) => !['scope', 'checks', 'staging'].includes(e.id) && (e.status === 'gap' || (e.status === 'unknown' && !e.non_blocking)));
    const why = checksOn(log, b.sha) !== 'green' ? 'checks' : shut ? 'record' : refused(log, d.question, b.sha) ? 'refused' : !log.latest('effect', { ref: `release.production:auto:${b.sha}` }) ? '' : d.effects.mode === 'withheld' ? 'effects_withheld' : 'asked_before';
    return why ? { why, held: b } : { go: b };
  }
  if (waits) return waits;
  if (untested) return { why: 'nightly', held: untested };
  return { why: held ? 'unaccepted' : 'nothing_new' };
}

/** The day where the factory is. */
function dayOf(d: AutoDeps): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: d.settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d.clock.now()));
}

const put = (d: AutoDeps, day: string, line: Partial<Line> & Pick<Line, 'state'>): void => void d.log.appendIfNew({ kind: 'auto', ref: day, data: line });

/** How each release by itself stands: its newest line, the oldest release first. */
function linesOf(log: Log): Stored<'auto'>[] {
  const lines = new Map<string, Stored<'auto'>>();
  for (const e of log.events('auto')) if (e.data.state !== 'not_released') lines.set(String(e.data.run), e);
  return [...lines.values()];
}

export async function autoRound(d: AutoDeps, t: Target, p: Proposal): Promise<void> {
  // one under way goes on also when switched off meanwhile
  await settle(d, t);
  const active = linesOf(d.log).filter((l) => UNDER_WAY.includes(l.data.state));
  for (const l of active) await follow(d, t, l);
  if (active.length) return;
  const last = d.log.events('auto').at(-1);
  const o = d.jobs().release;
  if (!o.auto || !o.live) {
    // never switched on: no lines
    if (last) put(d, dayOf(d), { state: 'not_released', why: 'paused' });
    return;
  }
  const found = await candidate(d, t, p);
  const no = (why: string, b?: Batch): void => put(d, dayOf(d), { state: 'not_released', why, ...(b ? { candidate: b.sha, items: b.items } : {}) });
  if (!('go' in found)) return no(found.why, found.held);
  const b = found.go;
  // a production that is unwell already could not be told from a release that broke it
  if (o.rollback && (await health(d, t.env)).state !== 'ok') return no('production_unhealthy', b);
  const run = `release-${Date.parse(d.clock.now())}-${runsOf(d.log).length + 1}`;
  if (d.effects.mode === 'withheld') no('effects_withheld', b);
  else put(d, dayOf(d), { state: 'releasing', candidate: b.sha, base: p.base?.sha as string, run, items: b.items });
  // not waited for: the road takes long, and the rounds that follow read how far it is
  void d.effects.ask('release.production', `release.production:auto:${b.sha}`, { run, candidate: b.sha, by: 'tiller' }).catch((e: unknown) => d.fault('release', e));
}

/** What production says of itself now. No answer is `unknown`. */
async function health(d: AutoDeps, env: string): Promise<{ state: 'ok' | 'bad' | 'unknown'; sha?: string }> {
  const ref = `site:${env}`;
  const r = await d.outside.ask(ref, MIN).catch(() => undefined);
  if (!r?.answered_at) return { state: 'unknown' };
  const fresh = r.events.find((e) => e.kind === 'reading' && e.ref === ref);
  const data = (fresh?.kind === 'reading' ? fresh.data : d.log.events('reading', { ref }).at(-1)?.data) as { ok: boolean; value: { sha?: unknown } } | undefined;
  if (!data) return { state: 'unknown' };
  return { state: data.ok ? 'ok' : 'bad', ...(typeof data.value.sha === 'string' ? { sha: data.value.sha } : {}) };
}

/** How long production has been wrong. A silence and a bad answer each have their own time: an answer ends a silence, only a good one ends what is said to be wrong. */
function unwell(d: AutoDeps, line: Line, state: 'bad' | 'unknown'): { over: boolean; line: Line } {
  const { bad_from: bad, silent_from: silent, ...rest } = line;
  const from = (state === 'bad' ? bad : silent) ?? d.clock.now();
  const over = Date.parse(d.clock.now()) - Date.parse(from) >= (state === 'bad' ? BAD_MS : SILENT_MS);
  return { over, line: state === 'bad' ? { ...rest, bad_from: from } : { ...rest, ...(bad ? { bad_from: bad } : {}), silent_from: from } };
}

/** The next start of the daily deploy. The night the clocks change may be an hour off: DEPLOY_MS covers it. */
function nextDeploy(now: string, at: string, timeZone: string): string {
  const minutes = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const local = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(now));
  const wait = (minutes(at) - minutes(local) + 1440) % 1440 || 1440;
  return new Date((Math.floor(Date.parse(now) / MIN) + wait) * MIN).toISOString();
}

/**
 * What is merged and waits for the daily deploy (REQ-726). Production takes its branch as it then is, so all that waits
 * goes together: the newest is watched, and taken back to what ran before. Before the hour the old build is no news.
 */
async function settle(d: AutoDeps, t: Target): Promise<void> {
  const waiting = linesOf(d.log).filter((l) => l.data.state === 'merged' && !l.data.why);
  if (!waiting.length) return;
  const h = await health(d, t.env);
  const there = h.state === 'unknown' ? undefined : (h.sha ?? buildsOf(d.log, t.env)[0]?.sha);
  const covered: Stored<'auto'>[] = [];
  for (const l of waiting) if (there && (await d.history.has(there, l.data.version as string)) === true) covered.push(l);
  const write = (l: Stored<'auto'>, line: Line): void => {
    if (JSON.stringify(line) !== JSON.stringify(l.data)) put(d, l.ref, line);
  };
  /** The newest of `all` stands for them: the others went with it. */
  const together = (all: Stored<'auto'>[]): { last: Stored<'auto'>; line: Line } => {
    const last = all.at(-1) as Stored<'auto'>;
    for (const l of all.slice(0, -1)) write(l, { ...l.data, why: 'with_next' });
    return { last, line: { ...last.data, items: [...new Set(all.flatMap((l) => l.data.items))].sort() } };
  };
  const rollback = !!d.jobs().release.rollback;

  if (covered.length) {
    const { last, line } = together(covered);
    const { bad_from: _, silent_from: __, ...rest } = line;
    write(last, rollback ? { ...rest, state: 'watching', watch_from: d.clock.now() } : { ...rest, state: 'released' });
    for (const l of waiting) if (!covered.includes(l)) write(l, { ...l.data, base: last.data.version as string });
    return;
  }
  const late = (l: Stored<'auto'>): number => Date.parse(d.clock.now()) - Date.parse(l.data.watch_from as string);
  /** Those whose hour has come; one merged after it waits for the next. */
  const due = waiting.filter((l) => late(l) >= 0);
  if (!due.length) {
    // what production runs until the deploy is what it goes back to
    if (there) for (const l of waiting) write(l, { ...l.data, base: there });
    return;
  }
  const newest = due.at(-1) as Stored<'auto'>;
  // the old build that still answers is not what was merged, however it is
  if (rollback && h.state !== 'ok' && h.sha !== newest.data.base) {
    const seen = unwell(d, newest.data, h.state);
    if (!seen.over) return write(newest, seen.line);
    const { last, line } = together(due);
    return back(d, last.ref, { ...line, version: last.data.version as string }, 'unhealthy');
  }
  const { bad_from: _, silent_from: __, ...calm } = newest.data;
  if (h.state === 'ok') write(newest, calm);
  for (const l of due) if (late(l) >= DEPLOY_MS) put(d, l.ref, { ...(l === newest && h.state === 'ok' ? calm : l.data), state: 'failed', why: 'not_deployed' });
}

/** The road, then the watch on production, then the way back. */
async function follow(d: AutoDeps, t: Target, last: Stored<'auto'>): Promise<void> {
  const line = last.data;
  const day = last.ref;
  const run = runsOf(d.log).find((r) => r.id === line.run);
  if (line.state === 'releasing') return arrive(d, day, line, run, Date.parse(d.clock.now()) - Date.parse(last.at));

  const h = await health(d, t.env);
  const since = (at: string): number => Date.parse(d.clock.now()) - Date.parse(at);
  if (line.state === 'watching') {
    // on a schedule a later merge changes nothing in production before the next deploy
    if (d.jobs().release.deploy_on === 'merge' && run && releasedSince(d, run)) return put(d, day, { ...line, state: 'released', why: 'superseded' });
    const { bad_from: _, silent_from: __, ...rest } = line;
    // the host put the old one back by itself: that is no release
    if (h.sha === line.base) return put(d, day, { ...rest, state: 'rolled_back', why: 'went_back' });
    if (h.state === 'ok') return put(d, day, since(line.watch_from as string) >= d.jobs().release.watch_min * MIN ? { ...rest, state: 'released' } : rest);
    const seen = unwell(d, line, h.state);
    return seen.over ? back(d, day, line, 'unhealthy') : put(d, day, seen.line);
  }
  const there = h.sha ?? buildsOf(d.log, t.env)[0]?.sha;
  if (h.state === 'ok' && there === line.base) return put(d, day, { ...line, state: 'rolled_back' });
  if (since(line.watch_from as string) >= ROLLBACK_MS) return put(d, day, { ...line, state: 'rollback_failed' });
}

async function arrive(d: AutoDeps, day: string, line: Line, run: Run | undefined, age: number): Promise<void> {
  if (!run) return age < NEVER_STARTED_MS ? undefined : put(d, day, { ...line, state: 'failed', why: 'never_started' });
  if (run.outcome === 'running') return;
  const merge = run.left.merge;
  const version = merge && /^[0-9a-f]{7,40}$/.test(merge) ? merge : (line.candidate as string);
  const watched = !!d.jobs().release.rollback;
  const o = d.jobs().release;
  if (run.outcome === 'done' && o.deploy_on === 'schedule') return put(d, day, { ...line, state: 'merged', version, watch_from: nextDeploy(d.clock.now(), o.production_at, d.settings.timezone) });
  if (run.outcome === 'done') return put(d, day, watched ? { ...line, state: 'watching', version, watch_from: d.clock.now() } : { ...line, state: 'released', version });
  const stage = run.failed_stage ?? 'pr';
  // before the build nothing new can be in production
  if (watched && (stage === 'build' || stage === 'rocket')) return releasedSince(d, run) ? put(d, day, { ...line, state: 'failed', why: 'superseded' }) : back(d, day, { ...line, version }, 'start_failed');
  put(d, day, { ...line, state: 'failed', why: `stage_${stage}` });
}

async function back(d: AutoDeps, day: string, line: Line, why: string): Promise<void> {
  const { bad_from: _, silent_from: __, ...rest } = line;
  const going: Line = { ...rest, state: 'rolling_back', why, watch_from: d.clock.now() };
  put(d, day, going);
  const r = await d.effects.ask('release.rollback', `release.rollback:${line.run}`, { sha: line.base });
  // no answer is not a no: the rounds that follow look at production
  if (r.phase === 'failed' || r.phase === 'withheld') put(d, day, { ...going, state: 'rollback_failed' });
}

/**
 * One line per day, the newest first. A day with a release says how the last one stands, with the cards of all that day
 * that stand so; a day without one says why nothing went.
 */
export function daysOf(log: Log): Day[] {
  type Seen = { quiet?: Stored<'auto'>; runs: Map<string, Stored<'auto'>> };
  const days = new Map<string, Seen>();
  for (const e of log.events('auto')) {
    const day: Seen = days.get(e.ref) ?? { runs: new Map() };
    days.set(e.ref, day);
    if (e.data.state === 'not_released') day.quiet = e;
    else day.runs.set(String(e.data.run), e);
  }
  return [...days].sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 7).map(([day, { quiet, runs }]) => {
    const all = [...runs.values()];
    const { data } = (all.at(-1) ?? quiet) as Stored<'auto'>;
    const items = all.length ? [...new Set(all.filter((r) => r.data.state === data.state).flatMap((r) => r.data.items))] : data.items;
    return { day, state: data.state, why: data.why, items, ...(data.candidate ? { candidate: data.candidate } : {}) };
  });
}
