// The cleaning. A round looks at what piles up on this machine and asks for the removal of what may go; the one that
// removes looks at each thing again right before, by the same rules, so what changed since the plan stays.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Clock, Doer, Effects, Log, Observed, Observer, RepoSettings } from '../../../factory/src/contract/ports.ts';
import { depsIn, dropBranch, dropDeps, dropFolder, dropTree, keepCommits, pruneDocker } from '../effects/clean.ts';
import { git, type Run } from '../../../factory/src/effects/run.ts';
import { Leftovers } from './clean-left.ts';
import { attemptScraps, heldNow, PROC, RepoRead, sessionFolder, sessionFolders, sessionsNow, tempFolder, tempFolders, type BranchRow, type Held, type TreeRow } from './clean-read.ts';
import { branchVerdict, depsVerdict, LIMITS, PLAIN, sessionVerdict, sizeGb, tempVerdict, treeVerdict, under, type Limits, type TempFolder, type Verdict } from './clean-rules.ts';
import type { CleanSettings } from './settings.ts';

const WHAT = ['worktree', 'branch', 'attempt', 'temp', 'scratch', 'process', 'container', 'deps'] as const;
type What = (typeof WHAT)[number] | 'docker';
type Plan = Verdict & { what: What; name: string };
/** `trees_only`: a repository the cleaning's settings do not name; only the worktrees Tiller made of it may go. */
type RepoPlace = CleanSettings['repos'][number] & { trees_only?: boolean };
export type CleanDeps = { log: Log; clock: Clock; effects: Effects; run: Run; home: string; settings: () => CleanSettings | undefined; repos: () => RepoSettings[]; /** `work.worktrees_dir`. */ worktrees_dir?: () => unknown; fault: (where: string, e: unknown) => void; /** Stand-ins of a test. */ files?: typeof PROC };

/** Folders in one effect. */
const BATCH = 200;
/** What a look at the processes says holds for so long while folders are removed. */
const LOOK_MS = 250;
/** After so many rounds that could not remove anything somebody is told. */
const STILL = 3;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isLeft = (p: Plan): boolean => p.what === 'process' || p.what === 'container';

export class Cleaner {
  /** What the last round found, each thing with its verdict. */
  plan: Plan[] = [];
  readonly leftovers: Leftovers;
  private readonly git: RepoRead;
  private readonly objects: string;
  private last = 0;
  /** Rounds in a row that could not say what is held. */
  private unread = 0;

  constructor(private readonly d: CleanDeps) {
    this.objects = join(d.home, 'clean-objects');
    this.git = new RepoRead({ log: d.log, run: d.run, objects: this.objects });
    this.leftovers = new Leftovers(d);
  }

  private get now(): number {
    return Date.parse(this.d.clock.now());
  }
  /** The repositories to look at. The folders Tiller puts its workers in count without being named. */
  private places(s: CleanSettings): RepoPlace[] {
    const own = this.own();
    const named = new Set(s.repos.map((c) => c.repo));
    return [
      ...s.repos.map((c) => ({ ...c, worktree_roots: [...c.worktree_roots, ...own] })),
      ...this.d.repos().filter((r) => r.path && !named.has(r.path)).map((r) => ({ repo: r.path, base: r.local ? r.base : `origin/${r.base}`, worktree_roots: own, keep_branches: [], trees_only: true })),
    ];
  }
  private own(): string[] {
    const dir = this.d.worktrees_dir?.();
    return [join(this.d.home, 'worktrees'), ...(typeof dir === 'string' && dir ? [dir] : [])];
  }
  private read(s: CleanSettings, c: RepoPlace, held: Held, only?: { path?: string; branch?: string }): ReturnType<RepoRead['read']> {
    mkdirSync(this.objects, { recursive: true });
    return this.git.read(c, this.d.repos().find((r) => r.path === c.repo), { now: this.now, limits: limitsOf(s), held, ...(only ? { only } : {}) });
  }
  /** The temporary folders of the attempts that are over: a lease that ended and none of it open. Of any other nothing is known. */
  private over(): Set<string> {
    return new Set(this.d.log.all('SELECT attempt FROM lease GROUP BY attempt HAVING count(*) = count(end_pos)').map((l) => join(this.d.home, 'attempts', String(l.attempt), 'tmp')));
  }
  private temp(s: CleanSettings, e: TempFolder): Verdict {
    return tempVerdict(e, { roots: s.temp_roots, names: s.temp_names, now: this.now, limits: limitsOf(s) });
  }

  /** Called every minute; works at the pace of the settings. */
  async due(): Promise<void> {
    const s = this.d.settings();
    if (!s || this.now - this.last < s.every_min * 60_000) return;
    this.last = this.now;
    await this.round();
  }

