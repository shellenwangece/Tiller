// Who may start, how many, and why not: one calculation (REQ-707). The dispatcher starts from it, the pages draw it and the
// alerts judge by it. It reads the log and what is handed in (the machine, the starts under way); it keeps nothing.
import { needsLine } from './done-when.ts';
import { NEVER_STARTED, quotaRef, ROOM_REF, type Attempts, type Env, type Log, type QuotaValue, type RoomValue, type Settings } from '../contract/ports.ts';

/** Starts stop when this much of a plan is left, so that who works now can finish. */
const QUOTA_FLOOR_PCT = 5;
/** After a run that ended on a limit of the plan: nobody starts for so long, whatever the last reading of the quota says. */
const LIMIT_PAUSE_MS = 15 * 60_000;
/** After an end or a refused start the card rests, so that what it left arrives first and the place goes to the next one. */
export const REST_MS = 60_000;

export type Role = 'build' | 'verify';
export type Machine = { mem_gb: number; disk_gb: number };
type Block ={ kind: string; reading?: number; limit?: number; until?: string };
export type Refusal = { code: string; step: string };
export type Next = { card: string; role: Role; why?: Refusal; /** A worker of it ended within the rest time: it is on its way, whatever else is said of it. */ just_ended?: true };
export type Room = {
  mode: 'observe' | 'drive'; ceiling: number; running: number; blocks: Block[];
  /** Cards whose start is under way and has no lease yet. */
  going: string[];
  /** Sessions the tools can still take. */
  seats: number;
  /** Places under the ceiling that a tool has a session for, starts under way not taken off. */
  empty: number;
  /** A card can start in so many now: what the pages call free. */
  free: number;
  /** The dispatcher's places: under the ceiling and not held. A check by a script takes no session of a tool. */
  places: number;
};
/** The one answer to "who may start". `Attempts.board` has it with what only the running dispatcher knows. */
export type Board = { room(): Room; next(): Next[] };

const setting = (log: Log, name: string): unknown => log.latest('setting', { ref: name })?.data.value;
export const modeOf = (log: Log, s: Settings): 'observe' | 'drive' => {
  const said = setting(log, 'mode');
  return said === 'drive' || said === 'observe' ? said : s.drive.mode;
};
/** What a person set on the page wins over the file. */
export const ceilingOf = (log: Log, s: Settings): number => {
  const said = setting(log, 'ceiling');
  return typeof said === 'number' ? said : s.drive.ceiling;
};

/** Sessions the tools can still take: a place under the ceiling that no tool has a session for is not a free one. */
export function seatsFree(log: Log, s: Settings): number {
  // settings that name no tool set no limit of their own: the ready cards then say what is missing
  if (!s.tools.length) return Number.POSITIVE_INFINITY;
  const busy = log.all(`SELECT e.data ->> 'tool' AS tool FROM lease l JOIN event e ON e.pos = l.pos WHERE l.end_pos IS NULL AND l.role <> 'person'`);
  return s.tools.reduce((n, t) => n + Math.max(0, t.at_once - busy.filter((b) => b.tool === t.id).length), 0);
}

/** Windows of a plan with too little left. A quota nobody could read is not known, and that is not "low". */
function lowQuota(log: Log, s: Settings, now: string): Block[] {
  return s.tools.flatMap((t) =>
    ['5h', 'week'].flatMap((w) => {
      const r = log.latest('reading', { ref: quotaRef(t.id, w) });
      const q = r?.data.value as QuotaValue | undefined;
      if (!r?.data.ok || !q || q.remaining_pct > QUOTA_FLOOR_PCT || (q.resets_at !== undefined && q.resets_at <= now)) return [];
      return [{ kind: 'usage_floor', reading: q.remaining_pct, limit: QUOTA_FLOOR_PCT, ...(q.resets_at ? { until: q.resets_at } : {}) }];
    }),
  );
}

/** Without a look at the machine (no dispatcher here): what the dispatcher stored of it last. */
function machineBlocks(log: Log, s: Settings, machine: Machine | undefined): Block[] {
  if (!machine) return ((log.latest('reading', { ref: ROOM_REF })?.data.value as RoomValue | undefined)?.blocks ?? []).filter((b) => b.kind === 'machine_busy' || b.kind === 'disk_low');
  return [
    ...(machine.mem_gb < s.drive.min_mem_gb ? [{ kind: 'machine_busy', reading: machine.mem_gb, limit: s.drive.min_mem_gb }] : []),
    ...(machine.disk_gb < s.drive.min_disk_gb ? [{ kind: 'disk_low', reading: machine.disk_gb, limit: s.drive.min_disk_gb }] : []),
  ];
}

