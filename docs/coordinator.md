# Waking the coordinator (REQ-480)

A script decides when the coordinator is needed. No model is called to find out.

## What needs the coordinator

| Row | When | Answered by |
| --- | --- | --- |
| `user-message` | the user wrote on the page's talk panel (a message, an answer, a comment on a card) and nobody replied. At once, before every other row. No answer for 30 minutes: the alert `message-unanswered`, which goes the normal way to the user; it is not a second row here | `tiller inbox reply ROW <<'REPLY'`, or `tiller inbox done ROW --note ..` when it needs no reply |
| `user-answer` | the user answered a card's question (`tiller card ask`) on the page. At once, with the question and their words. Also one the coordinator wrote down with `tiller card answer`, unless it said `--go-on`. No worker or verifier starts on the card before it is settled. Not settled for 30 minutes: the alert `answer-unsettled`, which goes the normal way to the user | do what the answer says (`tiller card drop` on a no), then `tiller inbox done ROW --note ..` |
| `production-down` | production answers its health check with an error, for 75 s (one failed reading is often this machine's network). The alert about it goes to the user as before; this answer does not take it from them | `tiller inbox done ROW --note ..` |
| alert | it was given to the coordinator (`alert.assigned`, REQ-475) and nobody acknowledged it. An alert of a P0 card is a row as soon as it is lit. 30 minutes after it lit it goes to the user and leaves this list | `tiller ack ID --note .. --eta 30m` |
| `worker-finished`, `worker-failed` | a worker **Tiller** started ended 100 s ago, and no other worker, machine step or person has the card; or its branch waits for landing in a repository without a remote; or its pull request waits to be merged on a line without CI (the board's); or it pushed and ten minutes later there is no pull request | `tiller inbox done ROW --note ..`, or a new worker on the card |
| `worker-blocked` | a worker Tiller started ended by itself and says `BLOCKED: ..`. The row carries its words, as the two rows above do. One that ended without a commit is a `worker-finished` row that says so. Neither uses up a try, and nobody starts on the card until the row is answered (REQ-576) | `tiller inbox done ROW --note ..`: the note goes into the next worker's brief. Close or change the card first if none should start |
| `sent-back-no-reason` | a card came back and nobody wrote why. No worker starts on it. A reason is a failed clause, the words of the send-back, or the old board's note beside it | `tiller inbox done ROW --note 'WHAT FAILED'`: the note is the reason |
| `benches-empty` | benches free beside cards that could start, for 5 minutes. The row names the setting (`drive.only`, a missing one) or the reading (load, disk, usage). One row for one stretch and setting; urgent when a setting holds the cards, since that does not lift by itself | change the setting, or `tiller inbox done ROW --note ..` |
| `wait-due` | the condition of a `tiller wait set` is met and the wait names no next step for a machine | `tiller wait clear ITEM --note ..`, or a new `wait set` |
| `pr-held` | automerge does not merge a pull request (section below): the row says why and what to do. Once per state. It leaves when the pull request is merged, closed or no longer held | do what the row says, or `tiller inbox done ROW --note ..` |

Not in the list: a finished worker whose pull request is in the checks (a machine has it), a worker a person stopped, a
worker the session started itself (Claude Code reports its end), a post that an inlet token wrote (only the page speaks for
the user).

The daemon writes the rows to `coordinator-inbox.json` beside `facts.db` after every pass over new facts. A daemon from
before this version writes no such file: restart it first.

## Pull requests automerge holds, and the nightly results (REQ-536)

Two settings under `github` in the factory's `sources.json`. Without them nothing is read. Restart the daemon after a change.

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
`e2e-report` and `testdb-report` with `gh`, and reads them as `tiller e2e read` does: a failing test is a card, a card
whose test passes closes. A run is read once, oldest first; after a stop the missed ones follow. Without any run read
before, it starts at the newest scheduled one. A test the old board has an open card for goes on with that card.
A scheduled run whose suite failed without a report is the card of a crashed suite. A download that fails is tried again
at the next look (the daemon's log says so).

**A night that did not run** is the alert `e2e-stale`, 36 hours after the end of the last scheduled run (GitHub starts them
up to ten hours late). Runs started by hand and cancelled ones do not count. It reaches the coordinator like every alert,
with or without `nightly`.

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
- A card without a Verify line does not start after the answer either; its inbox row says so.
- The next worker's brief carries every question and answer of its card.
- `ask` again while it is open rewords it. `card withdraw ITEM` takes it back. `card answer ITEM --text ..` stores what the
  user said in chat, in their words and marked `via: chat`; `--go-on` settles it in the same call: only when the answer
  lets the card go on.

## Fresh turns started by the daemon

Off by default. With `coordinator.enabled: true` in the factory's `sources.json`, a daemon of a **live** factory looks at
the same rows every 15 seconds, without a model, and starts one headless Claude Code turn when it is time. It replaces
the waiting session: do not run `tiller inbox wait` for the same factory beside it, both would answer the same rows. The
user's own session is not touched: a turn is always a new session (never `--resume`) in a process of its own.

- **Input.** A summary made from the facts: the rows with the command that answers each, their cards, the state of the
  factory, the paths of the rule files. At most `max_tokens` minus 25,000 for what the tool puts in front (its system
  prompt, tools, the folder's instructions). What the first call really read is stored in `coordinator.turn.ended`
  (`first_input`, cache included); more than `max_tokens` lights an alert. Later calls of the same turn read more, as in
  any session (`peak_input`).
- **When (REQ-512).** Every wake reads its context anew, so what can wait is collected: a turn starts when the oldest row
  has waited `batch_minutes` (default 25), or 10 minutes before an alert goes to the user. Urgent rows start one at the
  next look: a message of the user or their answer to a card's question, production that is down, everything about a P0 card. Whatever starts a turn, it gets
  every open row. What goes away meanwhile wakes nobody.
- **One at a time**, except that something urgent, or an alert at its limit, starts a turn beside the one that runs, six
  at most. The turn's file lock says whether it runs, so a restart of the daemon neither ends nor doubles it.
- **Never two for one row.** A row is given to one turn. What that turn leaves open is named in the alert
  `coordinator-turn-failed`; an open alert goes to the user by itself after its 30 minutes. An alert whose ETA passed is a
  new row. Only a turn that never began, or whose model gave no answer (a wrong name, no quota), gives its rows back: after 10
  minutes, at once when another model was chosen.
- **Caps.** `max_per_hour` (default 6) and `max_per_day` (default 40, the factory's local day). At a cap with rows due, or
  over it: the alert `coordinator-held`, and what can wait waits; its alerts still go to the user after their 30 minutes.
  Urgent rows pass both, up to twice `max_per_hour`; past that only a message or an answer of the user starts a turn.
- **Model.** `model` holds until another one is chosen: one click on the talk panel, or
  `scripts/tiller coordinator model fable` (on a live home with `--i-know-this-is-live`, like every command that writes). No restart: the next turn has it, a turn that runs ends with its own. The
  choice is a fact (`coordinator.model.set`) and stays above `sources.json`. To choose from: `model` and `models`, by
  default `fable`, `opus`, `sonnet`, `haiku` (the CLI's names for the newest of each).
- **Seen.** The talk panel and `scripts/tiller coordinator` show today's wakes and the cap, how many were urgent, what they
  were for, the tokens read (and from the cache) and written, and each wake.
- **Too long.** After `max_minutes` (default 30) its process group gets SIGTERM.
- These two alerts never start a turn. They follow the normal way: 3 minutes, the coordinator, then the user.
- Output of each turn: `coordinator/turn-*.out.jsonl` in the factory folder, kept 14 days.

`command`, `model`, `cwd` and `permissions.allow` have no default: they are the owner's decision. While one is missing or
wrong no turn starts and `coordinator-held` names it. The turn runs with `--permission-mode dontAsk`: what the list does not
name is refused. What is always refused for workers is refused here too (`docs/worker-permissions.md`): merging, forced
pushes, pushes to a base branch.

Proposal; it holds only once the owner approved it and it stands in `sources.json`:

```json
{
  "coordinator": {
    "enabled": false,
    "command": "claude",
    "model": "<the owner's choice>",
    "cwd": "/home/you/work",
    "subscription": true,
    "rules": ["/home/you/work/AGENTS.md", "/home/you/work/webapp/docs/agents/COLLABORATION.md"],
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

The list must cover the four answering commands (`scripts/tiller ack`, `inbox done`, `inbox reply`, `wait clear`), else it is refused.
`command` is looked up on the daemon's PATH: name the full path when the service does not have it. A change of
`sources.json` needs a restart of the daemon; the model does not.
