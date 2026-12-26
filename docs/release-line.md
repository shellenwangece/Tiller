# The end of the web product's lines (REQ-570)

A card of a line whose `done` step asks `released_to: production` ends when production runs its merge.

| Step | When |
| --- | --- |
| gate | accepted (a verifier's record, a person, or closed on the old board), and production lacks its merge |
| main, cloud build, launch, production | carry the batch; no card's own stage |
| done | accepted, and the newest version seen in production contains every merge of the round that went to a repository with a test site |

- At the gate `done` is true and `awaits_release` is set: nobody has anything left to do, so no holder, slot, alert, question or open list has the card. `isFinished` is `done` without `awaits_release`. `entered.done` stays the acceptance, `entered.live` is production.
- Nothing to ship ends with the acceptance: `deploy: none`, no merge, a repository without a test site, or a factory whose production was never seen.
- A probe without an answer leaves the last version standing. An older build in production puts the card back at the gate.
- `cards.json` keeps the state `done` for a card at the gate: it is accepted, which is what its readers ask.

## A release by itself (REQ-650)

Off until the settings say `"release": { "live": true, "auto": true }`. Then Tiller walks the release road without a passphrase, up to the newest build of the test site that:

- holds nothing unaccepted, so it stops before the first change that is not accepted;
- the nightly tests passed: per suite that ever reported, the newest whole run is green, no later part run is red, and the commit it ran on holds this build;
- has green checks, and no row of the record that would keep the button shut (`staging` aside).

It does not go while a run is on, after a live release that failed (a person tries again), or to a version a person sent back or deferred. Each version is asked for once. The release drawer lists the merges into production's branch.

A version that changes a path of a risk marked `"irreversible": true` (a database change that cannot be undone) never goes by itself: an older one without it may, and that one waits for the release button.

A version whose diff adds a line that deletes data (`delete(`, `deleteMany(`, a soft delete such as `deletedAt: new Date()`, `DELETE FROM`, `TRUNCATE`, `DROP`) also waits for the release button, whatever the file is called (REQ-726). Tests and documents do not count.

### Taking it back (REQ-582)

```json
"release": { "live": true, "auto": true, "rollback": { "workflow": "rollback.yml", "ref": "main", "inputs": { "target": "production" } }, "watch_min": 30 }
```

`rollback` is a workflow of the product that puts an older build into production. Tiller sends it the input `sha` and whatever `inputs` names; GitHub refuses the start when the workflow declares other inputs. `ref` is the branch the workflow runs on. It may be the release branch: this is the only start Tiller ever makes there. With it:

- nothing goes while production does not say it is well;
- after a release by itself production is watched for `watch_min` minutes;
- the workflow is started when the run fails at the build or after it, when production says it is unwell for 2 minutes, or gives no answer for 5. Only the health address is looked at;
- after that nothing goes by itself until a person released.

The code goes back; the database and the release branch stay as they are. So the next scheduled deploy would put the broken version out again: take it out of the release branch first. Without `rollback` nothing is watched or taken back.

### Deploy on a schedule (REQ-726)

`release.deploy_on` is `schedule` unless the settings say `merge`. On a schedule, production takes its branch each day at `release.production_at` (in the factory's timezone):

- a release, by itself or by the button, is through with the merge: its run has the stages pull request, checks and merge; the next batch may go before the deploy;
- the day's line says merged. Until the hour the old version in production is no news;
- once production runs the merge, what went together is watched as above and taken back to what ran before;
- after the hour, a production that is unwell or silent and does not answer with the old version is taken back the same way;
- two hours after the hour without the new version, the line says it was not deployed.

On `merge`, a release whose merge starts no deploy within 5 minutes ends as failed at that step and is not watched.

### One line a day

The release drawer shows one line for each day since `auto` was first on: what went out, or why nothing did. From then on `line-stuck` also lights when accepted work waits for production more than two days.

## The version line on the home pages (REQ-651)

The cockpit and the phone page draw `release_journey.versions`: four versions and three lists. A version nobody saw is `未知`. A list's number is the number of its rows.

| Shown | From |
| --- | --- |
| 生产 | the build the health probe saw in production |
| the release branch's name | the newest merge into it, else production's build |
| 测试站 | the build the probe saw on the test site |
| the test branch's name | the newest merge into it |
| 今晚要上线 | every accepted card production lacks (the number of 待放行) |
| 验收中 | not accepted, merged, on the test site |
| 排队中 | not accepted, merged, not yet on the test site |

With `release.live` and `release.auto` the pages draw no gate a person opens (REQ-660): the gate step reads `自动进 main`, the barrier is not amber, nobody is beckoned to release and the release is not listed under `等你` (unless a live release failed; it can still be started from the release page), and production says `每天 03:00`. The hour is `release.production_at` (default `03:00`, the deploy workflow's schedule, REQ-649); Tiller only says it. Without the switches the gate is drawn as before.

## What the steps read

| Step | Evidence |
| --- | --- |
| main | an open pull request into the release branch: running; its merge, or the branch head git saw: done |
| cloud build | the deploy run on that head: running, done. When the run failed, how far the build got is `unknown` |
| launch | the run failed: failed; it ended well and production does not run it yet: running, after 30 minutes `unknown` |
| production | the health probe names the version: done; it went back to an older one: failed; it does not answer: `unknown` |

`release_journey.landed` is the newest change of production's version to one that holds the one before. The rocket flies for that alone, once per page.

Cards accepted earlier go to the gate when production lacks their merge; the others stay done.
