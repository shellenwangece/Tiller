// The small pieces of the read-only page: a time, a list that folds, a panel, a row.
import type { ReactNode } from 'react';

export type T = (zh: string) => string;

/** A clock time. Written here in the zone of the machine; the phone's script writes it again in its own. */
export function Time({ iso }: { iso: string }) {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return <time dateTime={iso}>{`${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`}</time>;
}

/** The first rows, the rest behind one line that opens. */
export function Fold({ id, rows, show, t }: { id: string; rows: ReactNode[]; show: number; t: T }) {
  // one row alone is not worth a line that hides it
  const n = rows.length <= show + 1 ? rows.length : show;
  return (
    <>
      {rows.slice(0, n)}
      {rows.length > n ? (
        <details data-fold={id}>
          <summary>
            {t('还有')} {rows.length - n}
          </summary>
          {rows.slice(n)}
        </details>
      ) : null}
    </>
  );
}

export function Panel({ id, name, n, note, children }: { id: string; name: string; n?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={`ro-p p-${id}`} data-testid={`ro-${id}`} data-panel={id}>
      <h2>
        {name}
        {n === undefined || n === null ? null : <b>{n}</b>}
        {note ? <small>{note}</small> : null}
      </h2>
      {children}
    </section>
  );
}

/** One thing in a list. `open`: what a tap shows (`card:KEY`); without it the row is no button. */
export function Row({ dot, k, title, children, open }: { dot?: string; k?: string; title: ReactNode; children?: ReactNode; open?: string }) {
  const inside = (
    <>
      <i className={dot ?? ''} />
      <div>
        <p>
          {k ? <b>{k}</b> : null}
          {title}
        </p>
        {children ? <small>{children}</small> : null}
      </div>
    </>
  );
  return open ? (
    <button className="ro-it" data-open={open}>
      {inside}
    </button>
  ) : (
    <div className="ro-it">{inside}</div>
  );
}

/** The line under a list that opens the whole of it. */
export function All({ open, name, n }: { open: string; name: string; n?: number }) {
  return (
    <button className="ro-all" data-open={open}>
      {name}
      {n === undefined ? null : <b>{n.toLocaleString('en-US')}</b>}
    </button>
  );
}
