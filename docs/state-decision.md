# One calculation of who may start (REQ-707)

`packages/factory/src/state/decide.ts` says who may start, how many places are free, and why nobody starts. The
dispatcher, the pages and the alerts all ask it. `state/decide.test.ts` holds the three against each other on random
events.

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
