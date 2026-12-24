// The words after `tiller`, the text of its help, and the way to the running Tiller. Plain Node runs this file.
import { randomUUID } from 'node:crypto';
import { alive, factoryOf, LIVE_FLAG, readServing, type Factory } from './home.ts';

export type Opt = Record<string, string | true>;
export type Call = { home: string; pos: string[]; opt: Opt; log: (s: string) => void; err: (s: string) => void };
/** Says what to type; ends with 2, and nothing was done. */
export class Usage extends Error {}

/** `--name value`, `--name=value` or a bare `--name`; everything else stands for itself. */
export function flags(argv: string[]): { pos: string[]; opt: Opt } {
  const pos: string[] = [];
  const opt: Opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const eq = a.indexOf('=');
    if (!a.startsWith('--')) pos.push(a);
    else if (eq > 0) opt[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !(argv[i + 1] as string).startsWith('--')) opt[a.slice(2)] = argv[++i] as string;
    else opt[a.slice(2)] = true;
  }
  return { pos, opt };
}
export const only = (opt: Opt, names: string[]): string | undefined => Object.keys(opt).find((o) => !['factory', 'request', LIVE_FLAG, ...names].includes(o));

export function factory(c: Call): Factory {
  const f = factoryOf(c.home, c.opt.factory);
  if (typeof f === 'string') throw new Usage(f);
  return f;
}

export class NoAnswer extends Error {}
/** A restart takes seconds: this long a command waits for the next Tiller before it says that there is none. */
const GONE_MS = 60_000;
const NOBODY_MS = 12_000;
const ANSWER_MS = 120_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Sends one command. It is sent again only when it certainly was not taken, or with the same `request`, which the other side
 * does once. So a restart in between is no error, and nothing is done twice.
 */
export async function send(home: string, name: string, body?: Record<string, unknown>, waitMs = GONE_MS): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = body && { request: randomUUID(), ...body };
  const from = Date.now();
  for (let why = ''; ; await sleep(500)) {
    const st = readServing(home);
    if (!alive(st)) {
      if (Date.now() - from > Math.min(waitMs, NOBODY_MS) && !why) throw new NoAnswer(`no Tiller runs on ${home}: start it with tiller up`);
    } else {
      try {
        const r = await fetch(`http://127.0.0.1:${st.port}/api/control/${name}`, {
          method: payload ? 'POST' : 'GET', headers: { authorization: `Bearer ${st.control_secret}`, ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(ANSWER_MS),
        });
        const said = (await r.json().catch(() => ({}))) as Record<string, unknown>;
        // 403: the secret is the one of the Tiller before
        if (r.status !== 503 && r.status !== 403) return { status: r.status, body: said };
        why = String(said.error ?? r.status);
      } catch (e) {
        const cause = (e as { cause?: { code?: string } }).cause?.code;
        why = cause ?? (e as Error).message;
      }
    }
    if (Date.now() - from > waitMs) throw new NoAnswer(`Tiller gave no answer (${why || 'it does not run'})${payload ? `: look on the page, or run it again with --request ${String(payload.request)}, which never does it twice` : ''}`);
  }
}
/** The same, and a refusal is said and ends with 1. */
export class Refused extends Error {}
export async function command(c: Call, name: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const f = factory(c);
  const r = await send(c.home, `${name}?factory=${encodeURIComponent(f.id)}`, { ...(typeof c.opt.request === 'string' ? { request: c.opt.request } : {}), ...body });
  if (r.status !== 200) throw new Refused(`refused: ${String(r.body.error ?? r.status)}`);
  return r.body;
}

