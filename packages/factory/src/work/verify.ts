// What counts as a verdict. The call comes from the session Tiller started to verify this card, known by its token; the
// checks ran there. Everything is compared with the log once more in the moment it is stored.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { Answer, Caller, Command, Log, RepoSettings, Settings } from '../contract/ports.ts';
import { onlyReads } from '../effects/clause.ts';
import type { Run } from '../effects/run.ts';
import { refusedRun } from './claude.ts';
import { SCRIPT, type Workers } from './attempts.ts';
import { clausesOf } from './brief.ts';
import { repoOf, siteOf } from './place.ts';
import { scriptClauses } from './script.ts';

const Body = z.object({
  item: z.string(), sha: z.string().optional(), env: z.string().optional(), checks: z.number().optional(), runs: z.array(z.string()).optional(), started: z.iso.datetime().optional(), reason: z.string().optional(),
  clauses: z.array(z.object({ pass: z.boolean(), seen: z.enum(['ran', 'looked', 'text']), run: z.string().optional(), shows: z.string().optional(), shown: z.boolean().optional(), exit: z.number().int().optional(), look: z.string().optional(), file: z.string().optional(), sha256: z.string().optional(), tail: z.string().max(5000).optional() })).optional(),
});
type Asked = z.output<typeof Body>;
type Ready = { attempt: string; merges: string[]; verify: string; clauses: string[]; env?: string; build?: string; /** Nothing older than this shows anything. */ since: string };

export type VerifyDeps = { log: Log; settings: Settings; workers: Workers; home: string; run: Run };

/**
 * A verifier may change its copy to see a check fail; no verdict is taken until the copy is the merge again. '' when it
 * is, or when this call is refused or answered for another reason anyway. Ignored files are not looked at.
 */
async function leftChanged(d: VerifyDeps, item: string, who: Caller): Promise<string> {
  const caller = who.token ? d.workers.whoIs(who.token) : undefined;
  if (caller?.role !== 'verify' || caller.card !== item || d.log.events('verdict', { card: item, ref: caller.attempt }).length) return '';
  const lease = d.log.events('lease', { ref: caller.attempt })[0]?.data;
  // the script of Tiller looks at its tree itself, before its commands; what they write is not a verifier's change
  if (!lease?.worktree || lease.tool === SCRIPT) return '';
  const git = (...args: string[]): ReturnType<Run> => d.run('git', ['-C', String(lease.worktree), ...args]);
  const [status, head] = [await git('status', '--porcelain', '--untracked-files=all'), await git('rev-parse', 'HEAD')];
  if (status.exit !== 0 || head.exit !== 0) return `your copy ${lease.worktree} could not be read: ${(status.err || head.err).trim().slice(-300)}`;
  const was = (d.log.latest('effect', { ref: `${caller.attempt}:tree` })?.data.result as { head?: string } | undefined)?.head;
  if (was && head.out.trim() !== was) return `your copy stands on ${head.out.trim().slice(0, 12)}, not on the merge: \`git checkout --detach ${was.slice(0, 12)}\`, then check again`;
  const changes = status.out.split('\n').filter(Boolean);
  return changes.length ? `your copy is not clean: ${changes.slice(0, 5).join(', ')}${changes.length > 5 ? `, and ${changes.length - 5} more` : ''}. Put it back (\`git restore --source=HEAD --staged --worktree .\`, \`git clean -fd\`), then check again` : '';
}

