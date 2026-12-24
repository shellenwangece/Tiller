// Which AI at its bench runs a card's job on a machine.
import type { SessionRow } from '../views.ts';

/** An AI's role in words, the same on its figure and in its drawer. */
export const ROLE: Record<string, string> = { worker: '开发', review: '复核', clarify: '澄清', coordinator: '协调员', assess: '评估', system: '系统', meeting: '开会' };

/** An AI's role and model. */
export const aiName = (t: (zh: string) => string, r: SessionRow): string => [t(ROLE[r.role] ?? r.role), r.model ?? r.tool].join(' · ');

/** The running AI on `machine` that holds `card`. null: none can be told. */
export function aiOn(t: (zh: string) => string, live: SessionRow[], machine: string, card: string | undefined): string | null {
  const r = card ? live.find((x) => x.machine === machine && x.state === 'running' && x.item === card) : undefined;
  return r ? aiName(t, r) : null;
}
