// An agent runs as a systemd user unit of its own: it outlives a restart of Tiller, whatever it leaves behind ends with it,
// and systemd says whether it lives. How it ended stands in a file, because systemd forgets a unit that is gone.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLI_CREDENTIAL_ENV } from '../work/claude.ts';
import { workOnly } from './model-gate.ts';
import type { Run } from './run.ts';

export type UnitSpec = { unit: string; cwd: string; argv: string[]; env: Record<string, string>; /** Files: `env`, what it reads, writes, and how it ended. */ env_file: string; stdin: string; out: string; err: string; exit: string };
export type UnitEnd = { how: 'exited' | 'killed'; code: string };
/** Systemd, or a stand-in in a test. */
export type Units = { start(s: UnitSpec): Promise<void>; alive(unit: string): Promise<'yes' | 'no' | 'unknown'>; stop(unit: string): Promise<void> };

/** The unit inherits nothing from Tiller: its PATH is this one, with the node of the repository first. */
export const pathOf = (...first: string[]): string => [...first, `${homedir()}/.local/bin`, '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');

const quoted = (v: string): string => `"${v.replace(/[\\"$`]/g, '\\$&')}"`;

const writeHere = async (file: string, text: string): Promise<void> => writeFileSync(file, text, { mode: 0o600 });

/** `write`: puts a file on the machine that `run` runs on. */
export const systemd = (run: Run, write = writeHere): Units => ({
  async start(s) {
    workOnly(s.unit);
    await write(s.env_file, Object.entries(s.env).map(([k, v]) => `${k}=${quoted(v)}\n`).join(''));
    const properties = [
      `EnvironmentFile=${s.env_file}`, `UnsetEnvironment=${CLI_CREDENTIAL_ENV.join(' ')}`, `StandardInput=file:${s.stdin}`, `StandardOutput=append:${s.out}`, `StandardError=append:${s.err}`,
      `ExecStopPost=/bin/sh -c 'echo $EXIT_CODE $EXIT_STATUS > "$0"' ${s.exit}`, 'TimeoutStopSec=20',
      // a script that starts itself for ever fails its own agent, not the whole machine
      'TasksMax=4096',
    ];
    // systemd would put the value of a $NAME into the command line, where everybody can read it
    const args = ['--user', '--quiet', '--collect', '--expand-environment=no', '--service-type=exec', `--unit=${s.unit}`, `--working-directory=${s.cwd}`, ...properties.flatMap((p) => ['--property', p]), '--', '/usr/bin/env', ...s.argv];
    const r = await run('systemd-run', args, { limit_ms: 60_000 });
    if (r.exit !== 0) throw new Error(`systemd-run ended with ${r.exit}: ${r.err.trim().slice(-300)}`);
  },
  async alive(unit) {
    const r = await run('systemctl', ['--user', 'show', '--property=ActiveState', '--value', `${unit}.service`], { limit_ms: 10_000 });
    const state = r.out.trim();
    if (r.exit !== 0 || !state) return 'unknown';
    return state === 'inactive' || state === 'failed' ? 'no' : 'yes';
  },
  async stop(unit) {
    const r = await run('systemctl', ['--user', 'stop', `${unit}.service`], { limit_ms: 60_000 });
    if (r.exit !== 0 && !/not loaded/.test(r.err)) throw new Error(`systemctl stop ended with ${r.exit}: ${r.err.trim().slice(-300)}`);
  },
});

/** Undefined: there is no word of an end, so the machine stopped under it. */
export function endOf(file: string): UnitEnd | undefined {
  if (!existsSync(file)) return undefined;
  const [how, code = ''] = readFileSync(file, 'utf8').trim().split(' ');
  return { how: how === 'exited' ? 'exited' : 'killed', code };
}

/**
 * The `tiller` of a session, in a folder that stands first on its PATH. It runs on the node of Tiller, whatever node the
 * repository uses, and knows only the two calls of a verifier. Returns the folder.
 */
export function writeCli(dir: string): string {
  const file = join(dir, 'tiller');
  const text = `#!/bin/sh\nexec '${process.execPath}' '${new URL('./verify-cli.ts', import.meta.url).pathname}' "$@"\n`;
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return dir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, text, { mode: 0o755 });
  renameSync(`${file}.new`, file);
  return dir;
}
