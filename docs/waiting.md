# Waiting and looking again (REQ-677)

The share of a worker's or verifier's tokens that goes into calls which only wait, or look whether something ended. The
limit is 8%.

```
npm run waiting -- [--since ISO] [--until ISO]
```

It reads the Claude Code transcripts of this machine and prints numbers and kinds only. A session counts by its first
call: with `--since` set to the time of a merge, it counts the workers started after it. `Tiller workers` and `Tiller
verifiers` are the sessions Tiller started; `agent …` are the agents a coordinator session launched (`all agents` is
their sum). Sessions of drills are left out.

The rule is the one of the daily token account (`tokenlib.py`, REQ-471), so the numbers compare: a call counts by its
first tool, a run of the check is not waiting, and tokens are weighted (cache read 0.1, cache write 1.25, input 1,
output 5).

## By kind of command

The window of REQ-471's last measure (2026-12-22T05:33 to 2026-12-23T22:33, -05:00), sessions started in it:

| kind | all agents | agent workers | agent verifiers | Tiller workers | Tiller verifiers |
|---|---|---|---|---|---|
| `sleep`, then look | 7.9% | 7.4% | 10.6% | 0.0% | 0.2% |
| loop with `sleep` | 5.5% | 2.8% | 17.0% | - | 0.2% |
| output file of a command | 3.2% | 2.3% | 7.4% | 0.0% | 0.0% |
| `tail -f` | 1.0% | 1.3% | 0.1% | - | - |
| **all waiting** | **17.7%** | **13.9%** | **35.1%** | **0.0%** | **0.5%** |

It gives the 17.7% (all agents started after the merge), 13.9% and 35.1% that REQ-471 measured.

A Tiller worker cannot wait like this: no background commands, and `sleep` is on no list of its own. A Tiller verifier
runs any command since REQ-673. Started from 2026-12-23T22:33 on (39 sessions) they stood at 4.3%, of which 4.2% is
`sleep`, the largest kind left. The brief of a verifier now says to make no call that only waits.

Not shown here: whether that line lowers the share. Run the command with `--since` the time of its merge.
