// why-long: one reader of one GitHub repository; its parts share the answers it remembers.
// Pull requests, workflow runs and runners as GitHub has them. One GraphQL question gives every open pull request with its
// checks, conflicts, labels and comments, so nothing is put together from answers of different moments. GraphQL has a
// limit of its own; runs and runners are read with ETags, where an unchanged answer is free.
import type { JobKind } from '@tiller/protocol/views';
import type { DataIn, EventIn } from '../contract/events.ts';
import { cardOf, ciKind } from './job-kind.ts';
import type { Heads } from './local.ts';
import type { Source } from './net.ts';
import { Refused } from './net.ts';
import { offSite, type Changed, type Risk, risksOf } from './risk.ts';
import { HOLD_LABELS, type OutsideSettings } from './settings.ts';
import type { Job } from './reader.ts';

const API = 'https://api.github.com';
type Automerge = NonNullable<OutsideSettings['github']['automerge']>;
type Check = { id?: string; __typename: 'CheckRun' | 'StatusContext'; name?: string; status?: string; conclusion?: string | null; startedAt?: string | null; completedAt?: string | null; steps?: { totalCount: number } | null; context?: string; state?: string; createdAt?: string };
type Comment = { databaseId: number; body: string; createdAt: string; author: { login: string } | null };
export type Pull = {
  number: number; title: string; isDraft: boolean; state: 'OPEN' | 'CLOSED' | 'MERGED'; headRefName: string; headRefOid: string; baseRefName: string;
  createdAt: string; updatedAt: string; mergedAt: string | null; closedAt: string | null; mergeCommit: { oid: string } | null;
  body?: string; isCrossRepository?: boolean;
  files?: { totalCount: number; nodes: { path: string }[] } | null;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'; labels?: { nodes: { name: string }[] }; comments?: { nodes: Comment[] };
  commits?: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: Check[] } } | null } }[] };
};
type Run = { id: number; run_attempt?: number; name?: string | null; path?: string; head_sha: string; head_branch?: string | null; display_title?: string | null; status: string; conclusion: string | null; created_at: string; run_started_at?: string | null; updated_at: string };

const BASIC = 'number title isDraft state headRefName headRefOid baseRefName createdAt updatedAt mergedAt closedAt mergeCommit{oid}';
/** Asked of ended pull requests only: a merge that changes nothing the test site runs does not wait for it. */
const FILES = 'files(first:100){totalCount nodes{path}}';
// What is asked inside a list inside a list counts for every place it could take: one more level here cost 60 points a time and
// used up the limit of all workers (12-23 04:09). A new field that is a list: measure `cost` first.
const FULL = `${BASIC} body mergeable isCrossRepository labels(first:20){nodes{name}} comments(last:60){nodes{databaseId body createdAt author{login}}}
 commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{id name status conclusion startedAt completedAt} ... on StatusContext{context state createdAt}}}}}}}`;
const NEWEST = 'orderBy:{field:UPDATED_AT,direction:DESC}';

const BAD = ['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'];
const REVIEW_LINE = /^write-time review:[ \t]*(.*)$/i;
/** A change of money also needs a try on an empty shop: this line in the body of the pull request, or a comment (`shopsOf`). */
const BLANK_SHOP = /^[ \t]*blank-shop:[ \t]*PASS\b/m;
const SHOP_LINE = /^blank-shop:[ \t]*(PASS|NOT OK) ([0-9a-f]{40})$/;
/** GitHub lists at most this many files of a comparison, and of a pull request 3000. */
const COMPARE_CAP = 300;
const FILE_PAGES = 30;
/** Checks that never come, and a merge that was due and did not happen, are told after this long. */
export const STUCK_MS = 40 * 60_000;
const WHOLE_MS = 300_000;
const ms = (t: string | null | undefined): number => (t ? Date.parse(t) || 0 : 0);
const iso = (t: string | null | undefined): { at?: string } => (ms(t) ? { at: new Date(ms(t)).toISOString() } : {});
/** The version GitHub gives a pull request or a run: when it last changed there. */
const rev = (t: string | null | undefined): { source_rev?: string } => (ms(t) ? { source_rev: new Date(ms(t)).toISOString() } : {});

