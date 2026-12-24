// Tiller lands the finished branches of a repository without a remote that names its landing command (`repos[].land`).
// A red gate or a conflict is in the command's record, so the branch reads as refused and goes back to a builder by itself
// (state/states.sql); what else kept it from landing is tried again, and after LAND_TRIES it is the coordinator's.
import { join } from 'node:path';
import type { Doer, Env, RepoSettings } from '../contract/ports.ts';
import { landBranch, SCOPE } from '../effects/land.ts';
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
      // asked and no end: the port knows whether it still runs, or was cut off
      const id = p.last?.phase === 'asked' ? p.last.id : `${landId(ref, head)}${Date.parse(clock.now())}`;
      if (p.last && p.last.phase !== 'asked') {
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
        log: join(this.d.home, 'landing', `${`${repo.id}-${branch}`.replace(/[^\w.-]/g, '-')}.log`),
      });
    }) as Doer,
  };
}
