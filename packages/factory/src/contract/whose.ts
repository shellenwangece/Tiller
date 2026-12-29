// Whose a session of an agent is when nobody said it: the card of the lease it worked under. The money (`outside`) and the
// links page (`state`) both ask here, so that they cannot disagree.
export type LeaseRow = { card: string; ref: string; at: string; role: string; folder: string | null };
/** The leases as `cardOfSession` takes them, the oldest first. */
export const LEASES_SQL = `SELECT card, ref, at, data ->> 'role' AS role, data ->> 'worktree' AS folder FROM event WHERE kind = 'lease' ORDER BY pos`;

/** By the name of the agent, or by the folder the lease was given: the newest lease before the session began, else the first one. */
export function cardOfSession(leases: LeaseRow[]): (ref: string, cwd: string, began: string) => string | undefined {
  // an agent of the coordinator verifies many cards in one session: its money is no single card's
  const agents = new Map(leases.filter((l) => l.role === 'build' && l.ref.startsWith('agent:')).map((l) => [l.ref.slice(6), l.card]));
  // by folder, each with its place in the order: thousands of sessions are looked up among thousands of leases
  const placed = new Map<string, { l: LeaseRow; i: number }[]>();
  leases.forEach((l, i) => {
    if (!l.folder) return;
    const same = placed.get(l.folder);
    if (same) same.push({ l, i });
    else placed.set(l.folder, [{ l, i }]);
  });
  return (ref, cwd, began) => {
    const agent = agents.get(ref.slice(ref.lastIndexOf('/') + 1));
    if (agent !== undefined) return agent;
    // the folder itself and those it lies in
    const here = placed.get(cwd)?.slice() ?? [];
    for (let i = cwd.indexOf('/'); i >= 0; i = cwd.indexOf('/', i + 1)) here.push(...(placed.get(cwd.slice(0, i)) ?? []));
    let [first, last]: ({ l: LeaseRow; i: number } | undefined)[] = [];
    for (const x of here) {
      if (!first || x.i < first.i) first = x;
      if (x.l.at <= began && (!last || x.i > last.i)) last = x;
    }
    return (last ?? first)?.l.card;
  };
}
