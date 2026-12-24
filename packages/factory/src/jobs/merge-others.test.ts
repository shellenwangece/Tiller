import { describe, expect, test } from 'vitest';
import { join } from 'node:path';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import { Asked } from '../front/questions.ts';
import { EventLog } from '../state/log.ts';
import { Merges } from './merge.ts';
import { JobSettings } from './settings.ts';

const sha = (c: string): string => c.repeat(40);
const settings = { repos: [] } as unknown as Settings;

function stand(rules: Record<string, string> = {}) {
  let tick = Date.UTC(2026, 11, 20);
  const clock = { now: () => new Date((tick += 1000)).toISOString() };
  const log = new EventLog(join(makeTemp('tiller-merge-'), 'log.db'), clock);
  const jobs = JobSettings.parse({ github: { automerge: { repo: 'me/web', base: 'dev' }, merge_rules: rules } });
  const effects = new EffectPort(log, 'live');
  const hub = { calls: [] as string[], refuses: false };
  const outside = {
    alive: () => clock.now(),
    ask: async (source: string) => (hub.calls.push(source), { source, asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true, events: [] }),
  };
  const github = {
    squash: async (repo: string, n: number) => {
      if (hub.refuses) throw new Error('GitHub answered 405');
      hub.calls.push(`squash ${repo}#${n}`);
      put(pull(n, { state: 'merged', ready: false }, repo));
      return sha('f');
    },
    dropBranch: async () => void hub.calls.push('drop'),
  };
  const questions = new Asked(log);
  const merges = new Merges({ log, effects, outside, clock, settings, jobs: () => jobs, github, questions });
  effects.register(merges.doers);
  const put = (...e: EventIn[]): void => void log.append(...e);
  const pull = (n: number, more: object = {}, repo = 'me/app'): EventIn => ({ kind: 'pull', ref: `${repo}#${n}`, data: { repo, state: 'open', head: sha(String(n)), base: 'main', branch: `a-${n}`, title: 'Fix it', cards: [], checks: 'green', ready: true, ...more } });
  const open = () => questions.open().map((s) => s.ref);
  const say = (n: number, outcome: 'approve' | 'send_back', head = String(n)) => questions.answer(`merge:me/app#${n}:${sha(head)}`, { by: 'person', outcome, text: '' });
  const squashed = () => hub.calls.filter((c) => c.startsWith('squash'));
  return { log, hub, merges, put, pull, open, say, squashed, later: (min: number) => void (tick += min * 60_000) };
}

describe('green pull requests of the other repositories', () => {
  test('without a rule the person is asked once, and nothing is merged before the yes', async () => {
    const s = stand();
    s.put(s.pull(1), s.pull(2, { ready: false }));
    await s.merges.round();
    await s.merges.round();
    expect([s.open(), s.hub.calls, s.log.events('question').length]).toEqual([[`merge:me/app#1:${sha('1')}`], [], 1]);
    s.say(1, 'approve');
    await s.merges.round();
    await s.merges.round();
    expect(s.hub.calls).toEqual(['pull:me/app#1', 'squash me/app#1']);
  });

  test('a no is kept; a new commit is asked about again', async () => {
    const s = stand({ 'me/app': 'ask' });
    s.put(s.pull(1));
    await s.merges.round();
    s.say(1, 'send_back');
    await s.merges.round();
    expect([s.open(), s.squashed()]).toEqual([[], []]);
    s.put(s.pull(1, { head: sha('2') }));
    await s.merges.round();
    expect(s.open()).toEqual([`merge:me/app#1:${sha('2')}`]);
  });

  test('a question goes when its commit is not the one to merge, stays while checks run, and comes back', async () => {
    const s = stand();
    s.put(s.pull(1));
    await s.merges.round();
    s.put(s.pull(1, { checks: 'running', ready: false }));
    await s.merges.round();
    expect(s.open()).toHaveLength(1);
    s.put(s.pull(1, { checks: 'red', ready: false }));
    await s.merges.round();
    expect(s.open()).toEqual([]);
    s.put(s.pull(1));
    await s.merges.round();
    expect(s.open()).toHaveLength(1);
    s.put(s.pull(1, { state: 'closed', ready: false }));
    await s.merges.round();
    expect(s.open()).toEqual([]);
  });

  test('the rule auto merges without a question, but not a fork', async () => {
    const s = stand({ 'me/app': 'auto' });
    s.put(s.pull(1), s.pull(2, { fork: true }));
    await s.merges.round();
    expect([s.squashed(), s.open()]).toEqual([['squash me/app#1'], [`merge:me/app#2:${sha('2')}`]]);
  });

  test('the repository of automerge and that of the release are not touched', async () => {
    const s = stand({ 'me/web': 'auto' });
    s.put(s.pull(1, {}, 'me/web'));
    await s.merges.round();
    expect([s.hub.calls, s.open()]).toEqual([[], []]);
  });

  test('a merge that fails is told to the coordinator once, and tried again', async () => {
    const s = stand({ 'me/app': 'auto' });
    s.hub.refuses = true;
    s.put(s.pull(1));
    await s.merges.round();
    s.later(11);
    await s.merges.round();
    expect(s.log.events('message').map((e) => e.data.text)).toEqual([expect.stringContaining('405')]);
    s.hub.refuses = false;
    s.later(11);
    await s.merges.round();
    expect(s.squashed()).toEqual(['squash me/app#1']);
  });
});
