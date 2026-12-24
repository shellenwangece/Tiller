// Runs the command that checks one clause and keeps what happened. Only exit code 0 passes. It runs in the session of the
// verifier, so it has the node of the repository. Built-ins only: plain node runs this file.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { scrub } from './scrub.ts';

/** The end of the output that is cleaned before the tail is cut from it: a secret must not lose its first half to the cut. */
const WINDOW = 64 * 1024;
const TAIL = 600;
/** Nothing but these: the command checks nothing. */
const NO_CHECK = new Set(['true', ':', 'echo', 'printf', 'sleep', 'cd', 'exit', 'pwd', 'date']);

/** Words and operators of a command line; undefined when a quote is not closed (bash will say so). */
function words(cmd: string): { op: boolean; text: string }[] | undefined {
  const out: { op: boolean; text: string }[] = [];
  let word: string | undefined;
  let quote = '';
  const end = () => {
    if (word !== undefined) out.push({ op: false, text: word });
    word = undefined;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i] as string;
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"') word += cmd[++i] ?? '';
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '\\') word = (word ?? '') + (cmd[++i] ?? '');
    else if (' \t\r'.includes(c)) end();
    else if (';&|()\n'.includes(c)) {
      end();
      const last = out[out.length - 1];
      if (last?.op && i > 0 && ';&|()\n'.includes(cmd[i - 1] as string)) last.text += c;
      else out.push({ op: true, text: c });
    } else word = (word ?? '') + c;
  }
  if (quote) return undefined;
  end();
  return out;
}

/** Why the exit code of `cmd` says nothing, or ''. Catches the usual slips, not somebody who wants to cheat. */
export function provesNothing(cmd: string): string {
  if (!cmd.trim()) return 'it is empty';
  const toks = words(cmd);
  if (!toks) return '';
  const parts: string[][] = [[]];
  let last = '';
  for (const [i, t] of toks.entries()) {
    if (!t.op) {
      last = '';
      (parts[parts.length - 1] as string[]).push(t.text);
      continue;
    }
    last = t.text.replaceAll('\n', '') || last;
    const next = toks[i + 1]?.text ?? '';
    if (last === '||' && (['true', ':', 'echo', 'printf'].includes(next) || (next === 'exit' && toks[i + 2]?.text === '0'))) return `\`|| ${next}\` hides the failure`;
    parts.push([]);
  }
  if (last === '&') return 'it ends in the background (&)';
  if (parts.some((p) => p[0] === 'set' && (p[1] === '+e' || p[1] === '+o'))) return '`set +e` / `set +o` hides a failure';
  if (parts.every((p) => !p[0] || NO_CHECK.has(p[0]))) return 'it checks nothing';
  return '';
}

/** Commands that show what stands in a file, and git's own of that kind. */
const READERS = new Set([...NO_CHECK, 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'sed', 'awk', 'cut', 'sort', 'uniq', 'tr', 'wc', 'ls', 'find', 'stat', 'file', 'diff', 'cmp', 'test', '[', '[[', 'jq', 'sha256sum', 'md5sum', 'fi']);
const GIT_READERS = new Set(['grep', 'show', 'diff', 'log', 'cat-file', 'ls-files', 'ls-tree', 'status', 'blame', 'rev-parse']);

/** Does a command only read files? Then it shows what the source says and not what the program does. */
export function onlyReads(cmd: string): boolean {
  const parts: string[][] = [[]];
  for (const t of words(cmd) ?? []) {
    if (t.op) parts.push([]);
    else (parts.at(-1) as string[]).push(t.text);
  }
  // a command inside a quoted word runs too
  const inner = [...cmd.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? '');
  return inner.every(onlyReads) && parts.every((p) => {
    const [name = 'true', next = ''] = p.filter((w) => !/^\w+=/.test(w) && !['!', '$', 'if', 'then'].includes(w));
    return READERS.has(name.split('/').at(-1) as string) || (name === 'git' && GIT_READERS.has(next));
  });
}

