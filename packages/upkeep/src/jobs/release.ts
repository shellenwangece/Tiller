// The release: the gate and the record a person decides on, the start with the passphrase, the walk, and the next deploy of
// the test site. By itself starts only what the settings ask for: the test site where they name its workflow, a release
// where `release.auto` is set (release-auto.ts).
import { join } from 'node:path';
import type { Answer, Caller, Command, Doer, Env, Observed, Observer } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import { GithubWrites } from '../../../factory/src/effects/github.ts';
import type { Run as Exec } from '../../../factory/src/effects/run.ts';
import { mergeBlocks } from '../../../factory/src/jobs/merge.ts';
import { journeyOf, prepare } from './journey.ts';
import { Passphrase } from './passphrase.ts';
import { autoRound, daysOf, takenBack, waitsForClick } from './release-auto.ts';
import { blockersOf, buildsOf, gateOf, propose, recordOf, targetOf, type Change, type Proposal, type Target } from './release-gate.ts';
import { History } from './release-git.ts';
import { closeLeft, liveRoad, mergesOf, rehearsal, runsOf, STAGES, walk, type RoadDeps, type Run, type Stage } from './release-road.ts';
import type { JobSettings } from './settings.ts';
import { testSite, verifierThere } from './test-site.ts';
import { versionsOf } from './versions.ts';

export type ReleaseDeps = Omit<Env, 'attempts'> & { run: Exec; jobs: () => JobSettings; github?: RoadDeps['github'] & Pick<GithubWrites, 'dispatch' | 'repeat'>; /** How long a stage of a rehearsal stays lit, and the pause between two looks. */ step_ms?: number; wait?: (ms: number) => Promise<void> };
const no = (status: number, code: string, more: object = {}): Answer => ({ status, body: { code, ...more } });
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
/** As long as the road waits for the run of a deploy. */
const SEEN_MS = 5 * 60_000;

export class Releases {
  private readonly history: History;
  readonly passphrase: Passphrase;
  private readonly github: NonNullable<ReleaseDeps['github']>;
  /** Runs this process walks. */
  private readonly walking = new Set<string>();
  /** The last look of the round. */
  private seen: { target: Target; p: Proposal; at: string } | undefined;

  constructor(private readonly d: ReleaseDeps) {
    this.history = new History(d.run, () => this.target()?.repo.path ?? '/');
    // `env.home` is the folder of one factory; the passphrase is one for the whole home
    this.passphrase = new Passphrase(join(d.home, '../..'), () => this.now);
    this.github = d.github ?? new GithubWrites({ run: d.run });
  }
  private get now(): number {
    return Date.parse(this.d.clock.now());
  }
  private wait(ms: number): Promise<void> {
    return this.d.wait ? this.d.wait(ms) : new Promise((r) => setTimeout(r, ms));
  }
  private target(): Target | undefined {
    return targetOf(this.d.settings, this.d.jobs().release);
  }
  private question(t: Target): string {
    return `release:${t.env}`;
  }

  async round(): Promise<void> {
    closeLeft(this.d.log, (r) => this.walking.has(r) || this.open(r));
    const target = this.target();
    if (!target) return;
    await prepare(this.d.log, target, this.d.jobs().release.branch, this.history, this.now);
    this.seen = { target, p: await propose(this.d.log, this.history, target, this.question(target)), at: this.d.clock.now() };
    this.raise(target);
    await autoRound({ ...this.d, history: this.history, question: this.question(target) }, target, this.seen.p);
    await this.deployTest(target);
  }

  /** Puts the record as a question when it says something new, and takes it back when nothing is left to release. */
  private raise(t: Target): void {
    const { log, questions } = this.d;
    const id = this.question(t);
    const last = log.latest('question', { ref: id });
    const answers = last ? log.events('answer', { ref: id }).filter((a) => a.pos > last.pos && a.data.outcome !== 'defer') : [];
    const about = this.record(t);
    if (!about) {
      if (last && !answers.length) questions.answer(id, { by: 'tiller', outcome: 'withdrawn', text: '' });
      return;
    }
    const same = last !== undefined && JSON.stringify(last.data.about) === JSON.stringify(about);
    // an answered one is put again only for something new, or when the release it allowed did not get through
    const failed = runsOf(log).find((r) => r.mode === 'live')?.outcome === 'failed' && answers.at(-1)?.data.outcome === 'approve';
    if (same && !failed) return;
    questions.ask({ kind: 'release', by: 'tiller', text: `${String(about.version).slice(0, 7)} to ${t.env}`, options: [], about: about as Record<string, unknown> }, id);
  }
  private record(t: Target): ReturnType<typeof recordOf> {
    const had = this.d.log.latest('question', { ref: this.question(t) })?.data.about;
    return this.seen && recordOf(this.d.log, this.seen.p, t, this.d.jobs().release, this.now, had);
  }

