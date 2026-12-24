// How many may work now, and why no more. Read anew at every round, so a change in the settings needs no restart.
import { statfsSync } from 'node:fs';
import { quotaRef, type Log, type QuotaValue, type Settings } from '../contract/ports.ts';

const GB = 2 ** 30;
/** Starts stop when this much of a plan is left, so that who works now can finish. */
const QUOTA_FLOOR_PCT = 5;
/** After a run that ended on a limit of the plan: nobody starts for so long, whatever the last reading of the quota says. */
const LIMIT_PAUSE_MS = 15 * 60_000;

/** 0 when the folder is not there, or nearly out of file entries: then no worktree fits, however many bytes are free. */
export function freeGb(path: string): number {
  try {
    const s = statfsSync(path);
    if (s.files > 0 && s.ffree < s.files / 100) return 0;
    return (s.bavail * s.bsize) / GB;
  } catch {
    return 0;
  }
}

export type Machine = { mem_gb: number; disk_gb: number };
type Block = { kind: string; reading?: number; limit?: number; until?: string };
export type Room = { mode: 'observe' | 'drive'; ceiling: number; running: number; free: number; blocks: Block[] };

const setting = (log: Log, name: string): unknown => log.latest('setting', { ref: name })?.data.value;
export const modeOf = (log: Log, s: Settings): 'observe' | 'drive' => {
  const said = setting(log, 'mode');
  return said === 'drive' || said === 'observe' ? said : s.drive.mode;
};
/** What a person set on the page wins over the file. */
const ceilingOf = (log: Log, s: Settings): number => {
  const said = setting(log, 'ceiling');
  return typeof said === 'number' ? said : s.drive.ceiling;
};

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

export function roomFor(log: Log, s: Settings, machine: Machine, now: string): Room {
  const mode = modeOf(log, s);
  const ceiling = ceilingOf(log, s);
  const running = Number(log.one(`SELECT count(*) AS n FROM lease WHERE end_pos IS NULL AND role <> 'person'`)?.n);
  const blocks: Block[] = [];
  if (mode === 'observe') blocks.push({ kind: 'observe' });
  if (machine.mem_gb < s.drive.min_mem_gb) blocks.push({ kind: 'machine_busy', reading: machine.mem_gb, limit: s.drive.min_mem_gb });
  if (machine.disk_gb < s.drive.min_disk_gb) blocks.push({ kind: 'disk_low', reading: machine.disk_gb, limit: s.drive.min_disk_gb });
  const paused = log.events('lease_end', { since: new Date(Date.parse(now) - LIMIT_PAUSE_MS).toISOString() }).filter((e) => e.at <= now && e.data.why?.startsWith('limit: ')).at(-1);
  if (paused) blocks.push({ kind: 'rate_limited', until: new Date(Date.parse(paused.at) + LIMIT_PAUSE_MS).toISOString() });
  blocks.push(...lowQuota(log, s, now));
  return { mode, ceiling, running, free: blocks.length ? 0 : Math.max(0, ceiling - running), blocks };
}
