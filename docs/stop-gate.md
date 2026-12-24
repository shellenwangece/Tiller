# Stop gate (REQ-414)

Blocks "turn end" while machine-doable work is left. Idle must mean everything a machine can do is done.

## Contract

`tiller stop-gate [--factory F] [--ceiling N] [--full]` prints one JSON line on stdout and exits 0, always:

```json
{"allow": false, "reasons": [{"code": "free-slot-ready", "ref": "REQ-1", "action": "dispatch REQ-1"}]}
```

`allow` is false when any of these holds:

| code | when | action |
| --- | --- | --- |
| `free-slot-ready` | a free worker slot and a ready card that is not parked, user-only or time-gated (one reason per free slot) | `dispatch REQ-x` |
| `merged-unaccepted` | card merged, the test build holds its merge commit (or no deploy is needed), no verifier running | `dispatch verifier REQ-x` |
| `wait-without-condition` | a waiting card needs somebody to act: see [Waits](#waits) | `set condition or act REQ-x` |
| `unacked-alert` | an open error or warning alert that is not acknowledged (or whose ETA passed) and is not in the person's queue | `ack alert ID` |

`allow` is true with empty `reasons` otherwise. Fail-open: if the gate cannot judge, the command prints `{"allow":true,"reasons":[],"error":"..."}` and says the same on stderr.

## Waits

Both boards use one rule. A wait blocks when any of these holds:

- it names no condition;
- it has no check time, or one that cannot be read;
- its check time has passed (a check time equal to now has not);
- nothing can check it (`none`) and it is unhandled: a script gave it up and nobody has acted.

A `none` wait on which a person owes the answer never blocks. A `none` wait that somebody set, with its check time still ahead, does not block.

Tiller's side is `packages/factory/src/front/snapshots.ts`.

| table | old board | Tiller |
| --- | --- | --- |
| `on` | `Wait-on` | the kind of `wait.set`; `none` for an outside person |
| `check_at` | `Check-at` | the next check of the wait, or of the outside person; none once the wait is stuck or failed |
| `person` | an open `Ask`, or Blocked | the card waits for you, or on an outside person |
| `unhandled` | `Wait` says 待协调者处理 | the wait is stuck or failed |

## Speed

A turn end cannot wait for the whole log to be derived (over 30 s on 100,000 facts). So:

- After each pass over new facts the daemon writes the state a verdict needs to `stop-gate.json`, beside `facts.db`.
- The command reads that file and, read-only, the facts committed since. It never asks the daemon process, so a busy or stopped daemon does not slow it.
- Anything a newer fact names (a card, its branch, PR or session, an alert) is left out: its state may be over. After a newer fact about workers, no free slot is assumed. Clock conditions use the reader's clock.
- A file older than 10 minutes with newer facts behind it is reported on stderr. More than 5,000 newer facts: fail open.
- No file: a log of up to 5,000 facts is derived on the spot; a larger one fails open. `--full` always derives.

`packages/factory/src/cli.ts` starts the command without loading the rest of the CLI, and plain `node` can run it. Under disk load the full CLI alone can take most of a minute to load.

A daemon from before this version writes no file: restart it first.

## Shared by the old board and Tiller

The verdict is one pure function in `packages/factory/src/front/snapshots.ts`.

- Tiller: `stopGateSnapshot` (`stopgate/facts.ts`) reads the flow view (stage, holder, wait), the dispatcher's ceiling and running count, the idle view's gate, and the alert view; `inputOf` (`stopgate/snapshot.ts`) adds the newer facts and the clock.
- Old board: its `stop-gate` command maps its own cards, slots and alerts and prints the same line. The contract above and the table of waits, not this code, are what the two share.

## Hook

`scripts/stop-gate-hook.sh` is a Claude Code Stop hook. It reads the hook JSON on stdin, runs the command, and prints `{"decision":"block","reason":"..."}` when `allow` is false. Anti-loop: after 3 blocks in a row with identical reasons, the next stop ends the turn and the reasons are shown to the user (`systemMessage`). Any failure, and a command slower than the limit, lets the turn end, never silently: the reason goes to stderr, to the user (`systemMessage`) and to `gate.log` in the state directory. State is one counter file per session.

Environment: `TILLER_STOP_GATE_CMD` (default: this checkout's `main.ts stop-gate` with plain node), `TILLER_STOP_GATE_STATE` (counters and `gate.log`), `TILLER_STOP_GATE_TIMEOUT` (seconds, default 10). The command reads `TILLER_HOME`.

It is not installed by anything in this repo. Hooks are configuration; a person adds it. Example for `~/.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "TILLER_HOME=/path/to/home /path/to/tiller/scripts/stop-gate-hook.sh" }] }
    ]
  }
}
```

A home with several factories needs its own command: `TILLER_STOP_GATE_CMD="node --disable-warning=ExperimentalWarning /path/to/tiller/packages/factory/src/cli.ts stop-gate --factory F"`. Node 22.18 or later.

Check it by hand first: `tiller stop-gate --factory F`, then `echo '{"session_id":"x"}' | scripts/stop-gate-hook.sh`.
