// The next deploy of the test site: the newest merge with green checks that is ahead of what the site runs, when nobody verifies
// there, not sooner than 15 minutes after the last one, and never a commit whose deploy failed.
import type { Log } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import { buildsOf, checksOn, titleOf, type Target } from './release-gate.ts';

type Site = NonNullable<Shapes['cockpit.release_pipeline']>['test_site'];
const SPACING_MS = 15 * 60_000;
const OVERDUE_H = 6;
/** A run that never ended is no longer waited for. */
const QUEUED_MS = 6 * 3_600_000;

/** Somebody looks at the test site now. A card says itself that it does not need it, or its merges are elsewhere. */
export const verifierThere = (log: Log, repo: string): boolean => log.all(`SELECT l.card FROM lease l JOIN card c ON c.card = l.card WHERE l.end_pos IS NULL AND (l.role = 'verify' OR l.role = 'person' AND c.state = 'to_verify')
    AND NOT EXISTS (SELECT 1 FROM field f WHERE f.card = l.card AND f.name = 'deploy' AND f.value = 'none')
    AND (EXISTS (SELECT 1 FROM merged m WHERE m.card = l.card AND m.repo = ?1 AND NOT m.hot) OR NOT EXISTS (SELECT 1 FROM merged m WHERE m.card = l.card))`, repo).length > 0;

/** The workflows give up on a build sooner than this. */
const BUILD_MS = 3_600_000;
/** As long as a reading of the runners holds (outside/views.ts). */
const READ_MS = 10 * 60_000;

/** A runner builds an image of the base branch now. Runners that cannot be read say nothing: no. */
function building(log: Log, repo: string, base: string, now: number): boolean {
  const read = log.one('SELECT answered_at AS at, ok FROM seen WHERE ref = ?', `runners:${repo}`);
  if (read && (!read.ok || now - Date.parse(String(read.at)) > READ_MS)) return false;
  const rows = log.all(`SELECT data ->> '$.value.busy' AS busy, data ->> '$.value.image' AS image, data ->> '$.value.since' AS since, max(pos) AS pos FROM event
    WHERE kind = 'reading' AND card = '' AND ref >= ?1 AND ref < ?1 || '~' GROUP BY ref`, `runner:${repo}:`);
  return rows.some((r) => !!r.busy && r.image === base && now - Date.parse(String(r.since)) < BUILD_MS);
}

