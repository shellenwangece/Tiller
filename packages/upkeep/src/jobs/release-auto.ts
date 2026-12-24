// The release nobody starts (REQ-650): where `release.auto` is set, the test branch goes into production's branch up to
// the newest build that has nothing unaccepted in it and that the nightly tests passed. A person's no and a release that
// failed hold it until a person acts. Where `release.rollback` names a workflow, what went out is watched and taken back
// when it breaks (REQ-582). Each day has one line: what went out, or why nothing did.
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

/** Nothing goes by itself now, because what waits needs a person's click. */
export function waitsForClick(log: Log): boolean {
  return log.events('auto').at(-1)?.data.why === 'irreversible';
}

/** A live release started after this one: production is that one's now, and nothing is taken back under it. */
const releasedSince = (d: AutoDeps, run: Run): boolean => runsOf(d.log).some((r) => r.mode === 'live' && r.started_at > run.started_at);

/** The newest release was taken back: nothing more goes by itself until a person released after it. */
export function takenBack(log: Log): boolean {
  const last = log.events('auto').findLast((e) => TAKEN_BACK.includes(e.data.state));
  return !!last && runsOf(log).find((r) => r.mode === 'live')?.id === last.data.run;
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
  let waits: Batch | undefined;
  let untested: Batch | undefined;
  for (const b of p.batches) {
    if (!b.range.ok || !b.changes.every((c) => c.approved)) continue;
    if (!(await nightlyPassed(log, d.history, t.repo.id, b.sha))) {
      untested ??= b;
      continue;
    }
    // an older version without it may still go
    if (irreversible(b, o)) {
      waits ??= b;
      continue;
    }
    // What shuts the button shuts this too. Not `staging`: the test site may be further on, with what is not accepted yet.
    const shut = recordOf(log, { ...p, pick: b }, t, o, Date.parse(d.clock.now()))?.evidence?.some((e) => !['scope', 'checks', 'staging'].includes(e.id) && (e.status === 'gap' || (e.status === 'unknown' && !e.non_blocking)));
    const why = checksOn(log, b.sha) !== 'green' ? 'checks' : shut ? 'record' : refused(log, d.question, b.sha) ? 'refused' : !log.latest('effect', { ref: `release.production:auto:${b.sha}` }) ? '' : d.effects.mode === 'withheld' ? 'effects_withheld' : 'asked_before';
    return why ? { why, held: b } : { go: b };
  }
  if (waits) return { why: 'irreversible', held: waits };
  if (untested) return { why: 'nightly', held: untested };
  return { why: p.batches.length ? 'unaccepted' : 'nothing_new' };
}

/** The day where the factory is. */
function dayOf(d: AutoDeps): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: d.settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d.clock.now()));
}

const put = (d: AutoDeps, day: string, line: Partial<Line> & Pick<Line, 'state'>): void => void d.log.appendIfNew({ kind: 'auto', ref: day, data: line });

export async function autoRound(d: AutoDeps, t: Target, p: Proposal): Promise<void> {
  const last = d.log.events('auto').at(-1);
  // one under way goes on also when switched off meanwhile
  if (last && UNDER_WAY.includes(last.data.state)) return follow(d, t, last);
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

/** The road, then the watch on production, then the way back. */
async function follow(d: AutoDeps, t: Target, last: Stored<'auto'>): Promise<void> {
  const line = last.data;
  const day = last.ref;
  const run = runsOf(d.log).find((r) => r.id === line.run);
  if (line.state === 'releasing') return arrive(d, day, line, run, Date.parse(d.clock.now()) - Date.parse(last.at));

  const h = await health(d, t.env);
  const since = (at: string): number => Date.parse(d.clock.now()) - Date.parse(at);
  if (line.state === 'watching') {
    if (run && releasedSince(d, run)) return put(d, day, { ...line, state: 'released', why: 'superseded' });
    const { bad_from: bad, silent_from: silent, ...rest } = line;
    // the host put the old one back by itself: that is no release
    if (h.sha === line.base) return put(d, day, { ...rest, state: 'rolled_back', why: 'went_back' });
    if (h.state === 'ok') return put(d, day, since(line.watch_from as string) >= d.jobs().release.watch_min * MIN ? { ...rest, state: 'released' } : rest);
    // each has its own time: an answer ends a silence, only a good one ends what is said to be wrong
    const from = (h.state === 'bad' ? bad : silent) ?? d.clock.now();
    if (since(from) >= (h.state === 'bad' ? BAD_MS : SILENT_MS)) return back(d, day, line, 'unhealthy');
    return put(d, day, h.state === 'bad' ? { ...rest, bad_from: from } : { ...rest, ...(bad ? { bad_from: bad } : {}), silent_from: from });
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