/** By command: the words after it, and what it does. */
const HELP: Record<string, [string, string][]> = {
  up: [['[--port N] [--readonly-port N]', 'start Tiller on this home; --readonly-port opens the GET-only copy on 127.0.0.1']],
  login: [['', 'open your own browser on the page, signed in; it stays signed in for 90 days after its last use, over restarts (prints no link)'], ['list | login end', 'the browsers that are signed in: since when, last used; or sign all of them out']],
  readonly: [['token [--rotate]', 'print the token of the read-only copy (--rotate makes a new one)'], ['snapshot --to FILE [--lang zh|en]', 'the read-only copy as one HTML file with the data inside; docs/readonly-copy.md']],
  status: [['[CARD | PR | COMMIT] [--lang zh|en]', 'what runs, what waits for you, what waits for machines, alerts; or: is this card, PR or commit merged, on the test site, in production']],
  doctor: [['', 'the programs Tiller needs, and whether it runs and turns (exit 1 if not)']],
  factory: [['create --name NAME [--id ID] | factory list', 'a new factory: a folder with settings.json to fill in; or the ones there are'], ['rename FACTORY --to NAME', 'the name people see; the old one goes on working']],
  project: [['list | add NAME --repo REPO[,REPO] [--dry-run] | remove NAME [--dry-run]', 'show some repositories as a project of their own; --dry-run lists the cards it is about']],
  card: [
    ["new --text T --verify V [--priority P1] [--goal G] [--labels a,b] [--depends-on K,K --depends-why TEXT] [--deploy none] [--repo web] | card change ITEM ... | card drop|reopen ITEM --reason R | card retry ITEM", 'a card from a terminal, by the page\'s own rules; --text-file, --verify-file, --reason-file F read a file, - reads stdin'],
    ["change ITEM --hold 'WHY' | card change ITEM --hold none", 'put a card on hold: no builder starts on it, whatever is answered or merged; or release it'],
    ["ask ITEM --question Q [--options 'A|B' [--then 'go|drop']] | card answer ITEM --text T [--go-on] | card withdraw ITEM", 'put one question to the user (again: reword it), write down what they answered in chat, or take it back; --then says what each choice does (go, drop, - for none), every other answer on the page comes to the inbox'],
    ['tell ITEM --text T', 'words for the worker of a card, given to it when its turn ends'],
  ],
  decision: [
    ["add --quote 'the user's words' --conclusion C [--role R] [--module M] [--principle] [--cards K,K] [--replaces D-n | --no-conflict] [--message ID] [--on DATE]", 'write down what the user decided; the words are looked up in the chats on this machine, with what was said around them; secrets are hidden'],
    ['search WORDS [--role R] [--module M] | decision show D-n | decision link D-n [--cards K,K] [--replaces D-n]', 'look before you ask the user; tie a decision to cards; say which older one it replaces (that one stays)'],
    ['chat [WORDS] [--since DATE]', 'what the user wrote in the chats on this machine: for writing down what was decided earlier'],
  ],
  goal: [['new --title TEXT --done-when TEXT [--first]', 'a new goal; --first: before all others'], ['order G-1 G-2 ...', 'these come first, in this order; the others keep theirs behind them'], ['group G-1 G-2 ... --name TEXT', 'put goals into a named group; an empty name takes them out']],
  wait: [['set ITEM --on time:ISO|pr:N|ci:ID|deploy:SHA|deploy-prod:SHA|none [--check-at ISO] [--note TEXT] | wait clear ITEM', 'a card waits; it goes on by itself when the time or the thing is there (ci: when the run has ended, green or red)']],
  link: [['--kind session|branch|pr --ref R (--item K | --unlink K | --exclude | --include)', 'this belongs, or does not belong, to that card; or it is no work for this factory']],
  verify: [["check ITEM | verify pass ITEM --sha M --env E --run 'CMD' --look 'PASS: ..' FILE | verify script ITEM | verify skip ITEM --reason R", 'the acceptance gate: a merged card is accepted only through it; skip is the alerted emergency path']],
  inbox: [['wait', 'block until something needs the coordinator, print it with the command that answers each row, exit (no model call)'], ['[--reader NAME] [--read]', 'the alerts a reader has not seen'], ['done ROW --note TEXT | inbox reply ROW [--file PATH]', 'settle a row; or reply (from stdin or the file) under the user\'s message on the page']],
  ack: [['ALERT --note TEXT --eta 30m', 'an alert is being dealt with, until then']],
  drive: [['[on|off] | drive ceiling N | drive stop ITEM | drive login on|off [--tool T]', 'may workers start, how many, who runs; stop ends the worker of one card; login: may workers use the subscription']],
  'stop-gate': [['[--ceiling N]', 'one JSON line, exit 0: allow=false while work is left that needs the coordinator; reads the last state Tiller wrote; fails open, saying why on stderr']],
  grant: [['--user U --right R | revoke --user U --right R', 'give or take one of the eight rights (never your own)']],
  'release-passphrase': [['', 'set the passphrase that confirms a release (salted hash, kept in this home only)']],
};
export function helpText(version: string, one?: string): string {
  const lines = (name: string): string[] => (HELP[name] ?? []).flatMap(([words, what]) => [`  ${name} ${words}`.trimEnd(), `      ${what}`]);
  return one ? `usage: tiller ${one}\n${lines(one).join('\n')}` : `tiller ${version}\n\nusage: tiller <command> [options]   (--factory F when the home has several)\n\n${Object.keys(HELP).flatMap(lines).join('\n')}`;
}
/** Commands of the Tiller before this one, and what does their work now. */
export const GONE: Record<string, string> = {
  coordinator: 'Tiller starts no model to decide anything: `tiller inbox wait` shows what waits for a person',
  rebuild: 'every state is read from the log at once: there is no cache to rebuild', replay: 'every state is derived from the log',
  claude: 'Tiller starts the sessions itself and needs no hooks in others', route: 'the lines of the page are one data file', e2e: 'the nightly runs are read by themselves', node: 'the machines are asked over ssh, nothing runs on them', observe: 'the readers run all the time', github: 'the readers run all the time',
  token: 'nothing sends facts from outside any more', 'main-check': 'the landing tool checks main (pnpm land)', 'run-attempt': 'workers are systemd units', takeover: 'the Tiller before this one is gone, and there is no way back to it', accuracy: 'one source per state; the daily comparison is on the page', legacy: 'the old board is read only', shadow: 'the old board is read only',
};
