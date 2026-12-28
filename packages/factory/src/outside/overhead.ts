// Which model calls are the factory's own overhead (REQ-669). A call is judged by whose matter it serves and by what it did,
// never by who made it, and no model is asked: the same transcript gives the same numbers. docs/overhead.md has the rules.
import { resolve } from 'node:path';
import type { Data } from '../contract/events.ts';

export type Why = NonNullable<Data<'turn_use'>['why']>;
/** What a call did: the factory's bookkeeping, work on the result, anything else. `ship`: it brought a result to its place. `card`: it worked in the copy of this card. */
export type Did = { book?: boolean; deliver?: boolean; other?: boolean; ship?: boolean; card?: string };
/** Where a transcript stands: the turn and whose matter it is (nothing: the person's or a task's; else what of the factory's started it), and what waits for the next call. */
export type Turn = { id: string; why?: Why | undefined; /** The tool before was refused or broke. */ fault?: boolean };
/** What a launch hands to its agent and to the notice of its end: whose matter it is ('' the person's or a task's), or `watch`: it waits for the factory's inbox. */
export type Handed = Why | '' | 'watch';
/** A message to an agent, as both ends of it can name it. */
export const sayKey = (text: string): string => `say:${text.trim().slice(0, 200)}`;
/** The cards a text names. */
export const cardsIn = (text: string): string[] => [...text.matchAll(/(?<![\w-])[a-z][a-z0-9]{0,5}-\d{1,5}(?!\d)/gi)].map((m) => m[0].toUpperCase());
/** Nothing when the launch was not read. */
export type Cause = (launch: string) => Handed | undefined;

/** A command of the factory's books, at the start of a part of a shell line. A new goal or card is what the person asked for. */
const BOOK = /^\s*(?:\w+=\S*\s+)*(?:(?:\S*\/)?(?:tiller|tl\.sh)\s+(?:--factory\s+\S+\s+)?(?:inbox|wait|ack|link|decision\s+(?:add|link)|card\s+(?:retry|tell|change\s+[\w-]+\s+--(?:hold|depends-on))|verify\s+pass)|"?\$\{?\w+\}?"?\s+(?:inbox\s+(?:done|wait|reply)|ack|wait\s+set|card\s+retry)|(?:\S*\/)?inbox-watch(?:\.sh)?|inbox\s+(?:done|wait)|wait\s+set|card\s+retry|ack)(?=\s|$)/;
/** A part of a shell line that only surrounds another: where to run, what to show, what the books say. Beside it a command of the books stays one. */
const TRIVIAL = /^\s*(?:$|(?:cd|export|source|echo|printf|sleep|head|tail|cat|grep|awk|cut|tr|uniq|jq|wc|sort|ls|true|date|set)\b|\.\s|sed\s+-n\b|\w+=\S*\s*$|(?:for|do|done|while|if|then|fi)\b|(?:(?:\S*\/)?(?:tiller|tl\.sh)|"?\$\{?\w+\}?"?)\s+(?:status|inbox|list|log|show|help|card\s+show)\b)/;
/** Looking at the code or at CI: beside a command of the books it is still bookkeeping. So is a script that writes no file. */
const LOOKS = /^\s*(?:git\s+(?:-C\s+\S+\s+)?(?:log|status|diff|show)\b|(?:\S*\/)?ghc?\s+(?:--caller\s+\S+\s+)?(?:run\s+(?:view\b|list\b|\d)|pr\s+(?:view\b|list\b|checks\b|\d)))/;
const INLINE = /^\s*(?:python3?|node)\s+(?:-I\s+)?(?:-[ce]\s|-\s*(?:$|<))/;
/** Text in quotes and here-documents is not a command. */
const bare = (line: string): string => line.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '').replace(/"[^"]*[\s;|&][^"]*"|'[^']*[\s;|&][^']*'/g, 'Q').replace(/\d?>&\d/g, '');
/** Making or checking the result. */
const DELIVER = /^\s*(?:\w+=\S*\s+)*(?:heavy\s+)?(?:git\s+(?:-C\s+\S+\s+)?(?:add|commit|merge|push|rebase|revert|cherry-pick|mv|rm)\b|gh\s+pr\s+(?:create|merge)\b|(?:npx\s+)?(?:vitest|tsc|biome|playwright|next\s+build)\b|(?:pnpm|npm|yarn)\s+(?:\S+\s+){0,2}?(?:test|check|build|lint|run)\b|(?:\S*\/)?(?:gradlew|pytest)\b|cargo\s+(?:test|build)\b|go\s+(?:test|build)\b|sed\s+-i\b|(?:\S*\/)?scripts\/(?:gate|test|check|accept)[\w-]*\.sh\b)/;
/** Bringing a result to where it goes. */
const SHIP = /^\s*(?:\w+=\S*\s+)*(?:git\s+(?:-C\s+\S+\s+)?(?:merge|push)\b|gh\s+pr\s+(?:create|merge)\b)/;
/** The copy of a card: a folder or a branch named after it and its run. */
const COPY = /(?:\/|\s-b\s+)([a-z][a-z0-9]{0,5}-\d{1,5})-\d{1,3}(?![\w-])/i;
/** The card whose copy a path or a command is in. */
export const copyOf = (text: string): string | undefined => COPY.exec(text)?.[1]?.toUpperCase();
const EDITS = /^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/;
/** Handing the person a result. */
const HANDS = /^(?:SendUserFile|Artifact)$/;
/** The factory refused or broke. A person who says no, or a test that fails, is not this. */
const FAULT = /PreToolUse|hook (?:blocking )?error|blocked by (?:a )?hook|has been denied|requires approval|permission (?:for this action )?was denied|\btiller: refused|API Error|overloaded_error|No space left on device|JavaScript heap out of memory/i;
const BY_PERSON = /user doesn't want to|interrupted by user/i;