export function testSite(log: Log, t: Target, now: number): Site {
  const { id: repo, base } = t.repo;
  const merged = log.all(`SELECT m.card, min(m.at) AS at FROM merged m JOIN card c ON c.card = m.card WHERE m.repo = ? AND m.on_test = 0 AND NOT m.hot AND c.state NOT IN ('done', 'dropped') GROUP BY m.card ORDER BY 2, 1`, repo);
  const waiting = merged.map((r) => ({ key: String(r.card), title: titleOf(log, String(r.card)), merged_at: String(r.at) }));
  const runs = log.all(`SELECT data ->> 'state' AS state, data ->> 'sha' AS sha, min(at) AS first, max(pos) AS pos FROM event WHERE kind = 'run' AND data ->> 'repo' = ?1 AND data ->> 'what' = 'deploy' AND data ->> 'branch' = ?2 GROUP BY ref`, repo, base);
  const ours = log.all(`SELECT ref, at, data ->> 'phase' AS phase FROM event WHERE kind = 'effect' AND ref LIKE 'deploy.test:%'`);
  // how each of them stands now
  const phases = new Map(ours.map((e) => [e.ref, e.phase]));
  const failed = new Set(runs.filter((r) => r.state === 'red').map((r) => String(r.sha)));
  const now_ = buildsOf(log, t.from)[0]?.sha;
  const since = now_ && log.one(`SELECT min(at) AS at FROM event WHERE kind = 'build' AND ref = ?1 AND data ->> 'sha' = ?2`, t.from, now_)?.at;
  const last = [...runs.map((r) => String(r.first)), ...ours.filter((e) => e.phase !== 'done').map((e) => String(e.at)), ...(since ? [String(since)] : [])].sort().at(-1);
  // the merges of the base branch, the newest first
  const line = log.all(`SELECT merge_sha AS sha FROM pull WHERE repo = ?1 AND state = 'merged' AND base = ?2 AND merge_sha IS NOT NULL ORDER BY merged_at DESC, merged_pos DESC`, repo, base).map((r) => String(r.sha));

  const bad = (sha: string): boolean => failed.has(sha) || ours.some((e) => e.phase === 'failed' && String(e.ref).startsWith(`deploy.test:${sha}:`));
  const next = newestGreen();

  /** The newest merge that can go, with the waiting cards it holds. Behind the newest one, only what is ahead of the site: never backwards. */
  function newestGreen(): { sha: string; items: string[] } | undefined {
    const there = new Set([now_, ...runs.filter((r) => r.state === 'green').map((r) => String(r.sha)), ...log.all('SELECT merge_sha FROM runs_now WHERE env = ?1 AND repo = ?2', t.from, repo).map((r) => String(r.merge_sha))]);
    const at = line.findIndex((sha) => there.has(sha));
    const lacks = log.all('SELECT card, merge_sha FROM merged WHERE repo = ? AND on_test = 0 AND NOT hot', repo);
    for (const [i, sha] of line.slice(0, Math.max(1, at < 0 ? line.length : at)).entries()) {
      // the newest holds them all; an older one holds a card when it has each merge the site lacks of it
      const items = waiting.map((w) => w.key).filter((key) => i === 0 || lacks.every((m) => m.card !== key || line.indexOf(String(m.merge_sha)) >= i));
      if (items.length && !bad(sha) && checksOn(log, sha) === 'green') return { sha, items };
    }
    return undefined;
  }

  const deploying = runs.some((r) => r.state === 'running' && now - Date.parse(String(r.first)) < QUEUED_MS);

  const decision = ((): Site['decision'] => {
    const hold = (reason: Extract<Site['decision'], { action: 'hold' }>['reason'], retry_at?: string): Site['decision'] => ({ action: 'hold', reason, ...(retry_at ? { retry_at } : {}) });
    if (!waiting.length) return hold('nothing_waiting');
    if (verifierThere(log, repo)) return hold('verifier_present');
    // also a start of ours that nobody knows the end of yet: it is not started a second time
    if (deploying || [...phases.values()].some((p) => p === 'asked' || p === 'unsure')) return hold('run_queued');
    if (last && now < Date.parse(last) + SPACING_MS) return hold('too_soon', new Date(Date.parse(last) + SPACING_MS).toISOString());
    const [head] = line;
    if (!head) return hold('no_head');
    return next ? { action: 'deploy', ...next } : hold(bad(head) ? 'failed_before' : 'not_green');
  })();
  const age = (w: { merged_at: string }): number => (now - Date.parse(w.merged_at)) / 3_600_000;
  const late = waiting.filter((w) => age(w) > OVERDUE_H);
  // the image of a commit is built by its checks on the base branch: green means it is there
  const built = !!waiting.length && (!!next || (!!line[0] && checksOn(log, line[0]) === 'green'));
  return {
    decision, waiting, ...(building(log, repo, base, now) ? { building: true } : {}), ...(deploying ? { deploying: true } : {}), ...(built ? { built: true } : {}), overdue: { overdue: late.length > 0, oldest_h: Math.floor(Math.max(0, ...waiting.map(age))), items: late.map((w) => w.key).sort() },
    verifiable: log.all(`SELECT DISTINCT m.card FROM merged m JOIN card c ON c.card = m.card WHERE m.repo = ? AND NOT m.hot AND c.state = 'to_verify' AND c.on_test = 1 AND c.verifying_since IS NULL ORDER BY 1`, repo).map((r) => String(r.card)), ...(last ? { last_deploy_at: last } : {}),
  };
}
