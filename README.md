# Tiller

[![CI](https://github.com/OWNER/tiller/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/tiller/actions/workflows/ci.yml)

A local-first board for software built by AI agents.

How it is built: see [ARCHITECTURE.md](ARCHITECTURE.md).

## What exists today

- `packages/factory`: the server and the `tiller` command.
- `packages/ui`, `packages/world`: the page.
- `packages/protocol`: what the server and the page share.
- `tools/gate`: the landing gate; `tools/land`: the only way into `main`.

## Quick start

Requires Node 24.11 or later (Node 26 LTS recommended) and pnpm.

```sh
pnpm i
pnpm check                    # the landing gate, seconds
pnpm check:all                # lint, typecheck, build, every test
pnpm tiller up                # prints a one-time URL; open it in a browser
pnpm tiller login             # opens your browser on the page
```

State lives in `~/.tiller` (override with `TILLER_HOME`).

## Design rules

Facts are append-only; state is derived; the core makes no network or model calls; only `gateway` makes outbound calls. See [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Limits today

- No UI beyond `/debug/facts`, no gateway, no drive mode. The git adapter is not yet started by the daemon.
- Uses Node's built-in `node:sqlite`, which Node marks experimental.

## Contributing, security, licence

[CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md). Licensed under Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Name and logo: [TRADEMARKS.md](TRADEMARKS.md).
