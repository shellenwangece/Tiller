# Read-only copy (phone or second screen)

Tiller can serve a view-only copy of the factory on a second listener. It answers `GET` and `HEAD` only, behind its own token.
It shows the plant drawing, what waits for you with the question, cards in AI hands and the AIs at work (the coordinator apart),
what waits for machines, the patrol's finds, the lines, goals and goal groups, versions and checks, dials, curves, every runner by
name, the ages of backups and certificates, records, and all that was done. A tap opens a card, a goal, a group, a station or a
list; the browser's back button closes it. Of a card's text it has the title and what makes it done, nothing else: no evidence,
sessions, paths, notes, logs or money. It has no field and no link, and its buttons only show more.

On a phone it has four tabs; two fingers zoom the drawing, one finger moves it once it is zoomed in and scrolls the page before that.

```
tiller up --readonly-port 8766     # listens on 127.0.0.1:8766 only
tiller readonly token              # prints the token; --rotate makes a new one and ends every open link
```

Open `http://127.0.0.1:8766/?t=<token>` once. The token moves into a cookie and leaves the address.
The page is built for 390 px and also works wide.

## What may leave

What may leave is `packages/factory/src/front/phone.ts`: named fields only. Every free text goes through
`readonly-text.ts`, which takes out secrets, paths, links, mail and IP addresses, phone and vehicle numbers and session ids; a card that a
customer reported shows no words at all. A new field goes into the planted-text test.

Certificates: the daemon looks at the https hosts of `probes` in `sources.json` (or at the hosts in `certs`) every six hours. Backups:
the checks of the connected services whose name says backup.

## From outside

Reaching the live copy from outside is a choice, never a default. `scripts/readonly-proxy/nginx.conf.example` is a reverse proxy
for a server of yours: GET and HEAD only, five paths only, no token in its log, no buffering of the live stream.
The Tiller machine opens a reverse SSH tunnel to that server; the example file starts with the command.
Installing the proxy changes that server, so do it only with the owner's go-ahead.

What is checked: `packages/factory/src/front/web.test.ts` (GET only, its own token, nothing but its one view) and `phone.test.ts`.
