# `heavy`: the queue for memory-heavy commands

`scripts/heavy <command>` runs a command in one of the slots of this computer (default 8), so that many agents do not
run out of memory together. Its head says what admits a call. Install it once, and again after it changes:

```sh
install -m 755 scripts/heavy ~/.local/bin/heavy
```

## Other computers

When this computer has no room for a call (every slot taken, busy, or short of memory), some calls run in Docker on
another computer: the tree goes there over `rsync`, output and
exit status come back.

### The list of machines

`~/.config/heavy/machines` on this computer, one machine per line: a name, what `ssh` is given, and its slots. It is not
part of this repository; no address is. Without the file nothing is sent. Port and key belong in `~/.ssh/config`.

```
# name  ssh destination  slots
w1      me@w1.example    3
w2      w2               1
w3      w3               0
```

A machine's name is its name in the factory: the factory draws its slots on that machine's platform.

The first machine with a free slot that answers is used. Keep the numbers low on a machine that also runs CI, and do not
list a production server.

### Set up a machine (once, by hand)

1. Linux with `bash`, `rsync`, `docker` usable by that user, and `ssh` from this computer without a question.
2. `docker pull node:24-bookworm`. A machine without the image is not used.

### What is sent out

`vitest`, `tsc`, and the `lint`, `build` and `typecheck` scripts, called directly, by `npx`, `npm run` or `pnpm`.
Everything else runs here, and so does a call that

- names a database, browser or end-to-end run (`db`, `e2e`, `playwright`, `browser`, `integration` in an argument),
- writes into the tree (`--fix`, `--write`, `-u`, `--update`, `--watch`), or asks git (`--changed`),
- names an absolute path or one above the folder,
- is a `build` in a tree that has `.env` files,
- is not inside a git working tree.

The scripts behind `lint`, `build`, `typecheck` and a plain `vitest run` are not read: a repository whose ones need a
database, a browser or a secret sets `HEAVY_REMOTE=0` for the call. What a remote `build` writes stays over there; set
`HEAVY_REMOTE=0` when the files are needed here.

### What leaves this computer

The files git tracks or would add. Ignored files never go, nor files named like a secret (`.env*`, keys, certificates,
credentials, an `.npmrc` with a token), tracked or not. A private key inside any other file keeps the whole call here.
No environment variable of the caller is passed on, and no `.git` folder goes.

### When it runs here after all

The machine does not answer, is loaded or short of memory, lacks `docker`, `rsync` or the image, cannot install the
dependencies, or `ssh` or `docker` fail during the run: the call then waits for a local slot as before. A command that
ran and failed is not run again. It can fail over there for a reason this computer does not have (no `.git`, another
system): run it with `HEAVY_REMOTE=0` to compare.

### Settings

| Variable | Default | |
| --- | --- | --- |
| `HEAVY_REMOTE` | on | `0`: this call stays here |
| `HEAVY_REMOTE_CONFIG` | `~/.config/heavy/machines` | the list |
| `HEAVY_REMOTE_IMAGE` | `node:24-bookworm` | |
| `HEAVY_REMOTE_CPUS` | 4 | CPU limit of the container and Vitest workers |
| `HEAVY_REMOTE_MEM_GB` | 8 | memory limit of the container |
| `HEAVY_REMOTE_MIN_GB` | the memory limit | free memory a machine needs |
| `HEAVY_REMOTE_LOAD_MAX` | 0.75 x its cores | a machine with this load is busy |
| `HEAVY_REMOTE_RETRY` | 30 | seconds before a waiting call asks again |
| `HEAVY_REMOTE_TIMEOUT` | 1800 | seconds one remote run may take |

A tree is kept in `~/.cache/heavy-remote` there, with its `node_modules`, and removed after 7 days without use.