  // ---- views ----

  private gate(): NonNullable<Shapes['cockpit.release_pipeline']>['gate'] {
    if (!this.seen) return undefined;
    const gate = gateOf(this.d.log, this.seen.p, { passphrase: this.passphrase.isSet(), running: runsOf(this.d.log).some((r) => r.outcome === 'running') });
    const switchedOff = this.d.effects.mode === 'live' && !this.d.jobs().release.live;
    return { ...gate, blockers: blockersOf(gate, this.record(this.seen.target)?.evidence ?? [], { switchedOff, locked: !!this.passphrase.lockedUntil() }) };
  }
  /** The repository that releases; none while no release is set up. */
  repo(): string | undefined {
    return this.target()?.repo.id;
  }

  pipeline(): Shapes['cockpit.release_pipeline'] {
    const { log } = this.d;
    const t = this.target();
    if (!t) return undefined;
    const held: NonNullable<Shapes['cockpit.release_pipeline']>['merge_held'] = {};
    const blocks = mergeBlocks(log, this.d.settings, this.d.jobs().github.automerge);
    for (const p of log.all(`SELECT p.ref, p.held, (SELECT min(card) FROM card_pull c WHERE c.ref = p.ref) AS card FROM pull p WHERE p.state IN ('open', 'draft') ORDER BY p.pos`)) {
      const ours = blocks.get(String(p.ref));
      // why Tiller does not merge it says more than that nobody did
      const reasons = ours ? [ours] : (JSON.parse(String(p.held)) as string[]);
      if (reasons.length) held[String(p.card ?? p.ref)] = { pr: String(p.ref), reasons };
    }
    const gate = this.gate();
    const locked = this.passphrase.lockedUntil();
    const runs = runsOf(log).slice(0, 5).map(({ left: _left, ...r }) => r);
    const merges = mergesOf(log);
    const days = daysOf(log);
    return { test_site: testSite(log, t, this.now), merge_held: held, ...(gate ? { gate } : {}), runs, ...(merges.length ? { merges } : {}), ...(days.length ? { days } : {}), ...(takenBack(log) ? { taken_back: true } : {}), ...(waitsForClick(log, this.d.jobs().release.branch) ? { waits_click: true } : {}),...(locked ? { locked_until: locked } : {}) };
  }
  journey(): Shapes['cockpit.release_journey'] {
    const t = this.target();
    if (!t) return undefined;
    const { branch, auto, live, production_at } = this.d.jobs().release;
    const j = journeyOf(this.d.log, this.d.settings, t, branch, this.history, this.now);
    return { ...j, versions: versionsOf(this.d.log, t, branch, j, auto && live ? production_at : undefined) };
  }
  /** How much a release would bring. */
  ahead(): NonNullable<Shapes['cockpit.release']> {
    const pick = this.seen?.p.pick;
    const none = { unknown: this.target() ? ('no_data_yet' as const) : ('not_connected' as const) };
    return pick?.range.ok && this.seen ? { commits: { v: pick.changes.length, at: this.seen.at }, items: { v: pick.items.length, at: this.seen.at } } : { commits: none, items: none };
  }

  // ---- the start ----

