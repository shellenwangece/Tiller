# Worktrees of dispatched workers (REQ-566)

## Ready before anybody starts

A new worktree holds what git holds: no `node_modules`, no generated code. `repos[].prepare` in `settings.json` names what
makes it ready, as one `bash` command:

```json
"prepare": "/path/to/tiller/scripts/prepare-npm /fast/nm/web && npx --no-install prisma generate"
```

Tiller runs it in the worktree before a worker or verifier starts there, with `HOME`, `LANG` and the like, the
repository's `env` and its `node` first on `PATH`; no key of the daemon. The time limit is 10 minutes. A used worktree is
prepared again only when the command or a lock file (or the Prisma schema) changed. It must leave no change that git
sees, and be right in a used worktree too.

When it fails, no agent starts and the card uses up no try. The coordinator gets one message with the card, the exit and
the last lines, the page shows `备料失败`, and the card is tried again every 10 minutes, so it starts by itself once the
cause is gone. The whole output is in `attempts/<attempt>/prepare.log` in the factory's folder.

`scripts/prepare-npm CACHE` installs once per `package-lock.json` and shares the files between worktrees by hard links.
Copies nobody asked for in a week are removed.

## Where they lie

`work.worktrees_dir`: a folder on a faster disk. Make it once by hand: Tiller never makes it, because a missing one
means that its disk is not mounted. While it is missing, or has less than `work.worktrees_min_free_gb` (default 5) free,
new worktrees go to `worktrees` in the factory's folder. A used worktree is used where it is.

`drive.min_disk_gb` is about the factory's own disk: below it nobody starts.

## When they go

With the cleaning on (the `janitor` key), a worktree whose work is merged, that holds nothing uncommitted and that nobody
is in goes after 30 minutes of rest, so within the hour. This covers `work.worktrees_dir` and `worktrees` in the
factory's folder for every repository of `settings.json`, also when the `janitor` key does not name them. Branches are
only taken in repositories the key names.

A tree that stays, and was prepared by Tiller, loses `node_modules` and `.next` after 10 minutes with nobody in it
(`limits.deps_idle_min`). The next worker prepares it again.

Unmerged work goes only when it was given up: every card it belongs to is dropped, or its pull request is closed, and it
has rested `worktree_abandoned_days` (14). Uncommitted files still keep a worktree. Before anything is removed, the ref
`refs/tiller/backup/<branch>/<commit>` is set in the repository; `git branch NAME <ref>` brings the work back.

The alert `disk-low` lights when 80 % of a disk's room or of its file numbers (inodes) is used. On this machine the disks
under the factory's folder and under `work.worktrees_dir` are read too.
