// The road of a release: pull request, its checks, the merge, the start of the deploy, the build, and the version seen in
// production. Each stage is an event, so the page shows where it stands and a second try knows what is done.
import { Unsure, type Log, type Outside } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import type { GithubWrites } from '../../../factory/src/effects/github.ts';

export const STAGES = ['pr', 'pr_ci', 'merge', 'trigger', 'build', 'rocket'] as const;
export type Stage = (typeof STAGES)[number];
/** Minutes a stage may take. The deploy workflow itself gives up after 45. */
const LIMIT_MIN: Record<Stage, number> = { pr: 5, pr_ci: 45, merge: 5, trigger: 5, build: 50, rocket: 15 };
/** The end of what a stage kept from the try before says, so the page tells it from one done again. */
const KEPT = ' · kept from the run before';
export type Run = NonNullable<Shapes['cockpit.release_pipeline']>['runs'][number] & { /** What the finished stages left: `#12`, the merge. */ left: Partial<Record<Stage, string>> };

/** Every run, the newest first. */
export function runsOf(log: Log): Run[] {
  const runs = new Map<string, Run>();
  for (const { ref, at, data: d } of log.events('release')) {
    const r: Run = runs.get(ref) ?? { id: ref, mode: d.live ? 'live' : 'rehearsal', candidate: d.candidate, started_at: at, stages: STAGES.map((stage) => ({ stage, state: 'waiting' })), outcome: 'running', left: {}, ...(d.by === 'tiller' ? { auto: true } : {}) };
    runs.set(ref, r);
    if (d.stage === 'end') {
      const failed = r.stages.find((s) => s.state === 'failed')?.stage;
      Object.assign(r, { outcome: d.state === 'ok' ? 'done' : 'failed', ...(d.state !== 'ok' && failed ? { failed_stage: failed } : {}) });
      // a run that got through without them: the schedule deploys, not the road
      if (d.state === 'ok') r.stages = r.stages.filter((s) => s.state !== 'waiting');
      continue;
    }
    Object.assign(r.stages[STAGES.indexOf(d.stage)] as object, { state: d.state, at, ...(d.detail ? { detail: d.detail } : {}) });
    if (d.state === 'ok') r.left[d.stage] = d.detail.endsWith(KEPT) ? d.detail.slice(0, -KEPT.length) : d.detail;
  }
  return [...runs.values()].reverse().sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));
}

/** The record of the merges into production's branch, the newest first; a second try of a version is the same one. */
export function mergesOf(log: Log): NonNullable<NonNullable<Shapes['cockpit.release_pipeline']>['merges']> {
  const out = new Map<string, NonNullable<NonNullable<Shapes['cockpit.release_pipeline']>['merges']>[number]>();
  // oldest first: who merged and when is what the first try says
  for (const r of runsOf(log).reverse()) {
    const { pr, merge } = r.left;
    if (r.mode !== 'live' || merge === undefined || out.has(r.candidate)) continue;
    const at = r.stages.find((s) => s.stage === 'merge')?.at ?? r.started_at;
    out.set(r.candidate, { candidate: r.candidate, at, auto: !!r.auto, ...(pr?.startsWith('#') ? { pr } : {}), ...(/^[0-9a-f]{7,40}$/.test(merge) ? { merge } : {}) });
  }
  return [...out.values()].reverse().slice(0, 10);
}

/** Does one stage; its answer is what it leaves. Throws when it failed. */
export type Runner = (stage: Stage, left: Run['left']) => Promise<string>;
export type Walk = { run: string; candidate: string; live: boolean; by: string; runner: Runner; /** A second try: what the first one did stays done. */ before?: Run; pause?: () => Promise<void>; /** The stages this road has; all six by default. */ stages?: readonly Stage[] };

export async function walk(log: Log, w: Walk): Promise<{ ok: boolean; stage?: Stage; error?: string }> {
  const put = (stage: Stage | 'end', state: 'running' | 'ok' | 'failed', detail = ''): void => void log.append({ kind: 'release', ref: w.run, data: { stage, state, candidate: w.candidate, live: w.live, by: w.by, detail: detail.slice(0, 300) } });
  const left: Run['left'] = {};
  let kept = !!w.before;
  for (const stage of w.stages ?? STAGES) {
    const had = w.before?.left[stage];
    if (kept && had !== undefined) {
      left[stage] = had;
      put(stage, 'ok', `${had.slice(0, 300 - KEPT.length)}${KEPT}`);
      continue;
    }
    kept = false;
    put(stage, 'running');
    await w.pause?.();
    try {
      put(stage, 'ok', (left[stage] = await w.runner(stage, left)));
    } catch (e) {
      // not known how the stage ended: the run stays open until that was looked up
      if (e instanceof Unsure) throw e;
      const error =e instanceof Error ? e.message : String(e);
      put(stage, 'failed', error);
      put('end', 'failed', stage);
      return { ok: false, stage, error };
    }
  }
  put('end', 'ok');
  return { ok: true };
}

