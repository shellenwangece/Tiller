// The jobs of the part `outside`: what it does on this machine and on GitHub, beside what it reads. makeOutside puts them in.
import type { Env, Part } from '../contract/ports.ts';
import { memberOf } from '../contract/projects.ts';
import type { Shapes } from '../contract/shapes.ts';
import { GithubWrites } from '../effects/github.ts';
import { run as realRun } from '../effects/run.ts';
import { systemd } from '../effects/units.ts';
import { lookOnly } from '../effects/withheld.ts';
import type { Reader } from '../outside/outside.ts';
import { Cleaner } from './clean.ts';
import { Landings } from './land.ts';
import { Merges } from './merge.ts';
import { Nightly } from './nightly.ts';
import { Releases } from './release.ts';
import { Reviews } from './review.ts';
import { JobSettings } from './settings.ts';

export type Jobs = Required<Pick<Part, 'views' | 'reads' | 'doers' | 'observers' | 'rounds' | 'commands' | 'of'>>;
/** What moves a release or a card. Not the readings and the use of AI, which come all the time. */
const WORK = ['card', 'field', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'link', 'build', 'arrived', 'run', 'question', 'answer', 'wait', 'wait_end', 'effect', 'release', 'auto', 'nightly', 'setting', 'carried'] as const;

/** `reader`: the main side of the reading process. */
export function makeJobs(env: Omit<Env, 'outside'>, reader: Reader): Jobs {
  const run = env.effects?.mode === 'withheld' ? lookOnly(realRun) : realRun;
  /** `settings.outside` is a new object when the file changed. */
  let read: { from: unknown; now: JobSettings } | undefined;
  const settings = (): JobSettings => (read?.from === env.settings.outside ? read : (read = { from: env.settings.outside, now: JobSettings.parse(env.settings.outside) })).now;
  let made: Cleaner | undefined;
  /** Made when it is first needed: a factory without the setting has none. */
  const cleaner = (): Cleaner => (made ??= new Cleaner({ ...env, run, settings: () => settings().janitor, repos: () => env.settings.repos, worktrees_dir: () => env.settings.work?.worktrees_dir }));
  const releases = new Releases({ ...env, outside: reader, run, jobs: settings });
  const nightly = new Nightly({ ...env, reader, jobs: settings });
  const merges = new Merges({ ...env, outside: reader, jobs: settings, github: new GithubWrites({ run }) });
  const landings = new Landings({ ...env, outside: reader, run });

  const reviews = new Reviews({ ...env, jobs: settings, run, units: systemd(run), github: new GithubWrites({ run }) });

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
  // what a job still waits for on GitHub or a machine, which tells of it late or not at all
  const unfinished = (): number | undefined => (env.log.one(`SELECT 1 AS x FROM card WHERE state NOT IN ('done', 'dropped')`) ? 60_000 : undefined);
  const openPull = (): number | undefined => (env.log.one(`SELECT 1 AS x FROM pull WHERE state = 'open'`) ? 60_000 : undefined);
  return {
    of,
    views: { 'cockpit.e2e': () => nightly.view(), 'cockpit.release': () => releases.ahead(), 'cockpit.release_journey': () => releases.journey(), 'cockpit.release_pipeline': () => releases.pipeline() },
    reads: { 'cockpit.e2e': WORK, 'cockpit.release': WORK, 'cockpit.release_journey': WORK, 'cockpit.release_pipeline': WORK },
    doers: { clean: (args) => cleaner().doer(args), ...releases.doers, ...merges.doers, ...reviews.doers, ...landings.doers },
    observers: { clean: (args, at) => cleaner().observer(args, at), ...releases.observers, ...merges.observers, ...reviews.observers, ...landings.observers },
    commands: { 'release/start': releases.start },
    rounds: [
      { name: 'nightly', every_ms: 15 * 60_000, limit_ms: 20 * 60_000, run: () => nightly.round() },
      { name: 'release', every_ms: 5 * 60_000, limit_ms: 30 * 60_000, on: ['build', 'arrived', 'pull', 'run', 'verdict', 'sent_back', 'dropped', 'answer', 'lease_end', 'nightly'], next: unfinished, run: () => releases.round() },
      { name: 'merge', every_ms: 5 * 60_000, limit_ms: 30 * 60_000, on: ['pull', 'answer', 'lease_end'], next: openPull, run: () => merges.round() },
      // one landing alone may take four hours (effects/land.ts)
      { name: 'land', every_ms: 5 * 60_000, limit_ms: 5 * 60 * 60_000, on: ['pull', 'lease_end'], next: openPull, run: () => landings.round() },
      // prepares a folder for each review it starts
      { name: 'review', every_ms: 5 * 60_000, limit_ms: 60 * 60_000, on: ['pull'], next: openPull, run: () => reviews.round() },
      // many folders one after the other, then docker
      { name: 'clean',every_ms: 5 * 60_000, limit_ms: 4 * 60 * 60_000, next: () => (settings().janitor ? 60_000 : undefined), run: () => (settings().janitor ? cleaner().due() : undefined) },
      { name: 'idle', every_ms: 5 * 60_000, limit_ms: 10 * 60_000, next: () => (settings().janitor?.leftovers ? 30_000 : undefined), run:() => (settings().janitor?.leftovers ? cleaner().leftovers.sample() : undefined) },
    ],
  };
}
