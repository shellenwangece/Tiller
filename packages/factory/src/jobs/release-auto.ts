// The release nobody starts (REQ-650): where `release.auto` is set, the test branch goes into production's branch up to
// the newest build that has nothing unaccepted in it and that the nightly tests passed. A person's no and a release that
// failed hold it until a person acts.
import type { Log } from '../contract/ports.ts';
import { checksOn, recordOf, type Proposal, type Target } from './release-gate.ts';
import type { History } from './release-git.ts';
import { runsOf } from './release-road.ts';
import type { JobSettings } from './settings.ts';

/**
 * The nightly tests passed on something that holds `sha`: per suite that ever reported, the newest whole run is green, no
 * part run after it is red, and what it ran on has `sha` in its history. No report is not green.
 */
export async function nightlyPassed(log: Log, history: History, repo: string, sha: string): Promise<boolean> {
  const nights = log.events('nightly')
    .filter((n) => n.data.repo === repo && (n.data.suite === 'e2e' || n.data.suite === 'db'))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  const suites = [...new Set(nights.map((n) => n.data.suite))];
  for (const suite of suites) {
    const own = nights.filter((n) => n.data.suite === suite);
    const from = own.findLastIndex((n) => n.data.full);
    if (from < 0 || own.slice(from).some((n) => n.data.crashed || n.data.failed.length)) return false;
    if ((await history.has((own[from] as (typeof own)[number]).data.sha, sha)) !== true) return false;
  }
  return suites.length > 0;
}

/** A person said no, or later, to exactly this version. */
function refused(log: Log, question: string, sha: string): boolean {
  const asked = log.events('question', { ref: question });
  return log.events('answer', { ref: question }).some((a) => (a.data.outcome === 'send_back' || a.data.outcome === 'defer') && (asked.findLast((q) => q.pos < a.pos)?.data.about as { version?: string } | undefined)?.version === sha);
}

/** The version to release now by itself; undefined: none, and the next round looks again. */
export async function autoCandidate(log: Log, history: History, p: Proposal, t: Target, question: string, o: JobSettings['release'], now: number): Promise<string | undefined> {
  const runs = runsOf(log);
  if (runs.some((r) => r.outcome === 'running') || runs.find((r) => r.mode === 'live')?.outcome === 'failed') return undefined;
  for (const b of p.batches) {
    if (!b.range.ok || !b.changes.every((c) => c.approved) || !(await nightlyPassed(log, history, t.repo.id, b.sha))) continue;
    // What shuts the button shuts this too. Not `staging`: the test site may be further on, with what is not accepted yet.
    const shut = recordOf(log, { ...p, pick: b }, t, o, now)?.evidence?.some((e) => !['scope', 'checks', 'staging'].includes(e.id) && (e.status === 'gap' || (e.status === 'unknown' && !e.non_blocking)));
    return shut || checksOn(log, b.sha) !== 'green' || refused(log, question, b.sha) ? undefined : b.sha;
  }
  return undefined;
}
