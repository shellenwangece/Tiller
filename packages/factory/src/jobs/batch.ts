// Pull requests that wait for a machine are checked together (user, 2026-12-28): up to five, each merged onto the base in a
// branch of its own, one run of the check for all. Green: each is squashed in. Red: the log names the failing files and the
// one that changed them goes back to a run of its own; when the log names none of them, all do. Nothing waits to fill a
// batch. Only what needs nothing but its checks goes in: no hold, no conflict, no review still owed, no migration.
// Review comes before the check (user, 2026-12-28): while a review is owed the run is stopped, and it runs again once the
// review is there. No fixed number of batches: the next is opened when every job of the open ones has a machine.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Log } from '../contract/ports.ts';
import type { GithubWrites } from '../effects/github.ts';

const AT_MOST = 5;

type Run = { id: number; name: string; event: string; status: string; conclusion: string | null; head_branch: string; head_sha: string };
type Member = { n: number; head: string; run: number; files: string[] };
type Batch = { branch: string; pull: number; sha: string; members: Member[] };
/** `alone`: heads that were in a red batch, or did not fit into one. `held`: runs stopped until the review is there. */
type State = { batches: Batch[]; alone: string[]; held: { n: number; head: string; run: number }[] };
type Github = Pick<GithubWrites, 'read' | 'cancel' | 'rerun' | 'squash' | 'branch' | 'mergeInto' | 'openPull' | 'closePull' | 'logs' | 'drop'>;

