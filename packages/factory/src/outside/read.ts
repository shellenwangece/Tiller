import { asQuota } from '../effects/model-gate.ts';
import { createInterface } from 'node:readline';
// The processes the outside part starts: its own reader, git, ssh, the login of `gh`, and the script that asks Claude for
// its quota. All of them read.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loop, NoAnswer, Refused } from './net.ts';

export const home = (p: string): string => (p.startsWith('~/') ? `${homedir()}/${p.slice(2)}` : p);

type Ran = { code: number | null; out: string; err: string };
/** Runs a command. The limit counts only time in which we ran ourselves; over it: `NoAnswer`. */
export function run(cmd: string, args: string[], o: { cwd?: string; limit_ms?: number } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    let late = false;
    const env = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };
    const c = execFile(cmd, args, { ...(o.cwd ? { cwd: o.cwd } : {}), env, maxBuffer: 1 << 28 }, (e, out, err) => {
      off();
      const code = e ? (typeof e.code === 'number' ? e.code : null) : 0;
      if (late) reject(new NoAnswer(`${cmd}: no answer in time`));
      else if (code === null) reject(new Refused(`${cmd}: ${(e as NodeJS.ErrnoException).code ?? 'ended'}`));
      else resolve({ code, out, err });
    });
    const off = loop.limit(o.limit_ms ?? 60_000, () => ((late = true), c.kill('SIGKILL')));
  });
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run('git', ['-c', 'core.quotepath=off', ...args], { cwd });
  if (r.code !== 0) throw new Refused(`git ${args[0]}: ${r.err.trim().split('\n').at(-1)?.slice(0, 200) ?? r.code}`);
  return r.out;
}

/** The token of the user's own `gh` login, kept in memory only. A failure is not kept: the next read tries again. */
export function ghToken(): () => Promise<string> {
  let token = '';
  return async () => {
    if (token) return token;
    const r = await run('gh', ['auth', 'token', '-h', 'github.com']);
    if (r.code !== 0 || !r.out.trim()) throw new Refused('no_key'); // what gh printed could hold a secret
    return (token = r.out.trim());
  };
}

export type SshTarget = { host: string; user: string; key: string };
/** One fixed command on another machine. Fails with a short reason; what ssh printed is never passed on. */
export async function ssh(t: SshTarget, command: string): Promise<string> {
  if (!/^[\w.-]{1,253}$/.test(t.host) || !/^[\w.-]{1,64}$/.test(t.user)) throw new Refused('failed');
  if (!existsSync(home(t.key))) throw new Refused('no_key');
  const r = await run('ssh', ['-i', home(t.key), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', `${t.user}@${t.host}`, command], { limit_ms: 20_000 });
  if (r.code === 0) return r.out;
  const has = (...words: string[]): boolean => words.some((w) => r.err.toLowerCase().includes(w));
  if (has('permission denied')) throw new Refused('auth');
  if (has('host key verification failed', 'identification has changed')) throw new Refused('host_key');
  if (has('connection refused')) throw new Refused('refused');
  if (has('timed out', 'timeout')) throw new NoAnswer('timeout');
  if (has('no route to host', 'network is unreachable', 'could not resolve')) throw new NoAnswer('no_route');
  throw new Refused('failed');
}

/** One value: from the environment, else from the `KEY=value` file. Only names are in the settings. */
export function secret(name: string | undefined, file?: string): string {
  let v = name && process.env[name];
  if (!v && name && file) {
    try {
      v = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*(.*?)[ \\t]*$`, 'm').exec(readFileSync(home(file), 'utf8'))?.[1]?.replace(/^(["'])(.*)\1$/, '$2');
    } catch {
      // the message must not name the file
    }
  }
  if (!v) throw new Refused('no_key');
  return v;
}

/** Lets the tool write its usage file anew. A process group of its own: a script that hangs leaves nothing behind. */
export function askClaudeQuota(file: string): Promise<void> {
  const script = fileURLToPath(new URL('../../../../scripts/refresh-claude-usage.sh', import.meta.url));
  return new Promise((resolve, reject) => {
    const c = spawn('bash', [script, file], { detached: true, stdio: 'ignore' });
    const off = loop.limit(170_000, () => c.pid && process.kill(-c.pid, 'SIGKILL'));
    c.once('error', (e) => (off(), reject(e)));
    c.once('exit', (code) => (off(), code === 0 ? resolve() : reject(new Refused(`quota script: ${code}`))));
  });
}

/** Codex tells its own limits over its app server: no model is called, so it costs nothing to ask. */
export function askCodexQuota(command = 'codex'): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const c = asQuota(() => spawn(command, ['app-server'], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] }));
    // a program that has ended already has no group left to end
    const stop = () => {
      try {
        if (c.pid) process.kill(-c.pid, 'SIGKILL');
      } catch {
        // gone
      }
    };
    const off = loop.limit(30_000, () => (stop(), reject(new Refused('quota: no answer'))));
    const say = (m: object) => c.stdin.write(`${JSON.stringify(m)}\n`);
    c.once('error', (e) => (off(), reject(e)));
    c.once('close', () => (off(), reject(new Refused('quota: no answer'))));
    c.stdin.on('error', () => undefined);
    createInterface({ input: c.stdout }).on('line', (line) => {
      let m: { id?: number; result?: { rateLimits?: Record<string, unknown> } };
      try {
        m = JSON.parse(line) as typeof m;
      } catch {
        return;
      }
      if (m.id === 1) {
        say({ method: 'initialized' });
        say({ id: 2, method: 'account/rateLimits/read' });
      } else if (m.id === 2) {
        off();
        stop();
        if (m.result?.rateLimits) resolve(m.result.rateLimits);
        else reject(new Refused('quota: refused'));
      }
    });
    say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'tiller', version: '1' } } });
  });
}

/** The reading process. It ends by itself when its input closes, so it never outlives us. */
export function startReader(script = fileURLToPath(new URL('./reader.ts', import.meta.url))): ChildProcess {
  const tool = (name: string): string => fileURLToPath(new URL(`../../../../tools/${name}`, import.meta.url));
  // A service that runs what was built starts its reader the same way and holds it small too (REQ-722). No heap limit: what
  // the reader holds grows with what the AI tools wrote, and at 96 MiB a machine with a month of transcripts runs out.
  if (!process.execArgv.some((a) => a.endsWith('tools/built.mjs'))) return spawn(process.execPath, ['--import', tool('ts.mjs'), script], { stdio: ['pipe', 'pipe', 'inherit'] });
  const small = ['--max-semi-space-size=2', '--optimize-for-size', '--disable-warning=ExperimentalWarning'];
  const env = { ...process.env, MALLOC_ARENA_MAX: '2', MALLOC_TRIM_THRESHOLD_: '131072', MALLOC_MMAP_THRESHOLD_: '131072' };
  return spawn(process.execPath, [...small, '--import', tool('built.mjs'), script], { stdio: ['pipe', 'pipe', 'inherit'], env });
}
