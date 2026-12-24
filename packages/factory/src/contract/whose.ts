// Whose a session of an agent is when nobody said it: the card of the lease it worked under. The money (`outside`) and the
// links page (`state`) both ask here, so that they cannot disagree.
export type LeaseRow = { card: string; ref: string; at: string; role: string; folder: string | null };
/** The leases as `cardOfSession` takes them, the oldest first. */
export const LEASES_SQL = `SELECT card, ref, at, data ->> 'role' AS role, data ->> 'worktree' AS folder FROM event WHERE kind = 'lease' ORDER BY pos`;

/** By the name of the agent, or by the folder the lease was given: the newest lease before the session began, else the first one. */
export function cardOfSession(leases: LeaseRow[]): (ref: string, cwd: string, began: string) => string | undefined {
  // an agent of the coordinator verifies many cards in one session: its money is no single card's
  const agents = new Map(leases.filter((l) => l.role === 'build' && l.ref.startsWith('agent:')).map((l) => [l.ref.slice(6), l.card]));
  const placed = leases.filter((l) => l.folder);
  return (ref, cwd, began) => {
    const here = placed.filter((l) => cwd === l.folder || cwd.startsWith(`${l.folder}/`));
    return agents.get(ref.slice(ref.lastIndexOf('/') + 1)) ?? (here.findLast((l) => l.at <= began) ?? here[0])?.card;
  };
}
