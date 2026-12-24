// The view shapes the pages read, by the fields they use. The server fills them, `ui` words them.
// why-long: every view shape stands here, so a change of what the daemon sends is made in one place
import type { Readout } from './readout.ts';
import type { Ruling } from './rulings.ts';
import type { Shown } from './words.ts';

export type QuotaLeft = { remaining_pct: number; resets_at?: string; model?: string; unused_since?: string };

/** The user's decisions, the newest first. */
export type RulingsView = { rows: Ruling[] };

/** The list a card stands in: its one word (`CARD_WORD`). */
export type Holder = Shown;
export type DriveLine = { kind: string; repo?: string; tool?: string; subscription?: boolean };
export type DriveMeta = {
  mode: 'observe' | 'drive';
  effects: 'live' | 'shadow';
  tools: { id: string; label: string; subscription: boolean }[];
  ceiling: number;
  free_slots: number;
  estimate: { p25: number; p75: number; n: number } | null;
  lists: { will: DriveLine[]; will_not: DriveLine[] };
};
export type ProjectRow = { name: string; here: boolean; yours: number };
export type MetaView = {
  factory: { id: string; name: string };
  mode: 'observe' | 'drive';
  effects?: 'live' | 'shadow';
  /** Only when the factory has more than one project: all of them, `here` the one this view is of, `yours` what waits for the person there. */
  projects?: ProjectRow[];
  /**
   * Only on the page of one project: what its repositories have. What a project does not have is left out, not drawn as
   * unknown. `first`: it also has what names no repository (sites, monitors, service balances).
   */
  scope?: { first: boolean; github: boolean; test_site: boolean };
  /** The repository of a new card made on the page of a project. */
  new_repo?: string;
  /** Present only when the factory has a drive setup. */
  drive?: DriveMeta | null;
  machine: string;
  /** Where the user releases while Tiller cannot. */
  release_panel?: string;
  connected: { repos: { id: string; bases: string[] }[]; probes: { env: string; label: string }[]; monitors: string[] };
};
type FlowItem = { key: string; title: string; stage: { station: string; since: string }; holder: Holder; done: boolean; dropped: boolean; draft: boolean };
export type FlowLine = { id: string; name?: string; rule?: string; stations: { id: string; kind: string; name?: string; group?: string; env?: string; /** A release step: carries the batch, not items. */ release?: { source: string; branch?: string; env?: string } }[]; stage_groups: string[] };
export type FlowView = {
  line: FlowLine | null;
  lines?: FlowLine[];
  items: Record<string, FlowItem>;
  station_counts: Record<string, number>;
  group_counts: Record<string, number>;
  in_progress: number;
  done_today: Readout<number>;
  lead_time_median_min: Readout<number>;
  first_time_right_pct: Readout<number>;
};
export type SessionState = 'running' | 'waiting_machine' | 'waiting_you' | 'stalled' | 'ended' | 'unknown';
export type SessionRow = { id: string; tool: string; model?: string; machine: string; role: string; item?: string; last_progress: string; state: SessionState; /** Its tests run now. */ testing?: boolean; /** The coordinator: the card it acted on last, a short while ago. */ visits?: string };
export type SessionsView = { sessions: SessionRow[]; counts: Record<SessionState, number>; running: Readout<number> };
export type Money = { usd: number };
export type CostView = { total: Money; calls: number; today: Readout<number> };
export type Lamp = { name: string; ok: boolean };
export type EnvHealth = { name: string; role: string; label: string; ok: Readout<boolean>; version: Readout<string>; p95_ms: Readout<number>; failures_15m: Readout<number>; lamps: Lamp[]; cert_days?: Readout<number>; backup_age_h?: Readout<number> };
export type HealthView = {
  envs: EnvHealth[];
  uptime: Readout<{ pct: number; days: number[]; source: string }>;
  backups?: { target: string; label: string; age_h: Readout<number>; ok: Readout<boolean> }[];
  rows: { key: string; label: string; status: 'ok' | 'warn' | 'error' | 'unknown' }[];
  attention: { count: number; names: string[] };
};
export type ServiceRowStatus = 'ok' | 'warn' | 'error' | 'unknown';
export type ServiceRow = {
  key: string;
  label: string;
  kind: 'balance' | 'quota' | 'size' | 'check' | 'monitor';
  unit?: string;
  value: Readout<number>;
  limit?: Readout<number>;
  used_pct?: Readout<number>;
  burn_per_day?: Readout<number>;
  days_left?: Readout<number>;
  trend_24h?: Readout<number>;
  text?: string;
  status: ServiceRowStatus;
};
export type ServiceView = { id: string; label: string; status: ServiceRowStatus; rows: ServiceRow[]; polled_at: string; failed?: { code: string; last_ok_at?: string } };
export type ServicesView = { services: ServiceView[]; attention: { count: number; names: string[] }; next_changes: string[] };
export type DiskCard = { mount: string; used_pct: Readout<number>; size_gb: Readout<number>; free_gb: Readout<number> };
/** What a job on a machine does: it picks the machine room's picture. */
export type JobKind = 'test' | 'typecheck' | 'build' | 'deploy' | 'e2e' | 'lint' | 'other' | 'unknown';
export type MachineCard = {
  name: string;
  age_s: Readout<number>;
  freshness: 'fresh' | 'aged' | 'stale';
  /** The class the readouts age by: S10 for pushed samples, P30 for machines the daemon polls. */
  fresh?: 'S10' | 'P30';
  /** Set when the newest read of a polled machine failed: why. */
  unreachable?: { reason: string };
  uptime_s?: Readout<number>;
  load1: Readout<number>;
  cores: Readout<number>;
  cpu_pct: Readout<number>;
  mem_used_pct: Readout<number>;
  mem_avail_gb: Readout<number>;
  iowait_pct: Readout<number>;
  heavy?: Readout<{ used: number; total: number; queued?: number; /** What runs in which slot, and since when. */ jobs?: { slot: number; kind: JobKind; card?: string; repo?: string; since?: string }[]; /** The calls that wait for a slot, the longest wait first. */ waiting?: { kind: JobKind; card?: string; repo?: string; since?: string }[] }>;
  disks: DiskCard[];
  containers?: { group: string; up: Readout<number>; total: Readout<number>; down?: string[] }[];
  worst_disk: Readout<{ mount: string; used_pct: number }>;
};
export type Spark = { t: number; v: number }[];
export type MachinesView = { machines: MachineCard[]; local?: string; trends: { load1: Spark; mem_avail_gb: Spark; iowait_pct: Spark } };

