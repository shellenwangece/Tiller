// Which model calls only wait or look again (REQ-677). The rule of the daily token account the card's numbers come from
// (tokenlib.py): a call counts by its first tool, a run of the check is not waiting, and tokens are weighted. Added here: the
// kind of command behind it, so that the largest one can be found.

/** Plain input equivalents of one call. */
export type Use = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
export const weigh = (u: Use): number => (u.cache_read_input_tokens ?? 0) * 0.1 + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.input_tokens ?? 0) + (u.output_tokens ?? 0) * 5;

const CHECK = /npm run check|tsc --noEmit|vitest run|pnpm (check|test|lint|typecheck|exec vitest|--filter)|prepush\.sh|scripts\/gate\.sh|npm test|test:db|test:money|playwright test|check:specs|check:ui|knip/;
/** The first kind that holds. Together they are what tokenlib.py calls waiting. */
const KINDS: [string, RegExp][] = [
  ['loop with sleep', /until .*; do|while .*sleep/],
  ['tail -f', /tail -f/],
  ['sleep, then look', /\bsleep \d/],
  ['output file of a command', /\.output\b/],
];

/** The kind of waiting of a tool call, or nothing when it is no waiting. */
export function waitKind(tool: string, input: unknown): string | undefined {
  if (tool === 'BashOutput' || tool === 'TaskOutput') return 'output of a background command';
  if (tool !== 'Bash') return undefined;
  const command = String((input as { command?: unknown } | null)?.command ?? '');
  return CHECK.test(command) ? undefined : KINDS.find(([, re]) => re.test(command))?.[0];
}
