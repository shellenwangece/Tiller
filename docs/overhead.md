# Overhead of orchestration (REQ-669)

The share of tokens the factory causes itself. It is the baseline for going to zero.

## Rules

One model call is one unit. No model is asked: `packages/factory/src/outside/overhead.ts` reads the transcript.
Who made the call (coordinator, agent, reviewer) does not matter.

**Whose matter.** A turn and an agent serve the matter that started them: the person's, or the factory's own.

- A person's words or a task start the person's matter. A fix of a fault of the factory that the person asked for is
  theirs too (the user's answer of 12-24: not overhead, and no mark on the card).
- The factory starts its own: **inbox** (a turn Tiller started, or the inbox watch waking), **hook**, **alert**, **peer**
  (another session), **retry** (`Run N of this round`).
- A background notice has the matter of the call that launched what ended. **notice** is left only for a notice whose launch
  was not read.
- A watch that ends in the middle of the person's turn takes the turn from there on, until the person speaks. The end of other
  work does not.
- An agent has the matter of the call that launched it. A message from a turn of the person's gives it more to do and makes
  it theirs from there on.
- An agent sent to a card the person had asked for (its description or brief names the card) is theirs, whoever's turn
  launched it: acceptance and chores on their card are their work (the user, 12-28). The launching call is judged as any other.
- A Codex run (a reviewer) has the matter of the call that started it, as an agent does. Its rollout names no launcher, so
  what it is told is matched to the last `codex exec`, or script named `codex*.sh`, at most 20 minutes before: in the
  folder the command spells out (`-C`, `cd`), else naming the numbers a script was given. A run nothing matches (a worker
  of its own) is judged by its own turns.
- The write-time review Tiller starts itself (`jobs/review.ts`, `… pull request repo#n, …`) checks a result on its way to
  the person: not overhead.

**Which reason.** The first rule that holds decides.

1. It only did bookkeeping (`inbox done/wait`, `ack`, `wait set`, `card retry/tell`, `card change --hold/--depends-on`,
   `link`, `decision add/link`, `verify pass`, `inbox-watch`; reading the status, the code or CI beside it is allowed):
   **bookkeeping**.
2. The tool before it was refused or broke (hook, permission, API, disk, memory): **fault**.
3. A hook or an alarm started its matter: **hook**, **alert**.
4. It brought a result to its place (merge, push, pull request, a file handed to the person), or worked in the copy of a card
   the person had asked for by then (a worktree or branch like `req-637-5`, named by the call or else the folder its
   transcript runs in): not overhead. One rule for the coordinator, an agent and a reviewer.
5. Else its matter: the person's is not overhead; the factory's is, **also when it wrote code and committed it**.

## Known limits

- An agent sent to an asked card is theirs for all it does, also a fix of the factory whose brief only mentions the card.
  The coordinator doing the same acceptance itself, outside the card's copy, in a turn the factory started, stays overhead.
- **The cause of a failed card is known only when somebody has read it.** Rework that a fault of the factory caused, on a
  card the person asked for, is not seen as overhead. It takes a model or a mark on the card.
- The cards a person asked for are those their words and the coordinator's calls for them name. A card a turn only looked at
  counts too. A card that only an agent's own calls name does not.
- Work on an asked card outside its copy, in a turn the factory started, counts as overhead, whoever does it.
- Every hook counts as the factory's, also one the person set up.
- A command is recognised by its name. A wrapper script with another name is not seen.
- A file written by a shell redirect is not seen as a result.
- A Codex run started through a script with another name, or through a tool that is no shell command, is not matched.
  Two runs in the same folder within 20 minutes may be matched to the later call.
- While the reader runs live, a message to an agent may be read after the agent's own rows. Those rows keep the older matter.
- Rows the reader had passed before this change are not judged. The page counts judged tokens only.
- The page's steps are ten minutes. The line by the minute in the rail is gone.
- The page lists the 20 largest turns of each reason.

## Run it again

```
npm run overhead -- ec93535f --until 2026-12-24T03:00 [--sample FILE [--salt WORD] [--blind] [--rows N]]
```

It runs the reader's own code on the transcripts, and counts the Codex runs those sessions started. `--blind` leaves out
what the rules said, for the one who judges. No row is too old for it, so a run months later reads the same.

## Baseline: session `ec93535f` with its agents, until 2026-12-24T03:00 UTC, 145.94M tokens

**The baseline is 38.93M of 156.57M tokens, 24.9%,** with the spot check at 44 of 50. The user accepted both on 12-24.
The other choice was to keep the rule by task name (17.7%, 47 of 50), where the same work was no overhead when an agent
did it and overhead when the coordinator did.

| count | all tokens | overhead | share | spot check |
|---|---|---|---|---|
| before the change of 12-24: Claude Code only, task names count | 145.94M | 27.11M | 18.6% | 47/50 |
| with the 2 Codex runs, task names count | 156.57M | 27.74M | 17.7% | 47/50 |
| **baseline: one rule whoever does it** | 156.57M | 38.93M | 24.9% | 44/50 |

| reason (baseline) | tokens | share | calls |
|---|---|---|---|
| inbox | 25.56M | 16.3% | 178 |
| hook | 5.88M | 3.8% | 26 |
| bookkeeping | 5.50M | 3.5% | 30 |
| fault | 1.36M | 0.9% | 13 |
| peer | 0.62M | 0.4% | 3 |

Of the rise from 17.7%, 9.67M is the task names and 1.52M is that a card asked for later no longer covers earlier work
(it did for agents, whose files were read after their parent's).

### How the count got here

The numbers below are Claude Code only, of 145.94M, under the rules of each step.

| count | overhead | share |
|---|---|---|
| old: all a session used itself, once it launched an agent | 76.67M | 52.5% |
| by trigger and deed, a notice its own cause | 34.46M | 23.6% |
| a notice has the cause of its launch; a watch in the middle of a turn marked one call | 21.89M | 15.0% |
| a watch in the middle of a turn takes the turn | 40.56M | 27.8% |
| by whose matter it serves | 26.26M | 18.0% |
| looking beside a command of the books is bookkeeping | 27.11M | 18.6% |

| reason (at 18.6%) | tokens | share | calls |
|---|---|---|---|
| inbox | 13.74M | 9.4% | 97 |
| hook | 5.88M | 4.0% | 26 |
| bookkeeping | 5.50M | 3.8% | 30 |
| fault | 1.36M | 0.9% | 13 |
| peer | 0.62M | 0.4% | 3 |

The old page showed this share in dollars; here all are in tokens.

### With the reviewers

The count of 18.6% holds Claude Code only: the report read no Codex rollout, and the reader did not see what a newer
rollout is told, so it judged none of their calls. Both are read now. The same session and cut, under the rules of then:

| count | all tokens | overhead | share |
|---|---|---|---|
| Claude Code only | 145.94M | 27.11M | 18.6% |
| with the 2 Codex runs the session started | 156.57M | 27.74M | 17.7% |

One run was started by an inbox turn (a review, +0.63M inbox), one by the person's request. Claude Code's own calls are
judged as before. Of 156.57M, the old count stays 76.67M: 49.0%.

## Spot check of 50 calls

**44 right, 6 wrong (rows 3, 4, 16, 26, 35, 44).** The bar is 44: the user took an independent AI check in place of a
manual one, and on 12-24 accepted 24.9% with 44 of 50. In rows 4, 16 and 44 an agent did chores for a release the person
wanted, in a turn the inbox started, outside the card's copy. The rule by task name had them right (47 of 50).

The `counter` column is what the rules say now. The judges ruled before the rule by task name was taken out; the three
rows it moved were not judged again, since their verdicts are about the call, not the counter.

The sample is the 50 calls with the lowest SHA-256 of `indep669-6` + id, drawn from Claude Code's calls (before Codex
runs were counted; the same salt now may draw a few others). Two AIs that did not write the rules (Sonnet 5.6,
separate runs) read the transcripts with the user's words only. The first judged all 50 without the labels (`--blind`). It
differed from the counter on 7 rows. The second ruled on those from the facts, not told who had said what.

`-` means not overhead; in the last two columns `yes` means overhead. To see a call, search `msg_011Ci` + its id.

| # | call | counter | judge | ruling | fact |
|---|---|---|---|---|---|
| 1 | Kf4VBGKhtaygW4ZCv3X | - | no | | answers the user's complaint about the waiting cards |
| 2 | KmERfeq2qFGEcN21axv | - | no | | checks work the user asked for |
| 3 | KmvNyna71vBQv2frBXt | - | yes | yes | **wrong:** REQ-488 failed again; the cause was Tiller's verifier reading only the last 64KB |
| 4 | KgnavpZoeAxagPpchWM | inbox | no | | **wrong:** acceptance spec so a product PR can merge |
| 5 | KePQoVoNgYebhNHZybX | - | no | | a rename the user asked for |
| 6 | KhwPVcFWULEDBBL3br2 | - | no | | answers a question of the user |
| 7 | KkKScEEYVX4tw8bYk5x | - | yes | no | the user asked to deal with the parked cards |
| 8 | KoPrvfzt172WqDHfFoN | - | no | | reads the board for the user's REQ-670 |
| 9 | KoWTBreezLpYcoM3LxQ | - | no | | same card |
| 10 | Kg81LRcbGx7qusu583t | inbox | yes | | handles inbox answers |
| 11 | Kn9dSoWo8vrf3CpPhAv | - | no | | answers the user about the deploy |
| 12 | Kem4NHr7awiEsUAfapP | - | no | | the user could not release |
| 13 | KjCgoh1nrECzWYUfktb | - | no | | checks a fix the user asked for |
| 14 | Kddpck52FwyNvzuJBNU | - | no | | work of REQ-481 |
| 15 | KjJbcpB28zEymAr4BVU | - | no | | answers a question of the user |
| 16 | Ki76QEPCp6ctGkgZwhz | inbox | no | | **wrong:** fixes a failed card |
| 17 | Kiuy42QE3jesTUVp5GW | - | yes | no | sets the card to P0 as the user said |
| 18 | KhMS1iKt1KBARN8DqC8 | - | no | | code of a feature the user asked for |
| 19 | Kj17X9bCNjdhVR5TbCS | - | no | | answers the user |
| 20 | Ke46EWnPHK1gHyQhSnj | - | no | | an install the user asked for |
| 21 | Kee31EewFCjtJwJn1aW | inbox | yes | | triage of 11 waiting cards |
| 22 | KisjuhGKQ6fkkeVgeLD | - | no | | sends the mockup the user asked for |
| 23 | KhiNPmUNHZg99HTqKmD | - | no | | answers why work is not dispatched |
| 24 | KhB9XVzBLgPZQVe6knX | - | no | | code of REQ-637 |
| 25 | Kj74Dt2eQZeMBJfuCXh | - | no | | a fix the user asked for |
| 26 | Kk4MGb4rVHAvLUtG27E | hook | no | no | **wrong:** waits for the run the release needs; the ruling takes the Stop hook as the user's own |
| 27 | Ki7JT2QMmbug8GgtqYQ | - | no | | work of REQ-525 |
| 28 | Ke2tS59BBCsPdaUsfPs | - | no | | an install the user asked for |
| 29 | KmDjjZeBxYEPAR7vBHF | - | no | | checks the redesign is live |
| 30 | KeLw3bCHAyGb7XcxunP | - | no | | answers a question of the user |
| 31 | KkkvC7Frbz51HrkuuBd | inbox | no | yes | reads a trace the blocked builder could not get |
| 32 | KeWgHMeZwjpjRB67xZu | - | no | | a rename the user asked for |
| 33 | KjPwXmerHPozgPcUjGE | - | no | | replies to the user |
| 34 | KdJAzHGQ5JfCRpVS1V3 | inbox | yes | | inbox backlog after a stop |
| 35 | KjNaqYiJchDUwMkezK2 | - | yes | yes | **wrong:** opens a follow-up card nobody asked for |
| 36 | KfQHMvAsXZg5NoXRVMm | - | no | | code of REQ-637 |
| 37 | Kjg7xXkEthLvpfzScwK | - | no | | a P0 fix the user asked for |
| 38 | KmUBUWbXHRAUWExwhhq | - | no | | fixes a product card |
| 39 | KmEB4pPD4XDgaV4J9UP | bookkeeping | yes | | `card retry` and status |
| 40 | KeYE5LCzVDZV2rg7MzB | inbox | yes | | triage of waiting cards |
| 41 | KhpwHr9AK6wqc8wvRBU | - | no | | a fix the user asked for |
| 42 | KoWsS83S5tbwWY9ZEsV | - | no | | work of REQ-670 |
| 43 | KoLtFxXe4kHGKzKubTq | - | yes | no | opens the card the user had just asked for |
| 44 | KgJjm7TEwnXhuU7qnsv | inbox | no | | **wrong:** release chores |
| 45 | KoXi1rwUQ2QdLza7ijK | - | no | | work of REQ-670 |
| 46 | Ki3AFJCBeEoZX2VihMq | - | no | | answers the user |
| 47 | KhTzTX1Cwt6sxCQYwcd | - | no | | commits a fix |
| 48 | KnidxE7Z9QhNUMRsSah | - | no | | reports a result to the user |
| 49 | KdLvnLzW5rpFi3Dgxzd | inbox | yes | | fixes a crash of Tiller nobody asked for |
| 50 | KesGee8UTtXA87bKJ4C | - | no | | replies to the user |

Earlier samples: `indep669-5` was 46 of 50 (rows 2, 5, 9 and 23 wrong); `blind669-5` 44; the verifier's own 47. Of the four,
row 23 is now bookkeeping. Rows 2 (rework a fault of the factory caused) and 5 (a look at the product in a turn the inbox
started) need the cause, which no rule reads. In row 9 the person's request for a release had reached the agent before the
call, so the counter keeps it. These earlier scores are of the rules of their day, with the task name counting.