/** GitHub through Tiller's gateway: the service's own remaining / limit and the cache hit rate (last hour). */
export type GatewayView = { remote: Readout<{ remaining: number; limit: number; reset_at: number }>; cache_hit_rate: Readout<number>; counted_last_hour: number; refused_last_hour: number; eas?: Readout<{ status: string; platform: string; profile?: string; completed_at?: string }> };

export type Waits = { for?: string; on?: string[]; at?: string; /** Its place in the queue, and the plan's reason for not taking it. */ place?: number; why?: string; /** Typed by hand on the old board; nothing can check it. */ hand?: string; script_failed?: true };
export type LastRun = { workflow: string; conclusion: string; branch: string; at: string; duration_s: number | null };
export type StationStats = { count: number; ai: number; you: number; wait_min: number; bottleneck: boolean; median_dwell_min: Readout<number>; items: { key: string; title: string; holder: Holder; age_min: number | null; wait?: { check_at: string; status: string; unmet: number }; waits?: Waits }[] };
export type ReleaseJourney = {
  sha: string | null;
  stages: { id: string; source: string; state: 'done' | 'running' | 'failed' | 'waiting' | 'idle' | 'not_connected' | 'unknown'; count: number; at?: string; run?: string }[];
  /** `verified` = accepted; `step` = the release step it stands at; `since` = its acceptance. */
  batch: { key: string; title: string; verified: boolean; station: string; step?: string; since?: string }[];
  outside: { key: string; title: string; station: string }[];
  gate?: { waiting: number; since?: string; held: number };
  production?: { sha: string; at: string; up: boolean };
  landed?: { sha: string; from: string; at: string; cards: string[] };
  /** The finished cards that went to production within a day: what the count at production is. */
  shipped?: { key: string; title: string; station: string }[];
  rolled_back?: { sha: string; from: string; at: string };
  deploy?: { run: string; state: 'running' | 'done' | 'failed'; at: string; ended?: string };
  pull?: { ref: string; at: string };
  versions?: Versions;
};
export type VersionCard = { key: string; title: string; kind?: 'fix' | 'new' };
/** The version line of the home pages (REQ-651): a version nobody saw is left out, which the page words as unknown. */
export type Versions = {
  /** Accepted changes go to production by themselves. */
  auto: boolean;
  /** With `auto`: the time of day production takes what the release branch holds. */
  production_at?: string;
  /** The names of the release branch and of the test branch. */
  names: { main: string; dev: string };
  production?: { sha: string; at?: string };
  main?: { sha: string; at?: string };
  test?: { sha: string; at?: string };
  dev?: { sha: string; at?: string };
  /** In the release branch, not in production yet. */
  tonight: VersionCard[];
  /** Accepted, not in the release branch yet. */
  ready: VersionCard[];
  verifying: VersionCard[];
  queued: VersionCard[];
};
export type WaitDot = { key: string; title: string; at: string; offset_h: number; group: 'hour' | 'today' | 'later'; on: { kind: string; ref?: string }; status: 'waiting' | 'overdue' | 'stuck' | 'failed'; unmet: number; last?: string; then?: string };
export type WaitsView = {
  count: number;
  dots: WaitDot[];
  later: WaitDot[];
  parked: { key: string; title: string; on: string[] }[];
  ci_running: { key: string; title: string; run: string; where: string; elapsed_min: number }[];
  outside: { key: string; title: string; person: string; asked?: string; check_at?: string; due: boolean }[];
  can_start: { key: string; title: string }[];
};