  readonly start: Command = async (b, who) => {
    const { decision, revision, mode, decision_hash: hash, idempotency_key: key, fail_at: fail, retry_of: retry } = b;
    const invalid = (error: string): Answer => ({ status: 422, body: { error } });
    if (!isText(decision)) return invalid('decision is required');
    if (!Number.isInteger(revision) || Number(revision) < 1) return invalid('revision is required');
    if (mode !== 'rehearsal' && mode !== 'live') return invalid('mode is rehearsal or live');
    if (mode === 'live' && (!isText(hash) || !isText(key))) return invalid('decision_hash and idempotency_key are required');
    if (fail !== undefined && !STAGES.includes(fail as Stage)) return invalid('fail_at is a release stage');
    if (who.from !== 'browser') return no(409, 'no_right', { error: 'needs release' });
    const { log } = this.d;
    const t = this.target();
    const asked = t && decision === this.question(t) ? log.events('question', { ref: decision }) : [];
    const last = asked.at(-1);
    const over = last && log.events('answer', { ref: decision }).some((a) => a.pos > last.pos && a.data.outcome !== 'defer');
    if (!t || !last || over) return no(404, 'no_such_decision');
    if (revision !== asked.length) return no(409, 'stale', { error: `current revision ${asked.length}` });
    const about = last.data.about as { version: string; scope?: { changes: Change[] }; evidence?: { id: string; status: string }[] };
    // what is not known is not clean: only a scope that git read to its end counts, whatever its list says
    if (about.evidence?.find((e) => e.id === 'scope')?.status !== 'ok' || !about.scope || about.scope.changes.some((c) => !c.approved)) return no(409, 'scope_unclean');
    const runs = runsOf(log);
    if (runs.some((r) => r.outcome === 'running')) return no(409, 'run_in_progress');
    const before = isText(retry) ? runs.find((r) => r.id === retry) : undefined;
    if (isText(retry) && before?.outcome !== 'failed') return no(422, 'not_failed');
    if (before && before.mode !== mode) return no(422, 'mode_differs');
    // an approval is of one version: a second try of another one would ship what was not approved now
    if (before && before.candidate !== about.version) return no(409, 'version_changed', { error: `the run was of ${before.candidate.slice(0, 7)}, the release is now ${about.version.slice(0, 7)}: approve it anew` });
    const o = { run: `${mode === 'live' ? 'release' : 'rehearsal'}-${this.now}-${runs.length + 1}`, candidate: about.version, by: who.by, before };
    return mode === 'live' ? this.startLive(b, who, o) : this.rehearse(o, fail as Stage | undefined);
  };

  private rehearse(o: { run: string; candidate: string; by: string; before: Run | undefined }, fail?: Stage): Answer {
    this.walking.add(o.run);
    const step = this.d.step_ms ?? 700;
    void walk(this.d.log, { run: o.run, candidate: o.candidate, by: o.by, live: false, runner: rehearsal(fail), pause: () => this.wait(step), ...(o.before ? { before: o.before } : {}) })
      .catch((e: unknown) => this.d.fault('rehearsal', e)).finally(() => this.walking.delete(o.run));
    return { status: 200, body: { mode: 'rehearsal', run: o.run } };
  }

  private async startLive(b: Record<string, unknown>, who: Caller, o: { run: string; candidate: string; before: Run | undefined }): Promise<Answer> {
    const { effects, questions, jobs } = this.d;
    if (effects.mode === 'live' && !jobs().release.live) return no(409, 'gate_closed', { error: 'a release from here is switched off', checks: ['switched_off'] });
    const c = await this.passphrase.check(typeof b.passphrase === 'string' ? b.passphrase : '');
    if (!c.ok) return c.reason === 'not_set' ? no(409, 'passphrase_not_set') : c.reason === 'locked' ? no(429, 'locked', { until: c.until }) : no(403, 'wrong_passphrase', { left: c.left });
    const failing = (this.gate()?.checks ?? [{ id: 'verified', ok: false }]).filter((x) => !x.ok).map((x) => x.id);
    if (failing.length) return no(409, 'gate_closed', { checks: failing });
    // `answer` takes a key it has seen as stored, without looking at what was seen: for a start that is no approval
    const used = this.d.log.events('answer', { ref: String(b.decision) }).some((a) => a.data.key === b.idempotency_key);
    const said = used ? 'gone' : questions.answer(String(b.decision), { by: who.by, outcome: 'approve', text: '', key: String(b.idempotency_key) }, String(b.decision_hash));
    if (said !== 'stored') return no(409, 'stale', { error: 'the release changed since you saw it' });
    const args = { run: o.run, candidate: o.candidate, by: who.by, ...(o.before ? { retry_of: o.before.id } : {}) };
    // it lasts as long as the road does; its events show where it stands
    const going = effects.ask('release.production', `release.production:${o.run}`, args);
    if (effects.mode === 'withheld') return (await going, { status: 200, body: { mode: 'shadow', would_have: `release ${o.candidate.slice(0, 7)}` } });
    void going.catch((e: unknown) => this.d.fault('release', e));
    return { status: 200, body: { mode: 'live', run: o.run } };
  }

