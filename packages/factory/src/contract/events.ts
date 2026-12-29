// The events of the new log: one schema per kind. An event is checked here before it is stored, and never changed or
// removed afterwards. `card` is the card it is about, or '' when it is about something else; `ref` names that other
// thing. Nothing here is a state: every state is a view on these events (state/states.sql).
import { z } from 'zod';

const text = z.string().max(20_000);
const id = z.string().min(1).max(300);
const sha = z.string().regex(/^[0-9a-f]{7,40}$/);
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'ISO time with milliseconds, UTC');
/** Who did it: `tiller`, `person`, `coordinator`, or the id of an attempt. */
const by = id;

/** The fields a card can have. A state is not one of them. `verify`: one clause per line. */
export const CARD_FIELDS = ['title', 'text', 'verify', 'repo', 'priority', 'goal', 'labels', 'depends_on', 'type', 'reporter', 'reported_on', 'replied_on', 'fix_note', 'deploy', 'hold', 'source', 'retry', 'intent', 'model'] as const;
export const GOAL_FIELDS = ['title', 'done_when', 'rank', 'archived', 'autofill', 'group'] as const;
export const ROLES = ['build', 'verify', 'person'] as const;
/** How a lease ended. `interrupted`: the machine, a limit or a person stopped it, so it is not a failed try. */
export const ENDS = ['handed_over', 'nothing', 'interrupted'] as const;
export const ALERTS = ['production-down', 'line-stuck', 'base-red', 'card-stuck', 'your-word-waiting', 'backup-stale', 'disk-low', 'machine-offline', 'cert-expiring', 'tiller-sick', 'phone-stale'] as const;
export const EFFECTS = ['worktree.make', 'worktree.remove', 'agent.start', 'agent.stop', 'agent.tell', 'deploy.test', 'pr.merge', 'branch.land', 'pr.review', 'pr.comment', 'release.production', 'release.rollback', 'run.repeat', 'clean', 'phone.push', 'phone.page', 'coordinator.wake', 'self.update'] as const;

/** `seen`, how the verifier knows: `ran` a command, `looked` at a page or a log (its `file`), or the clause is about the `text` of a file. Old verdicts and a person's have none. */
const clause = z.strictObject({ clause: text, pass: z.boolean(), seen: z.enum(['ran', 'looked', 'text']).optional(), run: text.optional(), exit: z.number().int().optional(), look: text.optional(), file: text.optional(), sha256: z.string().optional(), tail: text.optional() });

/** What the links page can tie to a card. */
export const LINKED = ['session', 'branch', 'pr'] as const;

