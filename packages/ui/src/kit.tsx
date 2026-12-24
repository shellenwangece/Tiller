// The small parts every page is made of: one command with its refusal, a button, a panel over the plant.
import { useState, type ReactNode } from 'react';
import { failWord, post, type Sent } from './stream.ts';

export type T = (zh: string) => string;
export const q = (factory: string): string => `?factory=${encodeURIComponent(factory)}`;
/** A CSS custom property, as React wants it. */
export const vars = (v: Record<`--${string}`, string | number>): React.CSSProperties => v as React.CSSProperties;

/** Why a command was not taken, in words; undefined when it was. */
const refusal = (r: Sent<unknown>, t: T): string | undefined => (r.kind === 'ok' ? undefined : r.kind === 'refused' ? String(r.body.error ?? r.body.code ?? '') : `${t(failWord(r))}${t('。')}`);
/** Commands of one form: `send` resolves to true when the daemon took it, `said` is why the last one was not. */
export function useSend(factory: string, t: T) {
  const [said, setSaid] = useState<string>();
  const send = async (path: string, body: Record<string, unknown>): Promise<boolean> => {
    const why = refusal(await post(`/api/${path}${q(factory)}`, body), t);
    setSaid(why);
    return why === undefined;
  };
  return { said, send };
}

export function Btn({ go, big, id, ...p }: { go?: boolean; big?: boolean; id?: string; disabled?: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return <button className={`btn${big ? ' big' : ''}${go ? ' go' : ''}`} data-testid={id} {...p} />;
}

/** A page over the plant, with its closing cross. */
export function Overlay({ t, cls, id = 'ov', testid, close, children }: { t: T; cls?: string; id?: string; testid: string; close: () => void; children: ReactNode }) {
  return (
    <section className={`panel on${cls ? ` ${cls}` : ''}`} id={id} data-testid={testid}>
      <button className="x" onClick={close} aria-label={t('关闭')}>
        ×
      </button>
      {children}
    </section>
  );
}

/** One line of a card: its name and what it says. */
export const Row = ({ label, id, children }: { label: string; id?: string; children: ReactNode }) => (
  <div className="fx-r" data-testid={id}>
    <span>{label}</span>
    {children}
  </div>
);
/** The same line around a field. */
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="fx-r">
    <span>{label}</span>
    {children}
  </label>
);
/** A date with its time, "23/12, 14:05". */
export const dayTime = (iso: string): string => new Date(iso).toLocaleString('en-GB', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export const hhmm = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
