// Tiller merges the finished pull requests into the base that the settings name (`outside.github.automerge`). Whether one is
// free is the reader's to say (`ready`); here: an open P0 card goes first, one at a time, and a look right before the merge.
import type { Doer, Env, Log, Observer, Settings } from '../contract/ports.ts';
import type { GithubWrites } from '../effects/github.ts';
import { OtherMerges } from './merge-others.ts';
import type { JobSettings } from './settings.ts';

type Auto = NonNullable<JobSettings['github']['automerge']>;
export type MergeDeps = Pick<Env, 'log' | 'effects' | 'outside' | 'clock' | 'questions'> & { settings: Settings; jobs: () => JobSettings; github: Pick<GithubWrites, 'squash' | 'dropBranch'> };
type Ready = { ref: string; head: string; branch: string; p0: boolean };
type Tried = { id: string; phase: string; sha: unknown; at: string } | undefined;
/** After a merge that failed or was held back at the last look. */
const AGAIN_MS = 10 * 60_000;
const LOOK_MS = 30_000;

const readyOf = (log: Log, a: Auto): Ready[] => log.all(`SELECT p.ref, p.head, e.data ->> 'branch' AS branch, e.data ->> 'p0' AS p0 FROM pull p JOIN event e ON e.pos = p.pos
    WHERE p.repo = ? AND p.state = 'open' AND e.data ->> 'base' = ? AND e.data ->> 'ready' ORDER BY cast(substr(p.ref, length(p.repo) + 2) AS INTEGER)`, a.repo, a.base)
  .map((r) => ({ ref: String(r.ref), head: String(r.head), branch: String(r.branch), p0: !!r.p0 }));

/** Open P0 cards of this repository (or of none named) that the factory works on: not one that waits for the person or has no Verify line yet. */
function p0Open(log: Log, settings: Settings, repo: string): Set<string> {
  const names = new Set([repo, ...(settings.repos.find((r) => r.id === repo)?.aliases ?? [])]);
  return new Set(log.all(`SELECT c.card, (SELECT value FROM field r WHERE r.card = c.card AND r.name = 'repo') AS repo FROM card c JOIN field f ON f.card = c.card AND f.name = 'priority' AND f.value = 'P0'
      -- nor a hotfix that waits for the person at its gate, or for its way back: that way is a merge of its own
      WHERE c.state NOT IN ('done', 'to_release', 'dropped') AND NOT EXISTS (SELECT 1 FROM label l WHERE l.card = c.card AND l.label IN ('on_hold', 'waits_for_person', 'asked_you', 'no_verify', 'at_gate', 'needs_backmerge', 'facts_conflict'))`)
    .filter((r) => !r.repo || names.has(String(r.repo))).map((r) => String(r.card)));
}
const goesFirst = (log: Log, p: Ready, p0: Set<string>): boolean => !p0.size || p.p0 || log.all('SELECT card FROM card_pull WHERE ref = ?', p.ref).some((r) => p0.has(String(r.card)));

/** The last try to merge this very commit. */
function tried(log: Log, p: Pick<Ready, 'ref' | 'head'>): Tried {
  const start = `pr.merge:${p.ref}:${p.head}:`;
  const r = log.one(`SELECT ref, at, data ->> 'phase' AS phase, data ->> '$.result.sha' AS sha, max(pos) AS pos FROM event WHERE kind = 'effect' AND substr(ref, 1, ?) = ?`, start.length, start);
  return r?.ref ? { id: String(r.ref), phase: String(r.phase), sha: r.sha, at: String(r.at) } : undefined;
}
const failed = (t: Tried): boolean => t?.phase === 'failed';

/** Why a pull request that GitHub would take is not merged: what only Tiller knows, for the page. */
export function mergeBlocks(log: Log, settings: Settings, a: Auto | undefined): Map<string, 'p0_first' | 'merge_failed'> {
  const out = new Map<string, 'p0_first' | 'merge_failed'>();
  if (!a) return out;
  const p0 = p0Open(log, settings, a.repo);
  for (const p of readyOf(log, a)) {
    if (!goesFirst(log, p, p0)) out.set(p.ref, 'p0_first');
    else if (failed(tried(log, p))) out.set(p.ref, 'merge_failed');
  }
  return out;
}