  /** The next batch goes to the test site when the rule says so and the settings name the workflow. */
  private async deployTest(t: Target): Promise<void> {
    const next = testSite(this.d.log, t, this.now).decision;
    const how = this.d.jobs().deploy_test;
    const early = how?.after && !this.d.log.one(`SELECT 1 AS x FROM event WHERE kind = 'arrived' AND ref = ? AND data ->> 'merge' = ?`, t.env, how.after);
    if (how && !early && next.action === 'deploy') await this.d.effects.ask('deploy.test', `deploy.test:${next.sha}:${this.now}`, { sha: next.sha, items: next.items });
  }

  private road(sha: string, t: Target, github: RoadDeps['github']): ReturnType<typeof liveRoad> {
    return liveRoad({ log: this.d.log, outside: this.d.outside, github, now: () => this.now, wait: (ms) => this.wait(ms), repo: t.repo.id, branch: this.d.jobs().release.branch, env: t.env }, sha);
  }

  /** Where production deploys on a schedule the road ends with the merge (REQ-726). */
  private stages(): readonly Stage[] {
    return this.d.jobs().release.deploy_on === 'schedule' ? STAGES.slice(0, STAGES.indexOf('merge') + 1) : STAGES;
  }

  private async walkLive(id: string, sha: string, by: string, runner: ReturnType<typeof liveRoad>, before: Run | undefined): Promise<Record<string, unknown>> {
    this.walking.add(id);
    try {
      const r = await walk(this.d.log, { run: id, candidate: sha, live: true, by, runner, stages: this.stages(), ...(before ? { before } : {}) });
      if (!r.ok) throw new Error(`${r.stage}: ${r.error}`);
      return { run: id };
    } finally {
      this.walking.delete(id);
    }
  }

  /** Asked, and no end: the run is not closed before it was looked up. */
  private open(run: string): boolean {
    return this.d.log.one(`SELECT 1 AS x FROM (SELECT ref, max(pos) AS pos, data ->> 'phase' AS phase FROM event WHERE kind = 'effect' AND data ->> 'kind' = 'release.production' GROUP BY ref) l
      JOIN event a ON a.kind = 'effect' AND a.ref = l.ref AND a.data ->> 'phase' = 'asked' WHERE l.phase IN ('asked', 'unsure') AND a.data ->> '$.args.run' = ?`, run) !== undefined;
  }

  /** A start that was sent has a run within a few minutes; where GitHub shows none then, nothing was started. That is no failed run. */
  private started(found: boolean, at: string, result: Record<string, unknown>): Observed {
    if (found) return { is: 'done', result };
    return this.now - Date.parse(at) < SEEN_MS ? { is: 'running' } : { is: 'not_done' };
  }

