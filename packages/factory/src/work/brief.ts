// What an agent is told. The words of the user go in whole; no rules and no style guide: those are the repository's own.
import { rulingLine } from '@tiller/protocol';
import type { Log, RepoSettings } from '../contract/ports.ts';
import { landOutput } from '../state/landing.ts';
import { rulingsOf } from '../state/rulings.ts';
import { mayRun, type Role } from './claude.ts';

const value = (log: Log, card: string, name: string): string => String(log.one('SELECT value FROM field WHERE card = ? AND name = ?', card, name)?.value ?? '');
export const clausesOf = (verify: string): string[] => verify.split('\n').map((l) => l.trim()).filter(Boolean);
const short = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}..` : s).replace(/\s+/g, ' ').trim();
const list = (head: string, lines: string[]): string[] => (lines.length ? [head, ...lines.map((l) => `- ${l}`)] : []);

/** What a session has to run: checked against its rules before it starts, so that it is not refused half way. */
export function commandsOf(repo: RepoSettings, role: Role): string[] {
  if (role === 'verify') return ['tiller verify check X-1', 'tiller verify pass X-1 --sha 0'];
  const push = [`git fetch origin ${repo.base}`, `git merge --no-edit origin/${repo.base}`, 'git push -u origin HEAD', `gh pr create --base ${repo.base} --title T --body-file F`];
  return ['git status', 'git add -A', 'git commit -m "X"', repo.gate, ...(repo.local ? [] : push)];
}

/** Why the card came back: failed clauses, a person's words, and what stands against its open pull request. */
function sentBack(log: Log, card: string): string[] {
  const out: string[] = [];
  const start = log.one('SELECT start FROM card WHERE card = ?', card)?.start;
  const back = log.latest('sent_back', { card });
  if (back && back.pos === start) out.push(back.data.reason);
  const verdict = log.latest('verdict', { card });
  if (verdict && verdict.pos === start) {
    for (const c of verdict.data.clauses) {
      const why = [c.run && `\`${c.run}\` ended with ${c.exit}`, c.look, c.tail?.slice(-1500)].filter(Boolean).join('. ');
      out.push(c.pass ? `PASS ${c.clause}` : `FAIL ${c.clause}: ${short(why, 1800)}`);
    }
    const words = log.latest('lease_end', { ref: verdict.ref })?.data.why;
    if (words) out.push(`The verifier said:\n${words}`);
  }
  for (const p of log.all(`SELECT ref, head, checks, conflict, review_ok FROM card_pull WHERE card = ? AND state = 'open'`, card)) {
    const at = `${p.ref} at ${String(p.head).slice(0, 7)}`;
    if (p.review_ok === 0) out.push(`the review of ${at} said NOT OK:\n${log.events('review', { ref: String(p.ref) }).filter((r) => r.data.head === p.head).at(-1)?.data.text ?? ''}`);
    const red = log.events('run').filter((r) => r.data.sha === p.head && r.data.state === 'red');
    // a landing of Tiller that failed: what the command said
    const landed = p.checks === 'red' || p.conflict === 1 ? landOutput(log, String(p.ref), String(p.head)) : '';
    if (landed) out.push(`the landing of ${at} failed. Mend it on the branch and commit (a conflict: merge the base into the branch). It said:\n${landed}`);
    if (p.checks === 'red' && !landed) out.push(`the checks of ${at} are red: ${[...new Set(red.map((r) => `${r.data.workflow} (\`gh run view ${r.ref.split(':').at(-1)} --log-failed\`)`))].join(', ') || 'see the pull request'}`);
    if (p.conflict === 1) out.push(`${at} is in conflict with its base`);
  }
  return out;
}

/** Words for the worker of a card that no worker has yet. */
export function untold(log: Log, card: string): { ref: string; text: string }[] {
  const all = log.events('told', { card });
  const given = new Set(all.filter((t) => t.data.given).map((t) => t.ref));
  return all.filter((t) => t.data.text && !given.has(t.ref)).map((t) => ({ ref: t.ref, text: String(t.data.text) }));
}

export type BriefInput = { card: string; role: Role; repo: RepoSettings; branch?: string; worktree: string; temp: string; merges: string[]; /** Its shop is its own; the copy of the repository where `temp-shop` runs. */ shop?: string; /** The test site to check on, its address and the build it runs. */ env?: string; site?: string; build?: string; /** What earlier runs of the card left: pictures, logs, notes. */ files?: string[]; /** Names of the variables of `work.pass_env` it has, never their values. */ vars?: string[] };

export function brief(log: Log, o: BriefInput): string {
  const { card, repo } = o;
  const clauses = clausesOf(value(log, card, 'verify'));
  const answers = log.all(
    `SELECT q.data ->> 'text' AS q, a.data ->> 'text' AS a FROM event q JOIN event a ON a.kind = 'answer' AND a.ref = q.ref WHERE q.kind = 'question' AND q.card = ? AND a.data ->> 'text' <> '' ORDER BY a.pos`, card);
  const decided = rulingsOf(log).filter((r) => !r.replaced_by && r.cards.includes(card)).map(rulingLine);
  const what = [`${card} ${value(log, card, 'title')}`, value(log, card, 'text'), ...answers.flatMap((a) => [`Q: ${a.q}`, `A: ${a.a}`]), ...list('The user decided, for this card:', decided)];
  const may = mayRun(repo, o.role);
  const place = [repo.prepare ? 'Dependencies and generated code are in place: do not install them again.' : '', `Temporary files only in: ${o.temp}`, ...(o.role === 'verify' ? [`You may run any command you need. Refused: push, commit, merge, deploy, \`gh workflow run\`, SSH, services, ${o.env && o.env === repo.production ? 'writes to production' : 'production'} and secret files. Do not try another way to do what is refused. One thing is not refused although it goes over SSH: a read of the test site's database through the repository's own read-only script, where it has one (\`echo "<sql>" | scripts/debug test sql\`); test only, never production.`] : ['One bare command per call: no ;, &&, pipe, redirect or VAR=value in front.', may.length ? `You may run only: ${may.join(' | ')}. Everything else is refused: do not try it, nor another way to do the same.` : ''])];
  return (o.role === 'verify' ? forVerifier(o, what, clauses, place) : forBuilder(log, o, what, clauses, place)).filter(Boolean).join('\n');
}

