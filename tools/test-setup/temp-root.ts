// The one place specs and tests get temp directories (REQ-374).
//
// Why: on 2026-12-20 /tmp held about 29,000 leaked `tiller-*` directories (36 GB). Every spec made its own
// `mkdtemp` dir under /tmp and most never removed it; copies of git objects and legacy fixtures are read-only
// (mode 444/555), so a plain `rm -r` fails on them as well.
//
// Rule: a process makes all its temp dirs under ONE root, `<base>/tiller-test-run-<pid>-<time>`, through `makeTemp`.
// The root is removed when the process ends (exit, and SIGINT/SIGTERM for standalone scripts), after a
// `chmod -R u+rwX` so read-only trees go too. `TMPDIR` points at the root, so `os.tmpdir()` callers and child
// processes (git, the daemon) land inside it as well. A root whose process died (SIGKILL, power) is swept by the
// next run (`sweepDeadRuns`) and, at the latest, by the daemon's janitor.
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killUnder } from '../land/src/procs.ts';
import { installGuard, takeGuardHits } from './guard.ts';

export const RUN_PREFIX = 'tiller-test-run-';
/** Older prefix of the vitest setup file; swept the same way. */
const LEGACY_RUN_PREFIX = 'tiller-vitest-';
const SHM = '/dev/shm';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Make a tree writable (a test may leave git objects or fixtures at 444/555), then remove it. Never throws. */
export function removeTree(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
    return;
  } catch {
    // fall through: open it up and retry
  }
  const open = (p: string): void => {
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink()) return;
      chmodSync(p, 0o700);
      if (st.isDirectory()) for (const e of readdirSync(p)) open(join(p, e));
    } catch {
      // already gone
    }
  };
  open(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // swept by the next run
  }
}

/**
 * Remove the run roots under `base` whose process is gone, and first end what still works in them: a test that was killed
 * ends nothing it started, and a gate has a process group of its own (REQ-546).
 */
export function sweepDeadRuns(base: string): number {
  let n = 0;
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return 0;
  }
  for (const name of names) {
    const prefix = name.startsWith(RUN_PREFIX) ? RUN_PREFIX : name.startsWith(LEGACY_RUN_PREFIX) ? LEGACY_RUN_PREFIX : undefined;
    if (!prefix) continue;
    const pid = Number(name.slice(prefix.length).split('-')[0]);
    if (Number.isInteger(pid) && pid > 0 && !alive(pid)) {
      killUnder(join(base, name));
      removeTree(join(base, name));
      n++;
    }
  }
  return n;
}

/** Where the run root goes: RAM when the machine has it (fsync-free SQLite), else the normal temp dir. */
function baseDir(): string {
  if (!process.env.TILLER_TEST_REAL_TMP && existsSync(SHM)) {
    try {
      accessSync(SHM, constants.W_OK);
      return SHM;
    } catch {
      // not writable: fall back
    }
  }
  return process.env.TILLER_TEST_BASE_TMP ?? tmpdir();
}

let root: string | undefined;
let hooked = false;

export type RootOptions = { /** Also end the process cleanly on SIGINT/SIGTERM (standalone scripts). Default true. */ signals?: boolean };

/**
 * The run root of this process, made on first use. A child process that inherits `TILLER_TEST_RUN_ROOT` from a
 * parent keeps using the parent's root and never removes it.
 */
export function runRoot(opts: RootOptions = {}): string {
  if (root) return root;
  const inherited = process.env.TILLER_TEST_RUN_ROOT;
  if (inherited && process.env.TILLER_TEST_RUN_OWNER !== String(process.pid) && existsSync(inherited)) {
    root = inherited;
    return root;
  }
  const base = baseDir();
  sweepDeadRuns(base);
  root = join(base, `${RUN_PREFIX}${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  process.env.TILLER_TEST_RUN_ROOT = root;
  process.env.TILLER_TEST_RUN_OWNER = String(process.pid);
  process.env.TMPDIR = root;
  // never in the daemon: drive/probe-exec.ts makes its temp dir here too, and the daemon needs the real commands
  if (/\.spec\.ts$/.test(process.argv[1] ?? '')) installGuard(root);
  if (!hooked) {
    hooked = true;
    process.on('exit', () => {
      const hits = takeGuardHits();
      if (hits.length > 0) {
        console.error(`test guard: refused ${hits.join(' | ')}`);
        process.exitCode = 1;
      }
      cleanupRun();
    });
    if (opts.signals !== false) {
      for (const sig of ['SIGINT', 'SIGTERM'] as const) {
        process.once(sig, () => {
          cleanupRun();
          process.exit(128 + (sig === 'SIGINT' ? 2 : 15));
        });
      }
    }
  }
  return root;
}

/** End what still works in this process's run root, then remove the root (also runs at exit). */
export function cleanupRun(): void {
  if (root && process.env.TILLER_TEST_RUN_OWNER === String(process.pid)) {
    killUnder(root);
    removeTree(root);
  }
}

/** A fresh directory `<prefix><random>` inside the run root. Always removed with the root. */
export function makeTemp(prefix = 'tmp-'): string {
  const r = runRoot();
  return mkdtempSync(join(r, prefix));
}

/**
 * The temp folder of a worker names the lock of its attempt. One whose lock lies outside every test's run root belongs to a
 * worker of a real factory that started or ended meanwhile: no test made it (REQ-576).
 */
function ofAWorker(dir: string): boolean {
  try {
    return !readFileSync(join(dir, '.tiller-lock'), 'utf8').includes(`/${RUN_PREFIX}`);
  } catch {
    return !existsSync(dir); // gone between the listing and now
  }
}

function parentOf(pid: number): number {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[1]);
  } catch {
    return 0;
  }
}

const descends = (pid: number, run: number): boolean => {
  for (let p = pid; p > 1; p = parentOf(p)) if (p === run) return true;
  return false;
};

/** Test processes that live now and do not descend from `run`: somebody else's tests on the same machine. */
export function otherRuns(bases: string[], run = process.pid): number[] {
  const pids = bases.flatMap((b) => {
    try {
      return readdirSync(b).filter((n) => n.startsWith(RUN_PREFIX)).map((n) => Number(n.slice(RUN_PREFIX.length).split('-')[0]));
    } catch {
      return [];
    }
  });
  return [...new Set(pids)].filter((pid) => {
    return pid > 0 && alive(pid) && !descends(pid, run);
  });
}

/** A process that does not descend from `run` works in `dir`, or has it in its command or environment. */
export function usedByOther(dir: string, run = process.pid): boolean {
  let pids: number[];
  try {
    pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number);
  } catch {
    return false;
  }
  const names = (read: () => string): boolean => {
    try {
      return read().includes(dir);
    } catch {
      return false; // gone, or another user's
    }
  };
  return pids.some((p) => (names(() => readlinkSync(`/proc/${p}/cwd`)) || names(() => readFileSync(`/proc/${p}/cmdline`, 'utf8')) || names(() => readFileSync(`/proc/${p}/environ`, 'utf8'))) && !descends(p, run));
}

/** Top-level `tiller-*` entries under `base` that are not a live run root: what a leak looks like. */
export function leftovers(base: string): string[] {
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return [];
  }
  return names.filter((n) => n.startsWith('tiller-') && !n.startsWith(RUN_PREFIX) && !n.startsWith(LEGACY_RUN_PREFIX) && !(n.startsWith('tiller-work-') && ofAWorker(join(base, n))));
}
