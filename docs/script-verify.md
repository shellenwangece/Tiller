# Acceptance by a script (REQ-472)

A card whose Verify clauses are all commands is accepted by running them. No AI verifier starts.

## Write such a card

A clause is `what it proves: $ COMMAND`, the words before `$` being free:

```
tiller card new --text 'The parser keeps the last line' --repo web \
  --verify 'the last line stays: $ npx vitest run src/lib/parse.test.ts'
```

`tiller card new` and `tiller card change` answer at once with `verified by a script ...` or `needs a verifier: WHY`.
Name a test the card itself adds: it does not exist before the work, so it cannot pass by accident.

Every other card gets a verifier as before. That is the case when

- one clause is not a command, or a command is not on the list below;
- the clauses were changed after work on the card began (also when changed back), or nobody saw it begin before the merge;
- the card is about money, permissions, a migration or the UI: by its labels, its words, or the files its merges touch;
- its merges went into more than one repository, or the script could not run.

## Switch it on

In `sources.json`, inside `drive`. There is no built-in list; without the key every card gets a verifier.

```json
"script_verify": {
  "allow": [
    "npx vitest run *",
    "heavy npx vitest run *",
    "npm run typecheck",
    "pnpm --fail-if-no-match --filter * exec vitest run *"
  ],
  "minutes": 10
}
```

| Key | Meaning |
| --- | --- |
| `allow` | Commands word for word. `*` in the middle is one word, `*` at the end any further words. Entries that let any program or script through (`npx *`, `npm run *`, `bash`, `node`, `curl`, ...) are refused, and the alert `dispatch-setup` says so. |
| `minutes` | The longest one command may take, 10 by default, 60 at most. A command that takes longer has failed. |
| `env_add` | Set for the commands. No keys: it is a settings file. |

The daemon reads the settings at its start. It runs scripts only in drive mode and with live effects. `drive.only` and the
worker ceiling do not hold them back, since no agent starts; the machine's limits (`drive.gate`) do.

## What a run is

1. The merge waits for its acceptance: for a repository with a test site, the test site runs a build that holds it.
2. A checkout of its own on the merge, prepared by `repos[].prepare`. It has to be clean. It is removed afterwards.
3. Each command, one after the other, started as plain words. No shell reads it, so `&&`, `|`, `$X`, `*` and the like are refused.
   Refused too: addresses, paths outside the checkout, and options with which a check passes empty (`--passWithNoTests`, `-t`).
4. It has a network namespace of its own with nothing but a loopback: no test site, no production, no database of this machine.
   Its environment is made anew and its home folder is empty, so it holds no key.
5. One `verify.passed` fact, `runner: script`: per clause the command, the exit code, the commit, the time, the end of the output
   and its sha256 (left out when a secret was hidden in the output), and the merge.

| Result | Then |
| --- | --- |
| every command exits 0 | the card is done |
| one does not | recorded; the card stays open, the page says 脚本没过，要派验收员, and the dispatcher asks for a verifier. The script does not try again. |
| refused, or it broke down | nothing is recorded; the daemon's log and `effect.failed` say why; a verifier is asked |

By hand, on a copy: `tiller verify script ITEM --cwd DIR`, `DIR` being a clean checkout of the merge.

**What it is not:** a sandbox for files. The merged code runs as the daemon's user and can read files by their full path; it
was reviewed and has passed the same gate as every merge.
