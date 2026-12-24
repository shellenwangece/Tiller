// Which computer builds a card. A card stays on the machine that holds its work; new work goes to another machine while one
// answers and has a free place, else it runs here.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Log, RepoSettings, Settings } from '../contract/ports.ts';
import { Remotes, type Host } from '../effects/remote.ts';
import type { Run } from '../effects/run.ts';
import { pathOf } from '../effects/units.ts';
import type { Refusal } from './place.ts';

/** After a machine failed to make a worktree or to start, it gets no new card for this long. */
const SHUN_MS = 5 * 60_000;

const filled = (...texts: unknown[]): boolean => texts.every((t) => typeof t === 'string' && t !== '');
const isHost = (x: unknown): x is Host => {
  const h = x as Partial<Host> | null;
  if (!filled(h?.id, h?.host, h?.user, h?.dir, h?.claude) || !Number.isInteger(h?.at_once) || !h?.repos || typeof h.repos !== 'object') return false;
  return [h.host, h.user].every((t) => /^\w[\w.-]*$/.test(String(t))) && Object.values(h.repos).every((r) => filled(r?.path, r?.node_bin));
};

const named = <T>(h: Host, from: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(from).filter(([k]) => Array.isArray(h.send_env) && h.send_env.includes(k)));

/** Of what `work.pass_env` passes on, the part that may leave this computer for that one: what its `send_env` names. */
export const sentTo = (h: Host, all: { env: Record<string, string>; missing: string[] }): { env: Record<string, string>; missing: string[] } =>
  ({ env: named(h, all.env), missing: all.missing.filter((n) => h.send_env?.includes(n)) });

export class Fleet {
  readonly remotes: Remotes;
  private readonly shunned = new Map<string, number>();

  constructor(private readonly d: { log: Log; settings: Settings; run: Run; uptime(): number }) {
    this.remotes = new Remotes(d.run, d.uptime);
  }

  private hosts(): Host[] {
    const list = this.d.settings.work.machines;
    return Array.isArray(list) ? list.filter(isHost) : [];
  }

  host(id: string): Host | undefined {
    return this.hosts().find((h) => h.id === id);
  }

  shun(h: Host): void {
    this.shunned.set(h.id, this.d.uptime());
  }

  private async ready(h: Host, repo: string): Promise<boolean> {
    if (h.off || !h.repos[repo] || this.d.uptime() - (this.shunned.get(h.id) ?? -Infinity) < SHUN_MS) return false;
    const busy = Number(this.d.log.one(`SELECT count(*) AS n FROM lease l JOIN event e ON e.pos = l.pos WHERE l.end_pos IS NULL AND e.data ->> 'machine' = ?`, h.id)?.n);
    return busy < h.at_once && (await this.remotes.on(h)('true', [])).exit === 0;
  }

  /** Undefined: here. `local`: the folder this machine would work in. */
  async choose(card: string, repo: RepoSettings, branch: string, local: string): Promise<Host | Refusal | undefined> {
    const { log } = this.d;
    // only a clone of a remote can be worked on elsewhere
    if (repo.local) return undefined;
    // where an agent last started on this branch: commits that are not pushed are there and nowhere else
    const before = log.one(
      `SELECT e.data ->> 'machine' AS machine FROM lease l JOIN event e ON e.pos = l.pos WHERE l.card = ?1 AND l.role = 'build' AND e.data ->> 'branch' = ?2
       AND EXISTS (SELECT 1 FROM event s WHERE s.kind = 'effect' AND s.ref = l.attempt || ':start') ORDER BY l.pos DESC`, card, branch);
    if (before) {
      const h = before.machine ? this.host(String(before.machine)) : undefined;
      if (!h) return undefined;
      return (await this.ready(h, repo.id)) ? h : { code: 'machine_away', step: `the work of ${card} is on ${h.id}, which is off, full or does not answer` };
    }
    const open = log.one(`SELECT 1 AS yes FROM card_pull WHERE card = ? AND state IN ('open', 'draft')`, card);
    if (existsSync(local) || (!open && log.one('SELECT 1 AS yes FROM unmerged WHERE card = ? AND ref = ?', card, `${repo.id}:${branch}`))) return undefined;
    for (const h of this.hosts()) if (await this.ready(h, repo.id)) return h;
    return undefined;
  }

  /** The repository as it is over there, and where an attempt keeps its files and its tree. */
  there(h: Host, repo: RepoSettings): { repo: RepoSettings; env: Record<string, string>; dir(attempt: string): string; tree(branch: string): string } {
    const own = h.repos[repo.id];
    if (!own) throw new Error(`${h.id} does not list ${repo.id} any more`);
    // the folder of the CLI too: its owner's `.local/bin` is not the one of this computer's owner
    const PATH = pathOf(own.node_bin, dirname(h.claude));
    return {
      repo: { ...repo, path: own.path, node_bin: own.node_bin },
      env: { ...named(h, repo.env), ...own.env, PATH },
      dir: (attempt) => join(h.dir, 'attempts', attempt),
      tree: (branch) => join(h.dir, 'worktrees', branch.replaceAll('/', '-')),
    };
  }
}
