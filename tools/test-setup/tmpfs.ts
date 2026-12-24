// Vitest setup file: give every test worker its own temp root (REQ-374), on RAM (/dev/shm) when the machine has one.
//
// Why RAM: most storage, daemon and adapter tests create SQLite files, and every create, WAL switch and close waits on
// fsync. On a busy machine with a shared disk one of those waits takes 100 ms to several seconds, so a test that
// needs 1 ms of real work times out at 5 s. On tmpfs the same steps take about 1 ms and no other process's disk
// traffic can slow them. Durability is not what these tests check (crash and fsync behaviour has no test that
// needs a real disk).
//
// The root, its removal (read-only trees included) and the sweep of roots left by killed workers live in
// `temp-root.ts`. `os.tmpdir()` reads TMPDIR on each call, so tests that still use `tmpdir()` directly
// follow without any change, and so do child processes (git, the daemon).
import { afterAll } from 'vitest';
import { installGuard } from './guard.ts';
import { cleanupRun, runRoot } from './temp-root.ts';

// no fallback to the normal temp dir: without a run root there is no guard, and tests must not run without it
installGuard(runRoot({ signals: false }));
afterAll(cleanupRun);
