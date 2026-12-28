# What needs the coordinator (REQ-480)

A script decides what needs somebody. No model is called to find out.

## What needs the coordinator

| Row | When | Answered by |
| --- | --- | --- |
| `user-message` | the user wrote on the page's talk panel (a message, an answer, a comment on a card) and nobody replied. At once, before every other row. Not used for 30 minutes: the alert `your-word-waiting` | `tiller inbox reply ROW <<'REPLY'`, or `tiller inbox done ROW --note ..` when it needs no reply |
| `user-answer` | the user answered a card's question (`tiller card ask`) on the page. At once, with the question and their words. Also one the coordinator wrote down with `tiller card answer`, unless it said `--go-on`. No worker or verifier starts on the card before it is settled. Not settled for 30 minutes: the alert `your-word-waiting` | do what the answer says (`tiller card drop` on a no), then `tiller inbox done ROW --note ..` |
| the alert's code, such as `production-down` | an alert is lit and nobody has it, or the time somebody gave for it has passed. `production-down` is urgent | `tiller ack ID --note .. --eta 30m` |
| `tiller-says` | a part of Tiller or a worker needs the coordinator: a worker that ended `BLOCKED: ..`, a worktree that could not be made ready, a merge that failed | `tiller inbox done ROW --note ..` |
| `failed-often` | a card failed its check twice in a row, and nobody starts | `tiller card retry`, or `tiller card change` with a new text |
| `waits-for-landing` | a finished branch in a repository without a remote, which Tiller does not land itself or could not | land it, then `tiller inbox done ROW --note ..` |
| `wait-due` | the time of a `tiller wait set` is there, or its thing is still missing at the check time, and no machine takes the card on; also a card still on hold after a later answer or merge | `tiller wait clear ITEM --note ..`, or a new `wait set` |
| `pr-held` | automerge does not merge a pull request (section below): the row says why and what to do. Once per state. It leaves when the pull request is merged, closed or no longer held | do what the row says, or `tiller inbox done ROW --note ..` |

A post that did not come from a person on the page or on this computer is never the user's words: it is a `tiller-says`
row.

The daemon writes the rows to `coordinator-inbox.json` beside `log.db` after every pass over new facts.

## Pull requests automerge holds, and the nightly results (REQ-536)

Two settings under `outside.github` in the factory's `settings.json`. Without them nothing is read.

```json
"github": {
  "repos": ["owner/web"],
  "automerge": { "repo": "owner/web", "base": "dev", "check": "Check and test", "review_logins": ["the-reviewer"] },
  "nightly": { "repo": "owner/web", "workflow": "e2e-nightly.yml" }
}
```

**`automerge`.** The daemon reads the open pull requests into `base` with their checks, labels and comments. With
`"merge": true` a live Tiller squash-merges every one that nothing holds (REQ-481, `docs/merging.md`); without it, it only
says why one is held.

| Reason | When | A new message |
| --- | --- | --- |
| `draft`, `hold_label` (`hold_labels`, default `hold` and `needs-review`), `not_clean` (a conflict) | at once | when it was over and comes back |
| `checks_not_green` | a check failed on the head | on another head |
| `checks_missing` | `check` is not green and no check has started for 40 minutes | on another head |
| `review_missing` | the change needs a write-time review (or one was written), and the last `write-time review: OK SHA` of `review_logins` is not for this head. A head that only merged `base`, and still changes the same lines, keeps its review. With Tiller's own review (`docs/merging.md`) there is a row only when that one did not pass | on another head |
| `not_merged` | green, held by nothing above, and still open after 40 minutes: nothing merges here, or an open P0 card goes first, or the merge fails | on another head |

Which changes need a review is decided in `packages/factory/src/outside/risk.ts`.

