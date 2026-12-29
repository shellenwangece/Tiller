// The urgent lane (user, 2026-12-28): no runner is kept for it. While a P0 run of the check waits for a machine, the runs
// that only queue step behind it, and one running run that loses least is stopped, unless a machine is about to be free.
// What was stopped runs again as soon as no P0 job waits. Nothing else is stopped.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Log } from '../contract/ports.ts';
import type { GithubWrites } from '../effects/github.ts';

/** A job this close to its usual end is waited for. */
const SOON_MS = 60_000;
/** A stopped run needs about this long to give its machines back: no second one meanwhile. */
const STOPPING_MS = 90_000;
/** Minutes a job usually takes. */
const USUAL: Record<string, number> = { 'Pick runner': 1, Typecheck: 10, 'DB tests': 12, Tests: 20, 'Tests (affected)': 10 };

type Run = { id: number; name: string; event: string; status: string; conclusion: string | null; head_branch: string; display_title: string; created_at: string; head_commit?: { message?: string } };
type Job = { name: string; status: string; conclusion: string | null; labels: string[]; runner_name: string | null; started_at: string | null; completed_at: string | null };
type Runner = { name: string; status: string; busy: boolean; labels: { name: string }[] };
type State = { stopped: { id: number; branch: string; event: string; at: string }[]; stoppedRunningAt?: number };

export class P0Lane {
  constructor(private readonly o: { log: Log; github: Pick<GithubWrites, 'read' | 'cancel' | 'rerun'>; repo: () => string | undefined; file: string; say: (line: string) => void; now?: () => number }) {}

  private load(): State {
    try {
      return JSON.parse(readFileSync(this.o.file, 'utf8')) as State;
    } catch {
      return { stopped: [] };
    }
  }

  /** `P0`, `P1`… of the card behind a branch; a pull request without a card counts as P2. */
  private priority(branch: string): string {
    const r = this.o.log.one(`SELECT f.value AS v FROM card_pull c JOIN field f ON f.card = c.card AND f.name = 'priority' WHERE c.branch = ? ORDER BY f.value LIMIT 1`, branch);
    return String(r?.v ?? 'P2');
  }

  async round(): Promise<void> {
    const repo = this.o.repo();
    if (!repo) return;
    const now = (this.o.now ?? Date.now)();
    const state = this.load();
    const read = <T>(path: string) => this.o.github.read(repo, path) as Promise<T>;
    const listed = await Promise.all(['queued', 'in_progress'].map((s) => read<{ workflow_runs: Run[] }>(`/actions/runs?status=${s}&per_page=60`)));
    const runs = listed.flatMap((l) => l.workflow_runs).filter((r) => r.name === 'CI');
    // a red dev: the next runs of dev carry the repair
    const dev = await read<{ workflow_runs: Run[] }>('/actions/workflows/ci.yml/runs?branch=dev&event=push&status=completed&per_page=20');
    const last = dev.workflow_runs.find((r) => r.conclusion === 'success' || r.conclusion === 'failure');
    let red = last?.conclusion === 'failure';
    const urgent = (r: Run) => `${r.display_title} ${r.head_commit?.message ?? ''}`.includes('[P0]') || r.head_branch.startsWith('hotfix/')
      || (r.head_branch === 'dev' ? red && r.event === 'push' : this.priority(r.head_branch) === 'P0');
    const jobs = new Map<number, Job[]>();
    const jobsOf = async (r: Run) => jobs.get(r.id) ?? (jobs.set(r.id, (await read<{ jobs: Job[] }>(`/actions/runs/${r.id}/jobs?per_page=30`)).jobs), jobs.get(r.id)!);

    // a newer run whose checks have passed ends the red, though the whole run is not over (its image is still to be built)
    for (const r of runs.filter((r) => red && r.head_branch === 'dev' && r.event === 'push' && r.status === 'in_progress' && r.created_at > (last as Run).created_at))
      if ((await jobsOf(r)).some((j) => j.name === 'Check and test' && j.conclusion === 'success')) red = false;
    let waiting: Job | undefined;
    for (const r of runs.filter(urgent)) waiting ??= (await jobsOf(r)).find((j) => j.status === 'queued' && j.name in USUAL && j.labels.includes('self-hosted'));
    if (!waiting) return this.restore(repo, state, runs);

    const runners = (await read<{ runners: Runner[] }>('/actions/runners?per_page=100')).runners;
    const able = new Set(runners.filter((n) => n.status === 'online' && waiting!.labels.every((l) => n.labels.some((x) => x.name === l))).map((n) => n.name));
    if (!able.size || runners.some((n) => able.has(n.name) && !n.busy)) return this.save(state);

    const others = runs.filter((r) => !urgent(r) && r.head_branch !== 'main' && !r.head_branch.startsWith('release/'));
    for (const r of others) await jobsOf(r);
    const running = (r: Run) => (jobs.get(r.id) ?? []).filter((j) => j.status === 'in_progress');
    const stop = async (r: Run) => {
      await this.o.github.cancel(repo, r.id);
      state.stopped.push({ id: r.id, branch: r.head_branch, event: r.event, at: r.created_at });
      // kept at once: a later call that fails, or a restart, would lose it and it would never run again
      this.save(state);
    };
    // those that only queue lose nothing by standing behind
    for (const r of others.filter((r) => !running(r).length)) await stop(r);

    const took = (j: Job) => now - Date.parse(j.started_at ?? new Date(now).toISOString());
    const onAble = [...jobs.values()].flat().filter((j) => j.status === 'in_progress' && able.has(j.runner_name ?? ''));
    const left = (j: Job) => (USUAL[j.name] ?? 15) * 60_000 - took(j);
    const soon = onAble.some((j) => left(j) <= SOON_MS && left(j) > -SOON_MS);
    if (!soon && now - (state.stoppedRunningAt ?? 0) > STOPPING_MS) {
      // the lowest priority first, then the least time thrown away (a cancel stops the whole run)
      const loses = (r: Run) => running(r).reduce((sum, j) => sum + took(j), 0);
      const victim = others.filter((r) => running(r).some((j) => able.has(j.runner_name ?? '')))
        .map((r) => ({ r, p: this.priority(r.head_branch), lost: loses(r) })).sort((a, b) => b.p.localeCompare(a.p) || a.lost - b.lost)[0];
      if (victim) {
        await stop(victim.r);
        state.stoppedRunningAt = now;
        this.o.say(`P0 lane: stopped run ${victim.r.id} (${victim.r.head_branch}, ${victim.p}, ${Math.round(victim.lost / 60_000)} min run) for a waiting ${waiting.name}`);
      }
    }
    this.save(state);
  }

  /** No P0 job waits: what was stopped queues again, unless a newer run of its branch has taken its place. */
  private async restore(repo: string, state: State, live: Run[]): Promise<void> {
    const left: State['stopped'] = [];
    for (const s of state.stopped) {
      if (live.some((r) => r.id !== s.id && r.head_branch === s.branch && r.event === s.event && r.created_at > s.at)) continue;
      try {
        await this.o.github.rerun(repo, s.id);
      } catch (e) {
        // not yet ended after the cancel: again next round, for an hour
        if (Date.now() - Date.parse(s.at) < 6 * 3_600_000) left.push(s);
        this.o.say(`P0 lane: run ${s.id} not repeated: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    state.stopped = left;
    this.save(state);
  }

  private save(state: State): void {
    writeFileSync(this.o.file, JSON.stringify(state));
  }
}
