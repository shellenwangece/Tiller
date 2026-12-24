# Contributing

Thank you for looking. This page tells you how to get a working checkout, what kinds of change are welcome, and what a pull request needs.

## Set up

```sh
git clone <repository url> && cd tiller
pnpm i
pnpm check          # lint, boundaries, typecheck, unit tests
pnpm tiller up      # start the daemon
```

Requirements: Node LTS, pnpm, git. No accounts or keys are needed for development; all tests run on recorded fixtures.

## Good first changes

- **A factory template** for a kind of project: a JSON file of lines, stations and entry rules. Guide: `docs/templates.md`.
- **A readout that shows "unknown"** on your setup: tell us which source could provide it.

Please open an issue before a change that adds a fact type, a predicate, a command or a dependency. These shape the core and we discuss them first.

## Pull requests

- One purpose per pull request.
- Say what changes for the user, and how you verified it (commands and results).
- UI changes: screenshots at 1920x1080 in Chinese and English.
- CI must be green: check, test, e2e, perf.

We squash-merge. Commit messages follow Conventional Commits.

## Design rules you will meet in review

1. Facts are append-only; state is derived; nobody sets a status by hand.
2. The core makes no network calls and no model calls.
3. Every number on screen has one owner. The UI does not compute.
4. Unknown is shown as unknown.
5. Budgets (frame rate, idle network, daemon CPU, tokens added per dispatch, API calls) are tests, not goals.

## Response times

Maintainers aim to give a first answer to issues and pull requests within 2 working days.

## Conduct and security

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues.
