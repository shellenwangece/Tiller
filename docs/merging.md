# Merging and the test site (REQ-481)

Tiller takes over two timers of the old board: `acme-automerge` (`pr_automerge.py`) and the automatic test deploy
(`work batch-auto`).

## Settings (`settings.json`, `outside`)

```json
"github": { "automerge": { "repo": "owner/web", "base": "dev", "merge": true, "check": "Check and test", "review_logins": ["the-reviewer"] } },
"deploy_test": { "workflow": "deploy-test.yml", "ref": "dev" }
```

`deploy_test.after` (a full commit sha, optional): nothing is deployed to the test site until production runs that commit, so
that a release under way is not disturbed.

Only a live Tiller does either. Beside the old one both are written down and nothing happens.

## What is merged

A pull request into `base` that is no draft, has no hold label, no conflict and a green `check`, squashed, exactly the
commit that was looked at, after one more reading. The branch is deleted. Never into the release branch.

- A change of migrations, money, or of who may do, see or delete something (`outside/risk.ts`) waits for
  `write-time review: OK <full sha>` as the first line of a comment by one of `review_logins`. When GitHub does not list the
  files, nothing is merged.
- A change of money also waits for the empty shop: a line `blank-shop: PASS` in the body of the pull request, or
  `blank-shop: PASS <full sha>` as the first line of a comment by one of `review_logins`. Once there is such a comment, or
  `blank-shop: NOT OK <full sha>`, the newest one counts and the line in the body does not. A `NOT OK` sends the card back
  to a builder, as a refused review does.
- While a P0 card of the repository is being worked on, only pull requests of P0 cards, or with the label `P0`, are merged.
- A merge that failed is tried again after 10 minutes.

Why a pull request is held shows on its card in the station's list on the page, and in `tiller inbox` (`pr-held`).

## Green pull requests of the other repositories (REQ-640)

For every repository in `github.repos` except that of `automerge` and that of the release:

```json
"github": { "merge_rules": { "owner/tool": "auto", "owner/site": "ask" } }
```

- A pull request there is ready when it is no draft, its checks are green, it has no conflict and no hold label, and no
  worker runs on its card.
- `auto`: Tiller squashes it. `ask`: it waits for you on the page, and your yes merges it. No asks again only for a new
  commit.
- A repository without a rule is `ask`. So is a pull request from a fork, whatever the rule.
- The branch stays. A merge that failed is tried again after 10 minutes, and the coordinator is told once.
- A live Tiller does this without `automerge.merge`; beside the old one it is only written down.

`jobs/merge-others.ts`.

## The review Tiller starts itself (REQ-639)

Off until `automerge` has `review`, and only with `merge: true` on a live Tiller:

```json
"automerge": { "...": "...", "review": { "command": "codex", "model": "optional", "at_once": 2, "max_minutes": 45 } }
```

A pull request that needs a review and has no record for its head gets one Codex run (`jobs/review.ts`) on a worktree of
that commit under `reviews/` in the factory's home, made ready by the repository's `prepare`. It starts as soon as the
pull request is read, beside the checks, also while its worker is still on the card. A draft and a conflicting one wait.
A change of money that still needs the empty shop gets a second run for that (REQ-815), which sets the shop up as the
repository's rules say. The merge waits for it, so it is told to answer within 20 minutes, to leave the code checks to
CI and to try only what the change can alter; `max_minutes` is still what ends a run. `at_once` is for each of the two, so that a review does not wait behind a shop. A new head stops the runs of the old one. Only a branch of the repository
itself is fetched, never one of a fork. A head is reviewed once.

- Passed: the answer is written as a comment on the pull request, with the login of `gh`, which has to be one of
  `review_logins`. The merging takes it from there.
- `NOT OK`: written on the pull request the same way, and what was found goes back to the worker who wrote it. One still on
  the card gets it in its session when it ends its turn. After a hand-over, the next build goes on with that session
  (`claude --resume`) when tool, worktree and machine are the same; else, or when that run ends with nothing, a new session
  reads it in its brief. The coordinator gets the `pr-held` row too, with the path of the report.
- An answer without a verdict, a run that failed or took too long, a comment that was not written: nothing is written and
  nothing is merged. The coordinator gets the row. After `NOT OK` or a failed run the card stands under 待协调, until a new
  head or a record that passes.

Codex may also write the slot files of `heavy` (`~/.local/state/heavy`), and Claude, behind it, runs every command in the
foreground, so that its answer is one turn and starts with the verdict.

The empty shop is the same, with `blank-shop: PASS <sha>` and `blank-shop: NOT OK <sha>`, and a `NOT OK` is written on the
pull request like that of a review. A shop that could not be run is a failed run.

## The test site

The newest merge on `base` with green checks, not while somebody verifies there, not within 15 minutes of the last deploy,
never a commit whose deploy failed (`packages/upkeep/src/jobs/test-site.ts`). Unlike the old timer it takes only the newest commit: while its
checks run, it waits and takes no older green one.

## Switching over

A live Tiller acts as soon as `merge: true`, a `merge_rules` entry `auto` or `deploy_test` is in its settings, and it does not look whether an old timer
still runs. So stop the old one first.

1. While the old timers run, leave out `merge` and `deploy_test` on the live Tiller. It then only shows why a pull request
   is held: compare that with `automerge.log` in the old board's data folder.
2. A Tiller that is not live, with the settings above, writes down what it would do: an event `effect` with ref
   `pr.merge:owner/repo#N:<head>:..` or `deploy.test:<sha>:..` and phase `withheld`.
3. Merging: `systemctl --user disable --now acme-automerge.timer`, then set `merge: true`.
4. Test site: switch off `batch_auto(go=True)` in the old audit tick (it has no setting, so this is a change of the old
   board), then set `deploy_test`.

## The replay of old and new decisions (REQ-481)

Run on 2026-12-25, after the old timers had been stopped, so it did not come before the stop as planned. The live log,
opened for reading only, was compared with the old logs from 2026-12-23 15:39 UTC, where the live log begins.

**Test site**, to Tiller's first own deploy (2026-12-25 17:42 UTC). The log was fed by event time into `testSite`, as it
is in the code of that day, at the time of each of the 91 decisions in `batch-auto.log`.

- Old skipped (77): Tiller would have deployed in none.
- Old deployed (14): Tiller would have deployed the same commit once and waited 13 times.
  - 6 `not_green`: the checks of the newest merge were not known to be green. In 5 the old timer took an older commit,
    in 1 the same one.
  - 5 `too_soon`: less than 15 minutes had passed. Tiller counts them also from when a build appeared on the test site,
    not only from when a deploy started.
  - 1 `verifier_present`, where the old timer saw an empty test room.
  - 1 `failed_before`: Tiller knew a failed deploy of that commit.

**Merging**, to the last merge of the old timer (2026-12-24 00:50 UTC): 33 `merged` and `blocked` lines of
`automerge.log`, against what Tiller read of the same head. The Tiller of those hours did not yet record `ready`, so "not
held" here means green checks and an empty `held`.

- Old blocked for a missing write-time review (12 lines, 11 heads): Tiller held all 11 heads as `review_missing`.
- Old merged (21): 11 were green and not held in Tiller's last reading before the merge. 8 were merged before Tiller had
  read their checks as green (4 of them it read as green and not held within a minute after; the other 4 it did not read
  again while open). In 2 its last reading still said `review_missing`, and it did not read them again while open.

No case was found where Tiller would deploy where the old timer skipped, or would not hold a head that the old timer
blocked for a missing review. Each difference on the test site is a wait.