/** The files a failed log points at: a test that failed, or a type error. */
const failedFiles = (log: string): string[] => [...new Set([...log.matchAll(/(?:FAIL\s+|##\[error\])((?:src|scripts|e2e|prisma)\/[^\s:(>]+\.[a-z]+)|\b((?:src|scripts)\/[^\s:(]+\.tsx?)\(\d+,\d+\): error/g)].map((m) => (m[1] ?? m[2]) as string))];

const stem = (path: string): string => (path.split('/').pop() ?? path).replace(/(\.test|\.spec)?\.[a-z]+$/, '');

/** Who of a red batch is at fault: those that changed a failing file or what it is named after; the newest of them. */
function atFault(members: Member[], failed: string[]): Member[] {
  const hit = members.filter((m) => m.files.some((f) => failed.some((x) => x === f || stem(x) === stem(f))));
  return hit.length ? [hit.reduce((a, b) => (b.n > a.n ? b : a))] : members;
}

export class Batches {
  constructor(private readonly o: { log: Log; github: Github; repo: () => string | undefined; base: () => string; file: string; say: (line: string) => void; dry: boolean; reviews: () => boolean }) {}

  private load(): State {
    try {
      const { batch, ...s } = JSON.parse(readFileSync(this.o.file, 'utf8')) as Partial<State> & { batch?: Batch };
      return { alone: [], held: [], ...s, batches: s.batches ?? (batch ? [batch] : []) };
    } catch {
      return { batches: [], alone: [], held: [] };
    }
  }
  private save(s: State): void {
    s.alone = s.alone.slice(-200);
    writeFileSync(this.o.file, JSON.stringify(s));
  }

  async round(): Promise<void> {
    const repo = this.o.repo();
    if (!repo) return;
    const s = this.load();
    if (!this.o.dry) await this.reviewFirst(repo, s);
    let waiting = false;
    for (const b of [...s.batches]) waiting = (await this.look(repo, s, b)) || waiting;
    if (!waiting) await this.gather(repo, s);
  }

  private async queuedRuns(repo: string): Promise<Run[]> {
    const { workflow_runs } = (await this.o.github.read(repo, '/actions/runs?status=queued&event=pull_request&per_page=60')) as { workflow_runs: Run[] };
    return workflow_runs.filter((r) => r.name === 'CI' && !r.head_branch.startsWith('batch/'));
  }

  /** A run whose pull request still owes a review is stopped; once the review is there it runs again. P0 does not wait. */
  private async reviewFirst(repo: string, s: State): Promise<void> {
    const { github, log, say } = this.o;
    const pulls = log.all(`SELECT p.ref, p.head, e.data -> 'needs' AS needs, e.data ->> 'p0' AS p0 FROM pull p JOIN event e ON e.pos = p.pos
      WHERE p.repo = ? AND p.state = 'open' AND e.data ->> 'base' = ?`, repo, this.o.base()).map((p) => ({
      n: Number(/#(\d+)$/.exec(String(p.ref))?.[1]), head: String(p.head), owes: !!(JSON.parse(String(p.needs ?? '[]')) as string[] | null)?.some((x) => x !== 'blank_shop'), p0: !!Number(p.p0 ?? 0),
    }));
    for (const h of [...s.held]) {
      const p = pulls.find((x) => x.n === h.n);
      if (p && p.head === h.head && p.owes) continue;
      if (p && p.head === h.head) {
        try {
          await github.rerun(repo, h.run);
          say(`review done: #${h.n} is checked now`);
        } catch (e) {
          say(`review done: run ${h.run} of #${h.n} not repeated: ${String(e)}`);
          continue;
        }
      }
      s.held = s.held.filter((x) => x !== h);
      this.save(s);
    }
    if (!this.o.reviews()) return;
    for (const run of await this.queuedRuns(repo)) {
      const p = pulls.find((x) => x.head === run.head_sha);
      if (!p?.owes || p.p0 || s.held.some((h) => h.run === run.id)) continue;
      try {
        await github.cancel(repo, run.id);
      } catch (e) {
        say(`review first: run ${run.id} not stopped: ${String(e)}`);
        continue;
      }
      s.held.push({ n: p.n, head: p.head, run: run.id });
      this.save(s);
      say(`review first: #${p.n} is checked after its review`);
    }
  }

  private async gather(repo: string, s: State): Promise<void> {
    const { github } = this.o;
    const read = <T>(path: string) => github.read(repo, path) as Promise<T>;
    const queued = await this.queuedRuns(repo);
    if (queued.length < 2) return;
    // on a red base every batch is red: nothing is gathered until it is green again
    const last = (await read<{ workflow_runs: Run[] }>(`/actions/runs?branch=${this.o.base()}&event=push&status=completed&per_page=10`)).workflow_runs.find((r) => r.name === 'CI' && (r.conclusion === 'success' || r.conclusion === 'failure'));
    if (last?.conclusion === 'failure') return;
    const members: Member[] = [];
    // the P0 ones first, then the oldest
    const pulls = this.o.log.all(`SELECT p.ref, p.head, e.data -> 'held' AS held, e.data -> 'needs' AS needs, e.data ->> 'p0' AS p0, p.conflict FROM pull p JOIN event e ON e.pos = p.pos
      WHERE p.repo = ? AND p.state = 'open' AND e.data ->> 'base' = ? ORDER BY coalesce(e.data ->> 'p0', 0) DESC, cast(substr(p.ref, length(p.repo) + 2) AS INTEGER)`, repo, this.o.base());
    for (const p of pulls) {
      const head = String(p.head);
      const run = queued.find((r) => r.head_sha === head);
      const held = JSON.parse(String(p.held ?? '[]')) as string[];
      if (!run || s.alone.includes(head) || p.conflict || p.needs || held.some((h) => h !== 'checks_missing')) continue;
      const n = Number(/#(\d+)$/.exec(String(p.ref))?.[1]);
      const files = ((await read<{ files?: unknown }>(`/pulls/${n}/files?per_page=100`)) as unknown as { filename: string }[]).map((f) => f.filename);
      // a migration, and the check's own definition, are tried alone
      if (files.length >= 100 || files.some((f) => f.startsWith('prisma/migrations/') || f.startsWith('.github/'))) continue;
      members.push({ n, head, run: run.id, files });
      if (members.length === AT_MOST) break;
    }
    if (members.length < 2) return;
    if (this.o.dry) return this.o.say(`batch (dry): would check together ${members.map((m) => `#${m.n}`).join(' ')}`);

    const branch = `batch/${members.map((m) => m.n).join('-')}`;
    let sha = await github.branch(repo, branch, this.o.base());
    const inside: Member[] = [];
    for (const m of members) {
      const merged = await github.mergeInto(repo, branch, m.head);
      if (merged) {
        sha = merged;
        inside.push(m);
      }
    }
    if (inside.length < 2) return github.drop(repo, branch);
    const pull = await github.openPull(repo, branch, this.o.base(), `batch: ${inside.map((m) => `#${m.n}`).join(' ')}`, 'One run of the check for these pull requests (Tiller). Not merged itself.');
    s.batches.push({ branch, pull, sha, members: inside });
    this.save(s);
    for (const m of inside) await github.cancel(repo, m.run).catch((e: unknown) => this.o.say(`batch: run ${m.run} not stopped: ${String(e)}`));
    this.o.say(`batch: #${pull} checks ${inside.map((m) => `#${m.n}`).join(' ')} together`);
  }

  /** True: a job of this batch still waits for a machine. */
  private async look(repo: string, s: State, b: Batch): Promise<boolean> {
    const { github } = this.o;
    const read = <T>(path: string) => github.read(repo, path) as Promise<T>;
    const run = (await read<{ workflow_runs: Run[] }>(`/actions/runs?head_sha=${b.sha}&event=pull_request&per_page=10`)).workflow_runs.find((r) => r.name === 'CI');
    if (!run) return true;
    if (run.status !== 'completed') return (await read<{ jobs: { status: string }[] }>(`/actions/runs/${run.id}/jobs?per_page=30`)).jobs.some((j) => j.status === 'queued');
    const still = async (m: Member): Promise<boolean> => {
      const p = await read<{ state: string; head: { sha: string }; labels: { name: string }[] }>(`/pulls/${m.n}`);
      return p.state === 'open' && p.head.sha === m.head && !p.labels.some((l) => l.name.toLowerCase() === 'hold');
    };
    const alone = async (m: Member) => {
      s.alone.push(m.head);
      if (await still(m)) await github.rerun(repo, m.run).catch((e: unknown) => this.o.say(`batch: run ${m.run} not repeated: ${String(e)}`));
    };
    if (run.conclusion === 'success') {
      for (const m of b.members) {
        if (!(await still(m))) continue;
        try {
          await github.squash(repo, m.n, m.head);
          this.o.say(`batch: #${m.n} merged`);
        } catch (e) {
          this.o.say(`batch: #${m.n} not merged: ${String(e)}`);
          await alone(m);
        }
      }
    } else if (run.conclusion === 'failure') {
      const fault = atFault(b.members, failedFiles(await github.logs(repo, run.id)));
      this.o.say(`batch: #${b.pull} is red, ${fault.map((m) => `#${m.n}`).join(' ')} checked alone`);
      // the others are gathered again by the next round
      for (const m of b.members) {
        if (fault.includes(m)) await alone(m);
        else if (await still(m)) await github.rerun(repo, m.run).catch((e: unknown) => this.o.say(`batch: run ${m.run} not repeated: ${String(e)}`));
      }
    } else {
      // stopped from outside: everyone goes back to its own run
      for (const m of b.members) await alone(m);
    }
    await github.closePull(repo, b.pull);
    await github.drop(repo, b.branch);
    s.batches = s.batches.filter((x) => x !== b);
    this.save(s);
    return false;
  }
}
