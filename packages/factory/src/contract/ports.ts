// What the parts of Tiller ask of each other. A part is built and tested against these, with fakes for the others.
import type { SQLInputValue } from 'node:sqlite';
import type { ALERTS, Data, EFFECTS, ENDS, EventIn, Kind, Stored } from './events.ts';
import type { Shapes } from './shapes.ts';
import type { Board } from '../state/decide.ts';

export interface Clock {
  /** ISO, UTC, with milliseconds. */
  now(): string;
}

// ---- the log (part `state`) ----

export type Row = Record<string, string | number | null>;
export type Seen = { ref: string; asked_at: string; answered_at?: string; late_ms: number; ok: boolean; /** Why it failed. */ error?: string };

/**
 * Only the main process has one. Views to read: card, label, queue, lease, pull, card_pull, merged, field, wait, open_question.
 * What a call that writes returned from is on the disk, also after a power cut; what a person said, a verdict and a lease can be
 * answered or acted on at once. One that cannot get there throws, and nothing of it is stored.
 */
export interface Log {
  /** All or none; returns how many were new (`src` known already: not stored again). */
  append(...events: EventIn[]): number;
  /** Stores it only when the last event of this kind, card and ref says something else. */
  appendIfNew(event: EventIn): boolean;
  all(sql: string, ...values: SQLInputValue[]): Row[];
  /** As `all` for a view that is dear and asked often: the same rows until an event is stored or a second is over. */
  kept(sql: string): readonly Row[];
  /**
   * What `make` gave, until an event of one of these kinds is stored or `also` differs. `name` is of one use. What it gives is shared:
   * nobody writes into it, and `make` reads nothing but events of these kinds and what `also` tells.
   */
  derived<T>(name: string, on: readonly Kind[], make: () => T, also?: string): T;
  /** As `all`, one row at a time, for what reads much of the history. */
  each(sql: string, ...values: SQLInputValue[]): Iterable<Row>;
  one(sql: string, ...values: SQLInputValue[]): Row | undefined;
  events<K extends Kind>(kind: K, where?: { card?: string; ref?: string; since?: string }): Stored<K>[];
  /** The last of `events`, without reading those before it. */
  latest<K extends Kind>(kind: K, where?: { card?: string; ref?: string }): Stored<K> | undefined;
  seen(s: Seen): void;
  alone<T>(work: () => T, reread?: boolean): T;
  /** Why the disk takes nothing, in words; undefined: it does. While there is one nobody is started. */
  trouble(): string | undefined;
  /** Called after the events are stored, with their kinds. */
  onChange(listener: (kinds: ReadonlySet<Kind>) => void): () => void;
}

// ---- readings from outside (part `outside`, a process of its own) ----

/**
 * One line of JSON from the reading process to the main one. It holds no rules, and never opens the log.
 * No answer is `answered_at` left out: that is "not known" and never "bad". An answer that came is true, however late the reader was.
 */
export type Reading = {
  /** `github:pulls`, `site:staging`, `machine:OTA-S`, ... */
  source: string;
  asked_at: string;
  answered_at?: string;
  /** How late the reader's own loop was at the time. Over LATE_MS a missing answer is our own fault and no evidence for an alarm. */
  late_ms: number;
  ok: boolean;
  error?: string;
  /** The events it gives; the main process adds them with `appendIfNew`. Cards are filled in there, by the pattern. */
  events: EventIn[];
};
export const LATE_MS = 5_000;

/** Why nobody starts although a card is ready. Package `work` stores it as `reading` with ref ROOM_REF when it changes; no blocks: there is room. */
export const ROOM_REF = 'room';
/** Why a lease ends when Tiller restarted between it and the start of its worker: nothing ran, so the card does not rest. */
export const NEVER_STARTED = 'Tiller ended before it was started';
export type RoomValue = { blocks: { kind: string; reading?: number; limit?: number; until?: string }[]; /** Free places beside cards that could start. */ idle?: boolean };

/** How much of a plan is left. One `reading` per window, ref `quotaRef(...)`; the starts stop at 5 % or less. */
export type QuotaValue = { remaining_pct: number; window: '5h' | 'week'; resets_at?: string; model?: string };
export const quotaRef = (tool: string, window: string, model?: string): string => ['quota', tool, window, ...(model ? [model] : [])].join(':');

/**
 * Asks a source once more, now: for a witness, or before a rework starts. Rejects after `limit_ms`. When it resolves, the
 * events of the reading are in the log with their cards filled in (the main-process side of `outside` does that).
 * One pull request: `pull:owner/repo#12`; a branch that may have one: `pull:owner/repo:branch`.
 */
