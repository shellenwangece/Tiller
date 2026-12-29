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
export type Next = { card: string; role: Role; /** Why the dispatcher does not start it now. */ why?: Refusal; /** What holds it until somebody changes something (settings, worktree, `drive.only`); said also while the dispatcher tries again. */ refused?: string; /** A worker of it ended within the rest time: it is on its way, whatever else is said of it. */ just_ended?: true };
/** Refusals that are over by themselves at the next look: they hold no card. */
const PASSING = new Set(['not_known', 'not_queued', 'log_behind', 'withheld']);
/** A refusal without the passing ones: what `Attempts.refusal` tells. */
export const unpassing = (code: string | undefined): string | undefined => (code && !PASSING.has(code) ? code : undefined);
/** A refusal that holds the card. A full tool is a full place: the card waits its turn like any other. */
const holding = (code: string | undefined): string | undefined => (code === 'tool_full' ? undefined : unpassing(code));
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
  /** For somebody else than Tiller (`tiller stop-gate`): observe mode and the tools' sessions do not hold them. */
  by_hand: number;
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
  const limited = log.derived('limited', ['lease_end'], () => log.all(`SELECT at FROM event WHERE kind = 'lease_end' AND data ->> 'why' GLOB 'limit: *' ORDER BY pos`).map((e) => String(e.at)));
  const from = new Date(Date.parse(now) - LIMIT_PAUSE_MS).toISOString();
  const paused = limited.findLast((at) => at >= from && at <= now);
  if (paused) blocks.push({ kind: 'rate_limited', until: new Date(Date.parse(paused) + LIMIT_PAUSE_MS).toISOString() });
  blocks.push(...lowQuota(log, s, now));
  const unleased = [...new Set(going)].filter((card) => !log.one('SELECT 1 AS yes FROM lease WHERE card = ? AND end_pos IS NULL', card));
  const seats = seatsFree(log, s);
  const empty = Math.max(0, Math.min(ceiling - running, seats));
  const open = (n: number): number => (blocks.length ? 0 : Math.max(0, n - unleased.length));
  const by_hand = blocks.some((b) => b.kind !== 'observe') ? 0 : Math.max(0, ceiling - running);
  return { mode, ceiling, running, blocks, going: unleased, seats, empty, free: open(empty), places: open(ceiling - running), by_hand };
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
  const ended = log.derived('ended', ['lease', 'lease_end'], () => new Map(log.all(`SELECT l.card, max(l.end_at) AS at FROM lease l JOIN event e ON e.pos = l.end_pos WHERE coalesce(e.data ->> 'why', '') <> ? GROUP BY l.card`, NEVER_STARTED).map((r) => [String(r.card), Date.parse(String(r.at))])));
  const only = s.drive.only;
  // while something urgent is open, the nightly test cards leave it the machines (user, 2026-12-28)
  const urgent = !!log.one(`SELECT 1 AS x FROM field f JOIN card c ON c.card = f.card WHERE f.name = 'priority' AND f.value = 'P0' AND c.state NOT IN ('done', 'to_release', 'dropped') LIMIT 1`);
  return log.kept('SELECT card, role FROM queue').map((q) => {
    const [card, role] = [String(q.card), q.role as Role];
    // an end that lies ahead was stored before the clock was set back: it holds nobody
    const end = ended.get(card) ?? 0;
    const justEnded = end <= at && at - end < rest;
    const rests = justEnded || !!f.tried?.(card);
    const outside = !!only && !only.includes(card);
    const yields = urgent && card.startsWith('E2E-');
    const missing = outside ? undefined : yields ? { code: 'yields', step: 'a P0 card is open: nightly test cards wait' } : f.lacks?.(card, role);
    const why = outside ? { code: 'not_in_only', step: 'drive.only names other cards' } : (missing ?? (rests ? (f.refusals?.get(card) ?? { code: 'rests', step: 'it starts again within a minute' }) : undefined));
    const refused = outside ? 'not_in_only' : yields ? 'yields' : holding((missing ?? f.refusals?.get(card))?.code);
    return { card, role, ...(why ? { why } : {}), ...(refused ? { refused } : {}), ...(justEnded ? { just_ended: true as const } : {}) };
  });
}

/** Could it be given to a worker, places and what stops everybody aside? */
const couldStart = (n: Next): boolean => !n.refused && !n.just_ended;
/**
 * The cards that could start now, places aside: what every page calls ready and the alerts count. None while something stops
 * every start (observe, memory, disk, quota).
 */
export const startable = (board: Board): Next[] => (board.room().blocks.length ? [] : board.next().filter(couldStart));
/** The cards that no worker can be started on until somebody changes something, each with why. */
export const refusedBy = (board: Board): Map<string, string> => new Map(board.next().flatMap((n) => (n.refused ? [[n.card, n.refused] as const] : [])));
/** For `tiller stop-gate`: what somebody else than Tiller may start by hand. Tiller's own settings and limits do not hold them. */
export const byHand = (board: Board): Next[] => board.next().filter((n) => n.role === 'build');

type BoardEnv = Pick<Env, 'log' | 'settings'> & { attempts?: Partial<Pick<Attempts, 'underWay' | 'board' | 'refusal'>> };
export function boardOf({ log, settings, attempts }: BoardEnv): Board {
  const now = (): string => String(log.one('SELECT now() AS at')?.at);
  const lacks = (card: string, role: Role): Refusal | undefined => {
    const code = attempts?.refusal?.(card, role);
    return code ? { code, step: '' } : undefined;
  };
  return attempts?.board ?? { room: () => roomFor(log, settings, undefined, now(), attempts?.underWay?.() ?? []), next: () => queueFor(log, settings, now(), { lacks }) };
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
  // with a reason not to start (quota, memory, disk) no place is free, here as on the pages
  const free = room.blocks.length ? 0 : Math.max(0, room.empty - going.length);
  // a card that rests for a minute is on its way: nobody could start it
  const ready = startable(board).filter((n) => !going.includes(n.card)).length;
  const drives = effects.mode === 'live' && room.mode === 'drive' && !settings.drive.only;
  const open = drives && free > 0;
  const lines = open && !ready ? needsLine(log).length : 0;
  return { idle: open && ready > 0, free, ready, ...(lines ? { lines } : {}) };
}