/** A run nobody walks and with nothing left to look up (`walking`), after its Tiller ended or an answer did not come: it did not get through, so a person tries again. */
export function closeLeft(log: Log, walking: (run: string) => boolean): void {
  for (const r of runsOf(log).filter((x) => x.outcome === 'running' && !walking(x.id))) {
    const at = r.stages.find((s) => s.state === 'running')?.stage;
    const data = { candidate: r.candidate, live: r.mode === 'live', by: 'tiller', state: 'failed' as const };
    log.append(...(at ? [{ kind: 'release' as const, ref: r.id, data: { ...data, stage: at, detail: 'it was cut off on the way and did not happen' } }] : []), { kind: 'release', ref: r.id, data: { ...data, stage: 'end' } });
  }
}

/** Walks every stage and touches nothing. `fail`: this one fails, to rehearse the second try. */
export const rehearsal = (fail?: Stage): Runner => async (stage) => {
  if (stage === fail) throw new Error(`rehearsal: ${stage} failed on purpose`);
  return 'rehearsal';
};

export type RoadDeps = { log: Log; outside: Outside; github: Pick<GithubWrites, 'holds' | 'releasePull' | 'merge'>; now: () => number; wait: (ms: number) => Promise<void>; repo: string; branch: string; env: string };
const LOOK_MS = 15_000;

/** The real road. What GitHub and the site say is read through the readings, like everything else. */
export function liveRoad(d: RoadDeps, candidate: string): Runner {
  /** Asks until there is an answer. No answer is not known, so it is asked again until the time is over. */
  const until = async (stage: Stage, source: string, look: () => string | undefined): Promise<string> => {
    for (const end = d.now() + LIMIT_MIN[stage] * 60_000; ; ) {
      await d.outside.ask(source, 60_000).catch(() => undefined);
      const said = look();
      if (said !== undefined) return said;
      if (d.now() >= end) throw new Error(stage === 'trigger' ? `the merge started no deploy within ${LIMIT_MIN.trigger} min: look at the workflow on GitHub` : `${stage}: nothing after ${LIMIT_MIN[stage]} min`);
      await d.wait(LOOK_MS);
    }
  };
  const last = (kind: 'pull' | 'build', ref: string): Record<string, unknown> | undefined => d.log.events(kind, { ref }).at(-1)?.data;
  const deploy = (sha: string): string | undefined => d.log.one(`SELECT data ->> 'state' AS state, max(pos) AS pos FROM event WHERE kind = 'run' AND data ->> 'repo' = ?1 AND data ->> 'what' = 'deploy' AND data ->> 'sha' = ?2`, d.repo, sha)?.state as string | undefined;
  const there = 'the branch holds it';
  const version = (left: Run['left']): string => (left.merge && left.merge !== there ? left.merge : candidate);

  return async (stage, left) => {
    const n = Number(/^#(\d+)$/.exec(left.pr ?? '')?.[1] ?? 0);
    switch (stage) {
      case 'pr':
        // a first try may have merged it already
        return (await d.github.holds(d.repo, d.branch, candidate)) ? there : `#${await d.github.releasePull(d.repo, d.branch, candidate, 'Started from the release gate of Tiller.')}`;
      case 'pr_ci':
        return n ? until(stage, `pull:${d.repo}#${n}`, () => {
          const p = last('pull', `${d.repo}#${n}`);
          if (p?.head !== candidate) return undefined;
          if (p.checks === 'red' || p.conflict) throw new Error(p.conflict ? `#${n} has a conflict` : `the checks of #${n} are red`);
          return p.checks === 'green' || p.state === 'merged' ? 'green' : undefined;
        }) : there;
      case 'merge': {
        if (!n) return there;
        // a Tiller that ended in the middle may have merged it: that merge is the one, and there is no second
        await d.outside.ask(`pull:${d.repo}#${n}`, 60_000);
        const p = last('pull', `${d.repo}#${n}`);
        if (p?.state !== 'merged' || typeof p.merge !== 'string') {
          return d.github.merge(d.repo, n, candidate).catch(async (e: unknown) => {
            if (!(e instanceof Unsure)) throw e;
            // no answer is not a no: GitHub is asked before anything is called failed
            await d.outside.ask(`pull:${d.repo}#${n}`, 60_000);
            const now = last('pull', `${d.repo}#${n}`);
            if (now?.state === 'merged' && now.head === candidate && typeof now.merge === 'string') return now.merge;
            throw e;
          });
        }
        // GitHub refuses to merge a head that moved; one merged by somebody else is looked at here
        if (p.head !== candidate) throw new Error(`#${n} was merged with another version, ${String(p.head).slice(0, 7)}`);
        return p.merge;
      }
      case 'trigger':
        // The merge starts the deploy by itself. It is only waited for, also in a second try and after a restart: starting one from
        // here could deploy twice. When none comes, the stage fails and a person decides.
        return until(stage, `runs:${d.repo}`, () => (deploy(version(left)) ? 'the merge started it' : undefined));
      case 'build':
        return until(stage, `runs:${d.repo}`, () => {
          const state = deploy(version(left));
          if (state === 'red' || state === 'cancelled') throw new Error(`the deploy ended ${state}`);
          return state === 'green' ? 'green' : undefined;
        });
      default:
        return until(stage, `site:${d.env}`, () => (last('build', d.env)?.sha === version(left) ? `${d.env} runs ${version(left).slice(0, 7)}` : undefined));
    }
  };
}
