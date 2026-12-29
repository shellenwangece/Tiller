// The installed service brings itself to a landed commit: it builds the page beside the old one, tries the new code on an
// empty home, puts the page in place and ends; the service manager starts it again. Until the last step nothing that runs
// is replaced, except that the installer may add packages. A commit is tried once: the effects port never does one id twice.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { git, run as realRun, type Run } from './run.ts';

/** What the page and this process are made from. */
const SOURCES = ['packages', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tools/ts.mjs', 'tools/build.mjs', 'tools/built.mjs', 'scripts/tiller'];
/** The longest one step may take. */
const STEP_MS = 3 * 60_000;
export const LATE = 'took too long';

/** Did the service manager start this very process, so that a clean end starts it again? */
export const runsAsService = (env: NodeJS.ProcessEnv = process.env, pid = process.pid): boolean => !!env.TILLER_SERVICE && env.SYSTEMD_EXEC_PID === String(pid);

export class SelfUpdate {
  constructor(private readonly root: string, private readonly dir: string, private readonly run: Run = realRun) {}

  /**
   * The commit in the checkout, when the landing tool found exactly it green and nothing in the checkout differs from it.
   * With TILLER_EVERY_COMMIT, for a checkout that nobody lands into (the board that runs from dev), any commit counts.
   */
  async checked(): Promise<string | undefined> {
    const sha = await git(this.run, this.root, 'rev-parse', 'HEAD');
    const file = join(await git(this.run, this.root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'tiller-land/runs.jsonl');
    const green = !!process.env.TILLER_EVERY_COMMIT || (existsSync(file) && readFileSync(file, 'utf8').split('\n').some((l) => l.includes('"green"') && l.includes(`"merged":"${sha}"`)));
    if (!green || (await git(this.run, this.root, 'status', '--porcelain', '--', ...SOURCES))) return undefined;
    return sha;
  }

  /** `self.update`. The caller ends the process afterwards when the code is new. */
  async update(o: { ui: boolean; code: boolean }): Promise<Record<string, unknown>> {
    const ui = join(this.root, 'packages/ui');
    const dist = join(ui, 'dist');
    // on the same disk as `dist`, so putting it in place is a rename; git and the hashes of the sources skip node_modules
    const [next, old] = [join(ui, 'node_modules/.tiller-next'), join(ui, 'node_modules/.tiller-old')];
    const [probe, tmp] = [join(this.dir, 'probe'), join(this.dir, 'tmp')];
    // what a killed one left behind
    if (!existsSync(dist) && existsSync(old)) await rename(old, dist);
    const clean = (): void => [next, old, probe, tmp].forEach((p) => rmSync(p, { recursive: true, force: true }));
    clean();
    for (const p of [probe, tmp]) mkdirSync(p, { recursive: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TILLER_|LISTEN_|SYSTEMD_|INVOCATION_ID|NOTIFY_SOCKET)/.test(k))) as Record<string, string>;
    const step = async (name: string, argv: string[], more: Record<string, string> = {}): Promise<void> => {
      const r = await this.run(argv[0] as string, argv.slice(1), { cwd: this.root, limit_ms: STEP_MS, env: { ...env, PATH: [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter), TMPDIR: tmp, ...more } });
      if (r.exit === 124) throw new Error(`${name} ${LATE}`);
      if (r.exit !== 0) throw new Error(`${name}: ${(r.err || r.out).trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
    };
    try {
      await step('install', ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline']);
      // side by side: a landed fix is to be on the page within seconds
      const made = await Promise.allSettled([
        o.ui ? step('page', ['pnpm', '--filter', '@tiller/ui', 'exec', 'vite', 'build', '--outDir', next]) : undefined,
        o.code ? step('start', [process.execPath, '--import', join(this.root, 'tools/ts.mjs'), join(this.root, 'packages/factory/src/cli.ts'), 'up', '--probe'], { TILLER_HOME: probe }) : undefined,
      ]);
      // both have ended: nothing still writes into what is removed below
      for (const r of made) if (r.status === 'rejected') throw r.reason;
      if (o.ui && !existsSync(join(next, 'index.html'))) throw new Error('page: the build left no index.html');
      if (o.ui) {
        if (existsSync(dist)) await rename(dist, old);
        await rename(next, dist).catch(async (e: unknown) => {
          if (existsSync(old)) await rename(old, dist);
          throw e;
        });
      }
      return { restart: o.code };
    } finally {
      clean();
    }
  }
}