export const EVENTS = {
  // cards; a goal is a card of its own kind, so that its fields work the same way
  /** ref: '' */
  card: z.strictObject({ by, kind: z.enum(['card', 'goal']).default('card') }),
  /** ref: the name of the field. An empty value removes it. */
  field: z.strictObject({ value: z.union([text, z.number(), z.boolean(), z.array(text)]).nullable(), by }),
  /** A card that was finished before this log began: its end stands and is not judged again. */
  carried: z.strictObject({ closed: z.boolean(), first_work_at: iso.optional(), rounds: z.number().int().optional() }),
  /** Starts a new round. A verdict with a failed clause does the same without this event. */
  sent_back: z.strictObject({ by, reason: text }),
  dropped: z.strictObject({ by, reason: text }),

  // work; ref: the attempt
  lease: z.strictObject({ role: z.enum(ROLES), by, repo: id.optional(), branch: id.optional(), worktree: text.optional(), tool: id.optional(), model: id.optional(), unit: id.optional(), /** Of `work.machines`; none: this one. */ machine: id.optional() }),
  /** `no_code`: handed over on purpose with nothing to merge, so the card waits for its verdict. Said in words by who held the lease, never concluded from a missing pull request. */
  lease_end: z.strictObject({ how: z.enum(ENDS), why: text.optional(), exit: z.number().int().optional(), no_code: z.boolean().default(false) }),
  /** Words for the worker of a card; `given`: the attempt that has them. ref: the message. */
  told: z.strictObject({ by, text: text.optional(), given: id.optional() }),
  /** `merges` is what was judged. When a card merges again or its Verify text changes, the verdict no longer counts. */
  verdict: z.strictObject({ merges: z.array(sha).transform((m) => [...new Set(m)].sort()), verify: text, pass: z.boolean(), env: id.optional(), build: sha.optional(), runner: z.enum(['agent', 'script', 'person']), clauses: z.array(clause) }),

  // outside; card is '' and `cards` says whose it is, by the one pattern on branch and title (state/links.ts)
  /** Only `outside` writes this kind, so that two parts never disagree about one pull request. A branch without a remote is `draft` when its last build ended without a hand-over. */
  /** `checks` is red only when a job really ran and failed; `no_machine`: every failed job never got a machine, so the run is repeated and no worker starts. */
  /** ref: `owner/repo#12`, or `local/repo:branch` in a repository without a remote. `merge`: the commit on the base. */
  pull: z.strictObject({ repo: id, state: z.enum(['open', 'draft', 'closed', 'merged']), head: sha, base: id, branch: id, title: text.default(''), cards: z.array(id), checks: z.enum(['red', 'running', 'green', 'none', 'no_machine']).default('none'), conflict: z.boolean().default(false), held: z.array(id).default([]), /** What Tiller starts for this head, whatever its checks say. */ needs: z.array(z.enum(['review', 'blank_shop'])).optional(), merge: sha.optional(), /** Merged, and no file of it is in what the test site runs. */ off_site: z.boolean().optional(), /** Open, and every condition for Tiller to merge it holds, as GitHub has it. */ ready: z.boolean().optional(), /** It has the label P0. */ p0: z.boolean().optional(), /** Its branch is in another repository: somebody outside can write it. */ fork: z.boolean().optional() }),
  /**
   * A branch and whether it holds commits that are in no merge yet. Without `unmerged` nobody has looked: it moves no card, and no page may call it merged. `gone`: it is not in the repository's list any more, which says nothing about a merge. `outside` writes it for every branch, also when no pull request
   * exists; `cards` is empty when its name says none, and then it moves no card (the links page lists it). After a squash merge the commits are not in the base: compare with the heads that were merged. ref: `repo:branch`.
   */
  branch: z.strictObject({ repo: id, head: sha, unmerged: z.boolean().optional(), cards: z.array(id), gone: z.boolean().optional() }),
  /** A person or Tiller says whose a thing is; for a pull request it overrules the pattern. ref: the pull request, the branch as in `branch`, or the session. */
  link: z.strictObject({ on: z.boolean(), by, what: z.enum(LINKED).default('pr') }),
  /** "Not work for this factory", or taken back. ref: as in `link`. */
  excluded: z.strictObject({ on: z.boolean(), by, what: z.enum(LINKED) }),
  /** The daily sample: is this link right? `card` is the one shown; `right_card` when a person names a better one. ref: as in `link`. */
  link_check: z.strictObject({ right: z.boolean(), by, what: z.enum(LINKED), right_card: id.optional() }),
  /** A session of an agent as it was first seen, also one that a person started. ref: the session, as in `usage`. */
  session: z.strictObject({ tool: id, cwd: text, name: text.optional() }),
  /** The write-time review of a head. ref: the pull request. */
  review: z.strictObject({ head: sha, ok: z.boolean(), text, by }),
  /** A build runs in an environment. ref: the environment. */
  build: z.strictObject({ repo: id, sha }),
  /** The build of an environment holds this merge. ref: the environment. */
  arrived: z.strictObject({ repo: id, merge: sha, build: sha }),
  /** A run of a workflow. ref: `owner/repo:id`. */
  run: z.strictObject({ repo: id, workflow: id, branch: id, sha, state: z.enum(['running', 'green', 'red', 'cancelled']), what: z.enum(['check', 'deploy', 'e2e', 'other']), no_machine: z.boolean().default(false), host: id.optional(), seconds: z.number().optional() }),
  /** Any other thing read outside. ref: `source:thing`. Stored when the value changed; `Log.seen` keeps when it was read. */
  reading: z.strictObject({ ok: z.boolean(), value: z.record(z.string(), z.unknown()), error: text.optional() }),
  /** What a session used, added up in steps of ten minutes, per model. ref: the session. */
  usage: z.strictObject({ tool: id, model: id.optional(), input: z.number(), output: z.number(), cache_read: z.number(), cache_create: z.number(), calls: z.number(), usd: z.number() }),
  /** The same use by the turn that caused it, for the overhead of orchestration (outside/overhead.ts). `why`: the reason it is overhead, none when it is work asked for. `ids`: the first calls of it. ref: the session. */
  turn_use: z.strictObject({ tool: id, model: id.optional(), turn: text, why: z.enum(['inbox', 'notice', 'hook', 'alert', 'peer', 'retry', 'bookkeeping', 'fault']).optional(), ids: z.array(text).default([]), input: z.number(), output: z.number(), cache_read: z.number(), cache_create: z.number(), calls: z.number(), usd: z.number() }),
  /** The nightly tests. ref: the run. `passed_tests`: of the tests that have an open card, those that ran and passed. Counts are not enough: a skipped or removed test proves nothing. */
  nightly: z.strictObject({ suite: id, repo: id, sha, full: z.boolean(), crashed: z.boolean(), url: text.optional(), passed: z.number(), skipped: z.number(), passed_tests: z.array(text).default([]), failed: z.array(z.strictObject({ test: text, note: text })), flaky: z.array(z.strictObject({ test: text, note: text })) }),

  // people
  /** ref: the question. `release`, `accept` and `merge` (of a pull request) are questions too. */
  question: z.strictObject({ kind: z.enum(['answer', 'only_you', 'accept', 'release', 'merge']),by, text, options: z.array(text).default([]), about: z.record(z.string(), z.unknown()).default({}) }),
  /** ref: the question. */
  answer: z.strictObject({ by, outcome: z.enum(['approve', 'send_back', 'defer', 'answer', 'withdrawn']), text: text.default(''), until: iso.optional(), key: id.optional() }),
  /** A card waits for a time, for cards or for a person outside. ref: '' */
  wait: z.strictObject({ by, until: iso.optional(), cards: z.array(id).optional(), person: text.optional(), check_at: iso.optional(), note: text.default('') }),
  wait_end: z.strictObject({ by }),
  /** Chat with the coordinator. ref: the message; `answers`: the message this one replies to. */
  message: z.strictObject({ by, kind: z.enum(['message', 'answer', 'comment', 'reply', 'done']), text, answers: id.optional(), key: id.optional() }),
  message_seen: z.strictObject({ by }),

  /** A product decision of the user, ref: `D-n`. A later event of the same ref adds cards or names what it replaces; nothing is removed. */
  ruling: z.strictObject({ by, said_at: iso, quote: text.min(1), conclusion: text.min(1), role: text.default(''), module: text.default(''), principle: z.boolean().default(false), cards: z.array(id).default([]), replaces: z.array(id).default([]), source: text.default(''), chat: z.array(z.strictObject({ at: iso.optional(), who: z.enum(['user', 'coordinator']), text })).default([]) }),

  // Tiller itself
  /** ref: `code@thing`. Lit only with evidence and a witness, both fresh (contract/ports.ts, Alarm). */
  alert: z.strictObject({ code: z.enum(ALERTS), on: id, phase: z.enum(['lit', 'given', 'cleared']), text: text.default(''), evidence: z.array(text).default([]), witness: z.strictObject({ from: id, at: iso, says: z.enum(['yes', 'no', 'unknown']) }).optional(), to: id.optional(), until: iso.optional() }),
  /** ref: the effect. `withheld`: beside the old Tiller, or switched off; nothing left this process. */
  /** `unsure`: nobody knows yet how it ended, it is being checked outside. `not_done`: it was checked, and it did not happen. */
  effect: z.strictObject({ kind: z.enum(EFFECTS), phase: z.enum(['asked', 'unsure', 'done', 'failed', 'not_done', 'withheld']), args: z.record(z.string(), z.unknown()).default({}), result: z.record(z.string(), z.unknown()).default({}) }),
  /** ref: the run of the release. */
  release: z.strictObject({ stage: z.enum(['pr', 'pr_ci', 'merge', 'trigger', 'build', 'rocket', 'end']), state: z.enum(['running', 'ok', 'failed']), candidate: sha, live: z.boolean(), by, detail: text.default('') }),
  /** The release by itself. ref: the day; `daysOf` (jobs/release-auto.ts) makes the day's line of them. */
  auto: z.strictObject({ state: z.enum(['not_released', 'releasing', 'merged', 'watching', 'released', 'rolling_back', 'rolled_back', 'rollback_failed', 'failed']), why: text.default(''), items: z.array(id).default([]), candidate: sha.optional(), base: sha.optional(), version: sha.optional(), run: id.optional(), watch_from: iso.optional(), bad_from: iso.optional(), silent_from: iso.optional() }),
  /** ref: what was cleaned. */
  cleaned: z.strictObject({ n: z.number().int(), bytes: z.number().optional(), sample: z.array(text).default([]), refused: text.optional() }),
  /** A turn of the coordinator. ref: the turn. */
  turn: z.strictObject({ phase: z.enum(['started', 'ended', 'held']), model: id.optional(), about: z.array(text).default([]), read: z.number().optional(), cached: z.number().optional(), written: z.number().optional(), why: text.optional() }),
  /** ref: the name, for example `ceiling`, `mode`, `model`, `lang`, or `repo:owner/name` (RepoSetting). */
  setting: z.strictObject({ value: z.unknown(), by }),
  /** ref: `start`, `crash`, `fault`, `update`, `reader`. */
  self: z.strictObject({ sha: sha.optional(), text: text.default('') }),
} as const;