  readonly observers = {
    /** A merge into production's branch is never done from here: only what follows one, which only looks. */
    'release.production': (async ({ run, candidate }) => {
      const t = this.target();
      if (!t) return { is: 'unknown', why: 'no release is set up in the settings any more' };
      const before = runsOf(this.d.log).find((r) => r.id === run);
      if (!before) return { is: 'not_done' };
      if (before.outcome !== 'running') return before.outcome === 'done' ? { is: 'done', result: { run } } : { is: 'failed', error: `${before.failed_stage ?? 'the run'} failed` };
      const sha = String(candidate);
      if (!(await this.github.holds(t.repo.id, this.d.jobs().release.branch, sha))) return { is: 'not_done' };
      const never = async (): Promise<never> => {
        throw new Error('the branch of production holds the version, but GitHub does not say how it was merged');
      };
      return { is: 'carry_on', run: () => this.walkLive(before.id, sha, 'tiller', this.road(sha, t, { holds: (...a) => this.github.holds(...a), releasePull: never, merge: never }), before) };
    }) as Observer,
    'deploy.test': (async ({ sha }, at) => {
      const [t, how] = [this.target(), this.d.jobs().deploy_test];
      if (!t || !how) return { is: 'unknown', why: 'no workflow for the test site in the settings' };
      const seen = await this.d.outside.ask(`runs:${t.repo.id}`, 60_000);
      if (!seen.ok) return { is: 'unknown', why: `GitHub did not answer: ${seen.error ?? 'no answer'}` };
      const found = this.d.log.one(`SELECT 1 AS x FROM (SELECT min(at) AS first FROM event WHERE kind = 'run' AND data ->> 'repo' = ?1 AND data ->> 'what' = 'deploy' AND data ->> 'branch' = ?2 GROUP BY ref) WHERE first >= ?3`, t.repo.id, how.ref, at);
      return this.started(found !== undefined, at, { sha });
    }) as Observer,
    /** Only production itself says that the old build is back; a start that may have been sent is never sent again. */
    'release.rollback': (async ({ sha }) => {
      const t = this.target();
      if (!t) return { is: 'unknown', why: 'no release is set up in the settings any more' };
      return buildsOf(this.d.log, t.env)[0]?.sha === sha ? { is: 'done', result: { sha } } : { is: 'unknown', why: 'production does not run the old build' };
    }) as Observer,
    'run.repeat': (async ({ run, sha }, at) => {
      const refs = isText(run) ? [run] : this.d.log.all(`SELECT DISTINCT ref FROM event WHERE kind = 'run' AND data ->> 'what' NOT IN ('deploy', 'e2e') AND data ->> 'sha' = ?`, isText(sha) ? sha : null).map((r) => String(r.ref));
      if (!refs.length) return { is: 'not_done' };
      for (const repo of new Set(refs.map((r) => r.slice(0, r.lastIndexOf(':'))))) {
        const seen = await this.d.outside.ask(`runs:${repo}`, 60_000);
        if (!seen.ok) return { is: 'unknown', why: `GitHub did not answer: ${seen.error ?? 'no answer'}` };
      }
      // red again counts too: a red run from before the start ended before it, so it is not newer
      const again = refs.filter((ref) => this.d.log.one(`SELECT 1 AS x FROM event WHERE kind = 'run' AND ref = ? AND at >= ?`, ref, at) !== undefined);
      return this.started(again.length > 0, at, { runs: again });
    }) as Observer,
  };

  readonly doers = {
    'deploy.test': (async ({ sha }) => {
      const [t, how] = [this.target(), this.d.jobs().deploy_test];
      if (!t || !how) throw new Error('no workflow for the test site in the settings');
      if (how.ref === this.d.jobs().release.branch) throw new Error(`${how.ref} is the branch of production, nothing is started on it`);
      // somebody may have begun to verify since it was asked for
      if (verifierThere(this.d.log, t.repo.id)) return { held: 'verifier_present' };
      await this.github.dispatch(t.repo.id, how.workflow, how.ref, { sha: String(sha) });
      return { sha };
    }) as Doer,
    'release.production': (async ({ run, candidate, by, retry_of }) => {
      const t = this.target();
      if (!t || !this.d.jobs().release.live) throw new Error('a release from here is switched off');
      const [id, sha] = [String(run), String(candidate)];
      const before = runsOf(this.d.log).find((r) => r.id === retry_of);
      // what the run before left is of its version, and is not carried over to another
      if (before && before.candidate !== sha) throw new Error(`the run before was of another version, ${before.candidate.slice(0, 7)}`);
      return this.walkLive(id, sha, String(by), this.road(sha, t, this.github), before);
    }) as Doer,
    'release.rollback': (async ({ sha }) => {
      const t = this.target();
      const { live, rollback } = this.d.jobs().release;
      if (!t || !live || !rollback) throw new Error('no way back in the settings');
      await this.github.dispatch(t.repo.id, rollback.workflow, rollback.ref, { ...rollback.inputs, sha: String(sha) }, { back: true });
      return { sha };
    }) as Doer,
    'run.repeat': (async ({ run, sha, command }) => {
      if (command !== undefined && command !== 'rerun_checks') throw new Error(`nobody does ${String(command)}`);
      // only a check: to repeat a deploy is to deploy, and that is for a person
      const runs = this.d.log.all(`SELECT ref, data ->> 'state' AS state, max(pos) AS pos FROM event WHERE kind = 'run' AND data ->> 'what' NOT IN ('deploy', 'e2e') AND (ref = ?1 OR ?1 IS NULL AND data ->> 'sha' = ?2) GROUP BY ref`, isText(run) ? run : null, isText(sha) ? sha : null).filter((r) => r.state === 'red').map((r) => String(r.ref));
      if (!runs.length) throw new Error('no failed check to repeat');
      for (const r of runs) await this.github.repeat(r);
      return { runs };
    }) as Doer,
  };
}
