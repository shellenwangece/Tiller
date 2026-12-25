# Architecture

Tiller is one local server plus a browser page. It records events about software work, derives every state and number from them, and calls no language model on its control path.

| Where | What |
| --- | --- |
| `packages/factory/src/state` | the log (SQLite) and the states |
| `packages/factory/src/work` | workers and verifiers |
| `packages/factory/src/outside` | readers of git, GitHub, deploys, machines |
| `packages/factory/src/effects` | everything that changes something outside |
| `packages/factory/src/front` | commands, the page, the phone |
| `packages/upkeep` | release, nightly tests and cleaning, beside the core |
| `packages/protocol` | what the server and the page share |
| `packages/ui`, `packages/world` | the page; they format readouts, never compute a number |

States are derived, never set. A readout that is not known is `unknown` with a reason, never `0`.

## The log of `packages/factory`

`log.db` is the one database: the main thread writes it (WAL, `synchronous = FULL`, `src/state/log.ts`) and no copy is kept in memory, so memory does not grow with the history. An event that was appended is on the disk; a write that cannot get there throws and nothing of it is stored. A disk that stands still holds the main thread in one call: the port, the pages, the health check and the push to the phone that tells of it are on the HTTP thread (`src/front/thread.ts`), and commands answer "not taken" meanwhile.
