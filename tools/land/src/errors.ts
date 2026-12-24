import { readFailure } from './output.ts';

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** Tools with a wording of their own: boundaries, knip, design and UI checks. */
const OWN = /boundary rule "|^knip: new finding|^DESIGN\.md: |^impeccable: (?!note|stale|page read again)/;
const ERROR = /\berror TS\d+|\bFAIL\s+\S|\b\w*Error: |: error\b|^error\b|^RED\b|^\s*[✗×] /;
/** pnpm repeating that the thing above failed. */
const NOISE = /ELIFECYCLE|ERR_PNPM_RECURSIVE|Command failed with exit code/;

/** The lines a person needs to see of a red run: what the reader of the main check names, then the first error lines. */
export function firstErrors(output: string, max = 8): string[] {
  // check:zero prints its findings as JSON over several lines
  const zero = [...output.matchAll(/"file": "(.+)",\s+"line": (\d+),\s+"rule": "(.+)"/g)].map((m) => `${m[1]}:${m[2]}  ${m[3]}`);
  if (zero.length > 0) return zero.slice(0, max);
  const { what } = readFailure(output);
  const lines = output.replace(ANSI, '').split(/\r?\n/).filter((l) => (ERROR.test(l) || OWN.test(l)) && !NOISE.test(l)).map((l) => l.trim().slice(0, 240));
  const rest = lines.filter((l) => !l.includes(what) || l === what);
  return [...new Set([lines.find((l) => l.includes(what)) ?? what, ...rest])].slice(0, max);
}
