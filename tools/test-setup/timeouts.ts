// The one place that decides how long a test may take (REQ-418). Every package gets these through `vitest.base.ts`;
// no test file writes a limit of its own (packages/daemon/src/test-limits.test.ts checks that).
//
// A limit here only catches a hang. It is never the budget of a fast operation: this machine often runs at load 40
// to 120, where a pure test took 8.4 s against vitest's 5 s default. A test about speed measures it in something
// load does not change: calls made, work done, one end of a run against the other.

/** Every test and hook. */
export const TEST_TIMEOUT = 60_000;

/** Tests and hooks that start a process (node, git, bash). `rules.ts` fails a test that has the wrong one of the two. */
export const SPAWN_TIMEOUT = 180_000;

/** The longest a test waits for one condition (`waitFor`). Below TEST_TIMEOUT, so a wait that never ends says what it waited for. */
export const WAIT_TIMEOUT = 50_000;