  async round(): Promise<void> {
    const s = this.d.settings();
    if (!s) return;
    const { log, effects } = this.d;
    const dry = s.dry_run || effects.mode === 'withheld';
    const limits = limitsOf(s);
    const stamp = this.d.clock.now();
    const plan: Plan[] = [];
    let n = 0;
    /** Asks for one removal; how many went. What did not go is in the plan, what went is not. */
    const go = async (what: What, args: Record<string, unknown>, names: string[]): Promise<number> => {
      const r = await effects.ask('clean', `clean:${stamp}:${++n}`, { what, ...args });
      if (r.phase === 'failed') this.d.fault(`clean ${what}`, r.result.error);
      const count = r.phase === 'done' ? Number(r.result.n) : 0;
      if (count > 0) log.append({ kind: 'cleaned', ref: what, data: { n: count, sample: names.slice(0, 5) } });
      return count;
    };
    /** One place that cannot be read must not stop the others. */
    const part = (name: string, work: () => Promise<void>): Promise<void> => work().catch((e: unknown) => this.d.fault(`clean ${name}`, e));

    let unread = '';
    const held = await heldNow(this.d.files, (who) => void (unread = who));
    // a moment's trouble is over at the next round. One that lasts would let the disk fill up, and nobody would know why
    this.unread = unread === '' ? 0 : this.unread + 1;
    if (this.unread >= STILL) this.d.fault('clean', new Error(`no folder was removed in ${this.unread} rounds: process ${unread} of ours cannot be read, so nobody knows whether it works in one of the folders`));
    const trees: string[] = [];
    for (const c of this.places(s)) await part(c.repo, async () => {
      const found = await this.read(s, c, held);
      trees.push(...found.paths);
      const free = new Set<string>();
      let left = s.max_worktrees_per_run;
      for (const w of found.trees) {
        const v = treeVerdict(w.tree, c.worktree_roots, limits);
        const went = v.go && !dry && left-- > 0 && (await go('worktree', { repo: c.repo, path: w.path, sha: w.head }, [w.path])) > 0;
        if (went || (dry && v.go)) free.add(w.branch ?? '');
        if (!went) plan.push({ what: 'worktree', name: w.path, ...v });
        // a tree that stays keeps its files, not what can be installed again
        if (!went && !dry && depsVerdict(w.tree, this.own(), limits).go && depsIn(w.path).length) await go('deps', { repo: c.repo, path: w.path }, [w.path]);
      }
      left = s.max_branches_per_run;
      for (const b of c.trees_only ? [] : found.branches) {
        const v = branchVerdict({ ...b, out: b.out && !free.has(b.name) }, limits);
        const went = v.go && !dry && left-- > 0 && (await go('branch', { repo: c.repo, branch: b.name, sha: b.sha }, [b.name])) > 0;
        if (!went) plan.push({ what: 'branch', name: `${c.repo}#${b.name}`, ...v });
      }
    });

    let cap = s.max_temp_per_run;
    const folders = async (what: 'attempt' | 'temp' | 'scratch', rows: { path: string; v: Verdict }[], args = {}): Promise<void> => {
      const paths = rows.filter((r) => r.v.go).map((r) => r.path);
      const now = dry ? [] : paths.slice(0, cap);
      cap -= now.length;
      let went = 0;
      for (let i = 0; i < now.length; i += BATCH) went += await go(what, { paths: now.slice(i, i + BATCH), ...args }, now.slice(i, i + BATCH));
      const stays = new Set(paths.slice(went));
      plan.push(...rows.filter((r) => !r.v.go || stays.has(r.path)).map(({ path, v }) => ({ what, name: path, ...v })));
    };
    await part('attempts', async () => {
      const rows: { path: string; v: Verdict }[] = [];
      for (const path of this.over()) if ((await attemptScraps(path)).length) rows.push({ path, v: held(path) === false ? { go: true, why: 'its attempt is over' } : { go: false, why: 'held open, or not known' } });
      await folders('attempt', rows);
    });
    await part('temp', async () => folders('temp', (await tempFolders(s, held)).map((e) => ({ path: e.path, v: this.temp(s, e) }))));
    await part('scratch', async () => {
      const { scratch } = s;
      if (!scratch) return;
      const mine = trees.filter((t) => under(t, scratch.root));
      const rows = await sessionFolders(scratch.root, { log, held, running: await sessionsNow(scratch.sessions), trees: mine });
      await folders('scratch', rows.map((e) => ({ path: e.path, v: sessionVerdict(e, { root: scratch.root, now: this.now, limits }) })), { trees: mine });
    });

    let cache: number | undefined;
    await part('docker', async () => {
      if (!s.docker) return;
      cache = await this.dockerCache();
      if (cache !== undefined && cache > s.docker.cap_gb && !dry && (await go('docker', {}, [`build cache of ${cache} GB`]))) cache = (await this.dockerCache()) ?? cache;
    });
    await part('leftovers', async () => {
      if (!s.leftovers) return;
      let left = s.leftovers.max_per_run;
      for (const l of await this.leftovers.find(s)) if (!(l.go && !dry && left-- > 0 && (await go(l.what, l.args, [l.name])))) plan.push({ what: l.what, name: l.name, go: l.go, why: l.why });
    });
    rmSync(this.objects, { recursive: true, force: true });
    this.plan = plan;

    const kept = new Map<string, { what: What; why: string; n: number; sample: string[] }>();
    for (const p of plan) {
      if (p.go || PLAIN.has(p.why) || isLeft(p)) continue;
      const row = kept.get(`${p.what} ${p.why}`) ?? { what: p.what, why: p.why, n: 0, sample: [] };
      row.n++;
      if (row.sample.length < 5) row.sample.push(p.name);
      kept.set(`${p.what} ${p.why}`, row);
    }
    const to_go = Object.fromEntries(WHAT.map((w) => [w, plan.filter((p) => p.what === w && p.go).length]));
    log.appendIfNew({
      kind: 'reading', ref: `janitor:${hostname()}`,
      data: { ok: true, value: {
        withheld: dry, stale_temp: to_go.temp, to_go, ...(dry ? { would: WHAT.flatMap((w) => plan.filter((p) => p.what === w && p.go).slice(0, 100).map((p) => `${w} ${p.name}: ${p.why}`)) } : {}), ...(cache === undefined || !s.docker ? {} : { docker_cache_gb: cache, docker_cap_gb: s.docker.cap_gb }),
        kept: [...kept.values()].sort((a, b) => b.n - a.n).slice(0, 40), leftovers: plan.filter(isLeft).slice(0, 40).map(({ what, name, why, go: end }) => ({ kind: what, name, why, end })),
      } },
    });
  }