const forVerifier = (o: BriefInput, what: string[], clauses: string[], place: string[]): string[] => [
  `Verify ${what.join('\n')}`,
  o.merges.length ? 'It is merged; another agent built it. Verify clauses:' : 'It needed no code; another agent did it. Verify clauses:',
  ...clauses.map((c, i) => `${i + 1}. ${c}`),
  `Merges: ${o.merges.map((m) => m.slice(0, 12)).join(', ') || 'none'}   Checked on: ${o.env ?? 'the merge'}   Worktree (the merge): ${o.worktree}`,
  o.env ? `${o.env}${o.site ? ` (${o.site})` : ''} runs build ${(o.build ?? '?').slice(0, 12)}, which holds the merge: you need not check that.` : '',
  ...place,
  o.vars?.length ? `Set in your environment: ${o.vars.join(', ')}. A sign-in a clause needs is among these: use it, never print a value.` : '',
  o.shop ? `The AI_ACCEPT_ variables are the four logins (owner, advisor, foreman, technician) of a temporary test shop that is yours alone and starts blank. Never sign in to another shop. A clause needs data: make it in this shop first. It needs a shop with history: \`npm --prefix ${o.shop} run --silent temp-shop -- open --data history\` prints a login file; read it with \`set -a; . FILE; set +a\`. Your shops are deleted when you end: do not close them.` : '',
  o.env && o.env === o.repo.production ? `${o.env} is PRODUCTION: a hotfix, checked there. Only read. Change no data there: submit no form that writes, create, edit or delete nothing, call no API that writes.` : '',
  o.files?.length ? `Files that earlier runs left for this card (open them with Read): ${o.files.join(', ')}` : 'Earlier runs left no files for this card.',
  'Fix nothing: no commit or push. Check every clause yourself.',
  'The worktree is your own copy. To prove that a check can fail, you may change its code (Edit, Write, or `git revert --no-commit SHA`, with `-m 1` for a merge commit) and run the check again.',
  'Before the verdict you must put the copy back with `git restore --source=HEAD --staged --worktree .`, then `git clean -fd` for files you added and `git revert --quit` after a revert. `git status --porcelain` must print nothing: `tiller verify pass` is refused from a changed copy.',
  'Never make a call that only waits or looks whether something ended: no `sleep` call, wait loop, `tail -f` or reading of an output file. Run a long command in the foreground: the call returns when it ends (up to 25 minutes). A server or a screen that needs a moment: start or act, wait and use it in the same one command.',
  'A clause needs a phone: `emu up`, then `emu install`, `emu adb`, `emu shot FILE`; `emu down` at the end. A clause about the nightly tests: `gh run list`, `gh run view`; to start them, `nightly-dispatch -f NAME=VALUE ...` where it exists (`gh workflow run` is refused).',
  'Then record your verdict in one foreground call, one check per clause, in the order of the clauses. This is the whole usage, there is no other help:',
  `\`${passLine(o)} CHECK CHECK ...\``,
  "- --run 'COMMAND', from your list: you saw the thing do it (a test, a script, the program); exit 0 passes, and it must fail if the clause does not hold.",
  "- --run 'COMMAND' --shows 'TEXT': the same, and its output must show TEXT. For a clause about what is printed: a program that prints the wrong thing ends with 0 too.",
  "- --look 'PASS: WHAT YOU SAW' FILE: a page, screenshot or log of it, in the temporary folder; 'FAIL: WHAT IS WRONG' when it is wrong. A change that shows on screen passes only with a browser screenshot (png, jpg) that you looked at.",
  "- --text 'COMMAND' --shows 'TEXT': only for a clause that is itself about the text of a file. The source is no proof of behaviour.",
  `Example with two clauses: \`${passLine(o)} --run 'npm run check' --look 'PASS: the total shows 226.00' ${o.temp}/total.png\``,
  'Exit 0 accepted; 1 recorded as failed: stop; 2 refused: correct the call.',
  'You may not run what a clause needs? Then no verdict on the card and no substitute: end with BLOCKED: could not check clause N, because <what was refused>.',
];