export type Kind = keyof typeof EVENTS;
export const KINDS = Object.keys(EVENTS) as Kind[];
export type Data<K extends Kind> = z.output<(typeof EVENTS)[K]>;
export type DataIn<K extends Kind> = z.input<(typeof EVENTS)[K]>;
/**
 * What a part hands to the log. `at` is when it happened, not when it was read; without it: now. `src` makes a repeated
 * delivery harmless. `source_rev`: the version of the fact at its source, an ISO time, so that a later one compares greater;
 * one older than what is stored is left out. `cause`: the `seq` of the event this one follows from.
 */
export type EventIn = { [K in Kind]: { kind: K; card?: string; ref?: string; data: DataIn<K>; at?: string; src?: string; source_rev?: string; cause?: number } }[Kind];
/** `source_rev` and `cause` are null where not known, as in every event from before them. */
export type Stored<K extends Kind = Kind> = { seq: number; pos: string; at: string; kind: K; card: string; ref: string; data: Data<K>; source_rev?: string | null; cause?: number | null };

/** What the views must know of a repository. `production` and `test_site`: the environment that shows a merge, or null. `land`: Tiller lands its finished branches itself. */
export const RepoSetting = z.strictObject({ local: z.boolean(), production: z.string().nullable(), test_site: z.string().nullable(), land: z.boolean().optional(), /** A repository that works on another branch than production's: what is merged straight into `branch` is a hotfix, and `base` gets it back. */ hotfix: z.strictObject({ base: id, branch: id }).optional() });
export type RepoSetting = z.infer<typeof RepoSetting>;

