// Processes that belong to a run of the gate: those whose working directory is inside its folder.
// Found this way they are caught even when they left the process group (a browser) or outlived a killed daemon.
import { readdirSync, readlinkSync } from 'node:fs';
import { sep } from 'node:path';

/** Their process ids, without this process. Linux only (/proc): elsewhere none. */
export function pidsUnder(dir: string): number[] {
  let names: string[];
  try {
    names = readdirSync('/proc').filter((n) => /^\d+$/.test(n));
  } catch {
    return [];
  }
  return names.map(Number).filter((p) => {
    if (p === process.pid) return false;
    try {
      const cwd = readlinkSync(`/proc/${p}/cwd`).replace(/ \(deleted\)$/, '');
      return cwd === dir || cwd.startsWith(dir + sep);
    } catch {
      return false; // gone, or another user's
    }
  });
}

/** Kill them; returns how many. */
export function killUnder(dir: string, signal: NodeJS.Signals = 'SIGKILL'): number {
  let n = 0;
  for (const p of pidsUnder(dir)) {
    try {
      process.kill(p, signal);
      n++;
    } catch {
      // gone
    }
  }
  return n;
}
