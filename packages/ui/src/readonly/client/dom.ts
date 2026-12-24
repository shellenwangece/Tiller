/** An element with children; text is always text, never markup. */
export function h(tag: string, cls = '', ...kids: (Node | string | number | null | undefined | false)[]): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k !== null && k !== undefined && k !== false && k !== '') e.append(typeof k === 'number' ? String(k) : k);
  return e;
}
/** A row or chip that opens something. */
export function opens(e: HTMLElement, spec: string): HTMLElement {
  e.dataset.open = spec;
  return e;
}
const two = (n: number) => String(n).padStart(2, '0');
export const clock = (iso: string): string => {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const dayOf = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
export const when = (iso: string): string => (dayOf(iso) === dayOf(new Date().toISOString()) ? clock(iso) : `${dayOf(iso).slice(5)} ${clock(iso)}`);
