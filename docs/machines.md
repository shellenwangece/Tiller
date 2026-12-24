# Builders on other computers

Tiller can run the builder of a card on another computer over ssh. Verifiers, checks by script and repositories without a
remote stay on Tiller's own computer. The Agents page names the machine of every run.

## Set up the other computer (once, by hand)

1. Linux with a systemd user instance. `loginctl enable-linger $USER`, so that agents go on after the connection drops.
2. `git`, `gh` and `claude` installed and signed in. A clone of each repository, able to fetch and push.
3. Node for each repository.
4. From Tiller's computer, `ssh user@host true` must work without a question: key in place, host key accepted.

## settings.json

```json
"work": {
  "machines": [{
    "id": "desk2", "host": "desk2.local", "user": "me", "key": "~/.ssh/id_ed25519",
    "dir": "/home/me/tiller", "claude": "/home/me/.local/bin/claude", "at_once": 2,
    "repos": { "acme/web": { "path": "/home/me/web", "node_bin": "/home/me/node22/bin", "env": {} } }
  }]
}
```

All paths except `key` are absolute paths on the other computer. An entry that lacks a field is ignored. `"off": true`
gives the machine no new card; what runs there ends as usual. A card whose work is already on it waits.

## What is sent there

Nothing of this computer's `work.pass_env` and nothing of a repository's `env` leaves it, unless the machine's entry says so:

- `"send_env": ["NAME"]` in the machine's entry sends these names, from `work.pass_env` and from the repository's `env`.
- `repos.<id>.env` in the machine's entry holds values written for that machine. They go there as they stand.

A `PATH` is made there from `node_bin` and the folder of `claude`.

## Which computer

New work goes to the first machine in the list that lists the repository, answers and has a free place; else it runs here.
A card stays where an agent already worked on its branch, because commits that are not pushed exist only there. While
that machine does not answer, the card waits.

## When the connection drops

The lease stays, so nobody else starts on the card. The agent goes on over there, and its end is read when the machine
answers again. If the machine is gone for good, say that the agent stopped (the same button as for a lost agent here):
do this only when you know it, or two agents work on one branch. Removing a machine from `settings.json` lets its cards
start elsewhere, without any commit that was not pushed.

## Not covered

- Token use and cost of a remote session are not read: its transcript stays over there.
- Memory and disk of the other computer are not looked at; `at_once` is the only limit. The free memory of Tiller's own
  computer still holds back all starts.
- Cleaning does not look at the other computer. A tree is removed after a hand-over; others stay.
