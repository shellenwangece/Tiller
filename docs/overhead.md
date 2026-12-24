# Overhead of orchestration (REQ-669)

The share of tokens the factory causes itself. It is the baseline for going to zero.

## Rules

One model call is one unit. Nobody is asked: `packages/factory/src/outside/overhead.ts` reads the transcript.
Who made the call (coordinator, agent, reviewer) does not matter. The first rule that holds decides.

1. It only did bookkeeping (`inbox done/wait`, `ack`, `wait set`, `card retry/tell`, `link`, `decision add/link`, `verify pass`,
   `inbox-watch`; reading the status beside it is allowed): **bookkeeping**. A new card or goal is what the person asked for.
2. The tool before it was refused or broke (hook, permission, API, disk, memory): **fault**.
3. It made or checked the result (edit, commit, merge, test, build, a file handed to the person): not overhead,
   unless a hook or an alarm started the turn.
4. Else the trigger of its turn: **notice** (background task), **inbox** (a turn Tiller started), **hook**, **alert**,
   **peer** (another session), **retry** (`Run N of this round`). A person's words or a task: not overhead.

- An agent counts under the trigger of the turn that launched it. Words that open with a card (`Card REQ-1 …`) are the card's
  work: a notice, inbox or peer launch does not make it overhead.
- The closing words of a notice that brings the end of an agent the person's request launched are delivery.
- A call that did bookkeeping and something else is judged by rules 2 to 4.

## Known limits

- A command is recognised by its name. A wrapper script with another name is not seen.
- Work done after a notice by reading only counts as overhead, also when it serves a card.
- Codex rollouts name no launcher: a Codex session is judged by its own turns.
- Rows the reader had passed before this change are not judged. The page counts judged tokens only.
- The page's steps are ten minutes. The line by the minute in the rail is gone.

## Run it again

```
npm run overhead -- ec93535f --until 2026-12-24T03:00 [--sample FILE]
```

It runs the reader's own code on the transcripts. Two runs gave the same output and the same sample on 2026-12-23.

## Baseline: session `ec93535f` with its agents, until 2026-12-24T03:00 UTC, 145.94M tokens

| count | overhead | share |
|---|---|---|
| before: all a session used itself, once it launched an agent | 76.67M | 52.5% |
| after: by trigger and deed | 34.46M | 23.6% |

| reason (after) | tokens | share | calls |
|---|---|---|---|
| notice | 21.94M | 15.0% | 110 |
| hook | 5.88M | 4.0% | 26 |
| bookkeeping | 4.65M | 3.2% | 25 |
| fault | 1.36M | 0.9% | 13 |
| peer | 0.62M | 0.4% | 3 |

The old page showed this share in dollars; here both are in tokens.

## Spot check of 50 calls

