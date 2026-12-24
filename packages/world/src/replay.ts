// The worker-route demo (REQ-281, card 34): a finished item's real route, station by station, replayed in a few seconds.
// Pure: a plan from the steps (station, time of entry), and the frame at a given time of the replay. The page moves one
// parcel along the plan; nothing here draws.
export type ReplayStep = { station: string; at: string };
export type ReplayFrame = { station: string; from_ms: number; to_ms: number; /** Real minutes the item stood here (null for the last step). */ real_min: number | null };
export type ReplayPlan = { frames: ReplayFrame[]; total_ms: number };

const MIN_MS = 900;
const MAX_MS = 2600;

/** Steps the line knows, in order, each lasting longer the longer the item really stood there (square-root scaled, 0.9 to 2.6 s). */
export function planReplay(steps: ReplayStep[], known: (station: string) => boolean = () => true): ReplayPlan {
  const use = steps.filter((s) => known(s.station));
  const real = use.map((s, i) => (use[i + 1] ? Math.max(0, (Date.parse(use[i + 1]!.at.slice(0, 24)) - Date.parse(s.at.slice(0, 24))) / 60_000) : null));
  const frames: ReplayFrame[] = [];
  let t = 0;
  use.forEach((s, i) => {
    const r = real[i] ?? null;
    const d = r === null ? MIN_MS * 1.5 : Math.min(MAX_MS, MIN_MS + Math.sqrt(r) * 90);
    frames.push({ station: s.station, from_ms: t, to_ms: t + d, real_min: r === null ? null : Math.round(r) });
    t += d;
  });
  return { frames, total_ms: t };
}

/** The frame the replay shows `ms` after it started; `done` once it has passed the last one. */
export function frameAt(plan: ReplayPlan, ms: number): { index: number; frame: ReplayFrame | undefined; done: boolean } {
  const i = plan.frames.findIndex((f) => ms >= f.from_ms && ms < f.to_ms);
  if (i < 0) return { index: plan.frames.length - 1, frame: plan.frames.at(-1), done: ms >= plan.total_ms };
  return { index: i, frame: plan.frames[i], done: false };
}
