import { freemem, hostname } from 'node:os';
import type { Clock, Log, Outside, Part, Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import { run as realRun, type Run } from '../effects/run.ts';
import { systemd, type Units } from '../effects/units.ts';
import { lookOnly } from '../effects/withheld.ts';
import { Workers } from './attempts.ts';
import { Dispatcher } from './dispatch.ts';
import { freeGb } from './limits.ts';
import { REST_MS, type Machine } from '../state/decide.ts';
import { driveCommands } from './commands.ts';
import { verifyCommands } from './verify.ts';
import { agentsView, dispatchView, patternsView, sessionsView } from './views.ts';

export type WorkOptions = {
  home: string; clock: Clock; log: Log; outside: Outside; settings: Settings; mode: 'live' | 'withheld'; url: string;
  fault(where: string, error: unknown): void;
  /** Stand-ins of a test. */
  units?: Units; run?: Run; machine?: () => Machine; rest_ms?: number; hold_ms?: number; uptime?: () => number;
};

/** The part `work`, and the two ports it owns: main.ts puts them into the `Env` of the others and registers their doers. */
export function makeWork(o: WorkOptions): { effects: EffectPort; attempts: Workers; dispatcher: Dispatcher; part: Part } {
  const run = o.mode === 'live' ? (o.run ?? realRun) : lookOnly(o.run ?? realRun);
  const effects = new EffectPort(o.log, o.mode, () => o.clock.now());
  const uptime = o.uptime ?? ((): number => performance.now());
  const attempts = new Workers({ ...o, uptime, run, effects, units: o.units ?? systemd(run) });
  const machine = o.machine ?? ((): Machine => ({ mem_gb: freemem() / 2 ** 30, disk_gb: freeGb(o.home) }));
  const dispatcher = new Dispatcher({ log: o.log, effects, settings: o.settings, workers: attempts, machine, now: () => o.clock.now(), uptime, rest_ms: o.rest_ms ?? REST_MS, ...(o.hold_ms === undefined ? {} : { hold_ms: o.hold_ms }), fault: o.fault });
  // the pages and the alerts ask the dispatcher itself who may start
  attempts.board = dispatcher;
  const seen = { log: o.log, clock: o.clock, settings: o.settings, workers: attempts, dispatcher, machine: hostname() };
  const part: Part = {
    name: 'work',
    views: { agents: () => agentsView(seen), sessions: () => sessionsView(seen), patterns: () => patternsView(seen), 'cockpit.dispatch': () => dispatchView(seen) },
    of: (project) => {
      const own = { ...seen, project };
      return { agents: () => agentsView(own), sessions: () => sessionsView(own), patterns: () => patternsView(own), 'cockpit.dispatch': () => dispatchView(own) };
    },
    doers: attempts.doers(),
    commands: { ...driveCommands({ ...seen, live: o.mode === 'live' }), ...verifyCommands({ log: o.log, settings: o.settings, workers: attempts, home: o.home, run }) },
    observers: attempts.observers(),
    rounds: [
      { name: 'dispatch', every_ms: 60_000, limit_ms: 10 * 60_000, on: ['card', 'field', 'pull', 'arrived', 'build', 'lease_end', 'verdict', 'sent_back', 'wait_end', 'answer', 'setting', 'review', 'run'], next: () => dispatcher.due(), run: () => dispatcher.round() },
      // not waited for: what is carried on may take as long as a release. A lookup that hangs has its own limit (effects/port.ts)
      { name: 'effects', every_ms: 5 * 60_000, limit_ms: 10 * 60_000, next: () => (effects.open().length ? 30_000 : undefined), run: () => void effects.settle().catch((e: unknown) => o.fault('effects', e)) },
    ],
  };
  effects.register(part.doers ?? {}, part.observers);
  return { effects, attempts, dispatcher, part };
}
