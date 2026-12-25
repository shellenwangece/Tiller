# The janitor: forgotten background work (REQ-546)

The `outside.janitor` key of `settings.json` also covers what was started in the background and forgotten. It is on wherever the
janitor is on. In a dry run (`"dry_run": true`) and in a shadow factory it only lists.

| Kind | Ended when | How |
| --- | --- | --- |
| a process whose working folder was removed, or belongs to a test run whose process ended | seen so for 20 min, and every process of the same task is in the same state | TERM, after 10 s KILL |
| a preview server (`next`, `vite`, `http.server`, `serve` and the like) that an AI session started or that runs in a worktree or session folder | no connection for a day | the same |
| a waiting loop or watch script (shells with `sleep`, `tail` or `inotifywait`, nothing else, no port) of a Claude Code session that no longer runs (only with the `scratch` key, which names the list of sessions) | seen so for 20 min | the same |
| a Postgres container with a test name, no restart policy, its data on disk (only with the `docker` key) | no client session for two days | `docker stop`; it is never removed, `docker start NAME` brings it back |

With `every_min` at 30 a process is gone at most 51 minutes after its folder. Before each signal everything is read again:
same pid and start time, same verdict.

Never touched: the daemon and its children, agent and terminal sessions, workers of attempts that have not ended, systemd
services, CI jobs, docker, emulators, database servers, containers that restart by themselves or belong to compose.

Listed for the coordinator and never ended: a task of which only a part lost its folder, a folder that was made again, a process
with a terminal, an idle server that is no known preview, a test database whose data lies in memory (stopping it would lose
the data) or whose name does not say test, a script of an ended session that does more than wait.

The coordinator stops its own loops, watch scripts and preview servers when it is done with them. While its session runs,
nothing ends them but the rule for idle previews.

## How idle is measured

Every 30 s the daemon reads the kernel's socket table, which keeps a closed connection for a minute. The clocks are in
`clean-idle.json` in the factory's home and outlive a restart; a hole of more than 10 min starts the connection clocks again. A database is asked
for its own count of sessions, in which the question itself is one.

## Where it shows

- `janitor.scanned`, field `leftovers`: `to_end`, `doubt` and the list with reasons.
- `janitor.reclaimed`, one fact for each process or container that was ended, with the reason. The effects are `process.end` and `container.stop`.
- Alert `janitor-leftovers` while something is on the list, and one line in the daemon's log per pass.

## Settings

```json
"janitor": { "leftovers": { "keep": ["my-proxy"], "max_per_run": 20 } }
```

`keep`: a part of a command, folder or container name that stays and is not listed. `"leftovers": false` turns it off.