export type ReleaseStageKey = 'pr' | 'pr_ci' | 'merge' | 'trigger' | 'build' | 'rocket';
export type ReleaseRun = { id: string; mode: 'rehearsal' | 'live'; candidate: string; started_at: string; stages: { stage: ReleaseStageKey; state: 'waiting' | 'running' | 'ok' | 'failed'; at?: string; detail?: string }[]; outcome: 'running' | 'done' | 'failed'; failed_stage?: ReleaseStageKey; /** Tiller started it by itself. */ auto?: boolean };
export type ReleaseMerge = { candidate: string; at: string; auto: boolean; pr?: string; merge?: string };
export type AutoState = 'not_released' | 'releasing' | 'watching' | 'released' | 'rolling_back' | 'rolled_back' | 'rollback_failed' | 'failed';
export type ReleaseDay = { day: string; state: AutoState; why: string; items: string[]; candidate?: string };
export type GateBatch ={ sha: string; at: string; ok: boolean; held?: string; items: { key: string; title: string; verdict: 'ok' | 'not_verified' | 'no_item'; commit: string }[] };
export type TestDeployDecision = { action: 'deploy'; sha: string; items: string[] } | { action: 'hold'; reason: 'nothing_waiting' | 'verifier_present' | 'run_queued' | 'too_soon' | 'no_head' | 'not_green' | 'failed_before'; retry_at?: string };
export type ReleaseBlocker = { id: string; cards: string[] };
export type ReleasePipeline = {
  test_site: { decision: TestDeployDecision; overdue: { overdue: boolean; oldest_h: number; items: string[] }; waiting: { key: string; title: string; merged_at: string }[]; verifiable: string[]; last_deploy_at?: string; /** An image of the test site is being built now; a deploy runs now; what waits has passed its checks, so its image is built. */ building?: boolean; deploying?: boolean; built?: boolean };
  merge_held: Record<string, { pr: string; reasons: string[] }>;
  gate?: { pick?: { sha: string; base: string; commits: number; items: string[]; migrations: string[] }; batches: GateBatch[]; checks: { id: 'verified' | 'ci' | 'passphrase' | 'no_run' | 'new_content'; ok: boolean; text?: string }[]; can_start: boolean; /** Everything that stops a release from here now, with the cards behind it. Empty: it can go. */ blockers?: ReleaseBlocker[] };
  runs: ReleaseRun[];
  merges?: ReleaseMerge[];
  /** The release by itself, one line per day, the newest first. `taken_back`: the last one was, and a person releases next. `waits_click`: what waits cannot be undone, so a person releases it. */
  days?: ReleaseDay[];
  taken_back?: boolean;
  waits_click?: boolean;
  locked_until?: string;
};
export type E2eLast = { suite: 'e2e' | 'db'; run_id: string; branch: string; sha: string; finished: string; full: boolean; crashed: boolean; url?: string; counts?: { passed: number; failed: number; flaky: number; skipped: number }; failed: number; flaky: number };
export type E2eFix = 'working' | 'in_review' | 'asked' | 'would_start' | 'queued' | 'waiting_you';
export type E2eRow = { item: string; title: string; kind: 'fail' | 'flaky' | 'crash'; suite: 'e2e' | 'db'; test: string; nights: number; note: string; fix: E2eFix };
export type E2eView = { last: E2eLast[]; items: E2eRow[]; morning?: { day: string; effects: 'live' | 'shadow'; count: number; at: string } };
export type AlertRow = { id: string; code: string; sev: 'err' | 'warn' | 'info'; on: { kind: string; ref: string }; since: string; raised_at: string; text: string; fix?: string; state: 'lit' | 'acked' | 'overdue' | 'assigned' | 'asked'; decision?: string; ack?: { note: string; eta: string; at: string; by?: string; auto?: boolean }; escalations: number; ntfy?: boolean; owner: string; due: string; unacked_since?: string };
export type AlertsView = { alerts: AlertRow[]; unacked: number; oldest_unacked?: { id: string; code: string; ref: string; owner: string; due: string; min: number }; acked: number; assigned: number; next_assigned?: { id: string; code: string; ref: string; owner: string; due: string }; asked: number; lamps: Record<string, { color: 'red' | 'yellow' | 'blue'; n: number }>; patrol: { last_tick?: string; age_min?: number; stopped: boolean } };
export type GoalItem = { key: string; title: string; station: string; holder: Holder; priority?: string; line?: string; since?: string; usd?: number };
export type GoalTrend = { days: { day: string; n: number }[]; week: number; cycle_min: number | null; rework_pct: number | null; done: number; total: number; pct: number | null };
export type GoalRow = {
  key: string;
  title: string;
  done_when?: string;
  rank?: number;
  archived: boolean;
  status: 'active' | 'done' | 'archived';
  autofill: boolean;
  keep_open: boolean;
  group?: string;
  done_on?: string;
  total: number;
  done: number;
  to_release?: number;
  pct: number | null;
  chips: Partial<Record<Holder, number>>;
  in_work: { key: string; title: string }[];
  dispatchable: number;
  items: GoalItem[];
  usd?: number;
  eta?: string;
};
export type GoalGroup = { name: string; goals: { key: string; title: string; status: 'active' | 'done' | 'archived'; total: number; done: number; pct: number | null }[]; total: number; done: number; pct: number | null; working: number; waiting: number; other: number; goals_done: number };
export type ListId = Holder | 'all' | 'p0';
export type ListRow = { key: string; title: string; station: string; line: string; holder: Holder; priority?: string; type?: string; goal?: string; waits?: Waits };

