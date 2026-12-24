// The checks of a repository without a remote, from the record of its landing tool (tools/land): the gate on a commit that came
// to the base some other way, and what runs once a day on the newest landing. A landing itself is a merged pull request.
import type { EventIn } from '../contract/events.ts';
import type { RepoSettings } from '../contract/ports.ts';

export type GateLine = { at: string; branch: string; tip: string; verdict: string; merged?: string; step?: string; result?: string; ms?: number };
/** The older ones are in the log from when they were new. */
const NEWEST = 10;

export function baseRuns(lines: GateLine[], repo: Pick<RepoSettings, 'id' | 'base'>): EventIn[] {
  return lines.flatMap((l) => {
    const daily = l.verdict === 'daily';
    const state = daily ? l.result : l.branch === repo.base ? l.verdict : undefined;
    if (state !== 'green' && state !== 'red') return [];
    const at = new Date(l.at).toISOString();
    const data = { repo: repo.id, workflow: daily ? `daily ${l.step}` : 'gate', branch: repo.base, sha: l.merged ?? l.tip, state, what: 'check' as const, ...(l.ms === undefined ? {} : { seconds: Math.round(l.ms / 1000) }) } as const;
    return [{ kind: 'run' as const, ref: `${repo.id}:${at}`, src: `gate:${repo.id}:${at}`, at, data }];
  }).slice(-NEWEST);
}