function judge(d: VerifyDeps, b: Asked, who: Caller): Ready | string {
  const { log } = d;
  const caller = who.token ? d.workers.whoIs(who.token) : undefined;
  if (!caller) return 'only an agent that Tiller started to verify this card can give its verdict';
  if (caller.role !== 'verify') return `${caller.attempt} builds, it does not judge`;
  if (caller.card !== b.item) return `${caller.attempt} verifies ${caller.card}, not ${b.item}`;
  const card = log.one('SELECT state, verify, on_test FROM card WHERE card = ?', b.item);
  if (card?.state !== 'to_verify') return `${b.item} does not wait for a verdict: it was judged, sent back or is worked on again`;
  const merged = log.all('SELECT repo, merge_sha, at FROM merged WHERE card = ? ORDER BY at', b.item);
  const merges = merged.map((m) => String(m.merge_sha));
  const sha = b.sha?.toLowerCase();
  if (sha !== undefined && (sha.length < 7 || !merges.some((m) => m.startsWith(sha)))) return `--sha ${sha} is not a merge of this round: ${merges.map((m) => m.slice(0, 12)).join(', ')}`;
  const verify = String(card.verify);
  const clauses = clausesOf(verify);
  const n = b.clauses?.length ?? b.checks;
  if (n !== undefined && n !== clauses.length) return `${n} checks for ${clauses.length} clauses. One --run, --look or --text per clause, in order:\n${clauses.join('\n')}`;
  const own = d.settings.repos.find((r) => r.id === log.events('lease', { ref: caller.attempt })[0]?.data.repo);
  const refused = own && [...(b.runs ?? []), ...(b.clauses ?? []).flatMap((c) => c.run ?? [])].map((c) => refusedRun(own, c)).find(Boolean);
  if (refused) return refused;
  const sites = merged.flatMap((m) => {
    const repo = d.settings.repos.find((r) => r.id === m.repo) as RepoSettings | undefined;
    return (repo && siteOf(log, b.item, repo)) ?? [];
  });
  const env = sites[0];
  if (b.env !== undefined && b.env !== env) return env ? `it is checked on ${env}, not on ${b.env}` : 'it needs no test site: leave out --env';
  if (env && card.on_test !== 1) return `${env} does not run a build with the merge yet`;
  const runs = env ? log.latest('build', { ref: env }) : undefined;
  const build = runs?.data.sha;
  // when the merges got there, and when the version that runs now did: a rollback or a new deploy makes older checks stale
  const at = env ? [...log.all(`SELECT a.at FROM arrived a WHERE a.env = ? AND a.merge_sha IN (SELECT merge_sha FROM merged WHERE card = ?)`, env, b.item).map((r) => String(r.at)), ...(runs ? [runs.at] : [])] : [];
  return { attempt: caller.attempt, merges, verify, clauses, ...(env ? { env } : {}), ...(build ? { build } : {}), since: [...merged.map((m) => String(m.at)), ...at].sort().at(-1) ?? '' };
}

/** The Verify text as it was when work on the card began, when it is another one now. */
function changed(log: Log, card: string, now: string): string | undefined {
  const began = log.one(`SELECT min(pos) AS pos FROM lease WHERE card = ? AND role = 'build'`, card)?.pos;
  const was = began ? String(log.one(`SELECT data ->> 'value' AS v FROM event WHERE kind = 'field' AND card = ? AND ref = 'verify' AND pos < ? ORDER BY pos DESC LIMIT 1`, card, began)?.v ?? '') : now;
  return was === now ? undefined : `The Verify text was changed after work began. Is the new one easier? It was:\n${was || '(none)'}`;
}

/**
 * For a script, which cannot ask whether a new text is easier: work was seen to begin before the merge, and the Verify text
 * has not been another one since, not even for a while. A card done with no build lease has no such moment.
 */
export function asWritten(log: Log, card: string, now: string, merge: string): boolean {
  const began = log.one(`SELECT min(pos) AS pos FROM lease WHERE card = ? AND role = 'build'`, card)?.pos;
  const merged = log.one(`SELECT min(pos) AS pos FROM event WHERE kind = 'pull' AND data ->> 'merge' = ?`, merge)?.pos;
  if (!began || !merged || Number(began) > Number(merged) || changed(log, card, now) !== undefined) return false;
  return !log.one(`SELECT 1 AS yes FROM event WHERE kind = 'field' AND card = ? AND ref = 'verify' AND pos > ? AND data ->> 'value' != ?`, card, began, now);
}

