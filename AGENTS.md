# Rules for AI contributors

## Before you change anything

- Read the card or issue. Work only in the folders it names. If the change needs another folder, stop and say so.
- Run `pnpm i && pnpm check` first. If it fails before your change, report that and stop. `pnpm check` is the quick check and takes seconds; keep it under 10 s (`tools/gate/cli.ts`). A slow test goes to `pnpm check:all`, not into it. A landing and CI run `pnpm check:all`.

## Boundaries (`pnpm lint:boundaries` enforces them)

- The server is `packages/factory`. Outbound calls only from `src/outside/` and `src/effects/`; only `src/effects/` changes anything outside. Release, nightly tests and cleaning are `packages/upkeep`; the server imports it in `makers.ts` and `cli.ts` only.
- `packages/protocol` is pure: no `Date.now()`.
- `packages/ui` formats readouts; it never computes a number.
- The log is append-only. Never write code that updates or deletes an event.
- Status is derived. Never add a command or column that sets a stage or a state by hand.
- A readout that is not known is `unknown`, never `0`.

## Tests

- Run the tests of the packages you touched: `pnpm --filter <pkg> test`.
- UI change: attach a 1920x1080 screenshot in Chinese and in English. No automatic screen check exists.
- Temp dirs: make them with `makeTemp` from `tools/test-setup/temp-root.ts`, never `mkdtemp(join(tmpdir(), ...))`. Everything lands in one run root that is removed on exit (read-only trees included); a test and the vitest leak guard fail on a stray `tiller-*` dir. What still works in the root is killed first; a stand-in script that waits in a loop also ends when its folder goes.
- Time limits: `tools/test-setup/timeouts.ts` is the only place. A test that starts a process gets `{ timeout: SPAWN_TIMEOUT }`, any other test keeps the default; the run fails a test that has the wrong one or a limit of its own, under any name. A limit only catches a hang: wait with `waitFor` (`tools/test-setup/wait.ts`), never with a fixed sleep, and measure speed in work done, not in seconds.
- External commands: a test uses a fake for docker, systemctl, gh, ssh and the agent CLIs, and git only on local repositories. `tools/test-setup/guard.ts` refuses the real ones and fails the test.
- New projection or rule: add a shuffled-order test (same facts, any arrival order, same view).
- A changed card rule in `state/states.sql` is changed in `state/reference.ts` too, written anew and not copied. `pnpm replay <copy of a log.db>` holds the two against each other on a record.

## UI work: read DESIGN.md first

- Every UI task (any change to `packages/ui` markup or CSS, any new screen or gauge): read `DESIGN.md` at the repo root before you start. It holds the colour rule (orange = waits for you, text on orange is dark), the type, spacing and motion tokens, and the user's design rules D-U31..D-U62. Task briefs do not repeat rules; this file is where they live.
- A colour, size or timing that has a token changes in `DESIGN.md` and `packages/ui/src/style/c34.css` in the same commit. A new text-on-background pair gets a component token. `pnpm design` (part of `pnpm lint`) fails on drift and on contrast under 4.5:1.
- Compare two versions of the file with `pnpm exec design.md diff DESIGN.md OTHER.md`.

## Landing

- `main` only takes landings: commit on a branch, then `pnpm land <branch>` runs the gate on the merge with `main` and moves `main` when it is green (`docs/landing.md`). Never commit, merge or reset on `main`; a hook refuses it.

## Factory homes

- Never point a test server or CLI at a real factory home.
- A home that holds a `.tiller-live` file is live: every command that writes, and `tiller up` with adapters, refuses it unless `--i-know-this-is-live` is given. Copies never carry the marker.
- A copy of a home is never live: nothing leaves it.

## Do not

- Do not add dependencies without saying why in the PR.
- Do not put real project names, URLs, tokens or personal data in fixtures.
- Do not add explanatory paragraphs to the UI.

## Report

Say what you changed, which commands you ran with their results, and what you did not verify.
