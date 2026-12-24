// The readout component (T-021): every number on the home screen goes through it, in text or on a gauge.
import type { Readout as R } from '@tiller/protocol';
import { ago } from '../format.ts';
import { formOf, NOTE_AFTER_S, REASON_TEXT, type Form, type Fresh } from './readout.ts';

type T = (zh: string) => string;

export type Shown = {
  /** Main text: the formatted value, or 未知. Never a digit when unknown. */
  text: string;
  /** Second line: age ("2 分钟前") or the reason ("未接上"). */
  note: string;
  /** Tooltip: the reason and the step that fixes it, with its command. */
  title: string;
  /** Where to draw a needle or bar; undefined when unknown. */
  at: number | undefined;
  form: Form<unknown>['form'];
};

/** The three forms as plain strings, for instruments that lay out their own text (gauge, sparkline). */
export function shown<V>(r: R<V> | undefined, o: { fmt: (v: V) => string; t: T; now: number; fresh?: Fresh; draw?: (v: V) => number }): Shown {
  const f = formOf(r, o.fresh ?? 'E', o.now);
  if (f.form === 'unknown') {
    const fix = f.fix ? `${o.t(f.fix.label)}${f.fix.command ? `: ${f.fix.command}` : ''}` : '';
    return { text: o.t('未知'), note: o.t(REASON_TEXT[f.reason]), title: [o.t(REASON_TEXT[f.reason]), fix].filter(Boolean).join(' · '), at: undefined, form: 'unknown' };
  }
  const at = o.draw ? o.draw(f.v) : typeof f.v === 'number' ? f.v : undefined;
  if (f.form === 'aged') return { text: o.fmt(f.v), note: f.age_s >= NOTE_AFTER_S ? ago(f.age_s, o.t) : '', title: `${o.t('数据年龄')} ${ago(f.age_s, o.t)}`, at, form: 'aged' };
  return { text: o.fmt(f.v), note: '', title: '', at, form: 'value' };
}

/** Inline readout: value, value with its age, or 未知 with the reason (and the fix step when `fix` is set). */
export function Readout<V>(p: { r: R<V> | undefined; fmt: (v: V) => string; t: T; now: number; fresh?: Fresh; fix?: boolean }) {
  const s = shown(p.r, p);
  const f = formOf(p.r, p.fresh ?? 'E', p.now);
  return (
    <span className={`rd ${s.form}`} title={s.title || undefined} data-form={s.form}>
      {s.text}
      {s.note ? <small>{s.note}</small> : null}
      {p.fix && f.form === 'unknown' && f.fix ? <small className="rd-fix">{p.t(f.fix.label)}</small> : null}
    </span>
  );
}