export interface Outside {
  ask(source: string, limit_ms: number): Promise<Reading>;
  /** ISO time of the last line from the process; undefined: it does not run. */
  alive(): string | undefined;
}

// ---- effects (part `work`): the only way out of Tiller ----

export type EffectKind = (typeof EFFECTS)[number];
/** `unstored`: the log refused to take it; only a push to the phone is done then, and who asks keeps count of it himself. */
export type EffectResult = { id: string; phase: 'done' | 'failed' | 'not_done' | 'unsure' | 'withheld'; result: Record<string, unknown>; unstored?: true };

/**
 * `ask` stores `effect asked`, does it, and stores how it ended. Beside the old Tiller the mode is `withheld`: everything
 * is stored and nothing happens. The same `id` is never done twice, also after a restart: what a Tiller that ended left
 * open, or what got no answer, is looked up outside (`Observer`). Only what does no harm twice is done again (`REPEATABLE`).
 */
export interface Effects {
  readonly mode: 'live' | 'withheld';
  ask(kind: EffectKind, id: string, args: Record<string, unknown>, card?: string): Promise<EffectResult>;
}
/** One kind of effect. The part that owns the kind registers it; see EFFECT_OWNER. */
export type Doer = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/**
 * What the outside says about an effect that was asked and has no end. `running`: it is still at work there. `unknown`:
 * there was no answer, so nothing is concluded. `carry_on`: what is left of it is safe to do now.
 */
export type Observed =
  | { is: 'done'; result: Record<string, unknown> }
  | { is: 'failed'; error: string }
  | { is: 'not_done' }
  | { is: 'running' }
  | { is: 'unknown'; why: string }
  | { is: 'carry_on'; run: () => Promise<Record<string, unknown>> };
/** Looks only, changes nothing outside. `at`: when it was asked. */
export type Observer = (args: Record<string, unknown>, at: string) => Promise<Observed>;
/** Done a second time, these change nothing or do no harm (to ring the phone twice); after a restart they are simply done. */
export const REPEATABLE: ReadonlySet<EffectKind> = new Set<EffectKind>(['agent.stop','self.update', 'phone.push', 'phone.page']);
/** Thrown by a doer that sent a change and got no answer: whether it happened is not known. */
export class Unsure extends Error {}

export const EFFECT_OWNER: Record<EffectKind, PartName> = {
  'worktree.make': 'work', 'worktree.remove': 'work', 'agent.start': 'work', 'agent.stop': 'work', 'agent.tell': 'work',
  'deploy.test': 'outside', 'pr.merge': 'outside', 'branch.land': 'outside', 'pr.review': 'outside', 'pr.comment': 'outside', 'release.production': 'outside', 'release.rollback': 'outside', 'run.repeat': 'outside', clean: 'outside',
  'phone.push': 'state', 'phone.page': 'front', 'coordinator.wake': 'front', 'self.update': 'front',
};

// ---- attempts (part `work`) ----

export type End = { how: (typeof ENDS)[number]; exit?: number; why?: string; no_code?: boolean };

/** An agent runs as a systemd user unit. systemd knows whether it lives; a restart of Tiller does not touch it. */
export interface Attempts {
  /** Takes the lease, then starts. False: somebody has the card, or it is not in the queue any more. */
  start(card: string, role: 'build' | 'verify'): Promise<boolean>;
  /** Asked of systemd. `unknown`: systemd did not answer, so nothing may be concluded. */
  alive(attempt: string): Promise<'yes' | 'no' | 'unknown'>;
  /** The code of what keeps this card from starting, when that does not pass by itself within a minute. */
  refusal?(card: string, role: 'build' | 'verify'): string | undefined;
  /** Cards whose start began less than a minute ago and has no lease yet. */
  underWay?(): string[];
  /** Who may start, as the running dispatcher sees it; without one, read from the log alone (state/decide.ts). */
  board?: Board;
  stop(attempt: string, by: string): Promise<void>;
  /** Stored at once; given to the worker when its turn ends. */
  tell(card: string, text: string, by: string): void;
  /** The card and role behind a token that Tiller gave an attempt. The only proof of who judges or hands in. */
  whoIs(token: string): { attempt: string; card: string; role: 'build' | 'verify' } | undefined;
}

// ---- alerts (part `state`) ----

export type AlarmCode = (typeof ALERTS)[number];
export type Evidence = { on: string; since: string; text: string; facts: string[] };
export type Witness = { from: string; at: string; says: 'yes' | 'no' | 'unknown' };

/**
 * One of the ten. `evidence` reads the log only. For each row the witness is asked at that moment. Lit only when it says
 * yes; `unknown` shows "not known" on the page and rings no phone; `no` lights nothing.
 */