export const repoSetting = (r: { local: boolean; base: string; production: string | null; test_site: string | null; land?: string }, releaseBranch: string): RepoSetting => ({
  local: r.local, production: r.production, test_site: r.test_site, ...(r.local && r.land ? { land: true } : {}),
  ...(!r.local && r.production && r.base !== releaseBranch ? { hotfix: { base: r.base, branch: releaseBranch } } : {}),
});

const NEEDS_CARD: ReadonlySet<Kind> = new Set<Kind>(['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'told', 'verdict', 'wait', 'wait_end']);
const NEEDS_REF: ReadonlySet<Kind> = new Set<Kind>(['field', 'lease', 'lease_end', 'told', 'verdict', 'pull', 'branch', 'link', 'excluded', 'link_check', 'session', 'review', 'build', 'arrived', 'run', 'reading', 'usage', 'turn_use', 'nightly', 'question', 'answer', 'message', 'ruling', 'alert', 'effect', 'release', 'auto', 'cleaned', 'turn', 'setting', 'self']);

export class BadEvent extends Error {}

/** The one check on the way in. Returns the data as it is stored; throws `BadEvent` with what is wrong. */
export function checked(e: EventIn): { card: string; ref: string; data: unknown } {
  const schema = EVENTS[e.kind];
  if (!schema) throw new BadEvent(`no such event: ${String(e.kind)}`);
  const card = e.card ?? '';
  const ref = e.ref ?? '';
  if (NEEDS_CARD.has(e.kind) && !/^[A-Z][A-Z0-9]*-[A-Za-z0-9]+$/.test(card)) throw new BadEvent(`${e.kind} needs a card, got "${card}"`);
  if (NEEDS_REF.has(e.kind) && !ref) throw new BadEvent(`${e.kind} needs a ref`);
  if (e.kind === 'field' && !([...CARD_FIELDS, ...GOAL_FIELDS] as string[]).includes(ref)) throw new BadEvent(`no such field: ${ref}`);
  if (e.at !== undefined && !iso.safeParse(e.at).success) throw new BadEvent(`bad time: ${e.at}`);
  // null is "not known", as a stored event that is handed in again has it
  if (e.source_rev != null && !iso.safeParse(e.source_rev).success) throw new BadEvent(`bad source version: ${e.source_rev}`);
  if (e.cause != null &&!(Number.isInteger(e.cause) && e.cause > 0)) throw new BadEvent(`bad cause: ${e.cause}`);
  const r = schema.safeParse(e.data);
  if (!r.success) throw new BadEvent(`${e.kind}: ${z.prettifyError(r.error)}`);
  if (e.kind === 'setting' && ref.startsWith('repo:') && !RepoSetting.safeParse((r.data as { value: unknown }).value).success) throw new BadEvent('a repo setting names local, production and test_site');
  return { card, ref, data: r.data };
}
