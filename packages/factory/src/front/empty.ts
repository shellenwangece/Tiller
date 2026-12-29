// Every shape with nothing in it: what a page gets of a view whose part has not answered yet, or fails. Not known is
// `unknown` and never 0.
import type { Shapes } from '../contract/shapes.ts';

const no = { unknown: 'no_data_yet' } as const;
const holders = { ai: [], machine: [], queued: [], step: [], parked: [], you: [], outside: [], none: [] };

export const EMPTY: Shapes = {
  meta: { factory: { id: '', name: '' }, mode: 'observe', effects: 'shadow', drive: null, machine: '', connected: { repos: [], probes: [], monitors: [] } },
  flow: { line: null, lines: [], items: {}, station_counts: {}, group_counts: {}, in_progress: 0, done_today: no, lead_time_median_min: no, first_time_right_pct: no },
  sessions: { sessions: [], counts: { running: 0, waiting_machine: 0, waiting_you: 0, stalled: 0, ended: 0, unknown: 0 }, running: no },
  cost: { total: { usd: 0 }, calls: 0, today: no, items: [], unattributed: { sessions: 0, usd: 0 } },
  health: { envs: [], uptime: no, backups: [], rows: [], attention: { count: 0, names: [] } },
  services: { services: [], attention: { count: 0, names: [] }, next_changes: [] },
  machines: { machines: [], trends: { load1: [], mem_avail_gb: [], iowait_pct: [] } },
  gateway: { remote: no, cache_hit_rate: no, counted_last_hour: 0, refused_last_hour: 0 },
  decisions: { open: [], deferred: [], waiting: no },
  agents: { tally: { running: 0, waiting_machine: 0, stalled: 0, lost: 0, waiting_you: 0, free: null }, rows: [], done: [], models: [] },
  patterns: { rows: [] },
  talk: { posts: [], unread: 0, listener: { state: 'never' }, banner: true, next_changes: [] },
  rulings: { rows: [] },
  check: { sources: [] },
  links: { sessions: [], branches: [], prs: [], excluded: { sessions: 0, branches: 0, prs: 0 }, items: [], day: '', audit: [] },
  ro: {
    factory: '', at: '', needs: [], alerts: [], workers: [], main: '', lines: [], items: [], backlog: [], cards: {}, goals: [], groups: [], done: [], trends: [], days: [], quota: [], certs: [], backups: [], machines: [], targets: [], lamps: [],
    counts: { in_progress: null, ai_cards: null, done_today: null, done_yesterday: null, waiting_for_you: null, waits: null, agents_running: null, benches: null, alerts_open: null, alerts_assigned: null, alerts_acked: null, p0_open: null, per_day: null, lead_min: null, first_right_pct: null },
    records: { streak: 0, clean_run: 0, total: 0, next: 1, steps: [], avg: null, rank: null },
    patrol: { stopped: false },
    release: { ahead: null, envs: [], runs: [], ci_running: null, steps: [] },
    runners: { online: null, busy: null, total: 0, rows: [] },
  },
  'cockpit.items': {}, 'cockpit.lines': [], 'cockpit.stations': {}, 'cockpit.line_signs': [], 'cockpit.group_counts': {}, 'cockpit.line_station_counts': {}, 'cockpit.step_sources': {},
  'cockpit.lists': { ...holders, ci: [], merge: [], deploy: [], ship: [], stuck: [], backlog: [], release: [], done: [], all: [], p0: [] },
  'cockpit.goals': { rows: [], active: no, unassigned: { total: 0, open: 0, items: [] } },
  'cockpit.alerts': { alerts: [], unacked: 0, acked: 0, assigned: 0, asked: 0, lamps: {}, patrol: { stopped: false } },
  'cockpit.waits': { count: 0, dots: [], later: [], parked: [], ci_running: [], outside: [], can_start: [] },
  'cockpit.nobody': no, 'cockpit.p0_open': no, 'cockpit.in_progress': no, 'cockpit.done_today': no, 'cockpit.done_yesterday': no, 'cockpit.lead_time_median_min': no, 'cockpit.first_time_right_pct': no,
  'cockpit.metrics': undefined, 'cockpit.dispatch': undefined, 'cockpit.needs_you': [],
  'cockpit.runners': { rows: [], online: no, busy: no, total: 0 },
  'cockpit.hosts': [], 'cockpit.places': [],
  'cockpit.ci': { running: no, runs_today: no, failed_today: no, last: {}, e2e_last: no },
  'cockpit.tokens': { today: no, out_per_s: no, in_per_s: no, cache_read_per_s: no, codex_per_s: no, cache_hit_pct: no, series: [] },
  'cockpit.overhead_pct': no, 'cockpit.overhead': undefined, 'cockpit.trend30': undefined, 'cockpit.spend': undefined, 'cockpit.quota': {},
  'cockpit.release': { commits: no, items: no }, 'cockpit.release_journey': undefined, 'cockpit.release_pipeline': undefined, 'cockpit.e2e': undefined,
};
