// The environment a run of the gate gets. Node built-ins only, so plain node can load it without an install.
import { realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

const KEEP = /^(HOME|PATH|USER|LOGNAME|SHELL|LANG|TZ|TERM|LD_LIBRARY_PATH|LC_.*|XDG_.*|HEAVY_.*|PLAYWRIGHT_.*|COREPACK_.*|PNPM_.*)$/;

/** Only what the tools need: no key, no TILLER_* setting and no GIT_* of the daemon reaches the code of a commit. */
function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && KEEP.test(e[0])));
}

export function stepEnv(home: string, libPath?: string): Record<string, string> {
  const env = cleanEnv(process.env);
  const path = (env.PATH ?? '').split(delimiter);
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  };
  // the checks run on the Node that runs this, also when the shell's default is another one
  const node = path.map((p) => real(join(p, 'node'))).find(Boolean);
  if (node !== real(process.execPath)) path.unshift(dirname(process.execPath));
  const libs = [libPath, env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
  // pnpm, vite and knip keep node's compile cache in /tmp and look there before they begin: a stalled disk held them up (REQ-507)
  return { ...env, NODE_DISABLE_COMPILE_CACHE: '1', PATH: path.join(delimiter), ...(libs ? { LD_LIBRARY_PATH: libs } : {}), TILLER_HOME: home, VITEST_MAX_WORKERS: String(Math.min(8, availableParallelism())) };
}
