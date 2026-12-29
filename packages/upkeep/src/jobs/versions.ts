// The four versions of the version line on the home pages (REQ-651): production, the release branch, the test site and the
// test branch, and the cards on the way between them. The cards are the journey's own, so the line and the release agree.
import type { Log } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import { changesOf, newest } from './journey.ts';
import type { Target } from './release-gate.ts';

type Journey = NonNullable<Shapes['cockpit.release_journey']>;
type Versions = NonNullable<Journey['versions']>;
type Card = Versions['tonight'][number];

const FIX = /^(type:)?(bug|fix|hotfix)$/;
const NEW = /^(type:)?(feat|feature)$/;

/** The cards in the order they are read in: by priority, then fixes and new things, then by key. */
function cardsOf(log: Log, rows: { key: string; title: string }[]): Card[] {
  const field = (card: string, name: string): string => String(log.one('SELECT value FROM field WHERE card = ? AND name = ?', card, name)?.value ?? '');
  const ranked = rows.map((r) => {
    const words = [field(r.key, 'type'), ...(field(r.key, 'labels').toLowerCase().match(/[\w:-]+/g) ?? [])];
    const kind = words.some((w) => FIX.test(w)) || r.key.startsWith('BUG-') ? ('fix' as const) : words.some((w) => NEW.test(w)) ? ('new' as const) : undefined;
    const priority = /^P\d/.exec(field(r.key, 'priority'))?.[0] ?? 'P9';
    return { card: { key: r.key, title: r.title, ...(kind ? { kind } : {}) }, rank: `${priority}${kind ? 0 : 1}` };
  });
  return ranked.sort((a, b) => a.rank.localeCompare(b.rank) || a.card.key.localeCompare(b.card.key, 'en', { numeric: true })).map((r) => r.card);
}

export function versionsOf(log: Log, t: Target, branch: string, j: Journey, /** Set where accepted changes go by themselves: production's daily hour. */ daily: string | undefined): Versions {
  const test = changesOf(log, t.from).at(-1);
  const merged = newest(log, t, branch, ['merged']);
  const dev = newest(log, t, t.repo.base, ['merged']);
  const at = (sha: string | null | undefined, when?: string) => (sha ? { sha, ...(when ? { at: when } : {}) } : undefined);
  const points = { production: at(j.production?.sha, j.production?.at), main: at(j.sha, merged?.at), test: at(test?.sha, test?.at), dev: at(dev?.sha, dev?.at) };
  // Tonight is only what the release branch has and production has not; an accepted card that is not there yet is `ready`
  const gate = j.stages.find((s) => s.source === 'gate')?.id;
  const ahead = !!points.main && points.main.sha !== points.production?.sha;
  const inMain = (b: Journey['batch'][number]): boolean => ahead && !!b.step && b.step !== gate;
  return {
    auto: daily !== undefined,
    ...(daily ? { production_at: daily } : {}),
    names: { main: branch, dev: t.repo.base },
    ...Object.fromEntries(Object.entries(points).filter(([, v]) => v)),
    tonight: cardsOf(log, j.batch.filter((b) => b.verified && inMain(b))),
    // what only the phone app still waits for goes to its store, not into {main}: the floor counts it in its own frame
    ready: cardsOf(log, j.batch.filter((b) => b.verified && !inMain(b) && b.phone !== 'only')),
    verifying: cardsOf(log, j.batch.filter((b) => !b.verified)),
    queued: cardsOf(log, j.outside),
  };
}
