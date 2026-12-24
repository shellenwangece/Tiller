import { spawn } from 'node:child_process';

export type Ran = { exit: number; out: string; err: string };
type RunOptions = { cwd?: string; env?: Record<string, string>; limit_ms?: number; /** What it reads. */ input?: string };
export type Run = (command: string, args: string[], o?: RunOptions) => Promise<Ran>;

const KEEP = 4 * 1024 * 1024;

/** One command to its end. It never rejects: a command that cannot start ends with 127, one over its limit with 124. */
export const run: Run = (command, args, o = {}) =>
  new Promise((done) => {
    const child = spawn(command, args, { cwd: o.cwd, env: o.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    // one that ends without reading all of it says so by its exit, not here
    child.stdin.on('error', () => undefined);
    child.stdin.end(o.input);
    const text = { out: '', err: '' };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      try {
        process.kill(-(child.pid as number), 'SIGKILL');
      } catch {
        /* it has ended meanwhile */
      }
    }, o.limit_ms ?? 120_000);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (text.out = (text.out + d).slice(-KEEP)));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (text.err = (text.err + d).slice(-KEEP)));
    const end = (exit: number, more = ''): void => {
      clearTimeout(timer);
      done({ exit, out: text.out, err: text.err + more });
    };
    child.once('error', (e) => end(127, String(e)));
    child.once('close', (code) => end(late ? 124 : (code ?? 1), late ? `\nstopped after ${(o.limit_ms ?? 120_000) / 1000} s` : ''));
  });

/** The output of a command that has to succeed. */
export async function must(r: Run, command: string, args: string[], o?: RunOptions): Promise<string> {
  const x = await r(command, args, o);
  if (x.exit !== 0) throw new Error(`${command} ${args.slice(0, 4).join(' ')} ended with ${x.exit}: ${(x.err || x.out).trim().slice(-400)}`);
  return x.out.trim();
}

export const git = (r: Run, cwd: string, ...args: string[]): Promise<string> => must(r, 'git', ['-C', cwd, ...args]);