export type TileId = 'concurrency' | 'idle_benches' | 'idle_minutes' | 'unacked_alerts' | 'skipped_steps' | 'disk_free_gb' | 'docker_cache_gb' | 'stale_temp_dirs' | 'ci_duration' | 'deploy_duration' | 'merge_to_live' | 'first_push_pass' | 'rework' | 'verify_first_pass' | 'throughput' | 'lead_time';
export type Tile = {
  id: TileId;
  unit: 'count' | 's' | 'min' | 'pct' | 'per_day' | 'gb';
  value: Readout<number>;
  target?: { op: '<=' | '>='; v: number };
  met: boolean | null;
  trend: { days: { day: string; v: number | null }[]; last7: number | null; prev7: number | null };
  levers: { kind: 'setting' | 'item'; code: string }[];
  worst: { ref: string; label: string; show: number; at: string }[];
};
export type DoneRow = { key: string; title: string; line: string; kind?: string; priority?: string; at: string; rounds: number };
export type DemoRoute = { key: string; title: string; line: string; session?: string; steps: { station: string; at: string }[] };
export type MetricsView = {
  tiles: Tile[];
  missing: TileId[];
  concurrency: { now: Readout<number>; peak_today: Readout<number>; ceiling: Readout<number>; hourly: Readout<number>[]; idle: Readout<number>; dispatchable: Readout<number> };
  throughput: { day: string; v: number }[];
  ai_online: Readout<{ working: number; waiting: number; coordinator: number }>;
  ai_hours: { today: Readout<number>; days: { day: string; h: number }[]; avg_concurrent: Readout<number>; best_day: Readout<{ day: string; h: number }>; coordinator_h: Readout<number> };
  engineer_days: Readout<number>;
  done_log: DoneRow[];
  routes: DemoRoute[];
};
export type DailyReport = {
  date: string;
  generated_at: string;
  done: { count: number; items: DoneRow[]; by_kind: Record<string, number>; by_line: Record<string, number> };
  sent_back: number;
  started: number;
  ai_hours: Readout<number>;
  engineer_days: Readout<number>;
  bottleneck: { line: string; station: string; minutes: number }[];
};

