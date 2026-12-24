// Which model calls are the factory's own overhead (REQ-669). One call is judged by what triggered its turn and by what it did,
// never by who made it, and no model is asked: the same transcript gives the same numbers. docs/overhead.md has the rules.
import type { Data } from '../contract/events.ts';

export type Why = NonNullable<Data<'turn_use'>['why']>;
/** What a call did: the factory's bookkeeping, work on the result, anything else. */
export type Did = { book?: boolean; deliver?: boolean; other?: boolean };
/** Where a transcript stands: the turn and its trigger (nothing: the person or a task asked), and what waits for the next call. */
export type Turn = { id: string; why?: Why | undefined; /** The tool before was refused or broke. */ fault?: boolean; /** A notice came in the middle of the turn. */ notice?: boolean; /** The notice brings the end of an agent that the person's request launched. */ answers?: boolean };

/** A command of the factory's books, at the start of a part of a shell line. A new goal or card is what the person asked for. */
const BOOK = /^\s*(?:\w+=\S*\s+)*(?:(?:\S*\/)?(?:tiller|tl\.sh)\s+(?:--factory\s+\S+\s+)?(?:inbox|wait|ack|link|decision\s+(?:add|link)|card\s+(?:retry|tell)|verify\s+pass)|"?\$\{?\w+\}?"?\s+(?:inbox\s+(?:done|wait|reply)|ack|wait\s+set|card\s+retry)|(?:\S*\/)?inbox-watch(?:\.sh)?|inbox\s+(?:done|wait)|wait\s+set|card\s+retry|ack)(?=\s|$)/;
/** A part of a shell line that only surrounds another: where to run, what to show, what the books say. Beside it a command of the books stays one. */
const TRIVIAL = /^\s*(?:$|(?:cd|export|source|echo|printf|sleep|head|tail|cat|grep|awk|cut|tr|uniq|jq|wc|sort|ls|true|date|set)\b|\.\s|sed\s+-n\b|\w+=\S*\s*$|(?:for|do|done|while|if|then|fi)\b|(?:(?:\S*\/)?(?:tiller|tl\.sh)|"?\$\{?\w+\}?"?)\s+(?:status|inbox|list|log|show|help|card\s+show)\b)/;
/** Text in quotes and here-documents is not a command. */
const bare = (line: string): string => line.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '').replace(/"[^"]*[\s;|&][^"]*"|'[^']*[\s;|&][^']*'/g, 'Q').replace(/\d?>&\d/g, '');
/** Making or checking the result. */
const DELIVER = /^\s*(?:\w+=\S*\s+)*(?:heavy\s+)?(?:git\s+(?:-C\s+\S+\s+)?(?:add|commit|merge|push|rebase|revert|cherry-pick|mv|rm)\b|gh\s+pr\s+(?:create|merge)\b|(?:npx\s+)?(?:vitest|tsc|biome|playwright|next\s+build)\b|(?:pnpm|npm|yarn)\s+(?:\S+\s+){0,2}?(?:test|check|build|lint|run)\b|(?:\S*\/)?(?:gradlew|pytest)\b|cargo\s+(?:test|build)\b|go\s+(?:test|build)\b|sed\s+-i\b|(?:\S*\/)?scripts\/(?:gate|test|check|accept)[\w-]*\.sh\b)/;
const EDITS = /^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/;
/** Handing the person a result. */
const HANDS = /^(?:SendUserFile|Artifact)$/;
/** The words an agent is given that open with a card: the card's own work, whenever it was launched. */
const CARD_WORK = /^\s*(?:(?:Card|Verify)\s+)?[A-Z][A-Z0-9]*-\d+\b/;
/** The factory refused or broke. A person who says no, or a test that fails, is not this. */
const FAULT = /PreToolUse|hook (?:blocking )?error|blocked by (?:a )?hook|has been denied|requires approval|permission (?:for this action )?was denied|\btiller: refused|API Error|overloaded_error|No space left on device|JavaScript heap out of memory/i;
const BY_PERSON = /user doesn't want to|interrupted by user/i;

