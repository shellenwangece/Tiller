# Landing on main (REQ-474)

`main` only takes commits that passed the full gate. One command does it, from any checkout of the repository:

```
pnpm land <branch>
```

It needs what `pnpm check` needs: the Node of `engines`, and `LD_LIBRARY_PATH` where the browser needs extra libraries.
`node tools/land/src/cli.ts <branch>` is the same and works without an install.

1. Merges the local branch with `main` in a scratch worktree under `~/.local/state/tiller-land/`.
2. Runs `pnpm check:zero` and `pnpm check` there. `pnpm check` is `tools/gate/cli.ts`: a few seconds, so it waits for no
   `heavy` slot. It guards states, the verify gate, permissions, what leaves the machine, landing and that the CLI loads.
3. Green: fast-forwards `main`, and the checkout that has it, to exactly the commit that was checked.
4. Removes the branch and its worktree, also one that still has the lock of an agent.

| Exit | Meaning |
| --- | --- |
| 0 | landed (or was landed before and only the clean-up was left) |
| 1 | not landed; `main` is what it was. The first error lines and the path of the whole log are printed |
| 2 | wrong use: no such branch |
| 129, 130, 143 | stopped by a signal; cleaned up |

- **Queue.** One landing at a time. The next one waits and says for whom. The lock is a kernel lock: it goes with the
  process, however that ends. What a killed landing left is swept by the next one.
- **Again only when main moved.** A red gate is not repeated on the same files. When `main` moved during the gate, the
  landing starts over with the new `main`, three tries in all.
- **Flakes are named.** When a branch commit passes that was red before, the command prints `FLAKE:` with the error and records it. Every run is a line of `.git/tiller-land/runs.jsonl`
  (`green`, `red`, `conflict`, `landed`, `flake`); the logs are beside it in `logs/`.
- **It is the check on main.** The `green` line says which steps ran. The daemon takes it as the check of that commit, and
  the installed service updates to it at once (REQ-482).
- **A commit that came another way.** `pnpm land main` runs the gate on `main` as it is and records the result; nothing moves.
- **Once a day.** After a landing, a process of its own at low priority runs `pnpm check:all` (lint, typecheck, build and
  every test) under `heavy` on the landed commit (`tools/land/src/daily.ts`). Each run is a `daily` line. A red one runs
  twice, and again after every later landing until it is green. Tiller shows it as a red check on `main`.
- **Live in seconds.** The service looks every 3 s whether the checkout holds a newer green commit, builds the page,
  restarts when the server's code changed, and an open page loads itself again.
- **Its card is merged.** Tiller reads the `landed` lines of a repository with `local: true` (`vcs.branch.landed`), so the
  card the branch belongs to counts as merged and gets a verifier. Before that, a worker that ended well with commits on
  its branch leaves a card that waits for landing. No second worker starts; the coordinator gets a `worker-finished` row,
  and after an hour the alert `not-landed` lights.
- **Nothing is lost.** Uncommitted or untracked files in the main checkout that the branch would change stop the
  landing before the gate. A branch with newer commits, and a worktree with uncommitted files, a lock that is not an
  agent's or a process in it, stay; the command says so. Run it again to clean up later. Ignored files in the
  worktree go with it.

## Publishing

With a remote named `public`, a landing then pushes the files of `main` there, as one commit on top of what is there,
signed as the repository's `publish.name` and `publish.email`. The local history never leaves. First the message and
every new file are read.
The push is held, and the command says why, when one matches a line (a regular expression) of
`.git/tiller-land/private-words`, looks like a token, or is a binary file. `.git/tiller-land/publish-ok` excuses a
matched text or the hash of a binary file that was looked at. Without `private-words` nothing is pushed.
`pnpm land main` tries again. The landing itself never fails because of this.

## Tiller lands by itself (REQ-638)

Name the command in `settings.json`, in the entry of a repository with `local: true`. The branch is added as the last word.

```
"repos": [{ "id": "me/tool", "local": true, "land": "node tools/land/src/cli.ts", ... }]
```

The daemon reads `land` for the views at its start and whenever the file changes. Without the key the coordinator lands.

- **When.** The card waits for its merge, its last builder handed the branch over, nobody works on it, nothing holds it.
- **Red gate or conflict** (a `red` or `conflict` line in `runs.jsonl`): the card goes back to a builder on the same branch,
  who reads what the command said.
- **Anything else** (no line in the record): tried again after 10 minutes, three times in all, then a `waits-for-landing` row.
- **How it runs.** In a systemd scope of its own, so it goes on when the landing restarts Tiller. The output is in
  `landing/` of the factory's folder.

## Failed checks and waits (REQ-638)

- A failed verdict sends the card back to a builder. After two in a row nobody starts: the card stands in `待协调` for the coordinator
  (row `failed-often`; `tiller card retry`, or a new text or Verify line, starts the count again).
- A merged card whose wait for a time is over gets a verifier again, also after three verifiers without a verdict. A wait on
  a pull request, a run, a deploy or a card holds until that is there.

## The hook

`scripts/git-hooks/reference-transaction` refuses every other move of `main`: commit (also with `--no-verify`), merge,
reset, cherry-pick, `git branch -f`, a push into the repository. A merge is stopped before it changes a file; after a
refused `git reset --hard` the files are changed and `git reset --hard main` brings them back.

Git takes hooks from the configuration, so it is enabled once per repository, in the main checkout:

```
git config core.hooksPath "$PWD/scripts/git-hooks"
```

The path is absolute on purpose: worktrees share the setting, and a relative path would mean the hook of each branch.
Commits in worktrees are not affected. A clone does not take the setting over, so the clean copies of the daemon have
no hook. `core.hooksPath` replaces `.git/hooks`. It is a guard against habit, not against intent:
`git config --unset core.hooksPath` turns it off.
