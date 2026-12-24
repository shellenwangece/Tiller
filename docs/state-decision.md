# One calculation of who may start (REQ-707)

`packages/factory/src/state/decide.ts` says who may start, how many places are free, and why nobody starts. The
dispatcher, the pages and the alerts all ask it. `state/decide.test.ts` holds the three against each other on random
events.

`Room` has two different counts and the page words both: `why.empty` is the benches with nobody at them, `why.free`
(like every other "free" number) is how many of them a card can start in now.

## Old against new, before the switch

The old code and the new were run side by side on 2026-12-24 on a copy of a real log (53,563 events, taken in steps)
and on 300 random sequences, each look under four settings: as configured, one tool session, `drive.only`, and a full
machine. 53,144 looks. The queue, the dispatcher's places and its blocks were the same in every one. Every other
difference has one of these causes, and none was left unexplained:

| Differences | What changed, and why the new answer is the right one |
| ---: | --- |
| 26,419 | Free benches and `free_slots`: a place that no tool has a session for is no longer called free. |
| 13,189 | `free_slots`: no place is called free while something stops every start (observe, memory, disk). |
| 3,427 | Agents page: a card outside `drive.only` is no longer shown as queued. |
| 816 | The idle rule no longer says idle while the machine is full: it read the block the dispatcher had stored last. |
| 86 | The count of cards that lack a done-when line follows the same change. |

## Changed after that run

These came later and were not part of the side-by-side run above. Each difference they can make has its cause here:

- Efficiency page: "free place with ready work" and "dispatchable" were counted from the ceiling and the cards. They
  are now `room.free` and the queue's cards with no reason to wait.
- "Why not more": `free` is 0 while memory, disk or quota stop every start; the empty benches are said as `empty`.
- The dispatcher's stored idle flag (the page's idle minutes) takes its free places and ready cards from `idleNow`, as
  the alerts do. A card with a start under way or just ended no longer counts as waiting. With `drive.only` set the page
  still counts idle minutes and no alert is raised.
- `tiller stop-gate` in observe mode names no free slot while memory, disk, quota or a rate limit stop starts.

## One answer to "can it start" on every page

Before this, Goals, Waits, the lists, the station drawer, "why not more", the nightly page, the new-card dialog and the
file for `tiller stop-gate` each judged by their own rule. Now all ask `decide.ts`:

| Question | Answer |
| --- | --- |
| Can it start? (`startable`) | In the queue, nothing of its own holds it (settings, `drive.only`), not resting after an end, and nothing stops every start. Free places are counted apart. |
| Why can it never start as things are? (`refusedBy`) | The card's word in the lists, the drawer and its own page. |
| What may somebody start by hand? (`byHand`) | Every card the queue holds for a build: Tiller's settings do not hold a person. |

So observe mode, a full machine, a quota floor, `drive.only` and a refused start show the same "nothing can start" on all
of them. What a person notices:

- The free-place alert (`tiller-sick`, after 10 minutes) no longer counts cards that cannot start. A refused start is
  still alerted on its card (`card-stuck`, after an hour).
- With `drive.only` set, `tiller stop-gate` now holds the coordinator for a verification outside the list: Tiller will
  not do it.

### Before and after this step

The pages at `647658b7` and after were drawn from a copy of a real log (57,569 events in 120 steps) under five settings:
as configured, one tool session, `drive.only`, a full machine, and every start refused. 600 looks. The free places were
the same in all of them. Each difference has one of these causes:

| Difference | Cause |
| --- | --- |
| Goals, Waits, "dispatchable", "why not more", the idle line and rule, a card's class in the drawer, retry `settling` | They now leave out what cannot start: full machine, `drive.only`, refused start, or resting after an end. |
| `stop-gate`, `drive.only` or refused: no verifier running | Tiller will not start that verification. |
| `card-stuck` for a card outside `drive.only` | Its hour was begun again at every look, so it was never raised. |
| `tiller-sick` idle not raised, every start refused | No card could start. |
