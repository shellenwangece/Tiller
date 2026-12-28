// A red check on the branch of the work opens a P0 card beside its alert (REQ-829): nobody has to notice it first.
import type { EventIn } from '../contract/events.ts';
import type { Env, Evidence } from '../contract/ports.ts';
import { nextKey } from '../state/next-key.ts';

/**
 * One card for each time the branch turned red (`lit_at` of its alert), and none while an earlier one of the branch is open
 * with no merge. `e`: what `base-red` found. A branch that is not the base of a repository on GitHub gets no card.
 */
export function redCard({ log, settings }: Pick<Env, 'log' | 'settings'>, e: Evidence, lit_at: string): void {
  const repo = settings.repos.find((r) => !r.local && e.on === `branch:${r.id}:${r.base}`);
  if (!repo) return;
  const all = `base-red:${e.on}:`;
  const src = `${all}${lit_at}`;
  const [run = '', sha = ''] = e.facts;
  log.alone(() => {
    if (log.one(`SELECT 1 AS x FROM event WHERE src = ?`, src)) return;
    // an earlier card of the branch still stands for this time: open with no merge, or dropped while the branch was red
    if (log.one(`SELECT 1 AS x FROM event e JOIN card c ON c.card = e.card WHERE e.kind = 'card' AND substr(e.src, 1, ?1) = ?2 AND ((c.state NOT IN ('done', 'to_release', 'dropped') AND c.merges = 0)
      OR EXISTS (SELECT 1 FROM event d WHERE d.kind = 'dropped' AND d.card = e.card AND d.at >= ?3))`, all.length, all, lit_at)) return;
    const card = nextKey(log, settings);
    const fields = {
      title: `CI is red on ${repo.aliases[0] ?? repo.id} ${repo.base}`,
      text: [`The checks of ${repo.id} ${repo.base} failed on ${sha.slice(0, 8)}.`, `Log: \`gh run view ${run.slice(run.lastIndexOf(':') + 1)} --log-failed\`.`, `Find the commit that broke it, mend it or take it back. Open the pull request into ${repo.base}, with [P0] in the title; production is not touched.`].join('\n'),
      verify: `The newest finished CI run on ${repo.base} is green`,
      priority: 'P0', repo: repo.aliases[0] ?? repo.id, deploy: 'none', source: 'ci',
    };
    log.append({ kind: 'card', card, data: { by: 'tiller' }, src }, ...Object.entries(fields).map(([ref, value]): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'tiller' } })));
  });
}