export type WrongCode = 'no_process' | 'process_unseen' | 'landed_unseen' | 'not_landed' | 'accepted_unseen' | 'done_unaccepted';
/** How right the shown states were, per day (REQ-516). null: nobody measured it. */
export type AccuracyView = {
  limit_min: number;
  /** When the next day is measured. */
  next_at: string;
  days: {
    day: string;
    hand: { n: number; old_board: number } | null;
    wrong: { n: number; rows: { card: string; code: WrongCode; shown: string; from: string; to?: string; min: number; alerted_min?: number }[] } | null;
    fixes: { n: number; tested: number; untested: string[] } | null;
    miss: { hand: boolean; wrong: boolean; fixes: boolean };
  }[];
};
export type CockpitView = {
  accuracy?: AccuracyView;
  metrics?: MetricsView;
  /** The needs-you queue (oldest first): decisions, items held by you, items waiting on a person. One list for the pill, rail, left nav and queue panel. */
  needs_you?: QueueRow[];
  /** `unread`: why GitHub cannot be read now (an error code, or `stale`); then `online` and `busy` say nothing. */
  runners: { rows: { name: string; host: string; online: boolean; busy: boolean; at: string; what?: JobKind; card?: string; since?: string; unread?: string }[]; online: Readout<number>; busy: Readout<number>; total: number };
  hosts: { name: string; runners: string[]; online: number; busy: number; at: string; unread?: string }[];
  /** `ci` and `release` are not there on the page of a project that runs no checks or releases nothing. */
  ci?: { running: Readout<number>; runs_today: Readout<number>; failed_today: Readout<number>; last: Partial<Record<'check' | 'deploy' | 'e2e' | 'other', LastRun>>; e2e_last?: Readout<LastRun> };
  tokens: {
    today: Readout<{ input: number; output: number; cache_read: number; cache_create: number; calls: number }>;
    out_per_s: Readout<number>;
    in_per_s: Readout<number>;
    cache_read_per_s: Readout<number>;
    codex_per_s: Readout<number>;
    cache_hit_pct: Readout<number>;
    series: { t: string; v: number }[];
  };
  overhead_pct: Readout<number>;
  overhead?: {
    usd_today: Readout<number>;
    tokens_today: Readout<number>;
    days7: { day: string; usd: number; tokens: number }[];
    /** Why, over the same 7 days, the most first. `turns`: the biggest ones, `ids` their calls in the transcript. */
    reasons: { why: string; tokens: number; pct: number; n: number; turns: { session: string; turn: string; at: string; tokens: number; calls: number; ids: string[] }[] }[];
    /** Of all tokens of the 7 days. */
    pct7: Readout<number>;
  };
  trend30?: { live: number[]; overhead: number[] };
  spend?: { today: Readout<number>; month: Readout<number>; frac?: number; days: { day: string; usd: number }[] };
  p0_open: Readout<number>;
  done_today: Readout<number>;
  done_yesterday: Readout<number>;
  lead_time_median_min: Readout<number>;
  first_time_right_pct: Readout<number>;
  in_progress: Readout<number>;
  lines: { id: string; cards: string[] }[];
  items: Record<string, { line: string; station: string; holder: Holder; title?: string; since?: string }>;
  nobody?: Readout<number>;
  stations?: Record<string, Record<string, StationStats>>;
  line_signs?: { id: string; name?: string; rule?: string }[];
  release_journey?: ReleaseJourney;
  step_sources?: Record<string, Record<string, { connected: boolean; setup?: string; env?: string }>>;
  dispatch?: { ceiling: number; running: number; free_benches: number; blocks: { kind: string; reading?: number; limit?: number; until?: string }[]; items: Record<string, { class: string; reason?: string }>; capabilities?: { tool: string; model?: string; need: string; status: 'can' | 'cannot' | 'unmeasured' | 'version_changed' }[]; why?: WhyNotMore; needs_done_when?: { item: string; title: string; since: string; draft: string; basis: string; policy: 'draft' | 'auto'; is_draft: true }[]; retry?: { item: string; round: number; runs: number; next: 'ready' | 'settling' | 'exhausted' | 'reported'; request: string; since: string; ready_at: string; how: string }[]; idle?: { minutes_24h: number | null; now?: { since: string; minutes: number; reason: 'not_started' | 'missing_done_when'; free: number; startable: number; needs_done_when: number; alert: boolean }; gate?: { open: boolean; since: string; minutes: number; kinds: string[]; detail: { kind: string; reading?: number; limit?: number; until?: string }[]; ended_at?: string; refill_s: number | null } }; intent?: { at: string; effects: 'live' | 'shadow'; outcome: string; picks: string[]; review: string[] } };
  places?: { id: string; kind: 'host' | 'cloud' | 'people'; on: boolean }[];
  waits?: WaitsView;
  release_pipeline?: ReleasePipeline;
  alerts?: AlertsView;
  e2e?: E2eView;
  group_counts: Record<string, number>;
  line_station_counts: Record<string, Record<string, number>>;
  goals: { rows: GoalRow[]; trend?: GoalTrend; groups?: GoalGroup[]; active: Readout<number>; unassigned: { total: number; open: number; items: GoalItem[] }; dispatchable?: { all: number; autofill: number } };
  lists: Record<ListId, ListRow[]>;
  release?: { commits: Readout<number>; items: Readout<number> };
  quota: Record<string, Readout<QuotaLeft>>;
};

