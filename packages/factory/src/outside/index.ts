// The outside part as main.ts takes it: the reading process, which the other parts ask, and what the pages get from it.
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Env, Outside, Part } from '../contract/ports.ts';
import { memberOf, projectFinder } from '../contract/projects.ts';
import type { Shapes } from '../contract/shapes.ts';
import { makeJobs, type Addon } from '../jobs/index.ts';
import { CostViews } from './cost.ts';
import { Reader } from './outside.ts';
import { startReader } from './read.ts';
import { OutsideSettings } from './settings.ts';
import { outsideViews } from './views.ts';
import { cardsOfSessions } from './whose.ts';

const OUTSIDE = ['health', 'services', 'machines', 'gateway', 'cockpit.runners', 'cockpit.hosts', 'cockpit.places', 'cockpit.ci'] as const;
const COST = ['cost', 'cockpit.tokens', 'cockpit.overhead_pct', 'cockpit.overhead', 'cockpit.trend30', 'cockpit.spend', 'cockpit.quota'] as const;

type Inside = Omit<Env, 'outside'>;

export function makeOutside(env: Inside, addon?: Addon): { outside: Outside; part: Part; close(): Promise<void> } {
  const script = addon?.reader;
  const reader = new Reader({ log: env.log, clock: env.clock, settings: env.settings, home: env.home, fault: env.fault, machine: hostname(), withheld: env.effects?.mode === 'withheld', ...(script ? { start: () => startReader(script) } : {}) });
  reader.open();
  return { outside: reader, part: partOf(env, reader, addon), close: async () => reader.close() };
}

export function partOf(env: Inside, reader: Reader, addon?: Addon): Part {
  const base = { log: env.log, reader, now: () => Date.parse(env.clock.now()) };
  /** `settings.outside` is a new object when the file changed. */
  let made: { from: unknown; front: unknown; views: Pick<Shapes, (typeof OUTSIDE)[number]> extends infer S ? { [K in keyof S]: () => S[K] } : never; cost: CostViews } | undefined;
  const now = (): NonNullable<typeof made> => {
    const { outside, front = {}, repos, timezone } = env.settings;
    if (made?.from === outside && made.front === env.settings.front) return made;
    const settings = OutsideSettings.parse(outside);
    const { cwd } = (front.coordinator ?? {}) as { cwd?: string };
    const cost = new CostViews({ ...base, timezone, reviews: join(env.home, 'reviews'),...(cwd ? { coordinator: cwd } : {}), ...(settings.monthly_cap_usd ? { cap: settings.monthly_cap_usd } : {}) });
    return (made = { from: outside, front: env.settings.front, views: outsideViews({ ...base, settings, repos, machine: reader.machine, timezone }), cost });
  };
  const views = [...OUTSIDE.map((k) => [k, () => now().views[k]()]), ...COST.map((k) => [k, () => now().cost.views()[k]])];
  const jobs = makeJobs(env, reader);
  const more = addon?.jobs(env, reader);
  /** The same views with only what belongs to one project. */
  const of = (project: string): Part['views'] => {
    const view = <K extends (typeof OUTSIDE)[number]>(k: K) => () => {
      const settings = OutsideSettings.parse(env.settings.outside);
      return outsideViews({ ...base, settings, repos: env.settings.repos, machine: reader.machine, timezone: env.settings.timezone, member: memberOf(env.settings, project) })[k]();
    };
    return {
      ...(Object.fromEntries(OUTSIDE.map((k) => [k, view(k)])) as Part['views']),
      ...more?.of(project),
      // the history of the live sessions agrees with their number
      'cockpit.trend30': () => {
        const find = projectFinder(env.log, env.settings);
        const cards = cardsOfSessions(env.log);
        const whole = now().cost;
        return { overhead: whole.views()['cockpit.trend30']?.overhead ?? [], live: whole.alive((ref) => find(cards.get(ref) ?? '') === project) };
      },
    };
  };
  return {
    name: 'outside', ...more, of,
    views: { ...(Object.fromEntries(views) as Part['views']), ...more?.views },
    doers: { ...more?.doers, ...jobs.doers },
    observers: { ...more?.observers, ...jobs.observers },
    rounds: [...(more?.rounds ?? []), ...jobs.rounds, { name: 'arrivals', every_ms: 5 * 60_000, limit_ms: 30 * 60_000, on: ['build', 'pull'], run: () => reader.arrivals() }],
  };
}
