// The tasks that ran over their limit (rounds.ts). Each was let go and runs again; it is named by itself for half an hour.
import type { Log } from '../contract/ports.ts';

export function hung(log: Log, after: string): { place: string; since: string; text: string }[] {
  const by = new Map<string, { since: string; text: string; n: number }>();
  for (const h of log.all(`SELECT at, data ->> 'text' AS text FROM event WHERE kind = 'self' AND ref = 'stuck' AND at > ? ORDER BY pos`, after)) {
    const place = String(h.text).split(': ')[0] as string;
    const had = by.get(place);
    by.set(place, { since: had?.since ?? String(h.at), text: String(h.text), n: (had?.n ?? 0) + 1 });
  }
  return [...by].map(([place, h]) => ({ place, since: h.since, text: `a task hung${h.n > 1 ? ` ${h.n} times in half an hour` : ''}: ${h.text}` }));
}