/** Does it only print a file or a commit? Then it ends with 0 whatever stands there. */
export const onlyPrints = (cmd: string): boolean => /^\s*(cat|head|tail|less|git (show|log|cat-file)|sed -n)\b[^|&;<>$`]*$/.test(cmd) && !/\s(--exit-code|--quiet)\b/.test(cmd);

export type Checked = { pass: boolean; run: string; exit: number; tail: string; sha256?: string; /** The text its output had to show, and whether it did. */ shows?: string; shown?: boolean };

/** Is `text` in the output, as words of its own? `26.00` is not in `226.00`; the line in which npm or pnpm repeats the command is no output. */
export function showsText(output: string, text: string): boolean {
  const own = output.split('\n').filter((l) => !/^[>$] /.test(l)).join('\n');
  return new RegExp(`(?<![\\w.,])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w]|[.,]\\d)`).test(own);
}

/** A line longer than this is looked at in pieces, cut at a space. */
const LONG_LINE = 4 * 1024 * 1024;

/**
 * `showsText` over an output of any size, fed as it comes: it is looked at in pieces that end at a line's end, and each
 * piece starts with the last lines of the one before, so a text of several lines is found across the cut.
 */
function finder(text: string): { add(more: string): void; found(): boolean } {
  const overlap = text.length + 1024;
  let pending = '';
  /** So much at the start of `pending` was looked at before. */
  let seen = 0;
  let found = false;
  const look = (end: number) => (found ||= showsText(scrub(pending.slice(0, end)).text, text));
  const before = (mark: string, at: number) => (at > 0 ? pending.lastIndexOf(mark, at) : -1);
  return {
    add(more) {
      if (found) return;
      pending += more;
      if (pending.length - seen < WINDOW) return;
      let end = pending.lastIndexOf('\n');
      // no line ended since the last look: the newline at `seen` is the one that look stopped at
      if (end <= seen) {
        if (pending.length < LONG_LINE) return;
        end = pending.lastIndexOf(' ');
        // a space far back leaves the long line after it unseen
        if (end < pending.length - LONG_LINE / 2) end = pending.length;
      }
      look(end);
      let cut = before('\n', end - overlap);
      if (cut < 0) cut = before(' ', end - overlap);
      // nowhere near to cut at, in a line without a space: cut within the word
      if (pending.length >= LONG_LINE && cut < end - LONG_LINE / 2) cut = end - overlap;
      pending = pending.slice(cut + 1);
      seen = end - (cut + 1);
    },
    found: () => look(pending.length),
  };
}

/** `alone`: these words in this environment, in place of a shell with `cmd`. */
export async function runClause(cmd: string, cwd: string, limit_ms: number, alone?: { argv: string[]; env: Record<string, string> }, shows?: string): Promise<Checked> {
  const [bin, ...args] = alone?.argv ?? ['bash', '-e', '-o', 'pipefail', '-c', `exec 2>&1\n${cmd}`];
  // its own process group: a command over its limit, and what it left in the background, ends with it
  const child = spawn(bin as string, args, { ...(alone ? { env: alone.env } : {}), cwd, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const kill = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* the group is gone */
    }
  };
  const digest = createHash('sha256');
  let end = Buffer.alloc(0);
  const search = shows === undefined ? undefined : finder(shows);
  // a chunk may end within a character
  const decoder = new StringDecoder('utf8');
  child.stdout.on('data', (b: Buffer) => {
    digest.update(b);
    end = Buffer.concat([end, b]).subarray(-WINDOW);
    search?.add(decoder.write(b).replaceAll('\0', ''));
  });
  const closed = new Promise<void>((done) => child.once('close', () => done()));
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    kill();
  }, limit_ms);
  let exit = await new Promise<number>((done, fail) => {
    child.once('error', fail);
    child.once('exit', (c, sig) => done(c ?? 128 + (sig ? constants.signals[sig] : 0)));
  }).finally(() => clearTimeout(timer));
  kill();
  if (late) exit = 124;
  // a process that left the group may hold the pipe open: what it writes later is not the output of the command
  await Promise.race([closed, new Promise((r) => setTimeout(r, 2000).unref())]);
  child.stdout.destroy();
  const s = scrub(end.toString('utf8').replaceAll('\0', ''));
  // no hash when something was hidden: the hash of a short secret can be guessed back
  search?.add(decoder.end());
  const shown = search?.found() ?? true;
  return { ...(shows === undefined ? {} : { shows, shown }), pass: exit === 0 && shown, run: cmd, exit, tail: s.text.trim().slice(-TAIL), ...(s.hidden ? {} : { sha256: digest.digest('hex') }) };
}
