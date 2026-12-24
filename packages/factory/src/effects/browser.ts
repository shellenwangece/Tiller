// Opens a page in the browser of the person at this machine, for a command they or their assistant ran (`tiller login`).
// No factory is asked: it changes nothing outside.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** PowerShell alone takes seconds on a busy machine. */
const LIMIT_MS = 60_000;

const inWsl = (): boolean => {
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
};

/** Runs one opener. Resolves to why it failed, or undefined. */
const start = (cmd: string, args: string[], stdin: string): Promise<{ missing: boolean; why: string } | undefined> =>
  new Promise((done) => {
    const c = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: LIMIT_MS });
    c.once('error', (e: NodeJS.ErrnoException) => done({ missing: e.code === 'ENOENT', why: `${cmd}: ${e.code ?? 'failed'}` }));
    c.once('exit', (code, signal) => done(code === 0 ? undefined : { missing: false, why: `${cmd}: exit ${code ?? signal}` }));
    c.stdin.on('error', () => undefined);
    c.stdin.end(stdin);
  });

/** Opens `url` in the person's default browser. Resolves to why it could not, or undefined. */
export async function openBrowser(url: string): Promise<string | undefined> {
  if (process.platform === 'darwin') return (await start('open', [url], ''))?.why;
  if (!inWsl()) return (await start('xdg-open', [url], ''))?.why;
  // the person's browser is on Windows. The link goes in on stdin.
  const args = ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; Start-Process ([Console]::In.ReadLine())'];
  const first = await start('powershell.exe', args, `${url}\n`);
  // a service's PATH has no Windows folders
  return (first?.missing ? await start('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', args, `${url}\n`) : first)?.why;
}
