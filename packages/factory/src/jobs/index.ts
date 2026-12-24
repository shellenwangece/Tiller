// The jobs of the part `outside`: what takes a card to its merge, beside what it reads. makeOutside puts them in, and beside
// them what is not the core's (an `Addon`: release, nightly tests and cleaning are packages/upkeep).
import type { Env, Part } from '../contract/ports.ts';
import { GithubWrites } from '../effects/github.ts';
import { run as realRun, type Run } from '../effects/run.ts';
import { systemd } from '../effects/units.ts';
import { lookOnly } from '../effects/withheld.ts';
import type { Reader } from '../outside/outside.ts';
import { Landings } from './land.ts';
import { Merges } from './merge.ts';
import { Reviews } from './review.ts';
import { JobSettings } from './settings.ts';

export type Jobs = Required<Pick<Part, 'doers' | 'observers' | 'rounds'>>;
/** A part of its own beside the core. `reader`: the script of the reading process, where it answers more than the core's. */
export type Addon = { reader?: string; jobs: (env: Omit<Env, 'outside'>, reader: Reader) => Jobs & Required<Pick<Part, 'views' | 'reads' | 'commands' | 'of'>> };

/** What jobs run programs with: one that only looks, where effects are withheld. */
export const runFor = (env: Pick<Env, 'effects'>): Run => (env.effects?.mode === 'withheld' ? lookOnly(realRun) : realRun);

/** `settings.outside` is a new object when the file changed: parsed once for each. */
export function parsed<T>(env: Pick<Env, 'settings'>, schema: { parse(v: unknown): T }): () => T {
  let read: { from: unknown; now: T } | undefined;
  return () => (read && read.from === env.settings.outside ? read : (read = { from: env.settings.outside, now: schema.parse(env.settings.outside) })).now;
}

/** `reader`: the main side of the reading process. */
export function makeJobs(env: Omit<Env, 'outside'>, reader: Reader): Jobs {
  const run = runFor(env);
  const settings = parsed(env, JobSettings);
  const merges = new Merges({ ...env, outside: reader, jobs: settings, github: new GithubWrites({ run }) });
  const landings = new Landings({ ...env, outside: reader, run });
  const reviews = new Reviews({ ...env, jobs: settings, run, units: systemd(run), github: new GithubWrites({ run }) });

  // what a job still waits for on GitHub or a machine, which tells of it late or not at all
  const openPull = (): number | undefined => (env.log.one(`SELECT 1 AS x FROM pull WHERE state = 'open'`) ? 60_000 : undefined);
  return {
    doers: { ...merges.doers, ...reviews.doers, ...landings.doers },
    observers: { ...merges.observers, ...reviews.observers, ...landings.observers },
    rounds: [
      { name: 'merge', every_ms: 5 * 60_000, limit_ms: 30 * 60_000, on: ['pull', 'answer', 'lease_end'], next: openPull, run: () => merges.round() },
      // one landing alone may take four hours (effects/land.ts)
      { name: 'land', every_ms: 5 * 60_000, limit_ms: 5 * 60 * 60_000, on: ['pull', 'lease_end'], next: openPull, run: () => landings.round() },
      // prepares a folder for each review it starts
      { name: 'review', every_ms: 5 * 60_000, limit_ms: 60 * 60_000, on: ['pull'], next: openPull, run: () => reviews.round() },
    ],
  };
}
