// Release, nightly tests and cleaning (REQ-712): a part of its own beside the core. It takes what the core offers every
// part (log, effects, reading) and the core imports nothing of it: only the composition roots put it in.
import { fileURLToPath } from 'node:url';
import type { Env, Part } from '../../factory/src/contract/ports.ts';
import { memberOf } from '../../factory/src/contract/projects.ts';
import type { Shapes } from '../../factory/src/contract/shapes.ts';
import { parsed, runFor, type Addon } from '../../factory/src/jobs/index.ts';
import type { Reader } from '../../factory/src/outside/outside.ts';
import { Cleaner } from './jobs/clean.ts';
import { Nightly } from './jobs/nightly.ts';
import { Releases } from './jobs/release.ts';
import { JobSettings } from './jobs/settings.ts';

/** What moves a release or a card. Not the readings and the use of AI, which come all the time. */
const WORK = ['card', 'field', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'link', 'build', 'arrived', 'run', 'question', 'answer', 'wait', 'wait_end', 'effect', 'release', 'auto', 'nightly', 'setting', 'carried'] as const;

function jobs(env: Omit<Env, 'outside'>, reader: Reader): ReturnType<Addon['jobs']> {
  const run = runFor(env);
  const settings = parsed(env, JobSettings);
  let made: Cleaner | undefined;
  /** Made when it is first needed: a factory without the setting has none. */
  const cleaner = (): Cleaner => (made ??= new Cleaner({ ...env, run, settings: () => settings().janitor, repos: () => env.settings.repos, worktrees_dir: () => env.settings.work?.worktrees_dir }));
  const releases = new Releases({ ...env, outside: reader, run, jobs: settings });
  const nightly = new Nightly({ ...env, reader, jobs: settings });

  /** The release belongs to the project of the repository that releases, the nightly run to that of its own. */
  const of = (project: string): Part['views'] => {
    const theirs = <T>(repo: () => string | undefined, make: () => T) => (): T => {
      const id = repo();
      return (id !== undefined && memberOf(env.settings, project).has(id) ? make() : undefined) as T;
    };
    const released = (): string | undefined => releases.repo();
    return {
      'cockpit.e2e': theirs<Shapes['cockpit.e2e']>(() => settings().github?.nightly?.repo, () => nightly.view()),
      'cockpit.release': theirs<Shapes['cockpit.release']>(released, () => releases.ahead()),
      'cockpit.release_journey': theirs<Shapes['cockpit.release_journey']>(released, () => releases.journey()),
      'cockpit.release_pipeline': theirs<Shapes['cockpit.release_pipeline']>(released, () => releases.pipeline()),
    };
  };
  // what a release still waits for on GitHub or a machine, which tells of it late or not at all
  const unfinished = (): number | undefined => (env.log.one(`SELECT 1 AS x FROM card WHERE state NOT IN ('done', 'dropped')`) ? 60_000 : undefined);
  return {
    of,
    views: { 'cockpit.e2e': () => nightly.view(), 'cockpit.release': () => releases.ahead(), 'cockpit.release_journey': () => releases.journey(), 'cockpit.release_pipeline': () => releases.pipeline() },
    reads: { 'cockpit.e2e': WORK, 'cockpit.release': WORK, 'cockpit.release_journey': WORK, 'cockpit.release_pipeline': WORK },
    doers: { clean: (args) => cleaner().doer(args), ...releases.doers },
    observers: { clean: (args, at) => cleaner().observer(args, at), ...releases.observers },
    commands: { 'release/start': releases.start },
    rounds: [
      { name: 'nightly', every_ms: 15 * 60_000, limit_ms: 20 * 60_000, run: () => nightly.round() },
      { name: 'release', every_ms: 5 * 60_000, limit_ms: 30 * 60_000, on: ['build', 'arrived', 'pull', 'run', 'verdict', 'sent_back', 'dropped', 'answer', 'lease_end', 'nightly'], next: unfinished, run: () => releases.round() },
      // many folders one after the other, then docker
      { name: 'clean', every_ms: 5 * 60_000, limit_ms: 4 * 60 * 60_000, next: () => (settings().janitor ? 60_000 : undefined), run: () => (settings().janitor ? cleaner().due() : undefined) },
      { name: 'idle', every_ms: 5 * 60_000, limit_ms: 10 * 60_000, next: () => (settings().janitor?.leftovers ? 30_000 : undefined), run: () => (settings().janitor?.leftovers ? cleaner().leftovers.sample() : undefined) },
    ],
  };
}

export const upkeep: Addon = { reader: fileURLToPath(new URL('./reader.ts', import.meta.url)), jobs };
