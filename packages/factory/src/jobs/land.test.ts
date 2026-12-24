// Tiller lands a handed-over branch itself: through the real start rule, the real reader of a repository without a remote and
// a stand-in for the landing command that keeps the same record.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { landId, toLand } from '../state/landing.ts';
import { cardsIn } from '../contract/names.ts';
import type { Outside } from '../contract/ports.ts';
import { run } from '../effects/run.ts';
import { inboxRows } from '../front/rows.ts';
import { branches } from '../outside/local.ts';
import { BUILD, standIn, type Stand } from '../work/testing/factory.ts';
import { Landings } from './land.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => s?.close());

/** `red`: the gate fails and says so in the record. `broken`: it ends badly and records nothing. */
const LAND = `b=$1; tip=$(git rev-parse "$b"); d=$(git rev-parse --git-common-dir)/tiller-land; mkdir -p "$d"
line() { printf '\\n{"at":"%s","branch":"%s","tip":"%s","verdict":"%s","merged":"%s"}' "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" "$b" "$tip" "$1" "$2" >> "$d/runs.jsonl"; }
[ -e "$PLAN/broken" ] && { echo "the main checkout has uncommitted files"; exit 1; }
[ -e "$PLAN/red" ] && { line red "$tip"; echo "check is red: the total is wrong"; exit 1; }
git merge -q --no-ff -m "Merge branch $b" "$b" && line landed "$(git rev-parse HEAD)"
`;

async function ready(): Promise<{ landings: Landings; effects: ReturnType<Stand['work']>['effects'] }> {
  s = await standIn(makeTemp('factory-land-'));
  const repo = s.settings.repos[0];
  if (!repo) throw new Error('no repository');
  repo.land = `sh '${s.at('plan', 'land')}'`;
  s.log.append({ kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: null, test_site: null, land: true } } });
  s.plan('land', LAND);
  s.plan('build', BUILD);
  s.plan('verify', 'sleep 100 & wait\n');
  const outside: Outside = {
    alive: () => s.clock.now(),
    ask: async (source) => {
      for (const e of await branches(repo)) if (e.kind === 'pull') s.log.appendIfNew({ ...e, data: { ...e.data, cards: cardsIn(String(e.data.branch), () => true) } });
      return { source, asked_at: s.clock.now(), answered_at: s.clock.now(), late_ms: 0, ok: true, events: [] };
    },
  };
  const { effects } = s.work();
  const landings = new Landings({ home: s.at('home'), log: s.log, effects, outside, clock: s.clock, settings: s.settings, run, scope: [] });
  effects.register(landings.doers, landings.observers);
  s.card('A-1', 'tool');
  await s.until('handed over', () => s.state('A-1') === 'to_merge');
  return { landings, effects };
}

test('a landing whose end nobody saw: not begun, still at work, or done; it is not run a second time', slow, async () => {
  const { landings, effects } = await ready();
  const p = toLand(s.log)[0];
  if (!p) throw new Error('nothing to land');
  const args = { repo: p.repo, branch: p.branch, head: p.head };
  const asked = (id: string): void => void s.log.append({ kind: 'effect', card: p.card, ref: id, data: { kind: 'branch.land', phase: 'asked', args, result: {} } });
  const phases = async (): Promise<string[]> => (await effects.settle()).map((r) => r.phase);
  asked(`${landId(p.ref, p.head)}1`);
  expect(await phases()).toEqual(['not_done']);
  asked(`${landId(p.ref, p.head)}2`);
  s.plan('land', `echo . >> "$PLAN/runs"; while [ ! -e "$PLAN/go" ]; do sleep 0.1; done\n${LAND}`);
  // the command of a Tiller that ended: it lives on
  const left = landings.doers['branch.land'](args);
  await waitFor(() => existsSync(s.at('plan', 'runs')), 'the command');
  expect(await phases()).toEqual(['unsure']);
  s.plan('go', '');
  await left;
  expect(await phases()).toEqual(['done']);
  expect([readFileSync(s.at('plan', 'runs'), 'utf8'), s.state('A-1')]).toEqual(['.\n', 'to_verify']);
});
const reasons = (): string[] => inboxRows(s.log).map((r) => r.reason);

test('a finished branch is landed without anybody, and the card goes on to its verifier', slow, async () => {
  const { landings } = await ready();
  expect(reasons()).not.toContain('waits-for-landing');
  await landings.round();
  expect(s.state('A-1')).toBe('to_verify');
});

test('a landing that the gate refuses goes back to a builder, who reads what it said; the next one lands', slow, async () => {
  const { landings } = await ready();
  s.plan('red', '');
  await landings.round();
  expect(s.state('A-1')).toBe('to_start');
  await s.until('built again', () => s.leases('A-1').length === 2 && s.state('A-1') === 'to_merge');
  expect(s.briefOf('A-1.2')).toContain('check is red: the total is wrong');
  rmSync(s.at('plan', 'red'));
  await landings.round();
  expect(s.state('A-1')).toBe('to_verify');
});

test('what is not the branch\'s fault is tried three times, ten minutes apart, and then the coordinator hears of it', slow, async () => {
  const { landings } = await ready();
  s.plan('broken', '');
  const tries = (): number => s.log.all(`SELECT 1 FROM event WHERE kind = 'effect' AND ref LIKE 'branch.land:%' AND data ->> 'phase' = 'done'`).length;
  await landings.round();
  await landings.round();
  expect([tries(), s.state('A-1'), reasons().includes('waits-for-landing')]).toEqual([1, 'to_merge', false]);
  for (let i = 0; i < 3; i++) {
    s.clock.ahead += 11 * 60_000;
    await landings.round();
  }
  expect(tries()).toBe(3);
  expect(inboxRows(s.log).find((r) => r.reason === 'waits-for-landing')?.text).toContain('Tiller tried 3 times');
});