The sample is the 50 calls whose ids have the lowest SHA-256. **Checked by the AI that built the rules, not by a person.**
Result: 49 right, 1 wrong (#49). The rules were changed while looking at earlier samples of this same session, so this is
not an independent test. A person's check on another session is still to be done.

`-` means not overhead. To see a call, search its id in the transcript.

| # | session | call (`msg_011Ci…`) | reason | turn and deed | right? |
|---|---|---|---|---|---|
| 1 | agent | KdLiUvbabbo1c9CWaXa | - | task; reads code | yes |
| 2 | main | KkEnLzRnepJe3ki7zVv | - | person; works on the request | yes |
| 3 | agent | KffQukokECY15Pxnjxe | - | task; makes the result | yes |
| 4 | main | Kjn6j2io9N78eGAhztq | hook | stop hook; reports an alarm | yes |
| 5 | main | Kg81LRcbGx7qusu583t | - | asked-for agent ended; report | yes |
| 6 | main | KoPtH2iEdyPsndzQPNQ | - | person; answer | yes |
| 7 | main | KdbcwxXSi9GYhuL9yPM | - | person; review note, launches agent | yes |
| 8 | main | KdhtynN8vBTFdc6LTxy | notice | notice; closes the turn | yes |
| 9 | main | KeQkkaTBGL8YxjnC75o | notice | notice; reads factory settings | yes |
| 10 | agent | KjL9HqmhyxNmHCkvDWZ | - | card task; reads code | yes |
| 11 | main | KjH8epDrQxkQTEPiijJ | - | person; merges | yes |
| 12 | agent | KmURZ6ejyPotGLiCzV2 | - | card task; reads | yes |
| 13 | agent | KoXLssoBC7JvBw3svZa | - | card task; works | yes |
| 14 | agent | KknfJDukPVxPsDJsdMH | - | card task; searches | yes |
| 15 | main | KdZEJdnMr8SZLtBgQNM | - | person; looks into it | yes |
| 16 | agent | KeFjZtJKJfB2fh8FkTB | - | card task; reads | yes |
| 17 | agent | KiMVNVhVn3WgiattxfT | - | card task; edits | yes |
| 18 | main | KeHyGCnRmzXc9uyK7RW | - | person; answer | yes |
| 19 | agent | Kg8PuywTbEMiNzjkTm1 | notice | chores after a notice; reads | yes |
| 20 | agent | KmwijTuRrjhrsqqW4Gj | - | card task; searches | yes |
| 21 | agent | Kixf7MbNJUs5tRwbg5i | hook | stop hook; waits | yes |
| 22 | main | KdEXtGnTTSUKMhru9S2 | - | person; restores the machine, restarts a watch | yes |
| 23 | main | KnHQ959bMx5FkKPkxgr | - | person; looks into it | yes |
| 24 | agent | Kg4yetmyAHkRTDNyQAN | notice | chores after a notice; reads cards | yes |
| 25 | agent | KdxYmXNvEn9sunjwa8p | fault | after a refusal | yes |
| 26 | main | Kne1wBMBLXs5BTRX8nt | - | person; closes the turn | yes |
| 27 | main | KdoW73H6BKbRCWvY3JJ | bookkeeping | `inbox done` | yes |
| 28 | main | KkhTsjkjMyKckxU8kex | notice | notice; closes the turn | yes |
| 29 | main | KoKD2GB6EotM3qpShfD | - | person; answer | yes |
| 30 | agent | KiDZ6WG4zH1jMSykWtb | - | card task; reads | yes |
| 31 | agent | KfMbpqeus9W8zfGnDUE | - | task; reads | yes |
| 32 | main | Ko3CECAkPnh69dmQmNN | - | notice; hands the person a file | yes |
| 33 | main | KkKScEEYVX4tw8bYk5x | - | person; restarts a service | yes |
| 34 | agent | KgLBYvgPTgSHDPUjjfv | - | chores; makes the result | yes |
| 35 | main | KekQ1hmtwMx8R7ajRas | - | person; looks into it | yes |
| 36 | main | KmzUbFCoQzLzoH5Nugu | notice | notice; files a follow-up card on its own | yes |
| 37 | agent | KgHb9ALD6JrxfS8dvSP | notice | chores after a notice; reads runs | yes |
| 38 | agent | Kfcebh2yF3kbDqHQFdc | - | task; makes the result | yes |
| 39 | main | Kn9dSoWo8vrf3CpPhAv | - | person; answer | yes |
| 40 | agent | KmWNoD4fLzfYwxZ4wrh | - | card task; reads | yes |
| 41 | main | KdZoYdncTzLaXQJGDAs | - | person; works on it | yes |
| 42 | main | KeMmTfAdiFohqkTDpss | - | person; closes the turn | yes |
| 43 | agent | KgvyGTrXvLExCV7zNtX | - | chores; edits a test | yes |
| 44 | agent | Ke7PmY8fbavdsP1p2T2 | - | card task; reads a log | yes |
| 45 | main | Kg3gVVN3hgvn3CJ8SUR | - | asked-for agent ended; report | yes |
| 46 | agent | KeXdP1ZXZt8jY6ipzCT | - | task; reads | yes |
| 47 | main | KdLpFC9Dz2r4UTQT9Zu | - | person; checks a server | yes |
| 48 | main | KjrmF9havA8YVQUBWuN | bookkeeping | `wait set`, `inbox done` | yes |
| 49 | agent | KfEyfYUVtf8qJoJwvZR | - | `card retry` with a wait and a read | **no**: bookkeeping |
| 50 | agent | KmMY4p9HnkgGbuoVtz8 | - | card task; looks at temp folders | yes |
