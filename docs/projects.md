# Projects and the factory's name

One factory, one log. A project is a set of repositories that the pages show on its own. Which project a card is in is read
off the card (its `repo`, else the repository of its pull request) and stored nowhere. So card numbers stay and cannot
collide, and benches, quotas, cleaning and the coordinator exist once.

## The name

`tiller factory rename FACTORY --to NAME` changes what people see: the page, the phone page, titles, the coordinator's
turns, printed commands. It writes `name` into `settings.json`; a running Tiller shows it within seconds. The facts, the card
numbers, `cards.json` and `coordinator-inbox.json` keep the word the factory was made with, and every `--factory` takes the
id, that word or the new name. Back: rename it to the word it was made with.

## A project

```
tiller project add NAME --repo REPO[,REPO] --dry-run    # the rehearsal: lists the cards, changes nothing
tiller project add NAME --repo REPO[,REPO]
tiller project remove NAME                              # the way back
tiller project list
```

A repository has one project: saving it under a second one, by its id or an alias, is refused. After a hand edit that does
this, a running Tiller keeps the settings of before.

Every card that no other project names is in the first one, which carries the factory's name. The top of the page and the
phone page switch between all of them (the plain address) and one of them (`?project=`); an orange number says how many
things wait for you in one that is not shown. Up to four projects stand side by side; from five on the switch is a
drop-down list, with one orange number beside it for all that are not shown. A new card made on the
page of a project is for its repository.

A project view shows only what belongs to it, and `全部` shows everything. What belongs to a project is read off its
repositories; there is nothing else to set up.

| Of a project | Read off |
| --- | --- |
| cards, lists, goals, decisions, what waits for you, the daily report, the alerts and the check about them | the card's repository |
| production lines, their stations and stages | the lines that take its repositories, and lines that hold its cards |
| release steps, release gate, campus, production, the release dials | a repository with `production` (the release itself: the repository that releases) |
| test site | a repository with `test_site` |
| CI, E2E, runners, racks, GitHub | the runs and runners of its repositories |
| what each AI does, live sessions | the session's card |
| sites, uptime, backups, certificates, service balances, app builds | the first project (they name no repository) |

What a project does not have is left out, not shown as 0 or unknown. Of the whole factory in every view: AI quota and
spend, the machines with their CPU, memory and disks, the bench slots, the chat and `tiller status`.

## For the real factory

```
tiller factory rename shadow --to Acme --i-know-this-is-live
tiller project add Tiller --repo tiller --dry-run
tiller project add Tiller --repo tiller --i-know-this-is-live
```

A card of Tiller that names no repository and has no pull request stays in Acme: give it one with
`tiller card change CARD --repo tiller`.
