// A test never reaches the real docker, services or remotes of this machine (REQ-418: a janitor test ran the real
// `docker builder prune --force` on every check). Vitest (tmpfs.ts) and standalone `*.spec.ts` scripts (temp-root.ts) get
// a folder with stand-ins first on PATH, so child processes are covered too. A stand-in answers `--version` and refuses everything else: it logs the call and exits 97.
// A logged call fails the test (rules.ts) or the standalone spec (temp-root.ts), also when the code under test
// swallowed the exit code. A test that needs one of these commands puts its own fake in front on PATH.
// git stays real, for local repositories only: git itself refuses every transport but `file`.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const GUARDED = ['docker', 'systemctl', 'loginctl', 'gh', 'ssh', 'scp', 'fly', 'flyctl', 'claude', 'codex', 'opencode', 'powershell.exe', 'xdg-open'];
const DIR = 'guard-bin';
let log: string | undefined;

export function installGuard(root: string): void {
  const bin = join(root, DIR);
  log = join(root, 'guard.log');
  mkdirSync(bin, { recursive: true });
  for (const name of GUARDED) {
    writeFileSync(join(bin, name), `#!/bin/sh\nif [ "$1" = --version ]; then echo "${name} 0.0.0 (test stand-in)"; exit 0; fi\necho "${name} $*" >> '${log}'\necho "test guard: ${name} $* refused, a test must use a fake" >&2\nexit 97\n`, { mode: 0o755 });
  }
  const rest = (process.env.PATH ?? '').split(delimiter).filter((p) => !p.endsWith(`/${DIR}`));
  process.env.PATH = [bin, ...rest].join(delimiter);
  // the same for a call by absolute path
  process.env.DOCKER_HOST = `unix://${join(root, 'no-docker.sock')}`;
  process.env.GIT_ALLOW_PROTOCOL = 'file';
  process.env.GIT_TERMINAL_PROMPT = '0';
}

/** The calls the stand-ins refused since the last time this was asked. */
export function takeGuardHits(): string[] {
  if (!log || !existsSync(log)) return [];
  const hits = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  rmSync(log, { force: true });
  return hits;
}
