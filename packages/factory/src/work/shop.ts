// A test shop of its own for each verifier, instead of the fixed accounts (REQ-836). The repository that has the
// `temp-shop` script makes and removes it. What is open stands in `<home>/shops/<attempt>`, so a shop whose verifier
// failed or was killed, or whose Tiller ended, is closed all the same.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { RepoSettings, Settings } from '../contract/ports.ts';
import { must, type Run } from '../effects/run.ts';
import type { TreeOrder } from '../effects/tree.ts';
import { folders } from './place.ts';

/** The fixed accounts of the test shop, as `work.pass_env` names them. A verifier with a shop of its own gets none of them. */
export const FIXED = /^AI_ACCEPT_/;
const SCRIPT = 'temp-shop';
const CMD = ['run', '--silent', SCRIPT, '--'];
/** Four accounts are made or removed through the browser: minutes, more on a busy machine. */
const LIMIT_MS = 20 * 60_000;
const AGAIN_MS = 10 * 60_000;

type Deps = {
  home: string; settings: Settings; run: Run; log: Parameters<typeof folders>[0]['log'];
  uptime(): number;
  fault(where: string, error: unknown): void;
  env(repo: RepoSettings): Record<string, string>;
  leased(attempt: string): boolean;
  make(order: TreeOrder): Promise<Record<string, unknown>>;
  remove(order: { repo: string; path: string }): Promise<unknown>;
};
type Note = { repo: string; tree: string };

export class Shops {
  /** Attempts whose shops are being opened or closed now. */
  private readonly busy = new Set<string>();
  private readonly failed = new Map<string, number>();

  constructor(private readonly d: Deps) {}

  private dir(attempt: string): string {
    return join(this.d.home, 'shops', attempt);
  }

  /** The listed repository whose base can make such a shop; none: there are only the fixed accounts. */
  async source(): Promise<RepoSettings | undefined> {
    for (const r of this.d.settings.repos) {
      const at = await this.d.run('git', ['-C', r.path, 'show', `${r.local ? r.base : `origin/${r.base}`}:package.json`]);
      try {
        if (at.exit === 0 && (JSON.parse(at.out) as { scripts?: Record<string, string> }).scripts?.[SCRIPT]) return r;
      } catch {
        /* a package.json that cannot be read names no script */
      }
    }
    return undefined;
  }

  /** The copy of the repository the script runs in: the verifier cannot change it, and it outlives the verifier's own. */
  private async ready(repo: RepoSettings, path: string, attempt: string): Promise<void> {
    if (!repo.local) await this.d.run('git', ['-C', repo.path, 'fetch', '--quiet', 'origin', repo.base]);
    const made = await this.d.make({
      repo: repo.path, base: repo.base, local: repo.local, path, own: folders(this.d).all, merge: repo.local ? repo.base : `origin/${repo.base}`,
      env: this.d.env(repo), log: join(this.dir(attempt), 'prepare.log'), ...(repo.prepare ? { prepare: repo.prepare } : {}),
    });
    if (made.not_ready) throw new Error(String(made.not_ready));
  }

  private call(repo: RepoSettings, note: Note, attempt: string, args: string[]): Promise<string> {
    return must(this.d.run, 'npm', [...CMD, ...args], { cwd: note.tree, env: { ...this.d.env(repo), TEMP_SHOP_DIR: this.dir(attempt) }, limit_ms: LIMIT_MS });
  }

  /** A blank shop for this attempt. It throws when there is none: the fixed accounts are no substitute. */
  async open(attempt: string, repo: RepoSettings, tree: string): Promise<void> {
    this.busy.add(attempt);
    try {
      mkdirSync(this.dir(attempt), { recursive: true, mode: 0o700 });
      const note: Note = { repo: repo.id, tree };
      writeFileSync(join(this.dir(attempt), 'shop.json'), JSON.stringify(note));
      await this.ready(repo, tree, attempt);
      const out = await this.call(repo, note, attempt, ['open', '--data', 'blank']);
      const file = basename(out.split('\n').at(-1) ?? '');
      if (!file.endsWith('.env') || !existsSync(join(this.dir(attempt), file))) throw new Error(`${SCRIPT} open printed no login file`);
      writeFileSync(join(this.dir(attempt), 'first'), file);
    } finally {
      this.busy.delete(attempt);
    }
  }

  /** The logins of the attempt's shop, where the script records it, and the copy it runs in; undefined: it has none. */
  of(attempt: string): { env: Record<string, string>; tree: string } | undefined {
    const first = join(this.dir(attempt), 'first');
    if (!existsSync(first)) return undefined;
    const lines = readFileSync(join(this.dir(attempt), readFileSync(first, 'utf8')), 'utf8').split('\n');
    const env = Object.fromEntries(lines.flatMap((l) => {
      const m = /^(\w+)='(.*)'$/.exec(l);
      return m ? [[m[1] as string, m[2] as string]] : [];
    }));
    const { tree } = JSON.parse(readFileSync(join(this.dir(attempt), 'shop.json'), 'utf8')) as Note;
    return { env: { ...env, TEMP_SHOP_DIR: this.dir(attempt) }, tree };
  }

  private attempts(): string[] {
    const all = join(this.d.home, 'shops');
    return existsSync(all) ? readdirSync(all) : [];
  }

  pending(): boolean {
    return this.attempts().length > 0;
  }

  /** Closes what no lease holds any more; a close that failed is tried again later. */
  closeDue(): Promise<unknown> {
    const due = this.attempts().filter((a) => !this.busy.has(a) && !this.d.leased(a) && this.d.uptime() - (this.failed.get(a) ?? -Infinity) >= AGAIN_MS);
    return Promise.all(due.map((a) => this.close(a)));
  }

  private async close(attempt: string): Promise<void> {
    this.busy.add(attempt);
    try {
      const note = JSON.parse(readFileSync(join(this.dir(attempt), 'shop.json'), 'utf8')) as Note;
      const repo = this.d.settings.repos.find((r) => r.id === note.repo);
      if (!repo) throw new Error(`settings.json does not list ${note.repo} any more`);
      // every file: the verifier may have opened more shops than the one it was given
      const open = readdirSync(this.dir(attempt)).filter((f) => f.endsWith('.env'));
      if (open.length) await this.ready(repo, note.tree, attempt);
      const left: unknown[] = [];
      for (const f of open) await this.call(repo, note, attempt, ['close', f.slice(0, -4)]).catch((e: unknown) => left.push(e));
      if (left.length) throw left[0];
      await this.d.remove({ repo: repo.path, path: note.tree });
      rmSync(this.dir(attempt), { recursive: true, force: true });
      this.failed.delete(attempt);
    } catch (e) {
      this.failed.set(attempt, this.d.uptime());
      this.d.fault(`shop:${attempt}`, e);
    } finally {
      this.busy.delete(attempt);
    }
  }
}
