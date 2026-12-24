// What free text loses before it leaves this machine: a card's title and a question are written by people and agents. First
// the secrets (scrub.ts), then paths, addresses, ids of sessions, contact data and vehicle numbers.
import { scrub } from '../effects/scrub.ts';

/** Folders of a checkout: a path that starts in one is cut to its last name, also without a file ending. */
const TOP = '(?:docs|packages|src|scripts|tools|specs?|tests?|apps?|lib|e2e[\\w-]*|node_modules|\\.[a-z][\\w-]*)';
const RULES: [RegExp, string][] = [
  [/\b[a-z][a-z+.-]*:\/\/[^\s"'<>()（），。；、]+/gi, '[链接]'],
  [/\b[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, '[邮箱]'],
  [/(?<![\w.])(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][\w.@+~-]+){2,}[\\/]?/g, '[路径]'],
  [/(?<![\w./])\/(?:home|mnt|tmp|var|etc|opt|usr|root|dev|run)\b(?:\/[\w.@+~-]*)*/g, '[路径]'],
  [new RegExp(`(?<![\\w/.-])${TOP}/(?:[\\w.@-]+/)*([\\w.@-]+)/?`, 'g'), '$1'],
  [/(?<![\w/.-])(?:[\w.@-]+\/)+([\w.@-]+\.[a-z]{1,5})\b/g, '$1'],
  [/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '[编号]'],
  [/\b([0-9a-f]{7})[0-9a-f]{33}\b/g, '$1'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/g, '[编号]'],
  [/\b(?=(?:[A-Z]*\d){3})(?=(?:\d*[A-Z]){2})[A-HJ-NPR-Z0-9]{17}\b/g, '[VIN]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP]'],
  [/(?<![\d-])(?:\+\d{1,2}[ .-]?|1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?![\d-])/g, '[电话]'],
];

/** What was cleaned before: the page asks for the same thousand titles twice a minute. */
const seen = new Map<string, string>();
const SEEN_MAX = 10_000;

/** The text without anything private, in one line, at most `max` characters. `names`: people whose names go too. */
export function publicText(text: string, max: number, names: readonly string[] = []): string {
  if (!text) return '';
  const id = `${max}\n${names.join('\n')}\n\n${text}`;
  const had = seen.get(id);
  if (had !== undefined) return had;
  let s = scrub(text).text;
  for (const n of names) s = s.replaceAll(n, '客户');
  for (const [re, to] of RULES) s = s.replace(re, to);
  s = s.replace(/\s+/g, ' ').trim();
  const c = [...s];
  const out = c.length > max ? `${c.slice(0, max - 1).join('')}…` : s;
  if (seen.size >= SEEN_MAX) seen.clear();
  seen.set(id, out);
  return out;
}