export type TalkPost = { id: string; kind: 'message' | 'answer' | 'comment'; text: string; at: string; item?: string; by: string; replies: { text: string; at: string; by?: string }[]; unread: number; open: boolean; done?: { note: string; at: string } };
/** Talk with the coordinator (REQ-275, card 25). */
export type TalkView = { posts: TalkPost[]; unread: number; listener: { state: 'listening' | 'stopped' | 'silent' | 'never'; last_at?: string; age_s?: number }; banner: boolean; next_changes: string[] };

export const VIEWS = ['meta', 'flow', 'sessions', 'cost', 'health', 'services', 'machines', 'gateway', 'decisions', 'agents', 'patterns', 'cockpit', 'talk', 'rulings', 'check'] as const;

/** The check of every minute against the sources, and when each source was read last (REQ-573). */
export type CheckView = { at?: string; cards?: { card: string; says: string; from: string }[]; numbers?: { id: string; shown: number; counted: number; from: string }[]; sources: { id: string; at?: string; limit_s: number }[] };

export type Trust = 'reported' | 'observed' | 'authorized';
export type EvidenceRow = {
  id: string;
  claim: string;
  status: 'ok' | 'warn' | 'gap' | 'unknown';
  text: string;
  note?: string;
  as_of?: string;
  needs: Trust;
  has: Trust | null;
  source?: string;
  irreversible?: boolean;
  non_blocking?: boolean;
  close_with?: { command: 'rerun_checks' | 'assess_risk'; label: string };
};
export type Scenario = { id: string; situation: string; expected: string; actual?: string; pass?: boolean; version?: string };
export type Outcome = 'approve' | 'send_back' | 'defer' | 'answer' | 'done_by_user';
/** One decision record as the daemon builds it (T-022): the page renders it and sends back its revision and hash. */
export type Decision = {
  id: string;
  kind: 'accept' | 'release' | 'only_you' | 'answer' | 'playbook' | 'merge';
  factory: string;
  subject: string;
  title: string;
  round?: number;
  target?: { env: string; url?: string; route?: string };
  version?: string;
  /** Release: what production runs now, and the build identity of the candidate. */
  base?: string;
  build?: { kind: 'digest' | 'tree'; value: string };
  live_version?: Readout<string>;
  scope?: { items: string[]; changes?: { commit: string; title: string; attributed_to: { item: string } | { accepted_change: string } | 'none'; approved?: boolean; accepted_by?: string }[] };
  evidence: EvidenceRow[];
  scenarios?: Scenario[];
  question?: string;
  options?: string[];
  revision: number;
  decision_hash: string;
  raised_at: string;
  mode: 'live' | 'shadow';
  can_approve: boolean;
  blocked_by: string[];
  deferred_until?: string;
  resolved?: { outcome: Outcome; by: string; at: string; mode: 'live' | 'shadow' };
};
export type QueueRow = { id: string; kind: 'decision' | 'you' | 'outside'; item?: string; title: string; since: string };
export type DecisionsView = { open: Decision[]; deferred: Decision[]; /** A release that cannot go yet: not waiting for the person, still to be opened. */ held?: Decision[]; waiting: Readout<number>; oldest_raised_at?: string };

