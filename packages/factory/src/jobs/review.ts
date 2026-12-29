// The write-time review (REQ-639) and the try on an empty shop (REQ-815) Tiller starts itself: a pull request the reader says
// needs one gets a Codex run in a unit of its own, beside its checks. A pass or a refusal is written on the pull request:
// the pass frees it for the merging, the refusal sends the card back to a builder. Anything else is the coordinator's:
// front/rows.ts reads what is stored here, a `reading` for each kind and head.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Doer, Env, Observer, RepoSettings, Settings } from '../contract/ports.ts';
import type { GithubWrites } from '../effects/github.ts';
import { asWork } from '../effects/model-gate.ts';
import { must, type Run } from '../effects/run.ts';
import { scrub } from '../effects/scrub.ts';
import { dropReviewTree, reviewTree } from '../effects/tree.ts';
import { endOf, pathOf, type Units } from '../effects/units.ts';
import { REVIEW_BRIEF, SHOP_BRIEF } from '../outside/overhead.ts';
import type { JobSettings } from './settings.ts';

export type ReviewDeps = Pick<Env, 'log' | 'effects' | 'clock' | 'home' | 'fault'> & { settings: Settings; jobs: () => JobSettings; run: Run; units: Units; github: Pick<GithubWrites, 'comment' | 'commented'> };
type Kind = 'review' | 'shop';
type Due = { kind?: Kind; ref: string; head: string; branch: string; base: string; cards: string[] };
type State = 'running' | 'passed' | 'not_ok' | 'failed' | 'dropped';
type Running = { kind: Kind; pull: string; head: string; at: string };

const PREPARE_MS = 10 * 60_000;
/** GitHub takes no longer comment. */
const COMMENT_CHARS = 60_000;
/** An event holds 20,000 characters. */
const TOLD_CHARS = 15_000;

const RULES = 'NOT OK only when a normal user doing normal daily work would hit it (wrong money, money seen or data changed by someone who may not, lost data, a broken main flow), or for a migration that could damage real data. Anything else is a one-line note.';
const HANDS_OFF = 'Do not commit, push, comment or label anything. Read no secret files beyond what local tests load. Stop everything you start.';
/** Green to merge is to be 15 minutes at most, and the checks take about 9: a shop of 29 kept a green pull request 22 (pull request 1011, 2026-12-29). */
const SHOP_MINUTES = 20;

const KINDS: Record<Kind, { pass: (head: string) => string; refusal: (head: string) => string; brief: (d: Due) => string }> = {
  review: {
    pass: (head) => `write-time review: OK ${head}`,
    refusal: (head) => `write-time review: NOT OK ${head}`,
    brief: (d) => `${REVIEW_BRIEF}${d.ref}, head ${d.head} against origin/${d.base}: read the change with \`git diff origin/${d.base}...HEAD\`, and the rules in AGENTS.md.
It decides who may see money or who may delete or change data, it changes money, or it migrates the database. Reproduce every finding (failing test, command output, or an exact code path with its input); drop what you cannot reproduce. ${RULES}
${HANDS_OFF}
The first line of your answer is exactly \`write-time review: OK ${d.head}\` or \`write-time review: NOT OK ${d.head}\`. Then the findings, what you ran, and what you did not check.
`,
  },
  shop: {
    pass: (head) => `blank-shop: PASS ${head}`,
    refusal: (head) => `blank-shop: NOT OK ${head}`,
    brief: (d) => `${SHOP_BRIEF}${d.ref}, head ${d.head} against origin/${d.base}: the change touches money. Read it with \`git diff origin/${d.base}...HEAD\`, and the rules in AGENTS.md.
Try it on a fresh empty shop of your own, set up from nothing as the repository says: a new local database, the migrations, no data a new customer would not have. Never use production or the data of a shared test site.
The merge waits for your answer: give it within ${SHOP_MINUTES} minutes of your start. The checks of the pull request run beside you: do not run its tests, type check, lint or other code checks, also where AGENTS.md asks for them before a change is handed over.
Try only what this change can alter for a user, and check every amount there. Do not tour the other pages. When it alters nothing a user sees or gets computed (only unused code or packages go), the first day of a new shop is enough. Use the repository's own browser specs before you write one, and give each browser test of yours at most 2 minutes and each step 15 seconds, so that a wrong selector fails at once. When what the change alters could not be tried, it could not be run. ${RULES}
${HANDS_OFF}
The first line of your answer is exactly \`blank-shop: PASS ${d.head}\` or \`blank-shop: NOT OK ${d.head}\`. When you could not set up or run the empty shop it is neither: write \`blank-shop: COULD NOT RUN\` and what failed. Then the findings, what you did in the shop, and what you did not check.
`,
  },
};

