# Fault drills

`pnpm drill [NAME...]` makes real faults on a stage of its own and says PASS or FAIL. Without names: all, one after the other,
about 20 minutes. `--keep=DIR` keeps the stage of a drill that failed.

The stage is the real `main.ts` with all its parts, on a new home. Two small repositories, one without a remote and one with a
bare one beside it. The agents are shell scripts and run as real systemd units (in `disk`: as plain processes). GitHub is a small
server on this machine; every other address is refused (`src/world.mjs`). The phone, the coordinator, the cleaning, the deploys
and the self-update are written down and not done (`src/serve.ts`). The live home is never touched.

After every drill all cards must be finished, no card may have had two builders at once, every lease has ended once, and the log
file must be sound.

| Drill | Fault | Must hold during it |
| --- | --- | --- |
| `main` | the main process is killed 7 times, also in the middle of starts | the worker goes on and its end is seen; a kill is no failed try; no effect is asked twice |
| `reader` | the reading process is killed 3 times | tiller-sick lights and rings, nothing else does; the workers are left alone |
| `worker` | a worker is killed once; another one every time | the next one goes on; after three tries the card stops, card-stuck lights without the phone; a person can send it on |
| `disk` | no space left on the disk of the home (a small one, 48 MB) | Tiller lives, says that its log is not written and rings; a command that is not on the disk is not called done; nothing stored is lost |
| `github` | GitHub does not answer | no state changes, no end is judged, nobody starts on a pull request that could not be read again, no alert |
| `budget` | GitHub refuses: the hourly limit is used up | the same |
| `clock` | the clock goes an hour ahead, then back | nobody is stopped or doubled, no alert, new cards start |
| `lock` | another process holds the log file for 25 s | the same process goes on and says that its log is not written; a command is done once |
| `load` | 40 busy processes for 45 s | nobody is stopped or doubled, no alert |

What they do not show: a power cut, a clock that is set while a check of the real repository runs, and the real GitHub.
