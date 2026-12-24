// Tiller lands the finished branches of a repository without a remote that names its landing command (`repos[].land`).
// A red gate or a conflict is in the command's record, so the branch reads as refused and goes back to a builder by itself
// (state/states.sql); what else kept it from landing is tried again, and after LAND_TRIES it is the coordinator's.
import { join } from 'node:path';
import type { Doer, Env, Observer, RepoSettings } from '../contract/ports.ts';
import { landBranch, landing, saidSince, SCOPE } from '../effects/land.ts';
import { git, type Run } from '../effects/run.ts';
import { pathOf } from '../effects/units.ts';
import { LAND_TRIES, landId, toLand } from '../state/landing.ts';

export type LandDeps = Pick<Env, 'home' | 'log' | 'effects' | 'outside' | 'clock' | 'settings'> & { run: Run; /** Stand-in of a test for the scope. */ scope?: string[] };
const AGAIN_MS = 10 * 60_000;
const LOOK_MS = 30_000;

export class Landings {
  constructor(private readonly d: LandDeps) {}

  /** One after the other: each landing moves the base under the next one. */
  async round(): Promise<void> {
    const { log, effects, clock, outside } = this.d;
    for (const { ref, head } of toLand(log)) {
      // the landings before this one took their time
      const p = toLand(log).find((x) => x.ref === ref && x.head === head);
      if (!p || p.tries >= LAND_TRIES || !this.repo(p.repo)) continue;
      // asked and no end: the port knows whether it still runs, or looks up how far it came
      const open = p.last?.phase === 'asked' || p.last?.phase === 'unsure';
      const id = p.last && open ? p.last.id : `${landId(ref, head)}${Date.parse(clock.now())}`;
      if (p.last && !open) {
        if (p.last.phase === 'withheld' && effects.mode === 'withheld') continue;
        if (p.last.phase !== 'withheld' && Date.parse(clock.now()) - Date.parse(p.last.at) < AGAIN_MS) continue;
      }
      await effects.ask('branch.land', id, { repo: p.repo, branch: p.branch, head }, p.card);
      // how it ended stands in the command's record: read now, not at the next look
      await outside.ask(`pull:${p.repo}:${p.branch}`, LOOK_MS).catch(() => undefined);
    }
  }

  private repo(id: string): (RepoSettings & { land: string }) | undefined {
    const repo = this.d.settings.repos.find((r) => r.id === id);
    return repo?.local && repo.land ? { ...repo, land: repo.land } : undefined;
  }
  private logOf(repo: string, branch: string): string {
    return join(this.d.home, 'landing', `${`${repo}-${branch}`.replace(/[^\w.-]/g, '-')}.log`);
  }

  /** The command lives on in its own scope, and writes into its file: at work, in the base, ended without it, or never begun. */
  readonly observers = {
    'branch.land': (async (args, at) => {
      const [branch, head] = [String(args.branch), String(args.head)];
      const repo = this.repo(String(args.repo));
      if (!repo) return { is: 'unknown', why: `settings.json names no landing command for ${String(args.repo)} any more` };
      const log = this.logOf(repo.id, branch);
      if (landing(log, branch)) return { is: 'running' };
      // what the command recorded of a refused gate is read into the log here too
      const seen = await this.d.outside.ask(`pull:${repo.id}:${branch}`, LOOK_MS);
      if (!seen.ok) return { is: 'unknown', why: `${repo.id} was not read: ${seen.error ?? 'no answer'}` };
      const inBase = (await this.d.run('git', ['-C', repo.path, 'merge-base', '--is-ancestor', head, `refs/heads/${repo.base}`])).exit;
      const said = saidSince(log, Date.parse(at));
      if (inBase === 0) return { is: 'done', result: { exit: 0, output: said ?? '' } };
      if (inBase !== 1) return { is: 'unknown', why: `git does not say whether ${repo.base} holds ${head.slice(0, 7)}` };
      return said === undefined ? { is: 'not_done' } : { is: 'failed', error: said || 'the landing ended without a word' };
    }) as Observer,
  };

  readonly doers = {
    'branch.land': (async (args) => {
      const [branch, head] = [String(args.branch), String(args.head)];
      const repo = this.repo(String(args.repo));
      if (!repo) throw new Error(`settings.json names no landing command for ${String(args.repo)} any more`);
      // a commit that came since was not handed over
      if ((await git(this.d.run, repo.path, 'rev-parse', `refs/heads/${branch}`)) !== head) return { held: 'changed' };
      const keep = ['HOME', 'USER', 'LOGNAME', 'LANG', 'SHELL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : []));
      return landBranch(this.d.run, {
        command: repo.land, branch, cwd: repo.path, scope: this.d.scope ?? SCOPE,
        env: { ...Object.fromEntries(keep), ...repo.env, PATH: pathOf(repo.node_bin) },
        log: this.logOf(repo.id, branch),
      });
    }) as Doer,
  };
}