// what a person sees: pages, styles and the scripts and files the browser loads
const INTERFACE = /(\.(tsx|jsx|css|scss|vue)|(^|\/)public\/.*\.(js|html))$/;
const IS_TEST = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[jt]sx?$/;
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/** A merge of this card changes what a person sees. A merge that git cannot read here says nothing. */
async function changesInterface(d: VerifyDeps, card: string): Promise<boolean> {
  for (const m of d.log.all('SELECT repo, merge_sha FROM merged WHERE card = ?', card)) {
    const path = d.settings.repos.find((x) => x.id === m.repo)?.path;
    if (!path) continue;
    const diff = await d.run('git', ['-C', path, 'diff', '--name-only', `${String(m.merge_sha)}^1`, String(m.merge_sha)]);
    if (diff.exit === 0 && diff.out.split('\n').some((f) => INTERFACE.test(f) && !IS_TEST.test(f))) return true;
  }
  return false;
}

/** The build the test site had at the check before the commands ran: another one now means they saw two builds. */
export function verifyCommands(d: VerifyDeps): Record<'verify/check' | 'verify/outlook' | 'verify/pass' | 'verify/script' | 'verify/skip', Command> {
  const seen = new Map<string, string | undefined>();
  const refuse = (refused: string): { status: number; body: unknown } => ({ status: 409, body: { refused } });
  const answer = (run: (b: Asked, who: Caller) => Answer | Promise<Answer>): Command => async (body, who) => {
    const b = Body.safeParse(body);
    return b.success ? run(b.data, who) : { status: 400, body: { refused: z.prettifyError(b.error) } };
  };
  const byScript = (attempt: string): boolean => d.log.events('lease', { ref: attempt })[0]?.data.tool === SCRIPT;
  return {
    'verify/check': answer(async (b, who) => {
      const r = judge(d, b, who);
      if (typeof r === 'string') return refuse(r);
      // asked ahead of the commands of a verdict: said before minutes are spent
      const changedCopy = b.checks === undefined ? '' : await leftChanged(d, b.item, who);
      if (changedCopy) return refuse(changedCopy);
      if (b.checks !== undefined) seen.set(r.attempt, r.build);
      const note = changed(d.log, b.item, r.verify);
      return { status: 200, body: { clauses: r.clauses, ...(note ? { note } : {}) } };
    }),
    /** For whoever writes a card: will a script accept it? What its merge will change is not known yet. Stores nothing. */
    'verify/outlook': answer((b) => {
      const repo = repoOf(d, b.item);
      const script = repo ? scriptClauses(d.log, b.item, repo) : 'its repository is not listed';
      return { status: 200, body: { script: typeof script === 'string' ? { by_script: false, why: script } : { by_script: true } } };
    }),
    /** Asked by the script of Tiller itself: the commands as they stand on the card now. */
    'verify/script': answer((b, who) => {
      const r = judge(d, b, who);
      if (typeof r === 'string') return refuse(r);
      const repo = d.settings.repos.find((x) => x.id === d.log.events('lease', { ref: r.attempt })[0]?.data.repo);
      const script = repo && byScript(r.attempt) ? scriptClauses(d.log, b.item, repo) : 'only the script that Tiller started';
      if (typeof script === 'string') return refuse(script);
      return { status: 200, body: { script, limit_ms: Number(d.settings.work.script_minutes ?? 10) * 60_000 } };
    }),
    /** The emergency way, never for an agent: it closes the card without a check, and says by whom and why. */
    'verify/skip': answer((b, who) => {
      if (who.token) return refuse('an agent does not skip the check');
      const reason = b.reason?.trim();
      if (!reason) return refuse('--reason says why');
      const card = d.log.one('SELECT state, verify FROM card WHERE card = ?', b.item);
      if (card?.state !== 'to_verify') return refuse(`${b.item} does not wait for a verdict`);
      const merges = d.log.all('SELECT merge_sha FROM merged WHERE card = ?', b.item).map((m) => String(m.merge_sha));
      d.log.append({ kind: 'verdict', card: b.item, ref: `skip:${who.by}`, data: { merges, verify: String(card.verify), pass: true, runner: 'person', clauses: [{ clause: `not checked, skipped by ${who.by}: ${reason}`, pass: true }] } });
      return { status: 200, body: { skipped: true } };
    }),
    'verify/pass': answer(async (b, who) => {
      const changedCopy = await leftChanged(d, b.item, who);
      if (changedCopy) return refuse(changedCopy);
      return record(b, who, await changesInterface(d, b.item));
    }),
  };

  function record(b: Asked, who: Caller, onScreen: boolean): Answer {
    return d.log.alone(() => {
      // sent again because the answer got lost: what was recorded stands
      const mine = who.token ? d.workers.whoIs(who.token) : undefined;
      const had = mine && d.log.latest('verdict', { card: b.item, ref: mine.attempt });
      if (had) return { status: 200, body: { accepted: had.data.pass, failed: had.data.clauses.filter((c) => !c.pass).length } };
      const r = judge(d, b, who);
      if (typeof r === 'string') return refuse(r);
      if (!b.clauses || !b.started) return refuse('started and clauses are needed');
      if (!b.sha && r.merges.length) return refuse('--sha names the merge that was checked');
      if (b.started <= r.since) return refuse(`the checks began at ${b.started}, before the last merge or deploy at ${r.since}: check again`);
      if (seen.has(r.attempt) && seen.get(r.attempt) !== r.build) return refuse(`${r.env} got another build while the checks ran: check again`);
      const old = b.clauses.find((c) => c.file && (statSync(c.file, { throwIfNoEntry: false })?.mtime.toISOString() ?? '') <= r.since);
      if (old) return refuse(`${old.file} is older than the merge or its deploy, or it is gone`);
      const bad = b.clauses.find((c) => (c.run === undefined) === (c.look === undefined) || (c.run !== undefined && c.pass !== (c.exit === 0 && c.shown !== false)) || (c.seen === 'looked') !== (c.look !== undefined));
      if (bad) return refuse('a clause is either a command with its exit code or a look with its file');
      const read = b.clauses.find((c) => c.seen === 'ran' && onlyReads(c.run ?? ''));
      if (read) return refuse(`\`${read.run}\` only reads files: it does not show what the program does`);
      if (onScreen && b.clauses.every((c) => c.pass) && !b.clauses.some((c) => c.seen === 'looked' && PICTURE.test(c.file ?? ''))) {
        return refuse("this change shows on screen: open it in a browser, take a screenshot, look at it, and give it with --look 'PASS: what you saw' shot.png");
      }
      const dir = join(d.home, 'evidence', r.attempt);
      const clauses = b.clauses.map(({ shows, shown, ...given }, i) => {
        const c = shows === undefined ? given : { ...given, look: `${shown ? 'shows' : 'does not show'} "${shows}"` };
        const clause = r.clauses[i] as string;
        if (!c.file) return { ...c, clause };
        // his own folder goes with him: what the verdict points at is kept
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, `${i + 1}-${basename(c.file)}`);
        copyFileSync(c.file, file);
        return { ...c, clause, file };
      });
      const failed = clauses.filter((c) => !c.pass).length;
      d.log.append({ kind: 'verdict', card: b.item, ref: r.attempt, data: { merges: r.merges, verify: r.verify, pass: failed === 0, runner: byScript(r.attempt) ? 'script' : 'agent', clauses, ...(r.env ? { env: r.env } : {}), ...(r.build ? { build: r.build } : {}) } });
      return { status: 200, body: { accepted: failed === 0, failed } };
    });
  }
}
