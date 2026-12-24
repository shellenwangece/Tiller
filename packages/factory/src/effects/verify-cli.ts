// `tiller verify check|pass` in the session of a verifier. It runs the commands itself, one per clause, and hands in what
// happened; Tiller decides whether it counts. Built-ins only: plain node runs this file.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { alone, aloneEnv } from './alone.ts';
import { spawnSync } from 'node:child_process';
import { onlyPrints, onlyReads, provesNothing, runClause } from './clause.ts';
import { scrub } from './scrub.ts';

const USAGE = `usage: tiller verify check CARD
       tiller verify pass CARD [--sha MERGE] [--env ENV] (--run 'COMMAND' [--shows 'TEXT'] | --look 'PASS: what you saw' FILE | --text 'COMMAND' [--shows 'TEXT'])... [--timeout SECONDS]
       one check per clause of the Verify text, in order; only exit code 0 passes
       --run: runs the thing itself (a test, the program). --shows: and its output must show this text. --look: a screenshot or log of it. --text: only for a clause that is itself about the text of a file`;
const CANNOT = 'If you may not run what the clause needs, give no verdict: end with BLOCKED: could not check clause N, because <what was refused>';
class Refused extends Error {}

type Check = { seen: 'ran' | 'text'; run: string; shows?: string } | { seen: 'looked'; look: string; pass: boolean; file: string; sha256: string };
type Asked = { refused?: string; clauses?: string[]; note?: string; script?: { cmd: string; argv: string[] }[]; limit_ms?: number };

async function call(command: string, body: Record<string, unknown>): Promise<Asked & { accepted?: boolean; failed?: number; doubt?: string }> {
  const { TILLER_URL, TILLER_ATTEMPT_TOKEN: token } = process.env;
  if (!TILLER_URL || !token) throw new Refused('only a verifier that Tiller started can call this');
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(`${TILLER_URL}/api/${command}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const text = await r.text();
      if (r.status < 500) return JSON.parse(text) as Asked;
      throw new Error(`${r.status} ${text.slice(0, 200)}`);
    } catch (e) {
      // it may be starting again: minutes of checks are not thrown away for that
      if (n === 10) throw new Refused(`Tiller does not answer: ${String(e)}`);
      await new Promise((done) => setTimeout(done, 3000 * n));
    }
  }
}

function read(argv: string[]): { opt: Record<string, string>; checks: Check[] } {
  const opt: Record<string, string> = {};
  const checks: Check[] = [];
  for (let i = 0; i < argv.length; i++) {
    const [, name = '', given] = /^--(\w+)(?:=([\s\S]*))?$/.exec(argv[i] as string) ?? [];
    if (!['sha', 'env', 'timeout', 'run', 'shows', 'look', 'text'].includes(name)) throw new Refused(`what is "${argv[i]}"?\n${USAGE}`);
    const value = given ?? argv[++i] ?? '';
    if (scrub(value).hidden) throw new Refused(`--${name} holds something that looks like a secret; put it in a variable and write $NAME`);
    if (name === 'run' || name === 'text') {
      const why = provesNothing(value);
      if (why) throw new Refused(`\`${value}\` proves nothing: ${why}. Give a command that fails when the clause does not hold`);
      if (name === 'run' && onlyReads(value)) throw new Refused(`\`${value}\` reads files, it does not show what the program does. Run the thing itself. ${CANNOT}`);
      checks.push({ seen: name === 'run' ? 'ran' : 'text', run: value });
    } else if (name === 'shows') {
      const last = checks.at(-1);
      if (!last || last.seen === 'looked' || last.shows !== undefined || !value.trim()) throw new Refused(`--shows 'TEXT' stands once, behind the --run or --text whose output must show it`);
      last.shows = value.trim();
    } else if (name === 'look') {
      const m = /^\s*(PASS|FAIL)\b[\s:：,，.。-]*(\S[\s\S]*)$/i.exec(value);
      if (!m) throw new Refused(`--look: write 'PASS: <what you saw>' or 'FAIL: <what is wrong>', then the file that shows it`);
      const file = resolve(argv[++i] ?? '');
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Refused(`--look: no such file ${file}; give the screenshot, report or log that shows it`);
      if (spawnSync('git', ['ls-files', '--error-unmatch', file], { stdio: 'ignore' }).status === 0) throw new Refused(`--look: ${file} is a file of the repository, not something the program showed. ${CANNOT}`);
      checks.push({ seen: 'looked', look: m[2] as string, pass: m[1]?.toUpperCase() === 'PASS', file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') });
    } else opt[name] = value;
  }
  const prints = checks.find((c) => c.seen === 'text' && c.shows === undefined && onlyPrints(c.run));
  if (prints && 'run' in prints) throw new Refused(`\`${prints.run}\` ends with 0 whatever the file says: add --shows 'THE WORDS THE CLAUSE ASKS FOR'`);
  return { opt, checks };
}

