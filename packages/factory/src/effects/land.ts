// Runs the landing command of a repository. It moves the base and takes minutes, and a landing of Tiller's own repository
// restarts Tiller half way: so it runs in a scope of its own and writes into a file, and neither ends with the service.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Run } from './run.ts';

export const SCOPE = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--'];
/** It only catches a hang: the landing tool has limits of its own, and waits for the landings before it. */
const LIMIT_MS = 4 * 60 * 60_000;
const KEEP = 1500;

export type LandOrder = { command: string; branch: string; cwd: string; env: Record<string, string>; log: string; /** Words before the command. */ scope: string[] };

export async function landBranch(run: Run, o: LandOrder): Promise<{ exit: number; output: string }> {
  mkdirSync(dirname(o.log), { recursive: true, mode: 0o700 });
  // the branch and the file are words of their own: no shell reads them as more
  const [program = '', ...args] = [...o.scope, 'sh', '-c', `exec > "$2" 2>&1; ${o.command} "$1"`, 'land', o.branch, o.log];
  const r = await run(program, args, { cwd: o.cwd, env: o.env, limit_ms: LIMIT_MS });
  let said = '';
  try {
    said = readFileSync(o.log, 'utf8');
  } catch {
    /* it did not get as far as the file */
  }
  return { exit: r.exit, output: `${said}${r.err}`.trim().slice(-KEEP) };
}
