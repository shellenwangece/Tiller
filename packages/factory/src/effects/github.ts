// What Tiller changes on GitHub: it starts a workflow, repeats a run, merges finished work and a release, and writes a review on a pull request. Tests hand in a
// `fetch` of their own; nothing here runs unless the effects are live.
import { Unsure } from '../contract/ports.ts';
import { run as realRun, must, type Run } from './run.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Fetch =(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
const API = 'https://api.github.com';
const LIMIT_MS = 30_000;

export class GithubWrites {
  constructor(private readonly o: { fetch?: Fetch; token?: () => Promise<string>; run?: Run } = {}) {}

  /** The login of `gh` on this machine, never kept. */
  private async ask(method: Method,repo: string, path: string, body?: object): Promise<{ status: number; body: Record<string, unknown> }> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`not a repository: ${repo}`);
    const token = await (this.o.token ?? (() => must(this.o.run ?? realRun, 'gh', ['auth', 'token'])))();
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
    try {
      const r = await (this.o.fetch ?? fetch)(`${API}/repos/${repo}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(method === 'GET' ? 3 * LIMIT_MS : LIMIT_MS) });
      const text = await r.text();
      return { status: r.status, body: (text ? (JSON.parse(text) as Record<string, unknown>) : {}) };
    } catch (e) {
      // a change that was sent and not answered may have happened all the same
      throw method === 'GET' ? e : new Unsure(`GitHub did not answer: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  private async done(what: string, method: Method,repo: string, path: string, body?: object): Promise<Record<string, unknown>> {
    // a read changes nothing: one that was given up or never got through (this process was busy, GitHub was slow) is asked once more
    const r = await this.ask(method, repo, path, body).catch((e: unknown) => {
      if (method !== 'GET' || !['TimeoutError', 'TypeError'].includes((e as Error).name)) throw e;
      return this.ask(method, repo, path, body);
    });
    if (r.status < 300) return r.body;
    const said = `${what}: GitHub answered ${r.status}${typeof r.body.message === 'string' ? `, ${r.body.message.slice(0, 200)}` : ''}`;
    // a server error may come after the change was applied: only a refusal is a no
    throw method !== 'GET' && r.status >= 500 ? new Unsure(said) : new Error(said);
  }

  /**
   * Never on `main`: a push to it deploys production by itself, and nothing here may deploy it a second time. Only the way
   * back (`back`) may run there: it puts an older build into production, and a product may allow that from `main` alone.
   */
  async dispatch(repo: string, workflow: string, ref: string, inputs: Record<string, string>, o: { back?: boolean } = {}): Promise<void> {
    if (!o.back && /^(refs\/heads\/)?(main|master)$/.test(ref)) throw new Error(`nothing is started on ${ref}`);
    await this.done(`start of ${workflow}`, 'POST', repo, `/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { ref, inputs });
  }
  /** The urgent lane (jobs/p0-lane.ts): it reads the queue, stops a run and lets it run again. */
  async read(repo: string, path: string): Promise<Record<string, unknown>> {
    return this.done('read', 'GET', repo, path);
  }
  async cancel(repo: string, id: number): Promise<void> {
    await this.done(`cancel of ${id}`, 'POST', repo, `/actions/runs/${id}/cancel`);
  }
  async rerun(repo: string, id: number): Promise<void> {
    await this.done(`repeat of ${id}`, 'POST', repo, `/actions/runs/${id}/rerun-failed-jobs`);
  }
  /** A batch of pull requests checked together (jobs/batch.ts): a branch off the base, each head merged into it. */
  async branch(repo: string, branch: string, base: string): Promise<string> {
    if (!branch.startsWith('batch/')) throw new Error(`not a batch branch: ${branch}`);
    const from = (await this.done('base', 'GET', repo, `/git/ref/heads/${base}`)) as { object: { sha: string } };
    await this.ask('DELETE', repo, `/git/refs/heads/${branch}`);
    await this.done(`branch ${branch}`, 'POST', repo, '/git/refs', { ref: `refs/heads/${branch}`, sha: from.object.sha });
    return from.object.sha;
  }
  /** Empty when it does not fit (a conflict). */
  async mergeInto(repo: string, branch: string, sha: string): Promise<string> {
    if (!branch.startsWith('batch/')) throw new Error(`not a batch branch: ${branch}`);
    const r = await this.ask('POST', repo, '/merges', { base: branch, head: sha });
    return r.status === 201 ? String(r.body.sha) : '';
  }
  /** Labelled `hold` at once, so that nothing merges it. */
  async openPull(repo: string, head: string, base: string, title: string, body: string): Promise<number> {
    const made = await this.done('batch pull request', 'POST', repo, '/pulls', { head, base, title, body });
    await this.done('hold label', 'POST', repo, `/issues/${Number(made.number)}/labels`, { labels: ['hold'] });
    return Number(made.number);
  }
  async closePull(repo: string, n: number): Promise<void> {
    await this.done(`close of #${n}`, 'PATCH', repo, `/pulls/${n}`, { state: 'closed' });
  }
  async drop(repo: string, branch: string): Promise<void> {
    if (!branch.startsWith('batch/')) throw new Error(`not a batch branch: ${branch}`);
    await this.ask('DELETE', repo, `/git/refs/heads/${branch}`);
  }
  /** The logs of the failed jobs of a run, as text. */
  async logs(repo: string, id: number): Promise<string> {
    return must(this.o.run ?? realRun, 'gh', ['run', 'view', String(id), '-R', repo, '--log-failed']);
  }
  /** `run`: `owner/name:id`. Only its failed jobs run again. */
  async repeat(run: string): Promise<void> {
    const [, repo = '', id = ''] = /^([\w.-]+\/[\w.-]+):(\d+)$/.exec(run) ?? [];
    if (!id) throw new Error(`not a run: ${run}`);
    await this.done(`repeat of ${run}`, 'POST', repo, `/actions/runs/${id}/rerun-failed-jobs`);
  }

  /** The branch holds this commit already. */
  async holds(repo: string, branch: string, sha: string): Promise<boolean> {
    const { status } = await this.done('compare', 'GET', repo, `/compare/${sha}...${encodeURIComponent(branch)}?per_page=1`);
    return status === 'ahead' || status === 'identical';
  }
  /** A pull request of exactly this commit into `base`: a branch of its own, since the test branch moves on. The one that is open already is used again. */
  async releasePull(repo: string, base: string, sha: string, body: string): Promise<number> {
    const branch = `release/${sha.slice(0, 7)}`;
    const made = await this.ask('POST', repo, '/git/refs', { ref: `refs/heads/${branch}`, sha });
    if (made.status >= 300) {
      const there = (await this.done(`branch ${branch}`, 'GET', repo, `/git/ref/heads/${branch}`)).object as { sha?: string } | undefined;
      if (there?.sha !== sha) throw new Error(`the branch ${branch} is another commit`);
    }
    const open = (await this.done('pull requests', 'GET', repo, `/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${repo.split('/')[0]}:${branch}`)}`)) as unknown as { number: number }[];
    const n = open[0]?.number ?? (await this.done('pull request', 'POST', repo, '/pulls', { base, head: branch, title: `Release ${sha.slice(0, 7)}`, body })).number;
    if (typeof n !== 'number') throw new Error('GitHub gave no number for the pull request');
    return n;
  }
  /** A finished piece of work goes into its base as one commit. Refused when the head moved. */
  async squash(repo: string, n: number, sha: string): Promise<string> {
    const r = await this.done(`merge of #${n}`, 'PUT', repo, `/pulls/${n}/merge`, { merge_method: 'squash', sha });
    if (typeof r.sha !== 'string') throw new Error(`merge of #${n}: no commit in the answer`);
    return r.sha;
  }
  /** A comment in the conversation of a pull request. */
  async comment(repo: string, n: number, body: string): Promise<void> {
    await this.done(`comment on #${n}`, 'POST', repo, `/issues/${n}/comments`, { body });
  }
  /** A comment with exactly this text was written since `since`. */
  async commented(repo: string, n: number, body: string, since: string): Promise<boolean> {
    const comments = (await this.done(`comments on #${n}`, 'GET', repo, `/issues/${n}/comments?per_page=100&since=${encodeURIComponent(since)}`)) as unknown as { body?: string }[];
    return comments.some((c) => c.body === body);
  }
  /** Only while it still is at `sha`, and never a branch others are merged into. */
  async dropBranch(repo: string, branch: string, sha: string): Promise<void> {
    if (/^(main|master|dev)$/.test(branch)) return;
    const path = branch.split('/').map(encodeURIComponent).join('/');
    const there = (await this.done(`branch ${branch}`, 'GET', repo, `/git/ref/heads/${path}`)).object as { sha?: string } | undefined;
    if (there?.sha === sha) await this.done(`delete of ${branch}`, 'DELETE', repo, `/git/refs/heads/${path}`);
  }
  /** With a merge commit, so that the branch holds the very commits that were tested. Refused when the head moved. */
  async merge(repo: string, n: number, sha: string): Promise<string> {
    const r = await this.done(`merge of #${n}`, 'PUT', repo, `/pulls/${n}/merge`, { merge_method: 'merge', sha });
    if (typeof r.sha !== 'string') throw new Error(`merge of #${n}: no commit in the answer`);
    return r.sha;
  }
}