const passLine = (o: BriefInput): string => `tiller verify pass ${o.card}${o.merges.length ? ` --sha ${(o.merges.at(-1) as string).slice(0, 12)}` : ''}${o.env ? ` --env ${o.env}` : ''}`;
function forBuilder(log: Log, o: BriefInput, what: string[], clauses: string[], place: string[]): string[] {
  const { card, repo } = o;
  const runs = Number(log.one(`SELECT count(*) AS n FROM lease WHERE card = ? AND role = 'build' AND end_pos IS NOT NULL AND pos > (SELECT start FROM card WHERE card = ?)`, card, card)?.n);
  const left = !runs && log.one('SELECT 1 AS yes FROM unmerged WHERE card = ? AND ref = ?', card, `${repo.id}:${o.branch}`);
  const open = log.one(`SELECT ref FROM card_pull WHERE card = ? AND state = 'open' ORDER BY pos DESC`, card);
  // a branch of an earlier design keeps the card with the coordinator for ever (REQ-582, 12-24): whoever builds next settles it
  const others = log.all('SELECT ref FROM unmerged WHERE card = ? AND ref <> ? ORDER BY ref', card, `${repo.id}:${o.branch}`).map((u) => String(u.ref));
  const merged = log.all(`SELECT ref, merge_sha FROM card_pull WHERE card = ? AND state = 'merged' ORDER BY pos`, card).map((m) => `${m.ref} (${String(m.merge_sha).slice(0, 9)})`);
  const steps = [`Commit all work: \`git add -A\` then \`git commit -m "${card}: <what changed>"\``];
  if (!repo.local) steps.push(`Take in the newest base: \`git fetch origin ${repo.base}\` then \`git merge --no-edit origin/${repo.base}\``);
  steps.push(`Fix and commit until this passes, in the foreground: ${repo.gate.split('&&').map((c) => `\`${c.trim()}\``).join(' then ')}`);
  if (!repo.local) steps.push('Push: `git push -u origin HEAD`');
  if (!repo.local) steps.push(open ? `The pull request ${open.ref} is open: the push is enough.` : `Write what changed, the proof and what is not checked into ${o.temp}/pr.md. Then \`gh pr create --base ${repo.base} --title "${card}: <what changed>" --body-file ${o.temp}/pr.md\`, not as a draft. You cannot change its text later.`);
  return [
    ...what, ...list('Done when:', clauses),
    `Branch: ${o.branch}   Worktree: ${o.worktree}   Base: ${repo.base}`,
    ...list('It was sent back. What was said and what failed:', sentBack(log, card)),
    ...list('Said to you since:', untold(log, card).map((t) => t.text)),
    ...list('Merged already for this card:', merged),
    runs ? `Run ${runs + 1} of this round: the last one left its work on this branch, perhaps not committed. Read git status and git log first and go on from there, do not start over.` : '',
    left ? 'This branch holds commits for the card that are in no merge yet. Read git status and git log first and go on from there, do not start over.' : '',
    others.length ? `Other branches hold commits of this card in no merge (repository:branch): ${others.join(', ')}. The card cannot close while they do. Take what is still needed into your branch. Retire one that is replaced, in its repository: remove its worktree, then \`git update-ref refs/archive/BRANCH BRANCH && git branch -D BRANCH\`. One you cannot retire: name it in your last message.` : '',
    ...place,
    'When the work is done:', ...steps.map((s, i) => `${i + 1}. ${s}`),
    repo.local ? `The commits on ${o.branch} are the result: no push, no pull request, no merge into ${repo.base}.` : `Never merge the pull request, push to ${repo.base} or force-push.`,
    'The card is done and needed no change in the repository: end with NO CODE: <what you did and where it shows>.',
    `Stuck, nothing to do, or a question only somebody else can answer: ${repo.local ? 'commit what you have' : 'commit what you have, do not push it and open no pull request (it would be merged)'}; end with BLOCKED: <why, or the whole question>.`,
  ];
}
