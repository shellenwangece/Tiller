// The read-only copy's view (REQ-275, REQ-537): the fields packages/daemon/src/readonly-view.ts lets out, nothing else.
import type { AtWorkSplit, JobKind, Versions } from './views.ts';

export type RoItem ={ key: string; title: string; line: string; station: string; holder: string; priority?: string; since?: string; waits?: { for?: string; on?: string[]; at?: string; words?: string } };
export type RoNeed = { kind: string; key?: string; title?: string; since?: string; ask?: string; options?: string[]; alert?: { code: string; on: string }; release?: { env: string; changes: number } };
export type RoGoal = { key: string; title: string; done: number; total: number; pct: number | null; ai: number; you: number; group?: string; eta?: string; when?: string; over?: boolean; on?: string; cards: string[] };
export type RoGroup = { name: string; goals: string[]; done: number; total: number; pct: number | null; working: number; waiting: number };
/** t title, x the long title, l line, s station, h holder, p priority, y type, g goal, v what makes it done, b work began, d done, r rounds, q pull requests, w stations entered. */
export type RoCard = { t: string; x?: string; l: string; s: string; h: string; p?: string; y?: string; g?: string; v?: string[]; b?: string; d?: string; r?: number; q?: number[]; w?: [string, string][] };
export type RoWorker = { cards: string[]; title?: string; model?: string; /** Which tool runs it, and whether it checks another's work. */ tool?: string; testing?: boolean; review?: boolean; stage?: string; since?: string; state: string; lead?: boolean };
export type RoMachine = { name: string; fresh: string; cpu: number | null; mem: number | null; io: number | null; heavy?: { used: number; total: number; queued?: number; jobs?: { slot: number; kind: JobKind; card?: string; since?: string }[]; waiting?: { kind: JobKind; card?: string; since?: string }[] }; /** AIs at work on it now. */ ai?: number; disks: { name: string; pct: number | null; free: number | null }[] };
export type RoView = {
  factory: string;
  /** As in `meta`: only with more than one project. */
  projects?: { name: string; here: boolean; yours: number }[];
  at: string;
  counts: Record<'in_progress' | 'ai_cards' | 'done_today' | 'done_yesterday' | 'waiting_for_you' | 'waits' | 'agents_running' | 'benches' | 'alerts_open' | 'alerts_assigned' | 'alerts_acked' |'p0_open' | 'per_day' | 'lead_min' | 'first_right_pct', number | null>;
  /** How `counts.agents_running` adds up to the cards an AI works on, as the pages have it. */
  split?: AtWorkSplit;
  needs: RoNeed[];
  alerts: { code: string; on: string; sev: string; state: string; since?: string }[];
  workers: RoWorker[];
  main: string;
  lines: { id: string; name: string; /** Every card that stands on the line: its number on the plant and the board. */ cards: string[]; stations: { id: string; name: string; count: number; kind: string; release?: string; state?: string; off?: boolean; /** The finished cards its number counts, where no open card says so: at the last station and at production. */ cards?: string[] }[] }[];
  items: RoItem[];
  backlog: string[];
  cards: Record<string, RoCard>;
  goals: RoGoal[];
  groups: RoGroup[];
  done: { key: string; title: string; at: string }[];
  /** The version line (REQ-651); none without a release. */
  versions?: Versions;
  records: { best_day?: { day: string; n: number }; streak: number; fastest?: { key: string; min: number }; clean_run: number; total: number; next: number; steps: { n: number; at: string }[]; avg: number | null; rank: number | null };
  trends: { id: string; points: number[]; from?: string; to?: string }[];
  patrol: { last?: string; stopped: boolean };
  days: { day: string; n: number }[];
  release: { ahead: number | null; envs: { name: string; role: string; label: string; status: string; version?: string; ms: number | null }[]; runs: { id: string; ok: boolean; at: string }[]; ci_running: number | null; /** The next deploy of the test site (room/test-site.ts). */ test?: { building?: boolean; deploying?: boolean; built?: boolean; reason?: string; waiting: number }; /** Accepted cards that wait for a release, since when, and the ones held back; the steps after the gate; the last landing (REQ-570). */ gate?: { waiting: number; held: number; since?: string; web?: { waiting: number; since?: string }; phone?: { waiting: number; since?: string } }; steps: { id: string; name: string; state: string; at?: string }[]; landed?: { version: string; at: string; cards: number } };
  quota: { id: string; left: number | null; model?: string; at?: string; resets_at?: string; unused_since?: string }[];
  runners: { online: number | null; busy: number | null; total: number; rows: { name: string; host: string; online: boolean; busy: boolean; at?: string; what?: JobKind; card?: string; since?: string; unread?: string }[] };
  certs: { env: string; days: number | null }[];
  backups: { name: string; env?: string; at?: string; ok: boolean | null }[];
  machines: RoMachine[];
  targets: { id: string; unit: string; v: number; met: boolean }[];
  lamps: { label: string; status: string; kind?: string }[];
};
