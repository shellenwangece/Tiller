# The baseline (REQ-706)

What Tiller costs today, on data that does not change. Every change of the architecture is held against it.

```
pnpm baseline --json after.json                 # all datasets, about 20 minutes
pnpm baseline --only cards-1000 --replays 5     # one dataset, seconds
pnpm baseline --against before.json             # each number beside that of before
```

Exit code 1: two replays of one dataset differ, or with `--against` the digest or the decisions changed. A change that means to
alter what is decided says so and keeps new numbers. `--against` needs numbers of the same machine: times and memory do not
carry over to another.

## Datasets

Made by `tools/measure/src/data.ts`, the same on every run. A tenth of the cards is in each stage.

| name | cards | events |
|---|---:|---:|
| cards-100 | 100 | 894 |
| cards-1000 | 1,000 | 8,904 |
| cards-10000 | 10,000 | 89,004 |
| events-100k | 1,000 | 100,000 |
| events-1m | 1,000 | 1,000,000 |

## What is measured

Each dataset is replayed 100 times, four processes at once, and the digests are compared. Then one process of its own runs:

| phase | what it does |
|---|---|
| start | open the log as the service does |
| first | make the parts, one dispatch round, every view of the pages once |
| rounds | 5 times: two events, stored, a dispatch round, every view that the events changed |
| files | twice the four compatibility files |
| judge_all | judge every card anew |

`SQL` counts statements run on the main thread. `loop delay` is the longest the event loop stood. `disk bytes` is
`write_bytes` of `/proc/self/io`, all threads; `written chars` is `wchar`. On a RAM file system `disk bytes` is `unknown`.

Not measured: the web server and its thread, the readers of outside and what they show, the rounds by the clock, workers, idle
CPU of a running service. The data is made up: it has no long texts, links, goals or alerts.

## Numbers of 2026-12-24

Base `7c04b818`, node v26.15.1, 24 x AMD Ryzen 9 7900X, WSL2 with other work running. Times vary with that work (cards-10000
`rounds` gave 265 s and 408 s); SQL counts and digests do not.

| dataset | start ms | first ms | rounds ms | files ms | judge ms | peak RSS MB | SQL in rounds | disk bytes in rounds | longest loop delay ms | replay digest |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| cards-100 | 77 | 203 | 939 | 73 | 9 | 181 | 2,695 | 294,912 | 204 | `d56b770b4fb5` |
| cards-1000 | 125 | 1,673 | 7,793 | 826 | 79 | 259 | 18,895 | 335,872 | 1,670 | `22cc82832529` |
| cards-10000 | 406 | 53,328 | 264,653 | 54,628 | 3,508 | 508 | 180,895 | 162,213,888 | 54,622 | `99f0455e581d` |
| events-100k | 473 | 1,935 | 9,154 | 1,018 | 119 | 313 | 18,895 | 327,680 | 1,933 | `df13fd15462b` |
| events-1m | 4,550 | 4,611 | 21,261 | 2,314 | 525 | 1,030 | 18,895 | 144,707,584 | 4,609 | `e510a241888a` |

All 100 replays of every dataset gave one digest.

## One database on the disk (REQ-709)

The copy of the log in memory and the writer thread are gone; the baseline process now runs with
`--max-semi-space-size=8`, as `scripts/tiller` starts the service. Same machine, one dataset at a time.

| dataset | peak RSS MB before → after | `rounds` wall ms before → after | decisions and replay digest |
|---|---|---|---|
| events-100k | 327 → 213 | see note | unchanged |
| events-1m | 878 → 179 | 64,119 → 28,449 | unchanged |

Note: times vary with other work on the machine. Disk bytes are unchanged.

**The whole service is over 200 MiB.** The baseline process has no web server thread and loads no readers. The service
as `tiller up` assembles it (`makers.ts`, 1,000 cards, no repositories) is measured by
`pnpm measure:service 1000000 <empty folder>`. The process
writes the log itself first (peak then 143 MiB), and that counts in its peak.

| 1,000,000 events | peak at the first views | peak after every round | settled |
|---|---|---|---|
| as it is | 231 MiB | 269 MiB | 217 MiB |
| every setting tried at once | 188 MiB | 240 MiB | 172 MiB |