/** A script handed to an interpreter that writes a file makes something, like an edit. */
const SCRIPT = /\b(?:python3?|node)\b[^\n]*(?:<<|\s-[ce]\s)/;
const WRITES = /\bopen\([^\n]*?,\s*['"][wa][bt+]*['"]|\.write_(?:text|bytes)\(|\b(?:write|append)FileSync\(/;
/** A command that waits for the factory's inbox: what it wakes, the factory woke. */
const WATCH = /inbox-watch|\bwait\b(?!\s+set)/;
/** Codex runs its tools from a script; the commands stand in it as strings. */
const IN_SCRIPT = /\bcmd\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g;

/** `script`: the call is Codex's, whose input is a script and not the command itself. */
const commandOf = (input: unknown, script = false): string => {
  const x = (input ?? {}) as { command?: unknown; cmd?: unknown };
  const command = x.command ?? x.cmd;
  if (Array.isArray(command)) return command.join(' ').replace(/^(?:\S*\/)?(?:ba|z)?sh -l?c /, '');
  if (typeof command !== 'string') return '';
  if (!script || !command.includes('tools.')) return command;
  return [...command.matchAll(IN_SCRIPT)].map((m) => (m[1] as string).slice(1, -1).replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c))).join('\n');
};
const partsOf = (line: string): string[] => bare(line).split(/&&|\|\||[;|&\n]/);
export const isWatch = (input: unknown): boolean => partsOf(commandOf(input)).some((p) => BOOK.test(p) && WATCH.test(p));