  private async dockerCache(): Promise<number | undefined> {
    const r = await this.d.run('docker', ['system', 'df', '--format', '{{json .}}'], { limit_ms: 60_000 });
    const line = r.exit === 0 ? r.out.split('\n').find((l) => l.includes('"Build Cache"')) : undefined;
    return line === undefined ? undefined : sizeGb(String((JSON.parse(line) as { Size?: string }).Size));
  }

  /**
   * After a Tiller that ended before it wrote the result: what is outside now says it. What is gone was cleaned; the rest
   * the next round judges again from what is there then.
   */
  readonly observer: Observer = async (args) => {
    const { what } = args;
    if (what === 'branch') return this.branchSeen(String(args.repo), String(args.branch), String(args.sha));
    if (what === 'process') return this.leftovers.processSeen(Number(args.pid), String(args.start));
    if (what === 'container') return this.leftovers.containerSeen(String(args.id), String(args.key));
    if (what === 'docker') return this.cacheSeen();
    if (what === 'deps') return depsIn(String(args.path)).length ? { is: 'not_done' } : { is: 'done', result: { n: 1 } };
    if (what === 'attempt' && strings(args.paths)) {
      let n = 0;
      for (const p of args.paths) if (!(await attemptScraps(p)).length) n++;
      return n > 0 ? { is: 'done', result: { n } } : { is: 'not_done' };
    }
    const paths = what === 'worktree' ? [String(args.path)] : (what === 'temp' || what === 'scratch') && strings(args.paths) ? args.paths : [];
    const n = paths.filter((p) => !existsSync(p)).length;
    return n > 0 ? { is: 'done', result: { n } } : { is: 'not_done' };
  };
  private async branchSeen(repo: string, branch: string, sha: string): Promise<Observed> {
    const ref = `refs/heads/${branch}`;
    // the list, not `rev-parse`: it fails only when the repository cannot be read, not when the branch is gone
    const line = (await git(this.d.run, repo, 'for-each-ref', '--format=%(refname) %(objectname)', ref)).split('\n').find((l) => l.startsWith(`${ref} `));
    if (line === undefined) return { is: 'done', result: { n: 1 } };
    // other commits: it moved before the removal, or was made anew after it
    return line === `${ref} ${sha}` ? { is: 'not_done' } : { is: 'unknown', why: `the branch ${branch} is there with other commits than those to be removed` };
  }
  /** The pruning leaves no mark; what counts is whether the cache is under its cap. */
  private async cacheSeen(): Promise<Observed> {
    const cap = this.d.settings()?.docker?.cap_gb;
    const size = cap === undefined ? undefined : await this.dockerCache();
    if (cap === undefined || size === undefined) return { is: 'unknown', why: 'the size of the build cache of docker was not read' };
    return size <= cap ? { is: 'done', result: { n: 1 } } : { is: 'not_done' };
  }