export type LinkKind = 'session' | 'branch' | 'pr';
export type ReviewRow = { kind: LinkKind; ref: string; label: string; last_seen: string; usd?: number; draft?: string; suggestion?: { item: string; why: string } };
export type AuditRow = { kind: LinkKind; ref: string; item?: string; label: string; answer?: { verdict: 'right' | 'wrong'; by: string; correct_item?: string } };
/** The links review (T-020). */
export type LinksView = {
  sessions: ReviewRow[];
  branches: ReviewRow[];
  prs: ReviewRow[];
  excluded: { sessions: number; branches: number; prs: number };
  items: { key: string; title: string }[];
  day: string;
  audit: AuditRow[];
};
/** `items`: the work of cards. `review`: the write-time reviews Tiller starts. `control`: turns that only steered the work; none are started since REQ-699. */
export type CostSummary = { total: Money; items: ({ item: string } & Money)[]; unattributed: { sessions: number } & Money; excluded?: { sessions: number } & Money; review?: { sessions: number } & Money; control?: { sessions: number } & Money };

export type AgentState = 'running' | 'waiting_machine' | 'stalled' | 'lost' | 'waiting_you';
export type AgentRow = { factory?: string; session?: string; attempt?: string; tool: string; tool_label: string; model?: string; machine: string; item?: string; title?: string; label?: string; role?: string; started?: string; step: { stage?: string; progress?: string }; last_progress?: string; state: AgentState; frozen?: { why: string; at: string }; own_only?: boolean; testing?: boolean };
export type DoneAgentRow = Pick<AgentRow, 'factory' | 'tool' | 'tool_label' | 'model' | 'machine' | 'item' | 'title' | 'label' | 'role'> & { session: string; stage?: string; started: string; ended: string; took_s: number; how: string };
export type ModelCount = { model?: string; running: number; live: number; done: number };
/** How the agents at work add up to the cards an AI works on: at_work = cards + shared - unseen + other + no_card. */
export type AtWorkSplit = { cards: number; no_card: number; shared: number; unseen: number; other: number; /** Coordinators at their benches, not in the number. */ lead?: number };
export type AgentsView = { tally: Record<AgentState, number> & { free: number | null }; at_work?: number; split?: AtWorkSplit; rows: AgentRow[]; done: DoneAgentRow[]; models: ModelCount[] };
export type TicketEvent = { at: string; round: number; kind: 'created' | 'dispatched' | 'asked' | 'branch' | 'turn' | 'cancel' | 'ended' | 'frozen' | 'confirmed' | 'stall' | 'question' | 'answered'; p: Record<string, unknown> };
export type ActionState = { enabled: boolean; why?: 'observe' | 'no_session' | 'running' | 'not_running' | 'tool_cannot' | 'no_other_tool' };
export type AcceptanceRow = { ok: boolean; kind: 'command' | 'agent' | 'human' | 'written' | 'typed'; text: string; cmd?: string; exit?: number; timed_out?: true; seconds?: number; commit?: string; dirty?: true; file?: string };
type Acceptance = { record?: { at: string; by: string; stale?: true; rows: AcceptanceRow[] }; approved?: { at: string; by: string }; skipped?: { at: string; by: string } };
export type TicketView = { decisions?: Ruling[]; acceptance?: Acceptance; key: string; title: string; now: AgentRow | null; stage?: string; goal?: string; events: TicketEvent[]; cost: { usd: number; by_tool: { tool: string; label: string; usd: number }[] }; actions: { ask: ActionState; cancel: ActionState; redo?: ActionState; confirm_stopped?: { attempt: string } }; mode: 'observe' | 'drive'; pattern?: { pattern: string; trial: boolean; reason: string; by: string }; fields?: { priority?: string; goal?: string; labels: string[]; depends_on: string[]; acceptance?: string }; track?: { steps: string[]; at: number; done: boolean }; wait?: { on: { kind: string; ref?: string; at?: string }; check_at: string; status: string; unmet: number; note?: string }; why?: { code: string; round: number; waits?: Waits; person?: string; /** What a timed wait is on, when that is no time. */ on?: string } };
/** Why benches stay empty (the daemon's reading; the page only words it). */
export type BenchCause = { code: string; n: number; items: string[]; setting?: string; reading?: number; limit?: number; until?: string };
export type WhyNotMore = { code: 'cap' | 'held' | 'starting' | 'nocard'; free: number; ceiling: number; running: number; startable: number; causes: BenchCause[]; since?: string; minutes?: number; fault: boolean };
export type PatternRow = { pattern: string; cards: number; done: number; usd: number; usd_per_done: number | null; first_pass: number | null; rework_rounds: number; hours_to_merge: number | null; trial_share: number };
export type PatternsView = { rows: PatternRow[] };