/** The first words of the review Tiller starts itself (jobs/review.ts). It checks a result on its way to the person: no run of a turn's. */
export const REVIEW_BRIEF = 'Write-time review of pull request ';
/** The same for the try on an empty shop. */
export const SHOP_BRIEF = 'Blank-shop acceptance of pull request ';
/** Tiller names the pull request `repo#n`; a script of the coordinator's with the same first words does not. */
export const isTillerReview = (text: string): boolean => [REVIEW_BRIEF, SHOP_BRIEF].some((b) => text.startsWith(b) && /^\S+#\d+,/.test(text.slice(b.length)));
const BEFORE = String.raw`^\s*(?:\w+=\S*\s+)*(?:(?:nohup|setsid|heavy|bash|sh|timeout\s+\S+)\s+)*(?:\S*\/)?`;
const CODEX_RUN = new RegExp(String.raw`${BEFORE}codex\s+(?:\S+\s+)*?(?:exec|review)(?=\s|$)`);
/** A script named for Codex: what it runs is not in the command. */
const CODEX_SCRIPT = new RegExp(String.raw`${BEFORE}codex[\w-]*\.sh(?=\s|$)([^<>]*)`);
const CD = /(?:^|[;&|\n])\s*cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)(?=[\s\S]*\bcodex\s)/g;
const CODEX_DIR = /\bcodex\s[^;&|\n]*?\s(?:-C|--cd)(?:\s+|=)("[^"]*"|'[^']*'|[^\s;&|]+)/;

/**
 * A command that starts a Codex run, and the folder it works in; no folder when the command does not spell it out.
 * `names`: the numbers a script was given (a pull request), which what it tells Codex has to name.
 */