So the target of 200 MiB holds for the log and the parts (`packages/factory/src/state/memory.test.ts`), **not for the
service**; getting the whole service under it is REQ-722. The main thread is the one writer of `log.db`: there is no
writer thread of its own (what REQ-722 did about it is below). The second row is SQLite with a 2 MB
page cache and a 16 MB soft heap limit, the HTTP thread without tsx, V8 with `--optimize-for-size`, `--single-threaded-gc`,
`--no-maglev` and `--no-turbofan`, and glibc with `MALLOC_ARENA_MAX=2` and both malloc thresholds at 128 KiB. It is not
taken: it is still 40 MiB over, it made the run a quarter slower, and the glibc settings work only from outside the
process. What is in the peak: the loaded code (about 118 MiB before the log is opened), the second thread, V8's heap and
what the rounds after the first views take from malloc. Getting under needs less loaded code (a built service, no tsx) and
rounds that do not all run at once over views of every card; the database is not where it is. The service of before this
change was not measured in the same way. With a million events the start took about 230 s to the first views.

Going back: the file is the same as before, so reverting 25b7fcf9 and restarting is enough. Two processes never write
it (`daemon.lock`).

## The whole service under 200 MiB (REQ-722)

`scripts/tiller up` now builds the server (`tools/build.mjs`, under `.build/`) and runs that without tsx
(`tools/built.mjs`), with `--max-semi-space-size=2 --max-old-space-size=96 --optimize-for-size` and glibc with
`MALLOC_ARENA_MAX=2` and both malloc thresholds at 128 KiB. The alerts read the cards of the views instead of holding their
own, and SQLite's page cache is 2 MB instead of 8. The reading process, a process of its own, runs what was built too, with
the same settings but no heap limit.

`pnpm measure:service 1000000 <empty folder> [user home | <n>mb]` starts the service the same way and, every 50 ms, adds up it and
every process it started. A million events, the same machine, two runs:

| whole service, peak at one moment | empty user home | this machine's user home (one run) |
|---|---|---|
| every page counted once | **168, 178 MiB** | 1,469 MiB |
| resident sizes summed (shared pages counted twice) | 224, 234 MiB | 1,525 MiB |
| main process alone | 145, 155 MiB | 191 MiB |
| reading process alone | 80, 80 MiB | 1,390 MiB |

So **the target of 200 MiB holds for the log**, with shared pages counted once; summed per process it is still 24 to
34 MiB over, mostly the program `node` itself, which both processes map. "Once" counts each process's own pages and the
largest shared part, so it is a lower bound.

**With a month of transcripts: under 250 MiB.** The first read of this month's transcripts used to hold all of them (the
"this machine's user home" column, measured before the change below and not measured again). The service's usage reader
now reads 4 MB at a look (a file is always read whole), hands on what it found, drops it, and looks again after half a
second; it waits while the main process has not taken the lines. Its state says that a first read is unfinished, so a
restart goes on from the same date. It still has no heap limit, as its state grows with what the tools wrote.
`pnpm measure:service <events> <empty folder> 568mb` makes an empty user home with 568 MB of made-up Claude Code
transcripts (files of 2 MB, dated within this month; no Codex rollouts, no agents of a session) and waits until all are
read.

| whole service with 568 MB of transcripts | a million events, three runs | 1,000 events, two runs |
|---|---|---|
| every page counted once | **197, 199, 200 MiB** | 224, 230 MiB |
| resident sizes summed | 254, 256, 257 MiB | 281, 288 MiB |
| reading process alone | 100, 101, 102 MiB | 142, 149 MiB |

With few events the main process is free sooner, takes the lines faster and the reader reads faster, so its peak is higher.
With the same code and a million events an empty user home gave 173 MiB (229 summed, reader 79 MiB).

Before, on this day, the main process alone peaked at 285 MiB. The first views are there in about 145 MiB. The measure
takes about 320 s. The data has no repositories and no long texts. V8's heap of the main process ends at 96 MB: the
service holds 30 to 50 MB of it in this measure, and one that needs more than 96 ends and is started again. With
`--max-old-space-size=64` it did so in this measure. Without the glibc settings the main process peaked at 223 and 226 MiB.

The settings hold only for a service that is started through `scripts/tiller up`. A unit file that starts
`node ... cli.ts up` itself keeps the old memory until its `ExecStart` names `scripts/tiller`.

What stood out on the day of the numbers above: with 10,000 cards one dispatch round with its views takes about 50 s, and the main thread answers nothing
for as long. With a million events the process takes 1 GB.
