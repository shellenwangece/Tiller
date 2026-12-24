# REQ-655: the people in the plant

Compared: the old board's factory page (`acme-agent-board/templates/factory.html`, `factory3d.js`), the c34 sketch and
Tiller before this change. Figures side by side: `figures-old-new.png` (drawn by both pieces of code).

## What Tiller lacked

- People who were nobody: scenery groups in the walkway and the yard, small crowds at busy stations and benches, seated
  people in glass rooms. None stood for an AI.
- An adult figure: boots, trousers, jacket with zip, arms with hands, hard hat (there were small robots and blob people).
- The tool's colour (Claude, Codex, OpenCode), the coordinator's vest, cap and clipboard.
- A mark for quiet too long (`!`), lost (`?`), waiting (hourglass).
- Who it is and which card, over its head; a press that opens who, which card, which step.
- Standing where its card is (robots walked to and fro on a timer).

## Now

One figure per live AI and nobody else; a check by a script has no AI, so it has no figure and is not counted. It has all of the above, plus face, belt, reflective stripes, a tablet while it
works and a glass for a review.

An AI in a meeting stands in a meeting room, one figure each. Tiller has no meetings today: nothing in the server says a
session is in one, so the room stays empty and its sign says so (`no-ai-zh.png`). The page seats AIs there once a session
has the role `meeting` (`tests-meeting-zh.png`, made-up facts). An AI whose card's job holds a heavy slot stands at that
bay in the machine room.

A figure stands with its card and walks when the card moves. A verifier stands at the acceptance desk of its card's
line. While its tests run (a test or check command of its run has not answered yet), a builder or verifier carries the
parcel to the test room, watches it there, and carries it back: `test-room.png`. The old board sent an AI that waited on
its tests to stand by its crate.

When its AI ends, the figure takes the parcel to where the card now stands (a card that left the plant: to the end of its
line), puts it down and walks out; this takes a few seconds, then it is gone: `handing-over.png`,
`handing-over-en.png`. With reduced motion it is gone at once.

A test in the background counts until Claude says its task ended. Tests of a Codex run are read from the events of
`codex exec --json`: `tests-meeting-zh.png`, `tests-meeting-en.png`.

Limits: tests are read from the output of runs Tiller started, with Claude, or with Codex when its `argv` has `--json`.
A command sent to the background with a shell `&` is not followed. Sessions Tiller did not start stay at their station,
and their drawer says their tests are not seen (`not-started-by-tiller-zh.png`, `not-started-by-tiller-en.png`). Once a figure has left, no figure stands there, also while CI checks the pull request.

## Not taken over from the old board

- The pool of idle grey figures at the dispatch desk and the pale figures beside waiting parcels: they stand for no AI.
- The coordinator strolling to problem spots, and the `N 件` badge over a head.
