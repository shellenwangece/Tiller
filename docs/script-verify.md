# Acceptance by a script (REQ-472)

A card whose Verify clauses are all commands is accepted by running them. No AI verifier starts.

## Write such a card

A clause is `what it proves: $ COMMAND`, the words before `$` being free:

```
tiller card new --text 'The parser keeps the last line' --repo web \
  --verify 'the last line stays: $ npx vitest run src/lib/parse.test.ts'
```

Name a test the card itself adds: it does not exist before the work, so it cannot pass by accident.

Every other card gets a verifier as before. That is the case when

- one clause is not a command, or a command is not on the list below;
- the Verify text was changed after work on the card began (also when changed back);
- no build lease saw the work begin before the merge, as with work done by hand;
- the card is about money, rights, data, a migration or the UI: by its labels, its words, or the files its merge touches.
  The lists are in `packages/factory/src/work/script.ts`. They are word lists and can miss a case: label such a card;
- it has no single merge, or a script already failed on this merge.

## Switch it on

In `settings.json`, per repository. There is no built-in list; without one every card gets a verifier.

```json
"allow": { "script": ["npx vitest run *", "heavy npx vitest run *", "npm run typecheck"] }
```

`*` in the middle is one word, `*` at the end any further words. Entries that let any program or script through
(`npx *`, `npm run *`, `bash`, `node`, `curl`, ...) are refused. `work.script_minutes` is the longest one command may
take, 10 by default.

## What a run is

1. The merge waits for its acceptance: for a repository with a test site, the test site runs a build that holds it.
2. `tiller verify script ITEM` starts in a clean checkout of the merge, under the lease of the tool `script`.
3. Each command is started as plain words. No shell reads it, so `&&`, `|`, `$X`, `*` and the like are refused.
4. It has no network but a loopback, an environment made anew and an empty home folder.
5. The verdict says `runner: script`, the merge, and per clause the command, the exit code, the end of the output and its
   sha256 (left out when a secret was hidden in the output).

| Result | Then |
| --- | --- |
| every command exits 0 | the card is done |
| one does not | no verdict; the card stays open, the page says 脚本没过，要派验收员, and a verifier is started. The script does not try again on this merge. |

**What it is not:** a sandbox for files. The merged code runs as the daemon's user and can read files by their full path; it
was reviewed and has passed the same gate as every merge.