export function roomFor(log: Log, s: Settings, machine: Machine | undefined, now: string, going: readonly string[] = []): Room {
  const mode = modeOf(log, s);
  const ceiling = ceilingOf(log, s);
  const running = Number(log.one(`SELECT count(*) AS n FROM lease WHERE end_pos IS NULL AND role <> 'person'`)?.n);
  const blocks: Block[] = [...(mode === 'observe' ? [{ kind: 'observe' }] : []), ...machineBlocks(log, s, machine)];
  const paused = log.events('lease_end', { since: new Date(Date.parse(now) - LIMIT_PAUSE_MS).toISOString() }).filter((e) => e.at <= now && e.data.why?.startsWith('limit: ')).at(-1);
  if (paused) blocks.push({ kind: 'rate_limited', until: new Date(Date.parse(paused.at) + LIMIT_PAUSE_MS).toISOString() });
  blocks.push(...lowQuota(log, s, now));
  const unleased = [...new Set(going)].filter((card) => !log.one('SELECT 1 AS yes FROM lease WHERE card = ? AND end_pos IS NULL', card));
  const seats = seatsFree(log, s);
  const empty = Math.max(0, Math.min(ceiling - running, seats));
  const open = (n: number): number => (blocks.length ? 0 : Math.max(0, n - unleased.length));
  return { mode, ceiling, running, blocks, going: unleased, seats, empty, free: open(empty), places: open(ceiling - running) };
}

export type QueueFacts = {
  lacks?: (card: string, role: Role) => Refusal | undefined;
  /** Why a card did not start when it was last tried. */
  refusals?: ReadonlyMap<string, Refusal>;
  /** A start of it failed within the rest time. */
  tried?: (card: string) => boolean;
  rest_ms?: number;
};

/** The queue in its order, each with what keeps it from starting. */
export function queueFor(log: Log, s: Settings, now: string, f: QueueFacts = {}): Next[] {
  const at = Date.parse(now);
  const rest = f.rest_ms ?? REST_MS;
  const ended = new Map(log.all(`SELECT l.card, max(l.end_at) AS at FROM lease l JOIN event e ON e.pos = l.end_pos WHERE coalesce(e.data ->> 'why', '') <> ? GROUP BY l.card`, NEVER_STARTED).map((r) => [r.card, Date.parse(String(r.at))]));
  const only = s.drive.only;
  return log.all('SELECT card, role FROM queue').map((q) => {
    const [card, role] = [String(q.card), q.role as Role];
    // an end that lies ahead was stored before the clock was set back: it holds nobody
    const end = ended.get(card) ?? 0;
    const justEnded = end <= at && at - end < rest;
    const rests = justEnded || !!f.tried?.(card);
    const why = only && !only.includes(card) ? { code: 'not_in_only', step: 'drive.only names other cards' } : (f.lacks?.(card, role) ?? (rests ? (f.refusals?.get(card) ?? { code: 'rests', step: 'it starts again within a minute' }) : undefined));
    return { card, role, ...(why ? { why } : {}), ...(justEnded ? { just_ended: true as const } : {}) };
  });
}

type BoardEnv = Pick<Env, 'log' | 'settings'> & { attempts?: Partial<Pick<Attempts, 'underWay' | 'board'>> };
export function boardOf({ log, settings, attempts }: BoardEnv): Board {
  const now = (): string => String(log.one('SELECT now() AS at')?.at);
  return attempts?.board ?? { room: () => roomFor(log, settings, undefined, now(), attempts?.underWay?.() ?? []), next: () => queueFor(log, settings, now()) };
}

/** `lines`: nothing is ready, and so many cards lack only the line that says when they are done. No alert, but not a busy factory either. */
export type Idle = { idle: boolean; free: number; ready: number; lines?: number };
/**
 * Is there a free place and ready work, and nobody starts? One rule for the alert, the efficiency page and the history of it.
 * A place that a start is under way for is not an empty one. `goingIsFree`: for the alerts, which measure how long nobody
 * started: a start that never comes to a lease must not reset that time.
 */
export function idleNow(env: BoardEnv & Pick<Env, 'effects'>, { goingIsFree = false }: { goingIsFree?: boolean } = {}): Idle {
  const { log, settings, effects } = env;
  const board = boardOf(env);
  const room = board.room();
  // a start older than a minute that has no lease does not fill its place here (Attempts.underWay)
  const going = goingIsFree ? [] : (env.attempts?.underWay?.() ?? room.going);
  const free = Math.max(0, room.empty - going.length);
  // a card that rests for a minute is on its way: nobody could start it
  const ready = board.next().filter((n) => !n.just_ended && !going.includes(n.card)).length;
  const drives = effects.mode === 'live' && room.mode === 'drive' && !settings.drive.only;
  // with a reason not to start (quota, memory, disk) a free place is no fault
  const open = drives && free > 0 && !room.blocks.length;
  const lines = open && !ready ? needsLine(log).length : 0;
  return { idle: open && ready > 0, free, ready, ...(lines ? { lines } : {}) };
}