/** The commands that stand on the card, on a clean tree of its merge. One that fails is no verdict: a verifier looks at it. */
async function byScript(card: string): Promise<number> {
  const a = await call('verify/script', { item: card });
  if (a.refused || !a.script) throw new Refused(a.refused ?? 'no commands');
  const git = (...args: string[]): string => spawnSync('git', args, { encoding: 'utf8' }).stdout.trim();
  const dirty = git('status', '--porcelain', '--untracked-files=all').split('\n')[0];
  if (dirty) throw new Refused(`the tree is not clean: ${dirty}`);
  const home = join(process.env.TMPDIR as string, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env = aloneEnv(home);
  const probe = await runClause('true', process.cwd(), 30_000, { argv: alone(['true']), env });
  if (!probe.pass) throw new Refused(`no command can run without a network here: ${probe.tail}`);
  const started = new Date().toISOString();
  const clauses: Record<string, unknown>[] = [];
  for (const c of a.script) {
    const done = await runClause(c.cmd, process.cwd(), a.limit_ms ?? 600_000, { argv: alone(c.argv), env });
    if (!done.pass) throw new Refused(`\`${c.cmd}\` ended with ${done.exit}: ${done.tail}`);
    clauses.push({ ...done, seen: 'ran' });
  }
  const r = await call('verify/pass', { item: card, sha: git('rev-parse', 'HEAD'), started, clauses });
  if (r.refused) throw new Refused(r.refused);
  console.log(`${card}: accepted by a script`);
  return 0;
}

async function main([group, action, card, ...rest]: string[]): Promise<number> {
  if (group !== 'verify' || !['check', 'pass', 'script'].includes(action ?? '') || !card) throw new Refused(USAGE);
  if (action === 'script') return byScript(card);
  if (action === 'check') {
    const a = await call('verify/check', { item: card });
    console.log([a.refused ? `${card}: ${a.refused}` : `${card} waits for your verdict. Clauses:`, ...(a.clauses ?? []).map((c, i) => `${i + 1}. ${c}`), a.note ?? ''].filter(Boolean).join('\n'));
    return a.refused ? 2 : 0;
  }
  const { opt, checks } = read(rest);
  const limit = Number(opt.timeout ?? 600);
  if (!checks.length || !(limit > 0)) throw new Refused(USAGE);
  const about = { item: card, ...(opt.sha ? { sha: opt.sha } : {}), ...(opt.env ? { env: opt.env } : {}) };
  // what is wrong already now is said before minutes of commands
  const a = await call('verify/check', { ...about, checks: checks.length, runs: checks.flatMap((c) => ('run' in c ? c.run : [])) });
  if (a.refused) throw new Refused(a.refused);
  if (a.note) console.log(a.note);
  const started = new Date().toISOString();
  const clauses: Record<string, unknown>[] = [];
  for (const [i, c] of checks.entries()) {
    const done = 'run' in c ? { ...(await runClause(c.run, process.cwd(), limit * 1000, undefined, c.shows)), seen: c.seen } : c;
    clauses.push(done);
    console.log(`${i + 1} ${done.pass ? 'PASS' : 'FAIL'} ${'exit' in done ? `exit ${done.exit}: ${done.run}${done.shows === undefined ? '' : `, ${done.shown ? 'shows' : 'does not show'} "${done.shows}"`}${done.pass ? '' : `\n    ${done.tail.replaceAll('\n', '\n    ')}`}` : (c as { look: string }).look}`);
  }
  const r = await call('verify/pass', { ...about, started, clauses });
  if (r.refused) throw new Refused(r.refused);
  if (r.doubt) console.log(`in doubt: your verdict arrived and is not on the disk yet (${r.doubt}). Do not send it again.`);
  console.log(r.accepted ? `${card}: accepted` : `${card}: recorded, ${r.failed} of ${clauses.length} clauses failed; it goes back to a worker. Stop here.`);
  return r.accepted ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2)).catch((e: unknown) => {
  if (!(e instanceof Refused)) throw e;
  console.log(`refused, nothing is recorded: ${e.message}`);
  return 2;
});
