// Cockpit instruments from the c34 mockup (hud.js), as React: needle gauge, sparkline, bar and ring.
// They take the value to draw and the text to show; the text comes formatted from the readout.
// REQ-252 (D-U55): instrument craft of the old board and c34: a recessed dial face with a rim highlight, a dim
// threshold scale with a bright value arc over it, minor, mid and major ticks, a tapered needle with a
// counterweight and a domed hub; the value set as number and unit.
import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react';

const A0 = -120;
const A1 = 120;
const pol = (r: number, deg: number): [number, number] => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [50 + r * Math.cos(a), 50 + r * Math.sin(a)];
};
const arc = (r: number, d0: number, d1: number) => {
  const [x0, y0] = pol(r, d0);
  const [x1, y1] = pol(r, d1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

export type Zone = [number, number, 'ok' | 'warn' | 'bad' | 'info'];

/** "86%" -> ["86", "%"], "$211.60" -> ["$211.60", ""], "1 / 8" stays whole: the unit is set smaller than the number. */
export function splitUnit(text: string): [string, string] {
  const m = /^([-+$]?\d[\d.,]*)\s?(%|[a-zA-Z/]{1,6}|[一-鿿]{1,3})$/.exec(text);
  return m ? [m[1] as string, m[2] as string] : [text, ''];
}

/** Width of a readout in digit widths (the unit is set at .66em): the CSS shrinks the font from this so the text fits the clear space of its dial. */
export function fitUnits(num: string, unit = ''): number {
  const w = (c: string) => (/[0-9A-Za-z$]/.test(c) ? 0.62 : c === ' ' ? 0.28 : c === '/' ? 0.42 : /[.,:]/.test(c) ? 0.3 : c === '%' ? 0.8 : /[一-鿿]/.test(c) ? 1 : 0.5);
  return Math.max(1, [...num].reduce((a, c) => a + w(c), 0) + [...unit].reduce((a, c) => a + w(c), 0) * 0.66);
}

/** Needle gauge. `at` undefined = unknown: no needle, a dim face and the text in the value's place. */
export function Gauge(p: { at: number | undefined; min?: number; max?: number; text: string; label: string; sub?: string; zones?: Zone[]; tone?: string; title?: string; unknown?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const box = useRef<HTMLDivElement>(null);
  // The dial's drawn width (--dw) is what the value text has to fit under, whatever the tile around it does.
  useEffect(() => {
    const el = box.current;
    const svg = el?.querySelector('svg');
    if (!el || !svg) return;
    const set = () => el.style.setProperty('--dw', `${svg.getBoundingClientRect().width / (el.getBoundingClientRect().width / el.offsetWidth || 1)}px`);
    set();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(set);
    ro.observe(svg);
    return () => ro.disconnect();
  }, []);
  const min = p.min ?? 0;
  const max = p.max ?? 100;
  const f = (x: number) => A0 + (A1 - A0) * Math.max(0, Math.min(1, (x - min) / (max - min || 1)));
  const ticks = useMemo(
    () =>
      Array.from({ length: 41 }, (_, i) => {
        const d = A0 + ((A1 - A0) * i) / 40;
        const kind = i % 10 === 0 ? ' maj' : i % 5 === 0 ? ' mid' : '';
        const [x0, y0] = pol(kind === ' maj' ? 33.5 : kind ? 35 : 36.3, d);
        const [x1, y1] = pol(39, d);
        return <line key={i} x1={x0.toFixed(2)} y1={y0.toFixed(2)} x2={x1.toFixed(2)} y2={y1.toFixed(2)} className={`g-tick${kind}`} />;
      }),
    [],
  );
  const zones = p.zones ?? [[min, max, 'ok']];
  const unknown = p.at === undefined && !!p.unknown;
  // A known reading picks its warning tone from the arc it falls in, so the value matches the arc.
  let tone = p.tone ?? '';
  let band: Zone[2] = 'ok';
  if (p.at !== undefined) {
    let warn = false;
    let bad = false;
    for (const [a, b, z] of zones) {
      if (p.at >= a && p.at <= b) {
        band = z;
        if (z === 'bad') bad = true;
        else if (z === 'warn') warn = true;
      }
    }
    if (!tone) tone = bad ? 'bad' : warn ? 'warn' : '';
  }
  const lit = tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : band === 'info' ? 'info' : band;
  const [num, unit] = unknown ? [p.text, ''] : splitUnit(p.text);
  const at = p.at === undefined ? undefined : f(p.at);
  return (
    <div ref={box} className={`gauge ${tone}${unknown ? ' unk' : ''}`} title={p.title} role="img" aria-label={`${p.label}: ${p.text}${p.sub ? `, ${p.sub}` : ''}`}>
      <svg viewBox="0 0 100 78">
        <defs>
          <radialGradient id={`f${id}`} cx="50%" cy="42%" r="58%">
            <stop offset="0" stopColor="#1d2539" />
            <stop offset=".72" stopColor="#111727" />
            <stop offset="1" stopColor="#090d18" />
          </radialGradient>
          <linearGradient id={`r${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgba(255,255,255,.34)" />
            <stop offset=".55" stopColor="rgba(255,255,255,.06)" />
            <stop offset="1" stopColor="rgba(0,0,0,.5)" />
          </linearGradient>
          <radialGradient id={`h${id}`} cx="38%" cy="32%" r="75%">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".45" stopColor="#c9d0de" />
            <stop offset="1" stopColor="#5c6579" />
          </radialGradient>
        </defs>
        <circle cx="50" cy="50" r="41" fill={`url(#f${id})`} className="g-face" />
        <path d={arc(52.4, A0 - 4, A1 + 4)} className="g-rim" stroke={`url(#r${id})`} />
        <path d={arc(45.9, A0, A1)} className="g-track" />
        {zones.map(([a, b, t], i) => (
          <path key={i} d={arc(45.9, f(a), f(b))} className={`g-zone ${t}`} />
        ))}
        {/* the lit scale: each threshold band in its own colour, up to the reading */}
        {at !== undefined
          ? zones.map(([a, b, z], i) => {
              const d0 = f(a);
              const d1 = Math.min(f(b), at);
              return d1 > d0 + 0.5 ? <path key={`l${i}`} d={arc(45.9, d0, d1)} className={`g-fill ${z}`} /> : null;
            })
          : null}
        {ticks}
        {unknown ? null : (
          <g className={`g-needle ${lit}`} style={{ transform: `rotate(${(at ?? A0).toFixed(1)}deg)` }}>
            <path d="M50 55.5 L48.25 50 L49.55 13.5 L50 11.5 L50.45 13.5 L51.75 50Z" />
            <path d="M50 50 L48.25 50 L49.55 13.5 L50 11.5Z" className="lit" />
          </g>
        )}
        <circle cx="50" cy="50" r="5.8" className="g-hubring" />
        <circle cx="50" cy="50" r="4.6" fill={unknown ? '#3a4256' : `url(#h${id})`} className="g-hub" />
        <circle cx="50" cy="50" r="1.2" className="g-pin" />
      </svg>
      <b className={`g-val${unknown ? ' unk' : ''}${/^[A-Za-z ]{6,}$/.test(p.text) ? ' long' : ''}`} style={{ '--n': fitUnits(num, unit).toFixed(2) } as CSSProperties}>
        {num}
        {unit ? <small>{unit}</small> : null}
      </b>
      <span className="g-label">{p.label}</span>
      {p.sub ? <i className="g-sub">{p.sub}</i> : null}
    </div>
  );
}

/** A thin level bar with warn and error marks (old board disk bars). `pct` undefined = unknown. */
export function LevelBar(p: { pct: number | undefined; warn?: number; bad?: number; tone?: string }) {
  const w = p.warn ?? 85;
  const e = p.bad ?? 93;
  const tone = p.tone ?? (p.pct === undefined ? 'unk' : p.pct >= e ? 'bad' : p.pct >= w ? 'warn' : 'ok');
  return (
    <i className={`lvl ${tone}`} aria-hidden="true">
      {p.pct === undefined ? null : <b style={{ width: `${Math.max(0, Math.min(100, p.pct))}%` }} />}
      <u style={{ left: `${w}%` }} />
      <u className="e" style={{ left: `${e}%` }} />
    </i>
  );
}

/** Sparkline of a series the daemon sent (drawing only): gradient area, glowing line, faint grid, last-point dot, low/high. */
export function Sparkline(p: { label: string; r: { text: string; note: string; title: string; form: string }; points: number[]; tone?: '' | 'm' | 'o'; range?: [string, string]; noData?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const w = 200;
  const h = 44;
  let d = '';
  let last: [number, number] | undefined;
  if (p.points.length > 1) {
    const hi = Math.max(...p.points);
    const lo = Math.min(...p.points);
    const span = hi - lo || Math.abs(hi) || 1;
    const xy = p.points.map((y, i): [number, number] => [(i * w) / (p.points.length - 1), h - 6 - ((y - lo) / span) * (h - 14) - (hi === lo ? (h - 14) / 2 : 0)]);
    d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
    last = xy[xy.length - 1];
  }
  const unknown = p.r.form === 'unknown';
  return (
    <div className={`sparkbox ${p.tone ?? ''}${unknown ? ' unk' : ''}${!unknown && !d ? ' nopts' : ''}`} title={p.r.title || undefined}>
      <div className="s-head">
        <span>{p.label}</span>
        <b className={`rd ${p.r.form}`}>
          {p.r.text}
          {p.r.form === 'aged' ? <small>{p.r.note}</small> : null}
        </b>
      </div>
      <div className="s-plot">
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id={`a${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="s-a0" />
              <stop offset="1" className="s-a1" />
            </linearGradient>
          </defs>
          <path className="s-grid" d={`M0 ${h * 0.25}H${w}M0 ${h * 0.5}H${w}M0 ${h * 0.75}H${w}`} />
          {d ? <path className="s-area" d={`${d}L${w} ${h}L0 ${h}Z`} fill={`url(#a${id})`} /> : null}
          {d ? <path className="s-line" d={d} /> : null}
        </svg>
        {last ? <i className="s-dot" style={{ left: `${(last[0] / w) * 100}%`, top: `${(last[1] / h) * 100}%` }} /> : null}
      </div>
      {p.range && d ? (
        <div className="s-foot">
          <span>{p.range[0]}</span>
          <span>{p.range[1]}</span>
        </div>
      ) : null}
      {unknown ? <div className="s-why">{p.r.note}</div> : !d ? <div className="s-why">{p.noData ?? '—'}</div> : null}
    </div>
  );
}

/** A ring meter (fraction 0..1, undefined = unknown) with the number in its middle. */
export function Ring(p: { frac: number | undefined; text: string; unit?: string; tone?: string }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  const f = p.frac === undefined ? 0 : Math.max(0, Math.min(1, p.frac));
  return (
    <div className={`ring ${p.tone ?? ''}${p.frac === undefined ? ' unk' : ''}`}>
      <svg viewBox="0 0 50 50">
        <circle cx="25" cy="25" r={r} className="rg-tr" />
        {Array.from({ length: 24 }, (_, i) => {
          const a = (i / 24) * 2 * Math.PI;
          return <line key={i} x1={25 + 23.2 * Math.sin(a)} y1={25 - 23.2 * Math.cos(a)} x2={25 + 24.6 * Math.sin(a)} y2={25 - 24.6 * Math.cos(a)} className="rg-tk" />;
        })}
        {f > 0 ? <circle cx="25" cy="25" r={r} className="rg-v" strokeDasharray={`${(c * f).toFixed(2)} ${c.toFixed(2)}`} transform="rotate(-90 25 25)" /> : null}
      </svg>
      <b style={{ '--n': fitUnits(p.text, p.unit).toFixed(2) } as CSSProperties}>
        {p.text}
        {p.unit ? <small>{p.unit}</small> : null}
      </b>
    </div>
  );
}
