// The cards that wait for a machine, counted by what each waits for (REQ-617). The counts add up to the list.
import type { ListRow } from '../views.ts';
import { reasonWord } from './waits.ts';

export function Reasons({ t, rows }: { t: (zh: string) => string; rows: ListRow[] }) {
  const n = new Map<string, number>();
  for (const r of rows) n.set(reasonWord(r.waits), (n.get(reasonWord(r.waits)) ?? 0) + 1);
  if (!n.size) return null;
  return (
    <div className="ls-why" data-testid="wait-reasons">
      {[...n]
        .sort((a, b) => b[1] - a[1])
        .map(([word, count]) => (
          <span key={word}>
            {t(word)} <b>{count}</b>
          </span>
        ))}
    </div>
  );
}
