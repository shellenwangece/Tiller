<p align="center">
  <img src="packages/ui/src/tiller.svg" alt="Tiller logo" width="96">
</p>

<h1 align="center">Tiller</h1>

<p align="center">
  <strong>The zero-token orchestration layer.</strong><br>
  <strong>A gamified software factory experience.</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="https://github.com/shellenwangece/Tiller/actions/workflows/ci.yml"><img src="https://github.com/shellenwangece/Tiller/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D24.11-brightgreen" alt="Node 24.11 or later">
</p>

<p align="center">
  <img src="docs/images/factory.png" alt="The factory view: agents at their desks, pull request checks, the machine room and the done area" width="900">
</p>

Tiller runs your coding agents like a factory. You write cards. Agents build them, other agents check them, and you watch the work move across the floor. You step in when a card needs a decision from you.

The orchestration itself is plain code. It records what happens, derives every state from those records and decides what to start next without asking a language model. Tokens go into the work, not into managing it.

## Features

- **Zero tokens on the control path.** Dispatch, states, alerts and waiting are rules. `pnpm check:zero` fails the build if a model call gets in.
- **States are derived, never set.** Nobody drags a card to "done". It follows from the branch, the pull request, the checks, the deploy and the acceptance.
- **Builders and verifiers.** One agent builds a card. Another checks it against the card's "done when" lines and has to show what it ran.
- **A factory you can read at a glance.** Desks, checks, test rooms and machines, plus a list of what waits for you and why.
- **Unknown stays unknown.** A number that cannot be read is shown as `unknown` with the reason, never as `0`.
- **Local first.** One server, one SQLite log, one browser page on your machine.
- **Several repositories and machines.** Group repositories into projects, and run builders on other computers over ssh.

## Works with

[Claude Code](https://claude.com/claude-code) agents, git and GitHub. Codex usage is metered next to Claude's.

Tiller starts no coordinator. What rules cannot decide waits for you, or for a session you start that runs `tiller inbox wait` ([coordinator](docs/coordinator.md)).

## Quick start

You need Node 24.11 or later (Node 26 LTS recommended), pnpm and git. Agents also need Claude Code, the `gh` CLI and Linux with systemd.

```sh
git clone https://github.com/shellenwangece/Tiller.git
cd Tiller
pnpm i
pnpm build                               # builds the page
pnpm tiller factory create --name demo   # then fill in the settings.json it names
pnpm tiller up                           # runs the server until you stop it
```

In a second terminal:

```sh
pnpm tiller login                        # opens your browser, signed in
```

`pnpm tiller doctor` tells you what is missing. State lives in `~/.tiller` (override with `TILLER_HOME`).

A new install does not start agents or change anything outside yet. See [Status](#status).

The `settings.json` that `factory create` writes lists no repository (`"repos": []`). An `id` alone is not enough: `up` stops with `a repo setting names local, production and test_site`. This is the shortest entry to start from, for a repository without a remote:

```json
"repos": [
  {
    "id": "web",
    "aliases": [],
    "path": "/home/you/web",
    "base": "main",
    "local": true,
    "production": null,
    "test_site": null,
    "gate": "npm test",
    "node_bin": "/usr/local/bin",
    "env": {},
    "allow": {
      "build": ["Read", "Edit", "Write", "Bash(git status)", "Bash(git add -A)", "Bash(git commit *)", "Bash(npm test)"],
      "verify": ["Read"],
      "script": []
    }
  }
]
```

| Key | What to put there |
| --- | --- |
| `id`, `aliases` | The name of the repository, and other names a card may call it by. |
| `path`, `base` | Its checkout, and the branch that work starts from. |
| `local` | `true` without a remote. With `false`, `allow.build` must also cover `git fetch`, `git merge`, `git push` and `gh pr create`. |
| `production`, `test_site` | The environment that shows a merge, or `null`. |
| `gate` | The command that checks a change. `allow.build` must cover it. |
| `node_bin` | The folder that holds `node` (`dirname "$(which node)"`). |
| `env` | More environment variables for its agents and checks. |
| `allow` | What a builder (`build`) and a verifier (`verify`) may do ([worker permissions](docs/worker-permissions.md)); `script` lists commands a check may run without an agent. |

Add a first card (`web` is the id of a repository in your `settings.json`):

```sh
pnpm tiller card new --text "What to build" --verify "How you know it is done" --repo web
```

## How it works

```
card ──▶ builder ──▶ pull request ──▶ checks ──▶ merge ──▶ verifier ──▶ done
                              every step is a recorded fact
```

1. Readers watch git, GitHub, deploys and machines, and append facts to the log.
2. States and numbers are derived from the log.
3. Rules decide what may start, what waits and what needs a person.
4. Only one part of the code changes anything outside, and it records what it did.

Details in [ARCHITECTURE.md](ARCHITECTURE.md).

## Status

Early and moving fast. Tiller is used daily to build real software, and its settings and commands still change.

Outside actions (starting agents, merging, deploying) run only in a home that has been marked live. No command does that for a new install yet, so a fresh clone runs the server and the page, stores your cards and starts no agents. The page is available in Chinese and English. It uses Node's built-in `node:sqlite`, which Node marks experimental.

## Documentation

| Topic | Page |
| --- | --- |
| Landing and merging | [landing](docs/landing.md), [merging](docs/merging.md) |
| What a worker may do | [worker permissions](docs/worker-permissions.md) |
| What needs the coordinator | [coordinator](docs/coordinator.md) |
| Builders on other computers | [machines](docs/machines.md) |
| Projects | [projects](docs/projects.md) |
| Measuring overhead | [overhead](docs/overhead.md) |
| Read-only copy | [read-only copy](docs/readonly-copy.md) |

## Development

```sh
pnpm check       # the quick check, seconds
pnpm check:all   # lint, typecheck, build, every test: what CI and a landing run
```

## Contributing, security, licence

See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) for AI contributors, and [SECURITY.md](SECURITY.md). Licensed under Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Name and logo: [TRADEMARKS.md](TRADEMARKS.md).