/**
 * Asks for the merge of this commit, unless it is merged, or was tried a moment ago. Beside the old Tiller (`withheld`) every
 * merge it would do is written down, once for a commit, to compare with what the old timer did.
 */
export async function attempt({ log, effects, clock }: MergeDeps, p: { ref: string; head: string }) {
  const last = tried(log, p);
  const now = Date.parse(clock.now());
  // asked and no end: the port knows whether it still runs, or looks up how far it came
  const open = last?.phase === 'asked' || last?.phase === 'unsure';
  const id = last && open ? last.id : `pr.merge:${p.ref}:${p.head}:${now}`;
  if (last && !open) {
    if (last.phase === 'done' && last.sha) return undefined;
    if (last.phase === 'withheld' && effects.mode === 'withheld') return undefined;
    if (last.phase !== 'withheld' && now - Date.parse(last.at) < AGAIN_MS) return undefined;
  }
  return effects.ask('pr.merge', id, { ref: p.ref, head: p.head });
}

export class Merges {
  private readonly others: OtherMerges;
  constructor(private readonly d: MergeDeps) {
    this.others = new OtherMerges(d);
  }

  async round(): Promise<void> {
    await this.others.round();
    const { log, effects, settings } = this.d;
    const a = this.d.jobs().github.automerge;
    if (!a || (effects.mode === 'live' && !a.merge)) return;
    for (const { ref } of readyOf(log, a)) {
      // the merges before this one took their time
      const p = readyOf(log, a).find((x) => x.ref === ref);
      if (p && goesFirst(log, p, p0Open(log, settings, a.repo))) await attempt(this.d, p);
    }
  }

  /** GitHub says whether it was merged: the same for the own repository and for the others. */
  readonly observers = {
    'pr.merge': (async ({ ref, head }) => {
      const seen = await this.d.outside.ask(`pull:${String(ref)}`, LOOK_MS);
      if (!seen.ok) return { is: 'unknown', why: `GitHub did not answer: ${seen.error ?? 'no answer'}` };
      const p = this.d.log.events('pull', { ref: String(ref) }).at(-1)?.data;
      if (!p) return { is: 'unknown', why: `${String(ref)} is not read` };
      if (p.state === 'open' || p.state === 'draft') return { is: 'not_done' };
      if (p.state === 'merged' && p.head === head) return { is: 'done', result: { sha: p.merge ?? head } };
      return { is: 'failed', error: p.state === 'merged' ? `${String(ref)} was merged with another version` : `${String(ref)} was closed without a merge` };
    }) as Observer,
  };

  readonly doers = {
    'pr.merge': (async (args, ...more) => {
      const { ref, head } = args;
      const a = this.d.jobs().github.automerge;
      if (String(ref).split('#')[0] !== a?.repo) return this.others.merge(args, ...more);
      if (!a?.merge) throw new Error('merging is switched off');
      if (a.base === this.d.jobs().release.branch || /^(main|master)$/.test(a.base)) throw new Error(`${a.base} is a branch of production, nothing is merged into it`);
      // a push, a label or a review since the last reading counts
      const seen = await this.d.outside.ask(`pull:${String(ref)}`, LOOK_MS);
      if (!seen.ok) throw new Error(`GitHub did not answer: ${seen.error ?? 'no answer'}`);
      const p = readyOf(this.d.log, a).find((x) => x.ref === ref && x.head === head);
      if (!p || !goesFirst(this.d.log, p, p0Open(this.d.log, this.d.settings, a.repo))) return { held: 'changed' };
      const sha = await this.d.github.squash(a.repo, Number(/#(\d+)$/.exec(p.ref)?.[1]), p.head);
      // merged is merged: a branch that stays is the cleaning's
      await this.d.github.dropBranch(a.repo, p.branch, p.head).catch(() => {});
      return { sha };
    }) as Doer,
  };
}