export function didOf(tool: string, input: unknown): Did {
  const x = (input ?? {}) as { command?: unknown; cmd?: unknown; file_path?: unknown };
  if (HANDS.test(tool)) return { deliver: true };
  // a note to the agent's own memory is no result
  if (EDITS.test(tool)) return /\/memory\//.test(String(x.file_path ?? '')) ? {} : { deliver: true };
  const command = x.command ?? x.cmd;
  const line = Array.isArray(command) ? command.join(' ').replace(/^(?:\S*\/)?(?:ba|z)?sh -l?c /, '') : typeof command === 'string' ? command : '';
  const parts = bare(line).split(/&&|\|\||[;|&\n]/);
  const book = parts.some((p) => BOOK.test(p));
  const deliver = parts.some((p) => DELIVER.test(p));
  const other = /^(?:Read|Grep|Glob|WebFetch|WebSearch)$/.test(tool) || parts.some((p) => !BOOK.test(p) && !TRIVIAL.test(p));
  return { ...(book ? { book } : {}), ...(deliver ? { deliver } : {}), ...(other ? { other } : {}) };
}

export const isFault = (text: string): boolean => FAULT.test(text) && !BY_PERSON.test(text);

/** The reason a call is overhead, or nothing. The first rule that holds decides. */
export function whyOf(trigger: Why | undefined, did: Did, fault: boolean): Why | undefined {
  // a call that also did something else is judged by its trigger, not as bookkeeping
  if (did.book && !did.deliver && !did.other) return 'bookkeeping';
  if (fault) return 'fault';
  // the result is not overhead, whoever woke the one who made it; what a hook or an alarm forces is
  if (did.deliver && trigger !== 'hook' && trigger !== 'alert') return undefined;
  return trigger;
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
export function claudeRow(d: { type?: string; uuid?: string; isMeta?: boolean; isCompactSummary?: boolean; origin?: { kind?: string }; message?: { content?: unknown }; attachment?: { type?: string; commandMode?: string; prompt?: unknown; origin?: { kind?: string } } }, turn: Turn | undefined, inherited: Why | undefined, agent = false, asked: (launch: string) => boolean = () => false): Turn | undefined {
  if (d.type === 'attachment' && d.attachment?.type === 'queued_command' && turn) {
    if (d.attachment.commandMode === 'task-notification') return { ...turn, notice: true };
    // to an agent it is more of its task; else who spoke while the turn ran has it from here on
    const said = agent ? null : triggerOf(textOf(d.attachment.prompt).trimStart(), d.attachment.origin?.kind ?? '', false);
    return said ? { id: d.uuid ?? turn.id, ...said } : turn;
  }
  if (d.type !== 'user') return turn;
  const content = d.message?.content;
  const results = Array.isArray(content) ? (content as Block[]).filter((x) => x.type === 'tool_result') : [];
  if (results.length) return turn ? { ...turn, fault: results.some((r) => r.is_error === true && isFault(textOf(r.content))) } : turn;
  const text = textOf(content).trimStart();
  const t = triggerOf(text, d.origin?.kind ?? '', d.isMeta === true || d.isCompactSummary === true);
  if (!t || (turn && !text)) return turn;
  // the words an agent is given are the turn that started it, handed on; a card's work is asked for whoever woke the launcher
  const woke = !turn && CARD_WORK.test(text) && (inherited === 'notice' || inherited === 'inbox' || inherited === 'peer') ? undefined : inherited;
  const why = t.why ?? (turn ? (agent ? turn.why : undefined) : woke);
  const launch = why === 'notice' ? /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1] : undefined;
  return { id: d.uuid ?? '?', ...(why ? { why } : {}), ...(launch && asked(launch) ? { answers: true } : {}) };
}
