// The days of the factory's own calendar.
const formats = new Map<string, Intl.DateTimeFormat>();
const days = new Map<string, string>();
const QUARTER = 15 * 60_000;

/** "2026-12-17" of a time. Every zone's offset is a multiple of 15 minutes, so all times in one quarter share their day. */
export function dayOf(t: string | number, tz: string): string {
  const q = Math.floor((typeof t === 'number' ? t : Date.parse(t)) / QUARTER);
  const key = `${tz} ${q}`;
  let day = days.get(key);
  if (day === undefined) {
    const f = formats.get(tz) ?? new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formats.set(tz, f);
    if (days.size > 50_000) days.clear();
    days.set(key, (day = f.format(new Date(q * QUARTER))));
  }
  return day;
}

export type Day = { day: string; start: number; end: number };
/** The last `n` days, the oldest first, today at the end. A day has 23 to 25 hours when the clock changes. */
export function lastDays(now: number, tz: string, n: number): Day[] {
  const edge = (t: number): number => {
    // the first quarter of the day `t` falls in
    let q = Math.floor(t / QUARTER);
    const day = dayOf(t, tz);
    while (dayOf((q - 4) * QUARTER, tz) === day) q -= 4;
    while (dayOf((q - 1) * QUARTER, tz) === day) q--;
    return q * QUARTER;
  };
  const out: Day[] = [];
  let end = edge(edge(now) + 26 * 3_600_000);
  for (let i = 0; i < n; i++) {
    const start = edge(end - 1);
    out.unshift({ day: dayOf(start, tz), start, end });
    end = start;
  }
  return out;
}

export const median = (xs: number[]): number | undefined => {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length === 0 ? undefined : a.length % 2 ? a[m] : ((a[m - 1] as number) + (a[m] as number)) / 2;
};
export const r1 = (x: number): number => Math.round(x * 10) / 10;
