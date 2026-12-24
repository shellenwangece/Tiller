// Runs the landing command of a repository. It moves the base and takes minutes, and a landing of Tiller's own repository
// restarts Tiller half way: so it runs in a scope of its own and writes into a file, and neither ends with the service.
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
  return { exit: r.exit, output: `${saidSince(o.log, 0) ?? ''}${r.err}`.trim().slice(-KEEP) };
}

/** What the command wrote, if it began to after `since`; undefined: it did not get as far as the file. */
export function saidSince(log: string, since: number): string | undefined {
  try {
    // a file time may be a tick behind the clock
    return statSync(log).mtimeMs < since - 1000 ? undefined : readFileSync(log, 'utf8').trim().slice(-KEEP);
  } catch {
    return undefined;
  }
}

/** The command of this landing is still at work, whoever started it: its shell has the branch and the file as last words. */
export function landing(log: string, branch: string): boolean {
  return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).some((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').endsWith(`\0land\0${branch}\0${log}\0`);
    } catch {
      return false; // gone, or somebody else's
    }
  });
}
