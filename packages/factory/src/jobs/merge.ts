// Tiller merges the finished pull requests into the base that the settings name (`outside.github.automerge`). Whether one is
// free is the reader's to say (`ready`); here: what is P0 goes first and holds nothing else back, one at a time, and a look right before the merge.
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

/** The ready ones in the order they are merged: those of a P0 card (or labelled P0) before the rest. */
function inOrder(log: Log, a: Auto): Ready[] {
  const p0 = (p: Ready) => p.p0 || !!log.one(`SELECT 1 AS x FROM card_pull c JOIN field f ON f.card = c.card AND f.name = 'priority' AND f.value = 'P0' WHERE c.ref = ?`, p.ref);
  return readyOf(log, a).map((p) => ({ p, first: p0(p) })).sort((x, y) => Number(y.first) - Number(x.first)).map(({ p }) => p);
}

/** The last try to merge this very commit. */
function tried(log: Log, p: Pick<Ready, 'ref' | 'head'>): Tried {
  const start = `pr.merge:${p.ref}:${p.head}:`;
  const r = log.one(`SELECT ref, at, data ->> 'phase' AS phase, data ->> '$.result.sha' AS sha, max(pos) AS pos FROM event WHERE kind = 'effect' AND substr(ref, 1, ?) = ?`, start.length, start);
  return r?.ref ? { id: String(r.ref), phase: String(r.phase), sha: r.sha, at: String(r.at) } : undefined;
}
const failed = (t: Tried): boolean => t?.phase === 'failed';

/** Why a pull request that GitHub would take is not merged: what only Tiller knows, for the page. */
export function mergeBlocks(log: Log, _settings: Settings, a: Auto | undefined): Map<string, 'merge_failed'> {
  const out = new Map<string, 'merge_failed'>();
  if (!a) return out;
  for (const p of readyOf(log, a)) if (failed(tried(log, p))) out.set(p.ref, 'merge_failed');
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
    const { log, effects } = this.d;
    const a = this.d.jobs().github.automerge;
    if (!a || (effects.mode === 'live' && !a.merge)) return;
    for (const { ref } of inOrder(log, a)) {
      // the merges before this one took their time
      const p = readyOf(log, a).find((x) => x.ref === ref);
      if (p) await attempt(this.d, p);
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
      if (!p) return { held: 'changed' };
      const sha = await this.d.github.squash(a.repo, Number(/#(\d+)$/.exec(p.ref)?.[1]), p.head);
      // merged is merged: a branch that stays is the cleaning's
      await this.d.github.dropBranch(a.repo, p.branch, p.head).catch(() => {});
      return { sha };
    }) as Doer,
  };
}
