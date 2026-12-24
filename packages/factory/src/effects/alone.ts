// A command that nobody read before it runs, runs alone: no network but its own loopback, so no test site, no production
// and no database of this machine; and an environment made anew, with an empty home. Built-ins only: plain node runs this file.
import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

/** In a user and a network namespace of its own; the right that sets up the loopback is given away before the command starts. */
export function alone(argv: string[]): string[] {
  const { uid, gid } = userInfo();
  const setUp = 'ip link set lo up && exec setpriv --ambient-caps=-all --inh-caps=-all --no-new-privs -- "$@" 2>&1';
  return ['unshare', '--user', `--map-user=${uid}`, `--map-group=${gid}`, '--keep-caps', '--net', '--', 'sh', '-c', setUp, 'sh', ...argv];
}

const KEEP = /^(PATH|USER|LOGNAME|SHELL|LANG|TZ|TERM|LD_LIBRARY_PATH|LC_.*|HEAVY_.*|PLAYWRIGHT_.*|COREPACK_.*|PNPM_.*)$/;
/** `home` is an empty folder: no login, token or key lies under it. */
export function aloneEnv(home: string): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && KEEP.test(e[0])));
  // the package manager was fetched once; there is no network to fetch it again
  const corepack = process.env.COREPACK_HOME ?? join(homedir(), '.cache', 'node', 'corepack');
  return { ...env, HOME: home, TMPDIR: home, CI: '1', GIT_TERMINAL_PROMPT: '0', ...(existsSync(corepack) ? { COREPACK_HOME: corepack } : {}) };
}
