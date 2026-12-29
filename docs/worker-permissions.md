# What a dispatched worker may do (REQ-479)

A worker that Tiller starts runs headless: nobody is there to answer "may I run this?". So it gets a fixed list. What
the list names goes through; everything else is refused at once, and nothing waits (`--permission-mode dontAsk`).

**The list is the owner's decision.** It lives in the factory's `settings.json` as `repos[].allow`. Tiller has no
built-in default: without a list no Claude Code worker starts, no failed start is counted, and
the page says what is missing. The same happens when the list lets every command through (`Bash`,
`Bash(*)`) or does not cover a command the brief asks for (the check command, commit, push, pull request),
and while a Claude Code tool may not log in (`tiller drive login on`, or an API key).
A flag that skips the permission checks is never passed, and a tool whose configured command line has one is refused.

## Per repository

| Key in `repos[]` | Meaning |
| --- | --- |
| `gate` | The repository's own check. Named in the brief. Without it no worker starts there. |
| `base` | Where work starts from and where the pull request goes. No worker may push to it, to `main` or to `dev`. |
| `local` | `true`: no remote. The brief then has no push and no pull request; the finished branch is the result: the card waits for landing, nobody is started on it again. |
| `test_site` | `null`: nothing of this repository is ever deployed to a test site. Its merged cards are verified on the merge, with nothing written on the card. A name: a card is verified on the test-site build that holds its merge, unless the card itself has `deploy` = `none`. |
| `prepare` | The command that makes a new worktree ready for its tests, run by Tiller before the session starts (`docs/worktrees.md`). |
| `aliases` | What the card's `Repo:` field may say. |

A card starts in the checkout of its own repository. A card that names no repository goes to the
first one listed. A card that names an unlisted one does not start and is in the alert.

Proposed for this machine (ids of repositories without a remote are free to choose):

```json
[
  { "id": "acme/webapp", "path": "/home/you/work/webapp", "base": "dev", "aliases": ["web"], "gate": "scripts/prepush.sh" },
  { "id": "acme/webapp-mobile", "path": "/home/you/work/webapp-mobile", "base": "main", "test_site": null, "aliases": ["mobile"], "gate": "heavy npm run typecheck && heavy npm test" },
  { "id": "local/tiller", "path": "/home/you/tiller", "base": "main", "local": true, "test_site": null, "aliases": ["tiller"], "gate": "heavy pnpm check && pnpm check:zero" }
]
```

`"test_site": null` lifts the test deploy and nothing else: every check must be newer than the merge, and the verifier must
not have built the card. The repository the merge went into decides, not the card's `Repo:` field; a card with merges in
several repositories is free of the test deploy only when none of them has a test site. The daemon reads the setting at its
start (`repo.declared` facts), so a change needs a restart. It holds from then on: what was accepted before stays accepted.
A repository on GitHub must also be in `outside.github.repos`, else its merges are not seen.

When a worker ends, its card is handed over, and nobody is started on it again, in these cases:

| Repository | Handed over | Not handed over: a new run on the same branch |
| --- | --- | --- |
| with a remote | merged; an open pull request that this round opened or changed, also when the worker crashed afterwards; exit 0 with commits, all pushed | a crash, kill or silent stop without an open pull request, or with a draft; exit 0 with no commit or with commits not pushed |
| `local` | exit 0 with commits on the branch | everything else |

A draft counts when its worker exited with 0. After a send-back the old pull request counts only when the new round changed
it, or its worker exited with 0 and had the checks run again. A new run starts after one minute,
three runs per round at most, then `card-stuck` lights. A worker that a person stopped is
not followed. "Pushed" is read from the `origin/<branch>` ref of the checkout.

## Proposed allow list

This is a proposal. It holds only once the owner has approved it and it stands in `settings.json`.