  /** `clean`: the one place where something goes. What it may touch stands in the settings, not in what it is handed. */
  readonly doer: Doer = async (args) => {
    const s = this.d.settings();
    if (!s || s.dry_run || this.d.effects.mode === 'withheld') throw new Error('the cleaning is switched off');
    const { what } = args;
    if (what === 'worktree' || what === 'branch') return this.dropWork(s, what, args);
    if (what === 'deps') return this.dropBuilt(s, args);
    if (what === 'docker' && s.docker) return (await pruneDocker(this.d.run, s.docker.cap_gb), { n: 1 });
    if (what === 'process' || what === 'container') return this.leftovers.end(s, what, args);
    if ((what !== 'attempt' && what !== 'temp' && what !== 'scratch') || !strings(args.paths)) throw new Error(`nothing to clean by the name ${String(what)}`);
    const { scratch } = s;
    let held: Held = () => 'unknown';
    let running: Awaited<ReturnType<typeof sessionsNow>> = 'unknown';
    let looked = -Infinity;
    const may = async (path: string): Promise<boolean> => {
      // the folders before this one took their time: somebody may have begun to work here since
      if (performance.now() - looked > LOOK_MS) {
        [held, running] = [await heldNow(this.d.files), what === 'scratch' && scratch ? await sessionsNow(scratch.sessions) : 'unknown'];
        looked = performance.now();
      }
      // asked anew for each: a lease may have opened since the plan
      if (what === 'attempt') return this.over().has(path) && held(path) === false;
      if (what === 'temp') {
        const e = await tempFolder(path, s.temp_names, held);
        return !!e && this.temp(s, e).go;
      }
      const e = scratch && strings(args.trees) ? await sessionFolder(path, { log: this.d.log, held, running, trees: args.trees }) : undefined;
      return !!e && !!scratch && sessionVerdict(e, { root: scratch.root, now: this.now, limits: limitsOf(s) }).go;
    };
    const drop = async (path: string): Promise<boolean> => {
      if (what !== 'attempt') return dropFolder(path);
      let all = true;
      for (const scrap of await attemptScraps(path)) all = (await dropFolder(scrap)) && all;
      return all;
    };
    const out = { n: 0, refused: 0, failed: 0 };
    for (const p of args.paths) out[!(await may(p)) ? 'refused' : (await drop(p)) ? 'n' : 'failed']++;
    return out;
  };

  /** Looked at anew: a worker may have come since the plan. */
  private async dropBuilt(s: CleanSettings, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const c = this.places(s).find((r) => r.repo === args.repo);
    if (!c) throw new Error('not a repository of the settings');
    const row = (await this.read(s, c, await heldNow(this.d.files), { path: String(args.path) })).trees[0];
    if (!row || !depsVerdict(row.tree, this.own(), limitsOf(s)).go) return { n: 0 };
    return { n: (await dropDeps(row.path)) ? 1 : 0 };
  }

  private async dropWork(s: CleanSettings, what: 'worktree' | 'branch', args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const c = this.places(s).find((r) => r.repo === args.repo);
    if (!c || (c.trees_only && what === 'branch')) throw new Error('not a repository of the settings');
    const name = String(what === 'worktree' ? args.path : args.branch);
    const found = await this.read(s, c, await heldNow(this.d.files), what === 'worktree' ? { path: name } : { branch: name });
    const row: TreeRow | BranchRow | undefined = what === 'worktree' ? found.trees[0] : found.branches[0];
    if (!row) return { n: 0 };
    const v = 'tree' in row ? treeVerdict(row.tree, c.worktree_roots, limitsOf(s)) : branchVerdict(row, limitsOf(s));
    const sha = 'tree' in row ? row.head : row.sha;
    if (!v.go || sha !== args.sha) return { n: 0, stays: v.go ? 'it has other commits by now' : v.why };
    // first the backup: when it cannot be made, nothing goes
    const backup = v.backup ? await keepCommits(this.d.run, { repo: c.repo, name: ('tree' in row ? row.branch : row.name) ?? 'detached', sha }) : undefined;
    if ('tree' in row) await dropTree(this.d.run, { repo: c.repo, path: row.path, unlock: row.lock !== undefined });
    else await dropBranch(this.d.run, { repo: c.repo, branch: row.name, sha: row.sha });
    return { n: 1, ...(backup ? { backup } : {}) };
  }
}
const limitsOf = (s: CleanSettings): Limits => ({ ...LIMITS, ...(Object.fromEntries(Object.entries(s.limits).filter(([, v]) => v !== undefined)) as Partial<Limits>) });
