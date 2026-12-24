import { describe, expect, test } from 'vitest';
import { join } from 'node:path';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import { Asked } from '../front/questions.ts';
import { EventLog } from '../state/log.ts';
import { mergeBlocks, Merges } from './merge.ts';
import { JobSettings } from './settings.ts';

const sha = (c: string): string => c.repeat(40);
const settings = { repos: [{ id: 'me/web', aliases: ['web'] }] } as unknown as Settings;

function stand(o: { mode?: 'live' | 'withheld'; merge?: boolean; base?: string } = {}) {
  let tick = Date.UTC(2026, 11, 20);
  const clock = { now: () => new Date((tick += 1000)).toISOString() };
  const log = new EventLog(join(makeTemp('tiller-merge-'), 'log.db'), clock);
  const jobs = JobSettings.parse({ github: { automerge: { repo: 'me/web', base: o.base ?? 'dev', merge: o.merge ?? true } } });
  const effects = new EffectPort(log, o.mode ?? 'live');
  const hub = { calls: [] as string[], refuses: false, onAsk: undefined as (() => void) | undefined };
  const outside = {
    alive: () => clock.now(),
    ask: async (source: string) => (hub.calls.push(source), hub.onAsk?.(), { source, asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true, events: [] }),
  };
  const github = {
    squash: async (_: string, n: number) => {
      hub.calls.push(`squash #${n}`);
      if (hub.refuses) throw new Error('GitHub answered 405');
      put(pull(n, { state: 'merged' }));
      return sha('f');
    },
    dropBranch: async (_: string, branch: string) => void hub.calls.push(`drop ${branch}`),
  };
  const questions = new Asked(log);
  const merges = new Merges({ log, effects, outside, clock, settings, jobs: () => jobs, github, questions });
  effects.register(merges.doers, merges.observers);
  const put = (...e: EventIn[]): void => void log.append(...e);
  const pull = (n: number, more: object = {}): EventIn => ({ kind: 'pull', ref: `me/web#${n}`, data: { repo: 'me/web', state: 'open', head: sha(String(n)), base: 'dev', branch: `a-${n}`, cards: [`A-${n}`], checks: 'green', ...(('state' in more) ? {} : { ready: true }), ...more } });
  const p0 = (card: string, more: Record<string, string> = {}): void =>
    put({ kind: 'card', card, data: { by: 'person' } }, ...Object.entries({ priority: 'P0', verify: 'v', ...more }).map(([ref, value]): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'person' } })));
  return { log, hub, merges, jobs, effects, put, pull, p0, later: (min: number) => void (tick += min * 60_000) };
}

describe('the merging', () => {
  test('killed between asked and the result: a merge that GitHub shows is done, not failed, and not made again', async () => {
    const s = stand();
    const [ref, head] = ['me/web#1', sha('1')];
    const id = `pr.merge:${ref}:${head}:1`;
    s.put({ kind: 'effect', ref: id, data: { kind: 'pr.merge', phase: 'asked', args: { ref, head }, result: {} } }, s.pull(1, { state: 'merged', merge: sha('f') }));
    expect(await s.effects.ask('pr.merge', id, { ref, head })).toMatchObject({ phase: 'done', result: { sha: sha('f') } });
    expect(s.hub.calls.filter((c) => c.startsWith('squash'))).toEqual([]);
  });

  test('what is ready goes in after one more look, and its branch goes; what is not stays', async () => {
    const s = stand();
    s.put(s.pull(1), s.pull(2, { ready: false }), s.pull(3, { base: 'main' }));
    await s.merges.round();
    await s.merges.round();
    expect(s.hub.calls).toEqual(['pull:me/web#1', 'squash #1', 'drop a-1']);
  });

  test('a change seen at the last look stops it', async () => {
    const s = stand();
    s.put(s.pull(1));
    s.hub.onAsk = () => s.put(s.pull(1, { ready: false, held: ['hold_label'] }));
    await s.merges.round();
    expect(s.hub.calls).toEqual(['pull:me/web#1']);
  });

  test('a merge that failed says so and is tried again after ten minutes', async () => {
    const s = stand();
    s.hub.refuses = true;
    s.put(s.pull(1));
    await s.merges.round();
    await s.merges.round();
    expect([s.hub.calls.filter((c) => c === 'squash #1').length, mergeBlocks(s.log, settings, s.jobs.github.automerge).get('me/web#1')]).toEqual([1, 'merge_failed']);
    s.later(11);
    s.hub.refuses = false;
    await s.merges.round();
    expect(s.hub.calls.at(-1)).toBe('drop a-1');
  });

  test('an open P0 card goes first; one that waits for the person holds nothing', async () => {
    const s = stand();
    s.p0('P-9', { repo: 'web' });
    s.put(s.pull(1), s.pull(2, { p0: true }));
    await s.merges.round();
    expect(s.hub.calls.filter((c) => c.startsWith('squash'))).toEqual(['squash #2']);
    expect(mergeBlocks(s.log, settings, s.jobs.github.automerge).get('me/web#1')).toBe('p0_first');
    s.put({ kind: 'field', card: 'P-9', ref: 'hold', data: { value: 'for you', by: 'person' } });
    await s.merges.round();
    expect(s.hub.calls.filter((c) => c.startsWith('squash'))).toEqual(['squash #2', 'squash #1']);
  });

  test('beside the old one it is written down once for a commit, and nothing happens; switched off, a live one asks nothing', async () => {
    const s = stand({ mode: 'withheld', merge: false });
    s.put(s.pull(1));
    await s.merges.round();
    await s.merges.round();
    expect([s.hub.calls, s.log.events('effect').map((e) => e.data.phase)]).toEqual([[], ['withheld']]);
    const off = stand({ merge: false });
    off.put(off.pull(1));
    await off.merges.round();
    expect([off.hub.calls, off.log.events('effect')]).toEqual([[], []]);
  });

  test('a hotfix into production is never merged by itself, also where the rule says auto', async () => {
    const s = stand();
    s.jobs.github.merge_rules['me/web'] = 'auto';
    s.put({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging', hotfix: { base: 'dev', branch: 'main' } } } });
    s.put(s.pull(1, { base: 'main', p0: true }));
    s.p0('A-1');
    await s.merges.round();
    s.later(60);
    // nor one of a repository that has no road of its own here
    s.jobs.github.merge_rules['me/other'] = 'auto';
    s.put({ kind: 'setting', ref: 'repo:me/other', data: { by: 'tiller', value: { local: false, production: 'production', test_site: null, hotfix: { base: 'dev', branch: 'main' } } } });
    s.put({ kind: 'pull', ref: 'me/other#3', data: { repo: 'me/other', state: 'open', head: sha('3'), base: 'main', branch: 'b-3', cards: [], checks: 'green', ready: true } });
    await s.merges.round();
    expect([s.hub.calls, s.log.events('effect'), s.log.events('question')]).toEqual([[], [], []]);
  });

  test('a P0 hotfix that waits for the person at its gate does not hold the merges into the branch of the work', async () => {
    const s = stand();
    s.put({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging', hotfix: { base: 'dev', branch: 'main' } } } });
    s.p0('A-1');
    s.put(s.pull(1, { base: 'main' }), s.pull(2));
    await s.merges.round();
    expect(s.hub.calls.filter((c) => c.startsWith('squash'))).toEqual(['squash #2']);
  });

  test('never into the branch of production', async () => {
    const s = stand({ base: 'main' });
    s.put(s.pull(1, { base: 'main' }));
    await s.merges.round();
    expect(s.hub.calls).toEqual([]);
  });
});