type Checked = { checks: NonNullable<DataIn<'pull'>['checks']>; since: number; done: number };
/** A check that ran twice on a commit counts with its last run. `required`: green needs this one. */
export function checksOf(all: Check[], required?: string): Checked {
  const last = new Map<string, Check>();
  const start = (c: Check): number => ms(c.startedAt ?? c.createdAt);
  for (const c of [...all].sort((a, b) => start(a) - start(b))) last.set(c.name ?? c.context ?? '', c);
  const list = [...last.values()].map((c) => {
    const running = c.__typename === 'CheckRun' ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED';
    const word = running ? '' : (c.conclusion ?? c.state ?? '');
    // a job that no machine ever took has no steps: nothing was tried, so nothing failed
    const untried = c.__typename === 'CheckRun' && c.steps?.totalCount === 0 && [...BAD, 'CANCELLED'].includes(word);
    return { name: c.name ?? c.context, running, word, untried };
  });
  const checks = (): Checked['checks'] => {
    if (list.some((c) => BAD.includes(c.word) && !c.untried)) return 'red';
    if (list.some((c) => c.running)) return 'running';
    if (list.some((c) => c.untried)) return 'no_machine';
    if (!list.length || list.some((c) => c.word === 'CANCELLED') || (required && !list.some((c) => c.name === required && c.word === 'SUCCESS'))) return 'none';
    return 'green';
  };
  return { checks: checks(), since: Math.max(0, ...all.map(start)), done: Math.max(0, ...all.map((c) => ms(c.completedAt ?? c.createdAt))) };
}

