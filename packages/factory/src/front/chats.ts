// The chats of the user with their coding assistant, as Claude Code keeps them on this machine: where the words of a
// decision were said, and what was said around them. Only read. Sessions that a program started are not the user's
// words, and neither is what stands under `subagents`. Plain Node runs this file.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type ChatLine = { at: string; who: 'user' | 'coordinator'; text: string };
export type Said = ChatLine & { session: string; around: ChatLine[] };

const AROUND = 3;
const chatsDir = (): string => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
/** The user's choice among what the assistant offered comes back as the result of a tool. */
const CHOSEN = /^(User has answered your questions|Your questions have been answered)/;
/** Written by the program into the user's turn. */
const NOT_SAID = /^\s*(<|Caveat:|\[Request interrupted|This session is being continued)/;

type Line = { type?: string; timestamp?: string; isMeta?: boolean; isSidechain?: boolean; isCompactSummary?: boolean; entrypoint?: string; message?: { content?: unknown } };
type Block = { type?: string; text?: string; content?: unknown };

const texts = (content: unknown): string[] => (typeof content === 'string' ? [content] : Array.isArray(content) ? (content as Block[]).filter((b) => b.type === 'text').map((b) => String(b.text)) : []);

function lineOf(raw: string): ChatLine | undefined {
  let l: Line;
  try {
    l = JSON.parse(raw) as Line;
  } catch {
    return undefined;
  }
  if ((l.type !== 'user' && l.type !== 'assistant') || l.isMeta || l.isSidechain || l.isCompactSummary || l.entrypoint?.startsWith('sdk') || !l.timestamp) return undefined;
  const content = l.message?.content;
  let said = texts(content);
  if (l.type === 'user') {
    const chosen = Array.isArray(content) ? (content as Block[]).filter((b) => b.type === 'tool_result').flatMap((b) => texts(b.content)).filter((t) => CHOSEN.test(t)) : [];
    said = [...said.filter((t) => !NOT_SAID.test(t)), ...chosen];
  }
  const text = said.join('\n').trim();
  return text ? { at: l.timestamp, who: l.type === 'user' ? 'user' : 'coordinator', text } : undefined;
}

/** The files of the sessions that were written to since then. */
function sessions(root: string, since: string): { path: string; id: string }[] {
  const list = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  return list(root)
    .filter((d) => d.isDirectory() && !d.name.includes('worktrees'))
    .flatMap((d) => list(join(root, d.name)).filter((f) => f.isFile() && f.name.endsWith('.jsonl')).map((f) => ({ path: join(root, d.name, f.name), id: f.name.slice(0, -'.jsonl'.length) })))
    .filter((f) => !since || statSync(f.path).mtime.toISOString() >= since);
}

/** The lines of a file, one at a time: a transcript can be longer than one string may be. */
function* rows(path: string): Generator<string> {
  const file = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let parts: Buffer[] = [];
    for (let n = readSync(file, buf); n > 0; n = readSync(file, buf)) {
      let from = 0;
      for (let end = buf.indexOf(10); end >= 0 && end < n; end = buf.indexOf(10, from)) {
        yield Buffer.concat([...parts, buf.subarray(from, end)]).toString('utf8');
        parts = [];
        from = end + 1;
      }
      if (from < n) parts.push(Buffer.from(buf.subarray(from, n)));
    }
    if (parts.length) yield Buffer.concat(parts).toString('utf8');
  } finally {
    closeSync(file);
  }
}

/** Whether each of the words stands somewhere in the file. */
function holds(path: string, words: string[]): boolean {
  let left = words;
  for (const row of rows(path)) {
    const low = row.toLowerCase();
    left = left.filter((w) => !low.includes(w));
    if (!left.length) return true;
  }
  return !left.length;
}

/** What the user said that holds every one of the words, oldest first; each once, with the turns before and after. */
export function userSaid(words: string[], since = '', root = chatsDir()): Said[] {
  const wanted = words.map((w) => w.toLowerCase());
  // as it stands in a line of JSON, so that a file without it is not taken apart
  const probe = wanted.map((w) => JSON.stringify(w).slice(1, -1));
  const found = new Map<string, Said>();
  for (const f of sessions(root, since)) {
    if (!holds(f.path, probe)) continue;
    const before: ChatLine[] = [];
    // the matches that still wait for the turns after them
    let open: { said: Said; more: number }[] = [];
    for (const row of rows(f.path)) {
      const l = lineOf(row);
      if (!l) continue;
      for (const o of open) {
        o.said.around.push(l);
        o.more--;
      }
      open = open.filter((o) => o.more > 0);
      if (l.who === 'user' && l.at >= since && wanted.every((w) => l.text.toLowerCase().includes(w))) {
        const said = { ...l, session: f.id, around: [...before, l] };
        found.set(`${l.at}\n${l.text}`, said);
        open.push({ said, more: AROUND });
      }
      before.push(l);
      if (before.length > AROUND) before.shift();
    }
  }
  return [...found.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
