# Architecture

Tiller is one local server plus a browser page. It records events about software work, derives every state and number from them, and calls no language model on its control path.

| Where | What |
| --- | --- |
| `packages/factory/src/state` | the log (SQLite) and the states |
| `packages/factory/src/work` | workers and verifiers |
| `packages/factory/src/outside` | readers of git, GitHub, deploys, machines |
| `packages/factory/src/effects` | everything that changes something outside |
| `packages/factory/src/front` | commands, the page, the phone |
| `packages/protocol` | what the server and the page share |
| `packages/ui`, `packages/world` | the page; they format readouts, never compute a number |

States are derived, never set. A readout that is not known is `unknown` with a reason, never `0`.

## The log of `packages/factory`

`log.db` is read into memory at the start; from then on a thread writes every commit to the file, in order and with `synchronous = FULL` (`src/state/writer.ts`). So no disk stops the main loop. `stored()` resolves when everything so far is on the disk: a person's word, a verdict and a lease wait for it. A power cut or a kill can lose what was not confirmed yet, at most the last seconds of readings, never the file and never something in the middle. Memory grows by about 430 bytes per event, some 65 MB a month at 5,000 events a day.
