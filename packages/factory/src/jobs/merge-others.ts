// Green pull requests of the other repositories (not the one of `automerge`, not the one of the release) that nobody merged.
// `outside.github.merge_rules` says per repository what happens: `auto` merges, `ask` puts it to the person, who merges it
// by saying yes. A repository without a rule is `ask`, and so is a pull request from a fork, whatever the rule.
// A hotfix (view `hot`) is none of these: it goes into production, and Tiller never merges it.
import type { Doer, Env, Log } from '../contract/ports.ts';
import { attempt, type MergeDeps } from './merge.ts';
import type { JobSettings } from './settings.ts';

const ID = 'merge:';
const LOOK_MS = 30_000;
type Pull = { ref: string; repo: string; head: string; open: boolean; ready: boolean; broken: boolean; fork: boolean; base: string; branch: string; title: string; cards: string[] };

function pullsOf(log: Log, ref?: string): Pull[] {
  return log.all(`SELECT p.ref, p.repo, p.head, p.state, p.checks, p.conflict, p.held, p.cards, e.data FROM pull p JOIN event e ON e.pos = p.pos
      WHERE p.ref LIKE '%#%' AND p.ref NOT IN (SELECT ref FROM hot) ${ref ? 'AND p.ref = ?' : `AND p.state = 'open'`} ORDER BY p.pos`, ...(ref ? [ref] : [])).map((r) => {
    const data = JSON.parse(String(r.data)) as { ready?: boolean; fork?: boolean; base: string; branch: string; title?: string };
    return {
      ref: String(r.ref), repo: String(r.repo), head: String(r.head), open: r.state === 'open', ready: !!data.ready,
      broken: r.checks === 'red' || !!r.conflict || String(r.held) !== '[]', fork: !!data.fork, base: data.base, branch: data.branch, title: data.title ?? '', cards: JSON.parse(String(r.cards)) as string[],
    };
  });
}

/** Undefined: this repository has its own road (`automerge`, the release), and nothing here touches it. */
function ruleOf(jobs: JobSettings, p: { repo: string; fork: boolean }): 'auto' | 'ask' | undefined {
  if (p.repo === jobs.github.automerge?.repo || p.repo === jobs.release.repo) return undefined;
  return p.fork ? 'ask' : (jobs.github.merge_rules[p.repo] ?? 'ask');
}

const lastSaid = (log: Log, id: string): string | undefined => {
  const q = log.latest('question', { ref: id });
  return q && log.events('answer', { ref: id }).find((a) => a.pos > q.pos && a.data.outcome !== 'defer')?.data.outcome;
};

export type OtherDeps = MergeDeps & Pick<Env, 'questions'>;

export class OtherMerges {
  constructor(private readonly d: OtherDeps) {}

  async round(): Promise<void> {
    this.takeBack();
    const { log } = this.d;
    for (const { ref } of pullsOf(log)) {
      // the merges before this one took their time
      const p = pullsOf(log, ref)[0];
      const rule = p && ruleOf(this.d.jobs(), p);
      // a worker that still works on it may push again
      if (!p?.open || !p.ready || !rule || p.cards.some((c) => log.one('SELECT 1 AS x FROM lease WHERE card = ? AND end_pos IS NULL', c))) continue;
      if (rule === 'ask') {
        const said = lastSaid(log, `${ID}${p.ref}:${p.head}`);
        if (said === undefined || said === 'withdrawn') this.ask(p);
        if (said !== 'approve') continue;
      }
      const r = await attempt(this.d, p);
      if (r?.phase !== 'failed') continue;
      const src = `merge-failed:${p.ref}:${p.head}`;
      log.appendIfNew({ kind: 'message', ref: src, data: { by: 'tiller', kind: 'message', text: `${p.ref} is not merged: ${String(r.result.error).slice(0, 300)}. It is tried again every 10 minutes.` }, src });
    }
  }

  private ask(p: Pull): void {
    const card = p.cards[0];
    this.d.questions.ask({
      kind: 'merge', by: 'tiller', text: `${p.ref} · ${p.branch} → ${p.base}`, options: [],
      about: { subject: card ? `item:${card}` : `pr:${p.ref}`, title: p.title || p.ref, version: p.head, consequence: { approve: 'merge.approve', send_back: 'merge.send_back', defer: 'defer' } },
    }, `${ID}${p.ref}:${p.head}`);
  }

  /** A question about a commit that is not the one to merge any more. Checks that run again take nothing back. */
  private takeBack(): void {
    const { log, questions } = this.d;
    for (const row of log.all(`SELECT DISTINCT ref FROM open_question WHERE kind = 'merge'`)) {
      const [, ref = '', head = ''] = /^merge:(.+):([0-9a-f]+)$/.exec(String(row.ref)) ?? [];
      const p = pullsOf(log, ref)[0];
      if (!p?.open || p.head !== head || p.broken || ruleOf(this.d.jobs(), p) !== 'ask') questions.answer(String(row.ref), { by: 'tiller', outcome: 'withdrawn', text: '' });
    }
  }

  /** The merge itself: the rule, the yes and the pull request are looked at once more. */
  readonly merge: Doer = async ({ ref, head }) => {
    const { log } = this.d;
    const now = (): Pull => {
      const p = pullsOf(log, String(ref))[0];
      const rule = p && ruleOf(this.d.jobs(), p);
      if (!p || !rule) throw new Error(`${String(ref)} is not merged here`);
      if (rule === 'ask' && lastSaid(log, `${ID}${p.ref}:${String(head)}`) !== 'approve') throw new Error('the user did not say yes');
      return p;
    };
    now();
    const seen = await this.d.outside.ask(`pull:${String(ref)}`, LOOK_MS);
    if (!seen.ok) throw new Error(`GitHub did not answer: ${seen.error ?? 'no answer'}`);
    const p = now();
    if (!p.open || !p.ready || p.head !== head) return { held: 'changed' };
    // the branch stays: another pull request may stand on it
    return { sha: await this.d.github.squash(p.repo, Number(/#(\d+)$/.exec(p.ref)?.[1]), p.head) };
  };
}