export type Alarm = {
  code: AlarmCode;
  phone: boolean;
  evidence(log: Log, now: string): Evidence[];
  witness(e: Evidence, ask: Outside, attempts: Attempts, now: string): Promise<Witness>;
  /** For a lit one whose `evidence` still has a row: is it over all the same? Where the log alone cannot say. */
  over?(e: Evidence, attempts: Attempts): Promise<boolean>;
  /** The page text, and what to do about it. */
  fix: string;
};

// ---- questions and waits (part `front` writes them; `state` reads them through the views `open_question` and `wait`) ----

export interface Questions {
  ask(q: Data<'question'>, id: string, card?: string): void;
  /** Refused when the question changed since the person saw it (`hash`), or is answered already. */
  answer(id: string, a: Data<'answer'>, hash?: string): 'stored' | 'changed' | 'gone';
}

// ---- how the parts are put together (main.ts) ----

export const PARTS = ['state', 'work', 'outside', 'front'] as const;
export type PartName = (typeof PARTS)[number];

export type Env = { home: string; clock: Clock; log: Log; effects: Effects; attempts: Attempts; outside: Outside; questions: Questions; settings: Settings; fault(where: string, error: unknown): void };

/** `views`: what the part fills of the shapes the pages read. Every key has one owner (shapes.ts), checked by a test. */
export type Caller = { by: string; /** `browser`: signed in. `cli`: on this machine, with the control secret. */ from: 'browser' | 'cli'; token?: string };
/** Answers one of COMMANDS with the status and body the pages know. `body` of an `ask` command: its query. */
export type Answer = { status: number; body: unknown };
export type Command = (body: Record<string, unknown>, who: Caller) => Answer | Promise<Answer>;

export type Part = {
  name: PartName;
  /** Every command has one owner (COMMANDS); the server of `front` only checks who is calling and passes it on. */
  commands?: Record<string, Command>;
  views: { [K in keyof Shapes]?: () => Shapes[K] };
  /** Kinds of events after which a view is made again. Default: all. */
  reads?: { [K in keyof Shapes]?: readonly Kind[] };
  doers?: Partial<Record<EffectKind, Doer>>;
  observers?: Partial<Record<EffectKind, Observer>>;
  /**
   * Called after an event of one of `on`, when `next` says so, and at the latest `every_ms` after its last run: the sweep
   * that repairs what a lost notice left (schedule.ts). Never twice at the same time; an error goes to `fault`.
   */
  rounds?: { name: string; every_ms: number; /** A round that runs longer is told and let go (rounds.ts). */ limit_ms: number; on?: readonly Kind[]; /** In how many ms something of it is due; undefined: nothing but the sweep. Cheap: asked after every change. */ next?(): number | undefined; run(): Promise<void> | void }[];
  /** The views that differ by project (projects.ts), as they are for one. */
  of?(project: string): Part['views'];
};
export type MakePart = (env: Env) => Part;

/** `settings.json` of the home, read again when it changes; what is wrong in it shows on the page. Names of secret files only, never a value. */
export type Settings = {
  factory: string;
  /** The name people see. `factory` stays the word the facts, the card numbers and the scripts know it by. */
  name?: string;
  /** Repositories that are shown as a project of their own (projects.ts). */
  projects?: { name: string; repos: string[] }[];
  timezone: string;
  /** Read at every round, so a change needs no restart. `only`: just these cards. */
  drive: { mode: 'observe' | 'drive'; ceiling: number; only?: string[]; min_mem_gb: number; min_disk_gb: number };
  repos: RepoSettings[];
  tools: { id: string; driver: 'claude-code' | 'argv'; model?: string; argv?: string[]; at_once: number }[];
  /** The settings of one part that no other part reads. */
  /** `lines`: the lines with their stations and signs. */
  state: Record<string, unknown>;
  work: Record<string, unknown>;
  outside: Record<string, unknown>;
  front: Record<string, unknown>;
};
export type RepoSettings = {
  id: string;
  aliases: string[];
  path: string;
  base: string;
  local: boolean;
  production: string | null;
  test_site: string | null;
  gate: string;
  prepare?: string;
  /** Only without a remote: the command that lands a finished branch, its name as the last word (docs/landing.md). Without it the coordinator lands. */
  land?: string;
  /** Put before PATH for this repository's agents, checks and scripts: Tiller runs on node 26, web and phone on 22. */
  node_bin: string;
  env: Record<string, string>;
  allow: { build: string[]; verify: string[]; script: string[] };
  /** More that a verifier of this repository may never do, as CLI rules. */
  deny?: string[];
};