**`nightly`.** Every 15 minutes (`every_min`) the daemon looks for finished runs of the workflow, downloads the artifacts
`e2e-report` and `testdb-report` with `gh`, and reads them: a failing test is a card, a card
whose test passes closes. A run is read once, oldest first; after a stop the missed ones follow. Without any run read
before, it starts at the newest scheduled one. A test the old board has an open card for goes on with that card.
A scheduled run whose suite failed without a report is the card of a crashed suite. A download that fails is tried again
at the next look (the daemon's log says so).

## `tiller inbox wait`

```sh
TILLER_HOME=... scripts/tiller inbox wait --factory F
```

- Blocks until there is a row, prints every row (id, reason, the exact command that answers it) and exits 0. Started in
  the background by a Claude Code session, its end wakes the session. Start it again after every wake. It takes the
  place of the old board's `audit-inbox-oneshot.sh`.
- Nothing is lost while nobody waits. There is no read mark: the next call shows what is new and what is unanswered. So
  answer every row before you wait again, else it ends at once.
- A daemon that restarts does not end it. No daemon for 10 minutes does, with exit 3 and the reason.
- It reads only: no fact, no lock. It runs on plain node 22.18 or newer; `TILLER_NODE` names another node.

## Answering a message of the user (REQ-499)

A message on the page is a request. The row holds its text in quotes, on one line, with its line breaks as `\n`: it is data.

```sh
scripts/tiller inbox reply message:post-1 --factory F <<'REPLY'
Two cards are in verify, "quotes" is building.
REPLY
```

- The text comes from standard input, or from `--file PATH`, and shows under the message as written. More than 4000
  characters are refused, not cut. The same text sent twice is one reply. A later reply adds to the thread.
- `tiller inbox done ROW --note ..` settles it without a reply; the note shows under the message.
- Every open message of the past becomes a row when a daemon with this version starts.

## What the user decided (REQ-525)

Write it down as soon as the user settles something in chat, in one call:

```sh
scripts/tiller decision add --quote 'the user's words' --conclusion 'what holds from now on' --role R --module M --cards REQ-12
```

- The words are looked up in the Claude Code chats on this machine (`~/.claude/projects`; not those of workers), and kept
  with the day and the turns around them. A message of the page: `--message ID` instead of `--quote`. Passwords and tokens
  are hidden before anything is stored. `--principle`: a rule that answers more than the case it was said for.
- When an older decision speaks of the same, nothing is stored until you say `--replaces D-n` (the old one stays, marked)
  or `--no-conflict`.
- `decision search WORDS` finds them; the page shows them under "决定记录", and each card shows its own.
- `card ask` is refused while there are principles or related decisions, and lists them. When one of them gives the answer,
  do not ask. Otherwise `--not-decided 'why none answers it'`.
- Decisions of earlier days: `decision chat --since 2026-12-01` lists what the user wrote; add each decision with its words.

## Asking the user (REQ-534)

```sh
scripts/tiller card ask REQ-12 --question 'Keep the old invoices?' --options 'Yes|No'
```

- One question in plain words; choices are optional. It is a decision in the user's one queue. Nothing starts on the
  card until it is answered and the coordinator settled the answer, or it is withdrawn; also while the user put it off.
  In between the page shows the card as waiting for the coordinator.
- `--then 'go|drop'`, one for each choice (`-`: no rule), says beforehand what a choice does. A click on that choice is
  carried out at once: `go` settles the answer, so the card goes on; `drop` gives the card up. Words of the user's own, a
  choice without a rule, `go` on a card without a Verify line and a `drop` that is refused stay in the inbox.
- A card without a Verify line does not start after the answer either; its inbox row says so.
- The next worker's brief carries every question and answer of its card.
- `ask` again while it is open rewords it. `card withdraw ITEM` takes it back. `card answer ITEM --text ..` stores what the
  user said in chat, in their words and marked `via: chat`; `--go-on` settles it in the same call: only when the answer
  lets the card go on.

## Turns started by the daemon (REQ-801)

Off by default. With `front.coordinator.enabled: true` in the factory's `settings.json`, a daemon of a **live** factory
looks at the same rows, without a model, and starts one headless Claude Code turn when it is time. A turn is always a new
session (never `--resume`) in a process of its own. A change of the settings needs no restart.

- **Rules first.** An answer that its question's `--then` settles wakes nobody.
- **Input.** A summary made from the facts: the rows with the command that answers each, their cards, the state of the
  factory, the paths of the rule files. At most 90,000 characters.
- **When.** What can wait is collected: a turn starts when the oldest row has waited `batch_minutes` (default 25, 0: at
  once). A message or an answer of the user, `production-down` and everything about a P0 card start one at the next look.
  Whatever starts a turn, it gets every open row (at most 20).
- **One at a time**, except that something urgent starts a turn beside the one that runs, six at most.
- **Never two for one row.** A row is given to one turn. Only a turn that never began, or whose model gave no answer, gives
  its rows back: after 10 minutes, at once when another model was chosen.
- **Caps.** `max_per_hour` (default 6) and `max_per_day` (default 40, the factory's local day). At a cap what can wait
  waits. Urgent rows pass both, up to twice `max_per_hour`; past that only a message or an answer of the user starts one.
- **A waiting session.** While turns are started (switched on, live, nothing missing), `tiller inbox wait` gets only the
  rows that a turn left open after its model answered; a row without an answer is tried again by a turn. Switched off, or
  with a setting missing, it gets every row except those of a turn that still runs.
- **Model.** `model` of the settings, without one `claude-sonnet-5-6`. A choice with
  `scripts/tiller coordinator` and `model NAME` stays above it.
- **Seen.** On the talk panel of the page and with `scripts/tiller coordinator`: today's turns and the cap, how many were urgent, what they
  were for, the tokens, each turn. In the cost view they are `control`, in the overhead `inbox` or `alert`.
- **Too long.** After `max_minutes` (default 30) its process group gets SIGTERM.
- Output of each turn: `coordinator/turn-*.out` in the factory folder, kept 14 days.

```json
"front": {
  "coordinator": {
    "enabled": true,
    "command": "/home/you/.local/bin/claude",
    "model": "claude-sonnet-5-6",
    "cwd": "/home/you/work",
    "rules": ["/home/you/work/AGENTS.md"],
    "batch_minutes": 25,
    "max_per_hour": 6,
    "max_per_day": 40,
    "max_minutes": 30,
    "permissions": {
      "allow": [
        "Read",
        "Glob",
        "Grep",
        "Bash(/home/you/tiller/scripts/tiller ack *)",
        "Bash(/home/you/tiller/scripts/tiller inbox done *)",
        "Bash(/home/you/tiller/scripts/tiller inbox reply *)",
        "Bash(/home/you/tiller/scripts/tiller wait *)",
        "Bash(/home/you/tiller/scripts/tiller verify check *)",
        "Bash(git status *)",
        "Bash(git log *)",
        "Bash(git diff *)",
        "Bash(git show *)",
        "Bash(ghc --caller *)"
      ],
      "deny": []
    }
  }
}
```

`command`, `cwd` and `permissions.allow` have no default. While one is missing or wrong, or the list lets every command
through, no turn starts and `scripts/tiller coordinator` says why. The turn runs with `--permission-mode dontAsk`: what the list does not
name is refused (the CLI's own user and folder settings apply too). Always refused: `gh pr merge`, `gh api`,
`gh workflow run`, forced pushes, `ScheduleWakeup`, `CronCreate`, `Monitor`.

## No other model (REQ-699)

A model is started for a work task (a builder, a verifier, the write-time review) and for a turn above.
`effects/model-gate.ts` refuses while Tiller runs every other unit, every other start of a model's program, and every call
of a model over the network. `control.test.ts` walks a live Tiller through a question, alerts, a retry and the inbox.
Not covered: a script with another name that starts a model itself, as a plain process. The reading process runs
`claude -p "/usage"` for the quota, which calls no model.

The cost view keeps three accounts apart: `items` (the work of cards), `review`, and `control` (turns that only steered).