type Review = { id: number; at: string; by: string; ok: boolean; sha: string; text: string };
/** The reviews by the logins that may give one, oldest first. Anything but a clean `OK <commit>` refuses. */
export function reviewsOf(comments: Comment[], logins: string[]): Review[] {
  return comments.flatMap((c) => {
    const said = REVIEW_LINE.exec(c.body.split(/\r?\n/)[0]?.trimEnd() ?? '')?.[1];
    if (said === undefined || !c.author || !logins.includes(c.author.login)) return [];
    const sha = /\b[0-9a-f]{7,40}\b/.exec(said)?.[0] ?? '';
    return [{ id: c.databaseId, at: c.createdAt, by: c.author.login, ok: /^OK [0-9a-f]{40}$/.test(said), sha, text: c.body.slice(0, 20_000) }];
  }).sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** The results of the empty shop written as a comment, oldest first. Only a whole first line counts. */
function shopsOf(comments: Comment[], logins: string[]): Review[] {
  return comments.flatMap((c) => {
    const said = SHOP_LINE.exec(c.body.split(/\r?\n/)[0]?.trimEnd() ?? '');
    if (!said || !c.author || !logins.includes(c.author.login)) return [];
    return [{ id: c.databaseId, at: c.createdAt, by: c.author.login, ok: said[1] === 'PASS', sha: said[2] as string, text: c.body.slice(0, 20_000) }];
  }).sort((a, b) => (a.at < b.at ? -1 : 1));
}

/**
 * What the log gets as reviews of a head. The newest one decides there, so a refusal of one kind stands until the same kind
 * passes: a later OK of the other kind carries it on, with its text for the builder. A pass of the shop alone is no review.
 */
function recorded(reviews: Review[], shops: Review[]): Review[] {
  const last = new Map<string, Review>();
  return [...reviews.map((r) => ({ r, shop: false })), ...shops.map((r) => ({ r, shop: true }))]
    .sort((a, b) => (a.r.at < b.r.at ? -1 : a.r.at > b.r.at ? 1 : a.r.id - b.r.id))
    .flatMap(({ r, shop }) => {
      const other = last.get(`${!shop} ${r.sha}`);
      const before = last.get(`${shop} ${r.sha}`);
      last.set(`${shop} ${r.sha}`, r);
      const stands = r.ok && other && !other.ok ? other : undefined;
      // a pass of the shop says something only where it lifts its own refusal of a head that has a review
      if (shop && r.ok && !(before && !before.ok && other)) return [];
      return [stands ? { ...r, ok: false, text: stands.text } : r];
    });
}

const STATE: Record<string, DataIn<'run'>['state']> = { success: 'green', failure: 'red', timed_out: 'red', startup_failure: 'red', cancelled: 'cancelled', stale: 'cancelled', skipped: 'cancelled', neutral: 'cancelled' };
export function whatRuns(workflow: string): DataIn<'run'>['what'] {
  const w = workflow.toLowerCase();
  if (/e2e|nightly/.test(w)) return 'e2e';
  if (/deploy|release|publish/.test(w)) return 'deploy';
  return /^ci$|check|test|lint|type/.test(w) ? 'check' : 'other';
}

type OwnWork = (heads: ReadonlyMap<string, string[]>, merged: (commits: string[]) => Promise<ReadonlySet<string>>) => Promise<Map<string, string>>;

/** The step of a job that builds the image a site is deployed with. */
const IMAGE_STEP = /^build (test )?image$/i;

/** Branches others are merged into. */
const BASES: ReadonlySet<string> = new Set(['main', 'master', 'dev', 'HEAD']);

/** Not so when GitHub did not list every file. */
const allOffSite = (p: Pull): boolean => !!p.files && p.files.totalCount === p.files.nodes.length && offSite(p.files.nodes.map((f) => f.path));

export class Github {
  /** The last word on conflicts for a head on its base: GitHub forgets it now and then and works it out again. */
  private readonly conflicts = new Map<string, boolean>();
  private readonly firstSeen = new Map<string, number>();
  private readonly untaken = new Map<string, boolean>();
  /** By check run: did any step of it run? */
  private readonly steps = new Map<string, { totalCount: number }>();
  private readonly reviewed = new Map<string, boolean>();
  /** By `number head`: why the change needs a review. */
  private readonly risky = new Map<string, Risk[]>();
  /** Commits that reached the base, by a merge or squashed. That never changes; a commit that did not is asked for again after each merge. */
  private readonly landed = new Set<string>();
  private readonly notYet = new Set<string>();
  /** Heads of branches without a card whose content is not in the base; not looked at again. */
  private readonly apart = new Set<string>();
  private busy = true;
  /** Something changed since the last whole question, or GitHub had not worked out the conflicts yet. */
  private news = true;
  private askedAt = 0;

  constructor(readonly repo: string, private readonly o: { api: Source; graph: Source; since: string; automerge?: Automerge; now?: () => number }) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  private rest<T>(path: string): Promise<T> {
    return this.o.api.json<T>({ url: `${API}/repos/${this.repo}${path}` });
  }
  private async query<T>(fields: string, top = ''): Promise<T> {
    const [owner, name] = this.repo.split('/');
    const body = JSON.stringify({ query: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields || 'id'}} ${top} rateLimit{cost}}`, variables: { owner, name } });
    const r = await this.o.graph.json<{ data?: { repository?: T | null; rateLimit?: { cost: number } }; errors?: { type?: string }[] }>({ url: `${API}/graphql`, body });
    if (r.errors?.some((e) => e.type?.startsWith('RATE_LIMIT'))) this.o.graph.pause(600_000);
    if (r.data?.rateLimit) this.o.graph.cost(r.data.rateLimit.cost);
    if (!r.data?.repository) throw new Refused(`github: ${r.errors?.[0]?.type ?? 'no data'}`);
    return (top ? r.data : r.data.repository) as T;
  }

  /** Did a machine take the checks that failed? Asked once for each, and only for these. */
  private async askSteps(checks: Check[]): Promise<void> {
    const failed = checks.filter((c) => c.id && [...BAD, 'CANCELLED'].includes(c.conclusion ?? ''));
    const ids = failed.map((c) => c.id as string).filter((id) => !this.steps.has(id));
    for (let i = 0; i < ids.length; i += 90) {
      const { nodes } = await this.query<{ nodes: ({ id: string; steps?: { totalCount: number } } | null)[] }>('', `nodes(ids:${JSON.stringify(ids.slice(i, i + 90))}){id ... on CheckRun{steps(first:1){totalCount}}}`);
      for (const n of nodes) if (n?.steps) this.steps.set(n.id, n.steps);
    }
    for (const c of failed) c.steps = this.steps.get(c.id as string) ?? null;
  }

  /**
   * Every open pull request, and those that ended since the last complete read. The whole question costs points, so it is asked
   * only when the list or the runs changed, which GitHub tells for nothing, and every five minutes.
   */
  async pulls(): Promise<EventIn[]> {
    const list = await this.o.api.get({ url: `${API}/repos/${this.repo}/pulls?state=all&sort=updated&direction=desc&per_page=30` });
    if (list.same && !this.news && this.now() - this.askedAt < WHOLE_MS) return [];
    this.news = true; // until all of it was read
    type Page = { nodes: Pull[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
    const started = new Date(this.now() - 300_000).toISOString();
    const ended = (after = ''): string => `done:pullRequests(states:[MERGED,CLOSED],first:50,${after}${NEWEST}){nodes{${BASIC} ${FILES}} pageInfo{hasNextPage endCursor}}`;
    const r = await this.query<{ open: { nodes: Pull[] }; done: Page }>(`open:pullRequests(states:OPEN,first:60,${NEWEST}){nodes{${FULL}}} ${ended()}`);
    const done = [...r.done.nodes];
    for (let page = r.done; page.pageInfo.hasNextPage && (done.at(-1)?.updatedAt ?? '') > this.o.since && done.length < 2000; ) {
      page = (await this.query<{ done: Page }>(ended(`after:"${page.pageInfo.endCursor}",`))).done;
      done.push(...page.nodes);
    }
    this.busy = r.open.nodes.length > 0;
    const out = await this.events([...done.reverse(), ...r.open.nodes]);
    this.o.since = started;
    this.askedAt = this.now();
    this.news = r.open.nodes.some((p) => p.mergeable === 'UNKNOWN');
    return out;
  }

  /** One pull request by number, or those of one branch, now. Waits until GitHub knows about conflicts. */
  async pull(which: string): Promise<EventIn[]> {
    const n = /^#(\d+)$/.exec(which)?.[1];
    const read = async (): Promise<Pull[]> => {
      if (n) return [(await this.query<{ one: Pull }>(`one:pullRequest(number:${n}){${FULL} ${FILES}}`)).one];
      return (await this.query<{ of: { nodes: Pull[] } }>(`of:pullRequests(headRefName:${JSON.stringify(which.slice(1))},first:10,${NEWEST}){nodes{${FULL} ${FILES}}}`)).of.nodes.reverse();
    };
    let found = await read();
    for (let i = 0; i < 4 && found.some((p) => p.state === 'OPEN' && p.mergeable === 'UNKNOWN'); i++) {
      await new Promise((r) => setTimeout(r, 1500));
      found = await read();
    }
    return this.events(found);
  }

  private async events(pulls: Pull[]): Promise<EventIn[]> {
    const out: EventIn[] = [];
    const checksIn = (p: Pull): Check[] => p.commits?.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [];
    await this.askSteps(pulls.filter((p) => p.state === 'OPEN').flatMap(checksIn));
    for (const p of pulls) {
      const ref = `${this.repo}#${p.number}`;
      const base = { repo: this.repo, head: p.headRefOid, base: p.baseRefName, branch: p.headRefName, title: p.title, cards: [] };
      const version = rev(p.updatedAt);
      if (p.state !== 'OPEN') {
        const merged = p.state === 'MERGED';
        if (merged && !this.landed.has(p.headRefOid)) {
          this.landed.add(p.headRefOid);
          this.notYet.clear();
        }
        out.push({ kind: 'pull', ref, ...version, ...iso(merged ? p.mergedAt : p.closedAt), data: { ...base, state: merged ? 'merged' : 'closed', ...(p.mergeCommit ? { merge: p.mergeCommit.oid } : {}), ...(merged && allOffSite(p) ? { off_site: true } : {}) } });
        continue;
      }
      const auto = this.o.automerge?.repo === this.repo && this.o.automerge.base === p.baseRefName ? this.o.automerge : undefined;
      const checked = checksOf(checksIn(p), auto?.check);
      const key = `${ref} ${p.headRefOid} ${p.baseRefName}`;
      if (p.mergeable && p.mergeable !== 'UNKNOWN') this.conflicts.set(key, p.mergeable === 'CONFLICTING');
      const reviews = reviewsOf(p.comments?.nodes ?? [], this.o.automerge?.review_logins ?? []);
      const shops = shopsOf(p.comments?.nodes ?? [], this.o.automerge?.review_logins ?? []);
      const { held, ready } = auto ? await this.held(auto, p, checked, reviews, shops, key) : this.otherHeld(p, checked, key);
      // at once, beside the checks: not for a draft, nor a head that has to change anyway because of a conflict
      const needs = auto && !p.isDraft && !this.conflicts.get(key) ? await this.needs(auto, p, reviews, shops) : [];
      const p0 = (p.labels?.nodes ?? []).some((l) => l.name.toLowerCase() === 'p0');
      out.push({ kind: 'pull', ref, ...version, data: { ...base, state: p.isDraft ? 'draft' : 'open', checks: checked.checks, conflict: this.conflicts.get(key) ?? false, held, ...(needs.length ? { needs } : {}), ...(ready ? { ready } : {}), ...(p0 ? { p0 } : {}), ...(p.isCrossRepository ? { fork: true } : {}) } });
      for (const r of recorded(reviews, shops)) out.push({ kind: 'review', ref, ...iso(r.at), src: `github:comment:${r.id}`, data: { head: p.headRefOid.startsWith(r.sha) ? p.headRefOid : r.sha, ok: r.ok, text: r.text, by: r.by } });
    }
    return out;
  }

  /**
   * Outside `automerge`: in another repository a green pull request without conflict or hold label is ready for that
   * repository's rule. The last word on conflicts counts, so that a question does not come and go while GitHub works it out.
   */
  private otherHeld(p: Pull, c: Checked, key: string): { held: string[]; ready: boolean } {
    if (this.o.automerge?.repo === this.repo) return { held: p.isDraft ? ['draft'] : [], ready: false };
    const stop = (this.o.automerge?.hold_labels ?? HOLD_LABELS).map((l) => l.toLowerCase());
    const held = [...(p.isDraft ? ['draft'] : []), ...((p.labels?.nodes ?? []).some((l) => stop.includes(l.name.toLowerCase())) ? ['hold_label'] : [])];
    return { held, ready: !held.length && c.checks === 'green' && this.conflicts.get(key) === false };
  }

  /** Why it is not merged. Nothing held and not ready: checks run, or something is not known yet. */
  private async held(a: Automerge, p: Pull, c: Checked, reviews: Review[], shops: Review[], key: string): Promise<{ held: string[]; ready: boolean }> {
    const out: string[] = [];
    const labels = (p.labels?.nodes ?? []).map((l) => l.name.toLowerCase());
    if (!this.firstSeen.has(key)) this.firstSeen.set(key, this.now());
    if (p.isDraft) out.push('draft');
    if (a.hold_labels.some((l) => labels.includes(l.toLowerCase()))) out.push('hold_label');
    if (this.conflicts.get(key)) out.push('not_clean');
    if (c.checks === 'red') out.push('checks_not_green');
    else if (c.checks !== 'green' && this.now() - Math.max(c.since, this.firstSeen.get(key) as number) >= STUCK_MS) out.push('checks_missing');
    if (out.length || c.checks !== 'green' || p.mergeable !== 'MERGEABLE') return { held: out, ready: false };
    try {
      const missing = await this.missing(a, p, reviews, shops);
      if (missing.length) return { held: [missing[0] === 'blank_shop' ? 'blank_shop_pass_missing' : 'review_missing'], ready: false };
    } catch {
      return { held: [], ready: false }; // what is not known is not merged
    }
    // a label taken off or a comment counts too: the merge gets its time after each
    return { held: this.now() - Math.max(c.done, ms(p.updatedAt)) >= STUCK_MS ? ['not_merged'] : [], ready: true };
  }

  /** Which of the two passes this head has not got, the empty shop first. */
  private async missing(a: Automerge, p: Pull, reviews: Review[], shops: Review[]): Promise<('blank_shop' | 'review')[]> {
    const passes = async (r: Review): Promise<boolean> => r.ok && (await this.covers(a.base, r.sha, p.headRefOid));
    const risks = await this.risks(p);
    const [last, shop] = [reviews.at(-1), shops.at(-1)];
    const out: ('blank_shop' | 'review')[] = [];
    // a comment of the shop says more than the line in the body: that line names no commit
    if (risks.includes('money') && !(shop ? await passes(shop) : BLANK_SHOP.test(p.body ?? ''))) out.push('blank_shop');
    // a review that was written counts, whatever the files: it may be a refusal
    if ((last !== undefined || risks.length > 0) && !(last && (await passes(last)))) out.push('review');
    return out;
  }

  /** What is missing and has no record for this head: that one has been answered, and its refusal is a builder's. */
  private async needs(a: Automerge, p: Pull, reviews: Review[], shops: Review[]): Promise<('blank_shop' | 'review')[]> {
    try {
      const said = (all: Review[]): boolean => all.some((r) => r.sha !== '' && p.headRefOid.startsWith(r.sha));
      return (await this.missing(a, p, reviews, shops)).filter((n) => !said(n === 'review' ? reviews : shops));
    } catch {
      return []; // asked again with the next reading
    }
  }

  private async risks(p: Pull): Promise<Risk[]> {
    const key = `${p.number} ${p.headRefOid}`;
    let known = this.risky.get(key);
    if (known === undefined) {
      const files: Changed[] = [];
      for (let page = 1; ; page++) {
        const some = await this.rest<Changed[]>(`/pulls/${p.number}/files?per_page=100&page=${page}`);
        files.push(...some);
        if (some.length < 100) break;
        if (page === FILE_PAGES) throw new Refused('github: more files than it lists');
      }
      this.risky.set(key, (known = risksOf(files)));
    }
    return known;
  }

  /** What a commit changes against the base, file by file. Undefined: too much to compare. */
  private async changeOf(base: string, sha: string): Promise<Map<string, Changed> | undefined> {
    const { files = [] } = await this.rest<{ files?: Changed[] }>(`/compare/${encodeURIComponent(base)}...${sha}`);
    return files.length >= COMPARE_CAP ? undefined : new Map(files.map((f) => [f.filename, f]));
  }

  /**
   * The review still holds when nothing but merges of the base came after it, and the branch still changes the same lines.
   * Commits never change, so each is asked once.
   */
  private async covers(base: string, reviewed: string, head: string): Promise<boolean> {
    const key = `${reviewed} ${head}`;
    const known = this.reviewed.get(key);
    if (known !== undefined) return known;
    let at = head;
    for (let i = 0; i < 20 && at !== reviewed; i++) {
      const parents = (await this.rest<{ parents: { sha: string }[] }>(`/git/commits/${at}`)).parents;
      if (parents.length !== 2) break;
      const { status } = await this.rest<{ status: string }>(`/compare/${encodeURIComponent(base)}...${parents[1]?.sha}?per_page=1`);
      if (status !== 'behind' && status !== 'identical') break;
      at = parents[0]?.sha as string;
    }
    let same = at === reviewed;
    // a merge of the base that was resolved by hand can bring lines nobody looked at
    if (same && reviewed !== head) {
      const [was, is] = [await this.changeOf(base, reviewed), await this.changeOf(base, head)];
      const lines = (f: Changed): string | undefined => f.patch?.split('\n').filter((l) => l[0] === '+' || l[0] === '-').join('\n');
      same = !!was && !!is && was.size === is.size && [...was].every(([name, x]) => {
        const y = is.get(name);
        return !!y && x.status === y.status && x.previous_filename === y.previous_filename && (x.sha === y.sha || (lines(x) !== undefined && lines(x) === lines(y)));
      });
    }
    this.reviewed.set(key, same);
    return same;
  }

  /**
   * Every branch that could name a card, on GitHub and in `own` (this checkout), and whether it holds commits in no merge yet.
   * After a squash the commits are not in the base, but GitHub still knows the merged pull request they were part of.
   */
  async branches(base: string, own: Heads, there: ReadonlyMap<string, string>, here: { inBase(head: string): Promise<boolean>; work: OwnWork }): Promise<EventIn[]> {
    for (const { head, ahead } of own.values()) if (!ahead) this.landed.add(head);
    const every = [...new Set([...own.keys(), ...there.keys()])].filter((n) => n !== base && !BASES.has(n));
    const names = every.filter((n) => /[A-Za-z][A-Za-z0-9]*-\d/.test(n));
    const heads = (n: string): string[] => [own.get(n)?.head, there.get(n)].filter((h) => h !== undefined);
    const open = (list: string[]): string[] => [...new Set(list)].filter((h) => !this.landed.has(h) && !this.notYet.has(h));
    const squashed = async (list: string[]): Promise<void> => {
      const left = open(list);
      for (let i = 0; i < left.length; i += 90) {
        const part = left.slice(i, i + 90);
        const r = await this.query<Record<string, { associatedPullRequests?: { nodes: { state: string }[] } } | null>>(part.map((h, j) => `a${j}:object(oid:"${h}"){... on Commit{associatedPullRequests(first:10){nodes{state}}}}`).join(' '));
        part.forEach((h, j) => r[`a${j}`]?.associatedPullRequests?.nodes.some((p) => p.state === 'MERGED') && this.landed.add(h));
      }
    };
    await squashed(names.flatMap(heads));
    for (const h of open(names.flatMap(heads))) ((await here.inBase(h)) ? this.landed : this.notYet).add(h);
    const left = new Map(names.flatMap((n) => {
      const waiting = heads(n).filter((h) => !this.landed.has(h));
      return waiting.length ? [[n, waiting] as const] : [];
    }));
    const work = await here.work(left, async (commits) => {
      await squashed(commits);
      for (const c of commits) if (!this.landed.has(c)) this.notYet.add(c);
      return this.landed;
    });
    const event = (n: string, unmerged: boolean | undefined, at?: string): EventIn => ({ kind: 'branch', ref: `${this.repo}:${n}`, ...(at ? { at } : {}), data: { repo: this.repo, head: (left.get(n) ?? heads(n))[0] as string, ...(unmerged === undefined ? {} : { unmerged }), cards: [] } });
    // one whose name can be no card's: only what is known without a question, else nothing is said
    const loose: EventIn[] = [];
    for (const n of every.filter((x) => !names.includes(x))) {
      for (const h of heads(n)) if (!this.landed.has(h) && !this.apart.has(h)) ((await here.inBase(h).catch(() => false)) ? this.landed : this.apart).add(h);
      loose.push(event(n, heads(n).every((h) => this.landed.has(h)) ? false : undefined));
    }
    return [...loose, ...names.map((n) => {
      // `at` of commits that wait is when the newest was made
      const at = work.get(n);
      return event(n, at !== undefined, at);
    })];
  }

  async runs(query = 'per_page=100'): Promise<EventIn[]> {
    const answer = await this.o.api.get({ url: `${API}/repos/${this.repo}/actions/runs?${query}` });
    if (!answer.same) this.news = true;
    const { workflow_runs: runs } = JSON.parse(answer.body) as { workflow_runs: Run[] };
    const out: EventIn[] = [];
    for (const r of runs) {
      const state = r.status === 'completed' ? (STATE[r.conclusion ?? ''] ?? 'running') : 'running';
      const workflow = r.name ?? r.path ?? 'workflow';
      const [from, to] = [ms(r.run_started_at ?? r.created_at), ms(r.updated_at)];
      out.push({
        kind: 'run', ref: `${this.repo}:${r.id}`, ...rev(r.updated_at), ...iso(state === 'running' ? (r.run_started_at ?? r.created_at) : r.updated_at),
        data: {
          repo: this.repo, workflow, branch: r.head_branch || '?', sha: r.head_sha, state, what: whatRuns(workflow),
          ...(state === 'red' && (await this.nobodyTookIt(r)) ? { no_machine: true } : {}), ...(state === 'running' ? {} : { seconds: Math.max(0, Math.round((to - from) / 1000)) }),
        },
      });
    }
    return out.reverse();
  }

  /** Every failed job of the run never got a machine. */
  private async nobodyTookIt(r: Run): Promise<boolean> {
    const key = `${r.id}/attempts/${r.run_attempt ?? 1}`;
    let v = this.untaken.get(key);
    if (v === undefined) {
      const { jobs } = await this.rest<{ jobs: { conclusion: string | null; runner_name?: string | null }[] }>(`/actions/runs/${key}/jobs?per_page=100`);
      const failed = jobs.filter((j) => STATE[j.conclusion ?? ''] === 'red');
      this.untaken.set(key, (v = failed.length > 0 && failed.every((j) => !j.runner_name)));
    }
    return v;
  }

  async runners(): Promise<EventIn[]> {
    const { runners } = await this.rest<{ runners: { name: string; status: string; busy: boolean }[] }>('/actions/runners?per_page=100');
    // without the jobs a runner would read as busy with nobody knows what: the whole read failed
    const on = runners.some((r) => r.busy) ? await this.atWork() : undefined;
    // the list itself: a runner GitHub no longer has keeps its last reading in the log, and this is what drops it
    const listed: EventIn = { kind: 'reading', ref: `runners-listed:${this.repo}`, data: { ok: true, value: { names: runners.map((r) => r.name).sort() } } };
    return [listed, ...runners.map((r): EventIn => ({ kind: 'reading', ref: `runner:${this.repo}:${r.name}`, data: { ok: true, value: { online: r.status === 'online', busy: r.busy, ...(r.busy ? on?.get(r.name) : {}) } } }))];
  }

  /** Which job each busy runner runs now. A runner nothing is said about keeps an unknown job. */
  private async atWork(): Promise<Map<string, { what: JobKind; card?: string; since?: string; image?: string }>> {
    // GitHub calls a run "queued" while some of its jobs run and others still wait for a runner
    const workflow_runs: Run[] = [];
    for (const status of ['in_progress', 'queued']) workflow_runs.push(...(await this.rest<{ workflow_runs: Run[] }>(`/actions/runs?status=${status}&per_page=20`)).workflow_runs);
    const out = new Map<string, { what: JobKind; card?: string; since?: string; image?: string }>();
    for (const run of workflow_runs) {
      const { jobs } = await this.rest<{ jobs: { name?: string; status?: string; runner_name?: string | null; started_at?: string | null; steps?: { name: string; status: string }[] }[] }>(`/actions/runs/${run.id}/jobs?per_page=100`);
      // a push to the base branch names no card; its squash commit's title does ("REQ-1: ...")
      const card = cardOf(run.head_branch ?? '') ?? cardOf(run.display_title?.split(':')[0] ?? '');
      // the step that builds an image runs now: of which branch
      for (const j of jobs) if (j.status === 'in_progress' && j.runner_name) out.set(j.runner_name, { what: ciKind(`${run.name ?? ''} ${j.name ?? ''}`), ...(card ? { card } : {}), ...(j.started_at ? { since: j.started_at } : {}), ...(j.steps?.some((x) => x.status === 'in_progress' && IMAGE_STEP.test(x.name)) ? { image: run.head_branch ?? '' } : {}) });
    }
    return out;
  }

  jobs(): Job[] {
    return [
      { source: `github:${this.repo}`, every_ms: () => (this.busy ? 20_000 : 60_000), read: () => this.pulls() },
      { source: `runs:${this.repo}`, every_ms: () => (this.busy ? 30_000 : 60_000), read: () => this.runs() },
      // one nightly run among a hundred a day is never on the first page for a reader that was away
      { source: `schedule:${this.repo}`, every_ms: () => 6 * 3_600_000, read: () => this.runs('event=schedule&per_page=10') },
      { source: `runners:${this.repo}`, every_ms: () => 120_000, read: () => this.runners() },
    ];
  }
}
