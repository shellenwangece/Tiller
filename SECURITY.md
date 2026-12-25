# Security policy

## Reporting

Report vulnerabilities privately through the repository's "Report a vulnerability" form (GitHub private advisories). Do not open a public issue. We acknowledge within 3 working days and tell you what happens next.

## Supported versions

Before 1.0: the latest release only.

## What Tiller is, for threat modelling

A service that runs on your machine as your user, listens on the loopback interface only, reads your repositories and the session data of your agent tools, and — in drive mode — starts agent sessions and CI workflows on your behalf.

## In scope

- Any way for a web page, another local user or a network peer to read data from, or send commands to, the local service without the session cookie.
- Any path by which a secret (token, key, password) reaches the database, the log, an evidence file or the event stream.
- Any way for an agent session to gain rights its dispatching user does not have, or to trigger a release that neither a person's recorded decision nor the owner's `release` settings allow.
- Any way to make a decision appear approved for a version other than the one shown.
- Injection through data Tiller ingests (branch names, PR titles, agent output, webhook payloads) into commands or the UI.

## Out of scope

- What an agent tool itself does inside its own permission settings. Tiller does not widen those settings and shows which mode a session runs in.
- Attacks that need administrator rights on the machine.

## Design commitments

- Settings name secrets only: environment variables, secret files or the logins of your own tools.
- No telemetry leaves your machine.
- Releases are recorded as facts that cannot be edited.