```json
"allow": {
  "build": [
    "Read",
    "Glob",
    "Grep",
    "Edit",
    "Write",
    "TodoWrite",
    "Skill",
    "Bash(git status *)",
    "Bash(git diff *)",
    "Bash(git log *)",
    "Bash(git show *)",
    "Bash(git add *)",
    "Bash(git mv *)",
    "Bash(git rm *)",
    "Bash(git restore *)",
    "Bash(git commit *)",
    "Bash(git fetch origin *)",
    "Bash(git merge *)",
    "Bash(git push -u origin HEAD)",
    "Bash(gh pr create *)",
    "Bash(gh pr view *)",
    "Bash(gh run view *)",
    "Bash(scripts/prepush.sh)",
    "Bash(npm ci)",
    "Bash(npm run *)",
    "Bash(npx vitest *)",
    "Bash(npx tsc *)",
    "Bash(npx biome *)",
    "Bash(npx prisma generate)",
    "Bash(pnpm install *)",
    "Bash(pnpm check:zero)",
    "Bash(pnpm --filter *)",
    "Bash(heavy npm *)",
    "Bash(heavy npx vitest *)",
    "Bash(heavy npx tsc *)",
    "Bash(heavy pnpm *)",
    "Bash(mkdir *)"
  ]
}
```

| Entries | Why a worker needs them |
| --- | --- |
| `Read`, `Glob`, `Grep` | Read the code. |
| `Edit`, `Write` | Change the code. |
| `TodoWrite` | Keep its own list of steps; touches nothing outside the session. |
| `Skill` | Load the instructions a repository or the user set up (UI work asks for one). |
| `git status`, `diff`, `log`, `show` | See its own changes and the history. |
| `git add`, `mv`, `rm`, `restore`, `commit` | Prepare and make commits; `restore` undoes an edit. |
| `git fetch origin`, `git merge` | Take the newest base into its own branch before the check. The worktree is on the card's branch, so a merge changes only that. |
| `git push -u origin HEAD` | Hand in the branch. Exactly this command: it pushes the branch it stands on, under its own name. |
| `gh pr create` | Open the pull request: the end of the work. |
| `gh pr view`, `gh run view` | On a card that comes back: read the review and the failed check. |
| `scripts/prepush.sh` | The check of the web repository. |
| `npm ci`, `pnpm install` | A new worktree has no `node_modules`. |
| `npm run`, `npx vitest`, `tsc`, `biome`, `pnpm --filter`, `pnpm check:zero` | Test the changed files while working. |
| `npx prisma generate` | The web client code is generated; types fail without it. Not `migrate`. |
| `heavy npm`, `heavy npx vitest`, `heavy npx tsc`, `heavy pnpm` | The machine's queue for heavy commands; the full checks go through it. |
| `mkdir` | New folders. |

Left out on purpose: `rm`, `curl`, `ssh`, `docker`, `node`, `python`, `sudo`, `kill`, `adb`, web access and starting
further agents. A worker that needs one is refused, says so in its last message, and the owner decides whether the
list grows.

Always refused, whatever this list or the user's own Claude settings say: merging a pull request, `gh api`, starting a
workflow, a forced push, and a push to a base branch (`alwaysDenied` in
`packages/factory/src/work/claude.ts`). A repository's `deny` adds to what a verifier may never do.

**Hooks that rewrite commands.** The CLI checks a command after the user's own `PreToolUse` hooks. One that puts a wrapper
in front (`caveman shrink -- git push ...`) makes the CLI refuse a command the list names, with the same "don't ask mode"
message; `permission_denials` in the attempt's `out.jsonl` shows the rewritten command. Do not allow the wrapper: it
would let everything behind it through, past the refused commands too. Switch the hook off for the sessions:
Tiller sets `CAVEMAN_NATIVE_MODE=record` for that one; other variables go in `repos[].env`. No keys in it.