export function codexRunOf(input: unknown, cwd: string): { dir?: string | undefined; names?: string[] } | undefined {
  const line = commandOf(input);
  const parts = partsOf(line);
  if (!parts.some((p) => CODEX_RUN.test(p))) {
    const script = parts.map((p) => CODEX_SCRIPT.exec(p)).find((m) => m);
    return script ? { names: (script[1] as string).split(/\s+/).filter((a) => /^\d+$/.test(a)) } : undefined;
  }
  const named = [...[...line.matchAll(CD)].map((m) => m[1] as string), ...(CODEX_DIR.exec(line)?.slice(1) ?? [])].map((d) => d.replace(/^['"]|['"]$/g, ''));
  return { dir: named.some((d) => /[$`~]/.test(d)) ? undefined : resolve(cwd, ...named) };
}

export function didOf(tool: string, input: unknown): Did {
  const x = (input ?? {}) as { command?: unknown; file_path?: unknown };
  if (HANDS.test(tool)) return { deliver: true, ship: true };
  const copy = copyOf(typeof x.file_path === 'string' ? x.file_path : commandOf(input, tool === 'exec'));
  const card = copy ? { card: copy } : {};
  // a note to the agent's own memory is no result
  if (EDITS.test(tool)) return /\/memory\//.test(String(x.file_path ?? '')) ? {} : { deliver: true, ...card };
  const line = commandOf(input, tool === 'exec');
  const parts = partsOf(line);
  const book = parts.some((p) => BOOK.test(p));
  const patches = tool === 'exec' && typeof x.command === 'string' && x.command.includes('tools.apply_patch(');
  const deliver = patches || parts.some((p) => DELIVER.test(p)) || (SCRIPT.test(line) && WRITES.test(line) && !line.includes('/memory/'));
  const looks = (p: string): boolean => book && (LOOKS.test(p) || (INLINE.test(p) && !WRITES.test(line)));
  const other = /^(?:Read|Grep|Glob|WebFetch|WebSearch)$/.test(tool) || parts.some((p) => !BOOK.test(p) && !TRIVIAL.test(p) && !looks(p));
  const ship = parts.some((p) => SHIP.test(p));
  return { ...(book ? { book } : {}), ...(deliver ? { deliver } : {}), ...(other ? { other } : {}), ...(ship ? { ship } : {}), ...card };
}

export const isFault = (text: string): boolean => FAULT.test(text) && !BY_PERSON.test(text);

/** The reason a call is overhead, or nothing. The first rule that holds decides. `asked`: it worked in the copy of a card the person asked for. */
export function whyOf(trigger: Why | undefined, did: Did, fault: boolean, asked = false): Why | undefined {
  // a call that also did something else is judged by its matter, not as bookkeeping
  if (did.book && !did.deliver && !did.other) return 'bookkeeping';
  if (fault) return 'fault';
  // what a hook or an alarm forces is theirs, whatever it did
  if (trigger === 'hook' || trigger === 'alert') return trigger;
  // else a finished result brought to its place is the person's, and so is work on their card; code for the factory's own matter is not
  return did.ship || asked ? undefined : trigger;
}

/** What a message that opens a turn was. `null`: it opens none. */
export function triggerOf(text: string, origin: string, meta: boolean): { why?: Why } | null {
  if (origin === 'task-notification' || text.startsWith('<task-notification>')) return { why: 'notice' };
  if (text.startsWith('Stop hook feedback') || /^\S+ hook (?:blocking )?(?:feedback|error)/.test(text)) return { why: 'hook' };
  if (origin === 'peer' || origin === 'side-sessions' || text.slice(0, 200).includes('<cross-session-message')) return { why: 'peer' };
  if (meta || text.startsWith('This session is being continued') || text.startsWith('[Request interrupted')) return null;
  if (text.startsWith('You are the coordinator of the factory')) {
    // a turn Tiller started: the person's own words among its rows make it their request
    if (/^A (?:message|An answer) of the user |^An answer of the user /m.test(text)) return {};
    return { why: /## What needs you[\s\S]*?\balert\b[\s\S]*?## Standing rules/.test(text) ? 'alert' : 'inbox' };
  }
  // a card that runs again because the last run did not get to its end
  if (/^Run \d+ of this round:/m.test(text)) return { why: 'retry' };
  return {};
}

type Block = { type?: string; text?: string; content?: unknown; is_error?: boolean };
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? (c as Block[]).map((x) => (typeof x.text === 'string' ? x.text : '')).join(' ') : '');

/** A row of a Claude Code transcript that is no answer of the model: it moves where the transcript stands. `agent`: the file is an agent's. */
export function claudeRow(d: { type?: string; uuid?: string; isMeta?: boolean; isCompactSummary?: boolean; origin?: { kind?: string }; message?: { content?: unknown }; attachment?: { type?: string; commandMode?: string; prompt?: unknown; origin?: { kind?: string } } }, turn: Turn | undefined, inherited: Why | undefined, agent = false, cause: Cause = () => undefined): Turn | undefined {
  // a notice is what launched it: the end of what the person asked for is still their request
  const handed = (text: string): Handed | undefined => {
    const launch = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1];
    return launch ? cause(launch) : undefined;
  };
  const causeOf = (text: string): Why | undefined => {
    const why = handed(text);
    return why === undefined ? 'notice' : why === 'watch' ? 'inbox' : why || undefined;
  };
  if (d.type === 'attachment' && d.attachment?.type === 'queued_command' && turn) {
    if (d.attachment.commandMode === 'task-notification') {
      // the factory's inbox speaking has the turn from here on; the end of other work does not change whose turn it is
      return handed(textOf(d.attachment.prompt)) === 'watch' ? { ...turn, id: d.uuid ?? turn.id, why: 'inbox' } : turn;
    }
    // to an agent it is more of its task, and a task of the person's makes the agent theirs; else who spoke while the turn ran has it from here on
    if (agent) return cause(sayKey(textOf(d.attachment.prompt))) === '' ? { id: d.uuid ?? turn.id } : turn;
    const said = triggerOf(textOf(d.attachment.prompt).trimStart(), d.attachment.origin?.kind ?? '', false);
    return said ? { id: d.uuid ?? turn.id, ...said } : turn;
  }
  if (d.type !== 'user') return turn;
  const content = d.message?.content;
  const results = Array.isArray(content) ? (content as Block[]).filter((x) => x.type === 'tool_result') : [];
  if (results.length) return turn ? { ...turn, fault: results.some((r) => r.is_error === true && isFault(textOf(r.content))) } : turn;
  const text = textOf(content).trimStart();
  const t = triggerOf(text, d.origin?.kind ?? '', d.isMeta === true || d.isCompactSummary === true);
  if (!t || (turn && !text)) return turn;
  // the words an agent is given are the turn that started it, handed on
  const theirs = agent && cause(sayKey(text)) === '';
  const why = theirs ? undefined : t.why === 'notice' ? causeOf(text) : (t.why ?? (turn ? (agent ? turn.why : undefined) : inherited));
  return { id: d.uuid ?? '?', ...(why ? { why } : {}) };
}
