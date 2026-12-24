# The card list for other programs (REQ-535)

Scripts outside Tiller that merge pull requests, deploy the test site or gate a release know cards only from one file: `cards.json`, beside the factory's `facts.db`. Tiller writes it, they read it. Writing into it changes nothing.

- **When:** 6 seconds after the start and then every 60 seconds, also when nothing changed. `written_at` is the time of the facts in it.
- **Too old:** a reader refuses a list older than 5 minutes. That is five missed writes: more than a restart or a disk that stands still takes, so the daemon is down or cannot write. Until then a reader may be up to a minute behind (a card sent back a moment ago).
- **How:** a temp file and a rename, so a reader never sees half a list. A failed write is a `daemon.fault`.
- **Version:** `v`. A reader refuses a version it does not know.

## A card

| Field | Meaning |
| --- | --- |
| `key`, `title` | the card |
| `repo` | repository id; `null` when `sources.json` does not know the name the card gives |
| `priority` | `P0` to `P3`, or `null` |
| `state` | `backlog` (cannot start as it is), `ready`, the kind of the station it stands at (`work`, `review`, `merge`, `deploy`, `accept`, ...), `to_reply`, `done`, `dropped`, `closed` (ended without either) |
| `holder` | the list the pages show it in: `you`, `outside`, `ai`, `machine` (a time still to come), `queued`, `stuck` (to triage), `parked`, `none` (nobody has it), `backlog` (not begun), `release` (accepted, not in production); `none` also for `done` and `dropped` |
| `prs` | its pull requests, `owner/name#7`. One pull request may stand on several cards: its merge stands on each, and each is verified, skipped or dropped by itself |
| `merges` | every merge commit, oldest first, with its time; `accepted`: a verifier's acceptance came after it |
| `accepted`, `accepted_by` | accepted as it is now, by a verifier's record (`verify`) or closed on the old board (`old_board`). `skip` is a card closed past the verification in an emergency: not accepted |
| `old_board_closed` | the old board closed it. That covers only what was merged while that board was in charge; the reader knows until when |
| `needs_test_deploy` | its merges are verified on the test site |
| `waits_test_deploy` | the commit it waits for on the test site, or `null` |
| `verifier` | who verifies it now, since when, and whether on the test site; or `null` |

Inbox drafts are not cards and are left out. A commit whose pull request is on no card has no card: a release gate must not let it pass by itself.