/** Codex first (its arguments follow the two files); no answer from it (its quota, 2026-12-28): Claude reads the same brief. */
const OR_CLAUDE = `md=$1; brief=$2; shift 2
"$@"; code=$?
[ -s "$md" ] && exit $code
echo "codex gave no answer (exit $code): Claude reads it" >&2
tools=(Read Grep Glob 'Bash(git diff:*)' 'Bash(git log:*)' 'Bash(git show:*)' 'Bash(npx vitest:*)' 'Bash(heavy npx vitest:*)')
[ "$KIND" = shop ] && tools+=(Bash)
exec "$HOME/.local/bin/claude" -p --model claude-sonnet-5-6 --permission-mode dontAsk --setting-sources project --allowedTools "\${tools[@]}" < "$brief" > "$md"`;

/**
 * One turn only, for Claude: a command put in the background ends the turn before its result, and what was said then stands
 * before the verdict (pull request 1000, 2026-12-29). So the foreground gets the time a build takes.
 */
const CLAUDE_ENV = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', BASH_DEFAULT_TIMEOUT_MS: '1200000', BASH_MAX_TIMEOUT_MS: '1200000' };

/** Codex's sandbox reads all but writes little: without its slot files `heavy` waits for a slot for ever (2026-12-29). */
function heavySlots(env: Record<string, string>): string[] {
  const dir = env.HEAVY_STATE_DIR ?? process.env.HEAVY_STATE_DIR ?? join(homedir(), '.local/state/heavy');
  return existsSync(dir) ? ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify([dir])}`] : [];
}

const readingOf =(kind: Kind, pull: string, head: string): string => `${kind}:${pull}@${head}`;
/** The effect of a kind and head; the review's is as it was before there were two. */
const effectOf = (effect: 'pr.review' | 'pr.comment', kind: Kind, pull: string, head: string): string => `${effect}:${pull}:${head}${kind === 'review' ? '' : `:${kind}`}`;
/** A review that failed is run again, after a while, this many times in all. */
const TRIES = 3;
const AGAIN_AFTER_MS = 10 * 60_000;
const TRIES_WITHIN_MS = 30 * 60_000;

export class Reviews {
  constructor(private readonly d: ReviewDeps) {}

  private get auto(): NonNullable<JobSettings['github']['automerge']> | undefined {
    const a = this.d.jobs().github.automerge;
    return a?.review && a.merge ? a : undefined;
  }
  private ago(ms: number): string {
    return new Date(Date.parse(this.d.clock.now()) - ms).toISOString();
  }
  private repoOf(name: string): RepoSettings {
    const r = this.d.settings.repos.find((x) => x.id === name || x.aliases.includes(name));
    if (!r) throw new Error(`no checkout of ${name} in the repos of settings.json`);
    return r;
  }
  /** Everything of one run: its worktree (the path itself), and the files beside it. */
  private at(kind: Kind, ref: string, head: string): { unit: string; path: string; file: (end: string) => string } {
    const name = `${createHash('sha256').update(ref).digest('hex').slice(0, 8)}-${/#(\d+)$/.exec(ref)?.[1]}-${head.slice(0, 12)}${kind === 'review' ? '' : `-${kind}`}`;
    const path = join(this.d.home, 'reviews', name);
    return { unit: `tiller-review-${name}`, path, file: (end) => `${path}.${end}` };
  }
  private note(kind: Kind, pull: string, head: string, state: State, more: { why?: string; report?: string } = {}): void {
    this.d.log.appendIfNew({ kind: 'reading', ref: readingOf(kind, pull, head), data: { ok: true, value: { state, pull, head, ...more } } });
  }
  private running(): Running[] {
    return this.d.log.all(`SELECT ref, data ->> '$.value.pull' AS pull, data ->> '$.value.head' AS head, data ->> '$.value.state' AS state, at, max(pos) AS pos FROM event WHERE kind = 'reading' AND (ref LIKE 'review:%@%' OR ref LIKE 'shop:%@%') GROUP BY ref`)
      .filter((r) => r.state === 'running').map((r) => ({ kind: String(r.ref).startsWith('shop:') ? 'shop' : 'review', pull: String(r.pull), head: String(r.head), at: String(r.at) }));
  }

  async round(): Promise<void> {
    const a = this.auto;
    const live = this.d.effects.mode === 'live';
    // while this is on, the coordinator gets no row for a review that is still to come
    if (a || this.d.log.events('reading', { ref: 'review:auto' }).length) this.d.log.appendIfNew({ kind: 'reading', ref: 'review:auto', data: { ok: true, value: { on: !!a && live } } });
    // the reviews that run in the history of a copy are the live Tiller's: they are neither watched nor stopped
    if (live) for (const r of this.running()) await this.look(r).catch((e: unknown) => this.d.fault('review', e));
    if (!a?.review) return;
    for (const p of this.due(a.repo, a.base)) {
      // each kind has its own places: a shop takes half an hour, and a review of a few minutes would stand behind it
      const going = this.running().filter((r) => r.kind === p.kind);
      if (going.length >= a.review.at_once || going.some((r) => r.pull === p.ref)) continue;
      // stored first: a Tiller that ends now finds it and says that it failed
      const tried = this.failures(p.kind, p.ref, p.head);
      if (live) {
        // the files of the try before would pass for this one's
        for (const end of ['exit', 'md']) rmSync(this.at(p.kind, p.ref, p.head).file(end), { force: true });
        this.note(p.kind, p.ref, p.head, 'running', tried ? { why: `try ${tried + 1}` } : {});
      }
      const r = await this.d.effects.ask('pr.review', this.runId(p.kind, p.ref, p.head), { ...p });
      if (r.phase === 'failed') this.note(p.kind, p.ref, p.head, 'failed', { why: String(r.result.error) });
    }
  }

  private failures(kind: Kind, pull: string, head: string): number {
    return Number(this.d.log.one(`SELECT count(*) AS n FROM event WHERE kind = 'reading' AND ref = ? AND data ->> '$.value.state' = 'failed'`, readingOf(kind, pull, head))?.n ?? 0);
  }
  private runId(kind: Kind, pull: string, head: string): string {
    const n = this.failures(kind, pull, head);
    return `${effectOf('pr.review', kind, pull, head)}${n ? `:again:${n}` : ''}`;
  }

  /** Needs a run by the newest reading of it, and was never tried for this head, or dropped, or failed a while ago. P0 first. */
  private due(repo: string, base: string): (Due & { kind: Kind })[] {
    const { log } = this.d;
    return log.all(`SELECT p.ref, p.head, p.cards, e.data ->> 'branch' AS branch, iif(n.value = 'blank_shop', 'shop', 'review') AS kind FROM pull p JOIN event e ON e.pos = p.pos, json_each(e.data, '$.needs') n
        WHERE p.repo = ? AND p.state = 'open' AND e.data ->> 'base' = ?
          AND coalesce(e.data ->> 'branch', '') NOT LIKE 'batch/%'
          AND coalesce((SELECT iif(t.data ->> '$.value.state' = 'failed' AND t.at < ? AND (SELECT count(*) FROM event f WHERE f.kind = 'reading' AND f.ref = t.ref AND f.data ->> '$.value.state' = 'failed' AND f.at > ?) < ${TRIES}, 'dropped', t.data ->> '$.value.state')
            FROM event t WHERE t.kind = 'reading' AND t.ref = iif(n.value = 'blank_shop', 'shop', 'review') || ':' || p.ref || '@' || p.head ORDER BY t.pos DESC LIMIT 1), 'dropped') = 'dropped'
        ORDER BY coalesce(e.data ->> 'p0', 0) DESC, p.pos, kind`, repo, base, this.ago(AGAIN_AFTER_MS), this.ago(TRIES_WITHIN_MS))
      .map((r) => ({ kind: r.kind as Kind, ref: String(r.ref), head: String(r.head), branch: String(r.branch), base, cards: JSON.parse(String(r.cards)) as string[] }));
  }

  /** One that runs: still at work, or ended and now recorded. */
  private async look({ kind, pull, head, at }: Running): Promise<void> {
    const { log, effects, clock, units } = this.d;
    const files = this.at(kind, pull, head);
    const id = this.runId(kind, pull, head);
    const asked = log.latest('effect', { ref: id });
    // no end of the start: a Tiller ended while it was being done
    if (asked?.data.phase !== 'done') {
      const r = await effects.ask('pr.review', id, asked?.data.args ?? {});
      // whether it runs is not known: nothing is stopped, the next round looks again
      if (r.phase === 'unsure') return;
      if (r.phase !== 'done') {
        // it may have got as far as the unit
        await units.stop(files.unit);
        return this.end(kind, pull, head, 'failed', { why: String(r.result.error ?? 'it did not start') });
      }
    }
    const open = log.one(`SELECT head FROM pull WHERE ref = ? AND state = 'open'`, pull);
    const max = this.auto?.review?.max_minutes ?? 45;
    const late = Date.parse(clock.now()) - Date.parse(at) > max * 60_000;
    const alive = await units.alive(files.unit);
    if (alive === 'unknown') return;
    if (alive === 'yes') {
      // a newer head has a run of its own: this one only holds its place
      const current = open?.head === head;
      if (current && !late) return;
      await units.stop(files.unit);
      return this.end(kind, pull, head, current ? 'failed' : 'dropped', current ? { why: `it did not end within ${max} minutes` } : {});
    }
    const e = endOf(files.file('exit'));
    const report = files.file('md');
    const text = existsSync(report) ? readFileSync(report, 'utf8') : '';
    const first = text.split(/\r?\n/)[0]?.trim();
    if (!open) return this.end(kind, pull, head, 'dropped');
    const comment = () => effects.ask('pr.comment', effectOf('pr.comment', kind, pull, head), { ref: pull, body: text.slice(0, COMMENT_CHARS) });
    // on the pull request a refusal sends the card back to a builder by itself; without the record nobody would take it up
    if (first === KINDS[kind].refusal(head)) {
      const said = await comment();
      if (said.phase === 'unsure') return;
      if (said.phase === 'done') this.tellWorker(kind, pull, head, text);
      return this.end(kind, pull, head, 'not_ok', { report, ...(said.phase === 'done' ? {} : { why: `the record was not written: ${String(said.result.error ?? said.phase)}` }) });
    }
    if (e?.how !== 'exited' || e.code !== '0' || first !== KINDS[kind].pass(head)) {
      return this.end(kind, pull, head, 'failed', { why: !e ? 'it stopped with the machine' : e.code !== '0' ? `codex ${e.how} with ${e.code}, see ${files.file('err')}` : 'its answer has no verdict for this commit', ...(text ? { report } : {}) });
    }
    const r = await comment();
    if (r.phase === 'unsure') return;
    if (r.phase !== 'done') return this.end(kind, pull, head, 'failed', { why: `it passed, but the record was not written: ${String(r.result.error ?? r.phase)}`, report });
    return this.end(kind, pull, head, 'passed', { report });
  }

  /**
   * A worker still on the card gets the refusal in its own session, when it ends its turn (work/attempts.ts). One that has
   * handed over is gone on with by the start of the next build.
   */
  private tellWorker(kind: Kind, pull: string, head: string, report: string): void {
    const on = this.d.log.all(`SELECT DISTINCT l.card FROM card_pull p JOIN lease l ON l.card = p.card WHERE p.ref = ? AND l.role = 'build' AND l.end_pos IS NULL`, pull);
    const words = scrub(`${pull} was refused. Mend it on the branch, commit and push. It said:\n${report.slice(0, TOLD_CHARS)}`).text;
    for (const l of on) this.d.log.append({ kind: 'told', card: String(l.card), ref: readingOf(kind, pull, head), data: { by: 'tiller', text: words } });
  }

  /** The worktree goes, the files stay. */
  private async end(kind: Kind, pull: string, head: string, state: State, more: { why?: string; report?: string } = {}): Promise<void> {
    this.note(kind, pull, head, state, more);
    await this.clear(pull.slice(0, pull.lastIndexOf('#')), this.at(kind, pull, head).path);
  }
  private async clear(repo: string, path: string): Promise<void> {
    if (!existsSync(path)) return;
    await dropReviewTree(this.d.run, { repo: this.repoOf(repo).path, path }).catch((e: unknown) => this.d.fault('review', e));
  }

  readonly observers = {
    'pr.review': (async (args) => {
      const p = args as Due;
      const files = this.at(p.kind ?? 'review', p.ref, p.head);
      if (existsSync(files.file('exit'))) return { is: 'done', result: {} };
      const alive = await this.d.units.alive(files.unit);
      if (alive === 'unknown') return { is: 'unknown', why: `systemd does not say whether ${files.unit} runs` };
      return alive === 'yes' ? { is: 'done', result: {} } : { is: 'not_done' };
    }) as Observer,
    'pr.comment': (async ({ ref, body }, at) => {
      const [, repo = '', n = ''] = /^(.+)#(\d+)$/.exec(String(ref)) ?? [];
      return (await this.d.github.commented(repo, Number(n), String(body), at)) ? { is: 'done', result: {} } : { is: 'not_done' };
    }) as Observer,
  };

  readonly doers = {
    'pr.review': (async (args) => {
      const p = args as Due;
      const kind = p.kind ?? 'review';
      const review = this.auto?.review;
      if (!review) throw new Error('the automatic review is switched off');
      const name = p.ref.slice(0, p.ref.lastIndexOf('#'));
      const repo = this.repoOf(name);
      const files = this.at(kind, p.ref, p.head);
      const env = { ...repo.env, ...CLAUDE_ENV, PATH: pathOf(repo.node_bin) };
      mkdirSync(join(this.d.home, 'reviews'), { recursive: true, mode: 0o700 });
      for (const end of ['md', 'out', 'err', 'exit']) rmSync(files.file(end), { force: true });
      await reviewTree(this.d.run, { repo: repo.path, path: files.path, base: p.base, branch: p.branch, head: p.head });
      try {
        if (repo.prepare) await must(this.d.run, 'bash', ['-c', repo.prepare], { cwd: files.path, env: { ...(process.env as Record<string, string>), ...env }, limit_ms: PREPARE_MS });
        writeFileSync(files.file('in'), KINDS[kind].brief(p), { mode: 0o600 });
        const argv = [review.command, 'exec', '-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', ...heavySlots(env),...(review.model ? ['-m', review.model] : []), '-C', files.path, '-o', files.file('md'), '-'];
        // every Codex run has Claude behind it (user, 2026-12-28); the empty shop needs a whole shell to set its shop up
        const run = ['bash', '-c', `KIND=${kind}\n${OR_CLAUDE}`, 'review', files.file('md'), files.file('in'), ...argv];
        await asWork(() => this.d.units.start({ unit: files.unit, cwd: files.path, argv: run, env, env_file: files.file('env'), stdin: files.file('in'), out: files.file('out'), err: files.file('err'), exit: files.file('exit') }));
      } catch (e) {
        await this.clear(name, files.path);
        throw e;
      }
      return {};
    }) as Doer,
    'pr.comment': (async ({ ref, body }) => {
      const [, repo = '', n = ''] = /^(.+)#(\d+)$/.exec(String(ref)) ?? [];
      await this.d.github.comment(repo, Number(n), String(body));
      return {};
    }) as Doer,
  };
}
