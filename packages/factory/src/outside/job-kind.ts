// What a running job does, from its command (a `heavy` call) or its names (a CI job), and which card it works on. Only
// the kind and the card's number leave here, never the command.
import type { JobKind } from '@tiller/protocol/views';

const COMMAND: [JobKind, RegExp][] = [
  ['typecheck', /(?:^|[\s/])(?:vue-)?tsc(?:\s|$)|run\s+typecheck|\stypecheck(?:\s|$)/],
  ['e2e', /playwright|test:e2e|accept-run|(?:^|\s)(?:\.\/)?e2e\/|(?:^|[\s/])\S*e2e\S*\.[mc]?js(?:\s|$)|(?:^|\s)e2e(?:[\s:]|$)/],
  ['deploy', /(?:^|[\s/])deploy(?:\.sh)?(?:\s|$)|run\s+deploy|eas\s+submit/],
  ['build', /next\s+build|run\s+build|\sbuild(?:\s|$)|(?:^|[\s/])gradlew?\s|assemble\w*|expo\s+export/],
  ['test', /vitest|jest|(?:^|\s)(?:p?npm)\s+(?:--filter\s+\S+\s+)?(?:run\s+)?(?:test|check)(?:[\s:]|$)|test\.sh|unittest|pytest|test_\S+\.py/],
  ['lint', /biome|eslint|(?:^|\s)lint(?:[\s:]|$)/],
];

export const commandKind = (command: string): JobKind => COMMAND.find(([, re]) => re.test(command))?.[0] ?? 'other';

const CI: [JobKind, RegExp][] = [
  ['e2e', /e2e|playwright|nightly/],
  ['deploy', /deploy|release|publish|submit/],
  ['typecheck', /typecheck|type check|\btsc\b/],
  ['build', /build|assemble/],
  ['lint', /lint|biome/],
  ['test', /test|check|\bci\b|verify/],
];

export const ciKind = (names: string): JobKind => CI.find(([, re]) => re.test(names.toLowerCase()))?.[0] ?? 'other';

/** The card a folder or branch is named after ("req-656-1" is REQ-656, "REQ-474.8" is REQ-474); undefined: it names none. */
export function cardOf(name: string): string | undefined {
  // "run-<pid>-<n>" is a landing's scratch folder, not a card
  const m = [...name.matchAll(/(?<=^|[-/_])([a-z][a-z0-9]{1,4})-(\d+)(?=[-/_.]|$)/gi)].find((x) => x[1]?.toLowerCase() !== 'run');
  return m ? `${(m[1] as string).toUpperCase()}-${m[2]}` : undefined;
}
