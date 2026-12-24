// One landing at a time (REQ-474). A helper process holds flock(1) on the file until its stdin closes: the kernel closes
// that pipe however this process ends, kill -9 included, so no lock is ever left behind. The gate's own processes do
// not inherit it. A second landing waits.
import { spawn, type ChildProcess } from 'node:child_process';

export type Lock = { held: () => boolean; release: () => void };
const BUSY = 75;

/** `busy` is called once when another landing holds the lock. Rejects when flock cannot run or the wait is aborted. */
export async function takeLock(file: string, busy: () => void, abort: AbortSignal): Promise<Lock> {
  return (await tryLock(file, ['-n'], abort)) ?? (busy(), (await tryLock(file, [], abort)) as Lock);
}

function tryLock(file: string, how: string[], abort: AbortSignal): Promise<Lock | undefined> {
  return new Promise((resolve, reject) => {
    // its own group: Ctrl-C ends the landing, which then cleans up while it still holds the lock
    const c: ChildProcess = spawn('flock', [...how, '-E', String(BUSY), file, 'sh', '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
    let held = false;
    const release = () => {
      held = false;
      c.stdin?.destroy();
    };
    const stop = () => {
      if (held) return;
      try {
        process.kill(-(c.pid as number), 'SIGTERM');
      } catch {
        // it has ended
      }
      reject(new Error('stopped while waiting'));
    };
    abort.addEventListener('abort', stop, { once: true });
    c.stdin?.on('error', () => {});
    c.once('error', (e) => reject(new Error(`cannot run flock (util-linux): ${e.message}`)));
    c.stdout?.once('data', () => {
      held = true;
      resolve({ held: () => held, release });
    });
    c.once('exit', (code) => {
      held = false;
      if (code === BUSY && how.length > 0) resolve(undefined);
      else reject(new Error(`flock ended with ${String(code)}`));
    });
  });
}