**Checks run in the foreground (REQ-576).** A headless session has no "later": every session gets
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` and may run one command for up to 25 minutes, and the tools that plan a wake-up are
refused. A session that ends all the same while its own command runs counts as `BLOCKED`.

**The browser is tried before anybody starts (REQ-576).** For a repository listed in `work.browser`, the daemon
starts its Playwright Chromium once with the environment a worker gets. When a library or the browser is missing, no worker or verifier
starts there, and the coordinator is told which one. Set `repos[].env.LD_LIBRARY_PATH`, or install the library; it is
looked at again every 5 minutes.

**What the list is not:** a sandbox. `npm run` runs scripts the worker can edit, so a worker set on harm could do more
than the list says. The list stops accidents and questions, not an attacker.

## A verifier's list (REQ-478)

Tiller also starts the verifier of a merged card: when the test site runs a build that holds the merge (a card without a
test deploy, or of a repository without a test site: when it is merged), and nobody else has the card. Its list is an entry of its own,
`repos[].allow.verify`, with the same rules: no built-in default, and without it no verifier starts and
the page says why.

**A verifier runs any command (REQ-673, the user's decision of 2026-12-23).** The list no longer limits its shell: it is
allowed `Bash` as a whole, and only what is dangerous is denied (`packages/factory/src/work/danger.ts`): push, commit,
merge, deploy, SSH, `sudo`, services, the factory's own records, and reading keys and private folders. A repository may
add rules of its own in `repos[].deny`. The commands of `tiller verify pass --run` are compared with the same rules
before they run. This stops accidents, not an attacker: a command inside a script, or a key read by a
program, is not seen. A worker that builds still gets its list and nothing else.

This is a proposal. It holds only once the owner has approved it and it stands in `settings.json`.

```json
"allow": {
  "verify": [
    "Read",
    "Glob",
    "Grep",
    "TodoWrite",
    "Skill",
    "Bash(tiller verify pass *)",
    "Bash(tiller verify check *)",
    "Bash(git status *)",
    "Bash(git diff *)",
    "Bash(git log *)",
    "Bash(git show *)",
    "Bash(gh pr view *)",
    "Bash(gh run view *)",
    "Bash(npm ci)",
    "Bash(npm run *)",
    "Bash(npx vitest *)",
    "Bash(npx tsc *)",
    "Bash(npx prisma generate)",
    "Bash(npx playwright screenshot *)",
    "Bash(pnpm install *)",
    "Bash(pnpm check:zero)",
    "Bash(pnpm --filter *)",
    "Bash(heavy npm *)",
    "Bash(heavy npx vitest *)",
    "Bash(heavy npx tsc *)",
    "Bash(heavy pnpm *)"
  ]
}
```

| Entries | Why a verifier needs them |
| --- | --- |
| `Read`, `Glob`, `Grep`, `TodoWrite`, `Skill` | Read the code and the screenshots, keep its own list, load a repository's instructions. |
| `tiller verify pass`, `tiller verify check` | Run and record the checks; see what the gate still misses. `tiller` is Tiller's own, on this home and factory, and takes only these two. |
| `git status`, `diff`, `log`, `show`, `gh pr view`, `gh run view` | See what was merged and what CI said. |
| `npm ci`, `pnpm install`, `npx prisma generate` | Its worktree is new. |
| `npm run`, `npx vitest`, `npx tsc`, `pnpm --filter`, `pnpm check:zero`, `heavy ...` | Try a check before it is recorded. |
| `npx playwright screenshot` | The file behind a clause that only an eye can judge. |

Always refused to a verifier, whatever the list says: everything a worker is always refused, and `Edit`, `Write`,
`NotebookEdit`, `git add`, `git commit`, `git push`, `gh pr create`, `tiller verify skip` (`VERIFIER_NEVER` in the same
file), and everything in `danger.ts`. The table above is now only what the list needs so that a verifier starts; any
other command runs too.

A verifier is a new session in a worktree of its own that stands on the merge, with no branch. Its screenshots go to
`evidence/<card>-<merge>` in the factory's folder and stay there. Only a tool with `driver: claude-code` can verify: the
record says who made it, and that is read from a Claude Code session.

A card whose Verify clauses are all commands may need no verifier: `docs/script-verify.md`.

**A test shop of its own (REQ-836).** When `work.pass_env` names `AI_ACCEPT_` variables (the fixed accounts of the test
shop) and a listed repository has a `temp-shop` script in its base, a verifier does not get those accounts. Before it
starts, Tiller makes a copy of that repository (`prepare`d; Playwright Chromium must be installed), runs
`npm run temp-shop -- open --data blank` there and passes on the four logins of the new shop. The verifier may open one
with history itself. However the verifier ends, every shop recorded under `<home>/shops/<attempt>` is closed; a close
that failed is tried again every 10 minutes. When no shop can be made, no verifier starts and the coordinator is told.
A card checked on production gets no temporary shop: the script reaches the test site only.

## Tools started by a command line of their own

A tool with `driver: argv` (OpenCode, Codex) is started exactly as configured, with no input to read from. Its
permissions are set in that tool's own configuration; the allow list above does not reach it.

## Temporary files

Every attempt gets its own folder, `tiller-work-<attempt>-<random>` in the daemon's temp folder, as `TMPDIR` and named
in the brief. It holds the path of the attempt's lock, so the janitor can tell whether the attempt still runs. The
janitor removes the folder by its normal rules (age, nothing open in it) once the lock is free. The daemon's temp folder
must be one of `janitor.temp_roots`.
