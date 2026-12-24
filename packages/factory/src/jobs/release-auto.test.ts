// The release nobody starts: up to what is accepted and passed the nightly tests, and never past a no or a failure.
import { describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { run } from '../effects/run.ts';
import { nightlyPassed } from './release-auto.ts';
import { History } from './release-git.ts';
import { stand } from './testing/release.ts';

type Stand = Awaited<ReturnType<typeof stand>>;

let nights = 0;
const night = (s: Stand, sha: string, o: { suite?: 'e2e' | 'db'; full?: boolean; crashed?: boolean; failed?: string[]; at?: string } = {}): void => {
  const suite = o.suite ?? 'e2e';
  s.put({ kind: 'nightly', ref: `${suite}:${++nights}`, ...(o.at ? { at: o.at } : {}), data: { suite, repo: 'me/web', sha, full: o.full ?? true, crashed: o.crashed ?? false, passed: 1, skipped: 0, passed_tests: [], failed: (o.failed ?? []).map((test) => ({ test, note: '' })), flaky: [] } });
};
const auto = async (o: Parameters<typeof stand>[0] = {}): Promise<Stand> => {
  const s = await stand(o);
  s.jobs.release.auto = true;
  return s;
};
const merged = (s: Stand): number => s.hub.calls.filter((c) => c.startsWith('merge')).length;
/** Nothing was asked for: no effect, no run, no call. */
const nothing = (s: Stand): void => expect([s.log.events('effect'), s.runs(), s.hub.calls]).toEqual([[], [], []]);

describe('the release by itself', { timeout: SPAWN_TIMEOUT }, () => {
  test('it goes up to the first change that is not accepted, once, without a passphrase, and the merge is on record', async () => {
    const s = await auto();
    const one = s.card('REQ-1');
    s.build('staging', one);
    s.runOf(one, 'check', 'green');
    const two = s.card('REQ-2', { accepted: false });
    s.build('staging', two);
    s.runOf(two, 'check', 'green');
    night(s, two);
    await s.r.round();
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release');
    expect(s.runs()[0]).toMatchObject({ mode: 'live', candidate: one, auto: true });
    // two was not merged into production's branch
    expect(s.git('rev-list', 'main').split('\n')).not.toContain(two);
    expect(s.r.pipeline()?.merges).toEqual([{ candidate: one, at: expect.any(String), auto: true, pr: '#901', merge: s.hub.merge }]);
    await s.r.round();
    await s.r.round();
    expect([merged(s), s.runs().length, s.faults]).toEqual([1, 1, []]);
  });

  test('no nightly, a red one, or one that ran before the change: nothing goes; the next green one lets it go', async () => {
    const s = await auto();
    night(s, s.base);
    const sha = await s.ready();
    nothing(s);
    night(s, sha, { failed: ['a test'] });
    await s.r.round();
    night(s, sha, { crashed: true });
    await s.r.round();
    night(s, sha);
    night(s, sha, { suite: 'db', failed: ['another'] });
    await s.r.round();
    nothing(s);
    night(s, sha, { suite: 'db' });
    await s.r.round();
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release');
    expect(merged(s)).toBe(1);
  });

  test('switched off, without the real release, beside the old Tiller, with red checks or a row that shuts the button: nothing is merged', async () => {
    for (const how of ['off', 'not_live', 'withheld', 'checks', 'row'] as const) {
      const s = await auto(how === 'not_live' ? { live: false } : how === 'withheld' ? { mode: 'withheld' } : {});
      if (how === 'off') s.jobs.release.auto = false;
      if (how === 'row') s.jobs.release.non_blocking = [];
      const sha = await s.ready();
      if (how === 'checks') s.runOf(sha, 'check', 'red');
      night(s, sha);
      await s.r.round();
      await s.r.round();
      expect([how, s.hub.calls, s.runs()]).toEqual([how, [], []]);
      expect(s.log.events('effect').map((e) => e.data.phase), how).toEqual(how === 'withheld' ? ['withheld'] : []);
    }
  });

  test('a person said no to this version: it stays', async () => {
    const s = await auto();
    const sha = await s.ready();
    s.asked.answer('release:production', { by: 'person', outcome: 'send_back', text: 'not now' });
    night(s, sha);
    await s.r.round();
    nothing(s);
  });

  test('after a release that failed, nothing more goes by itself', async () => {
    const s = await auto();
    s.hub.deploy = 'red';
    const sha = await s.ready();
    night(s, sha);
    await s.r.round();
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the failed release');
    const next = s.card('REQ-3');
    s.build('staging', next);
    s.runOf(next, 'check', 'green');
    night(s, next);
    await s.r.round();
    expect([s.runs().length, merged(s)]).toEqual([1, 1]);
  });

  test('the nightly is judged the same whatever the order it came in', async () => {
    const s = await stand();
    const sha = s.card('REQ-1');
    const repo = s.git('rev-parse', '--show-toplevel');
    const history = new History(run, () => repo);
    const passed = (): Promise<boolean> => nightlyPassed(s.log, history, 'me/web', sha);
    // the newer green one is read first, the older red one after it
    night(s, sha, { at: '2026-12-22T03:00:00.000Z' });
    night(s, sha, { at: '2026-12-21T03:00:00.000Z', failed: ['a test'] });
    expect(await passed()).toBe(true);
    night(s, sha, { at: '2026-12-22T09:00:00.000Z', full: false, failed: ['a test'] });
    expect(await passed()).toBe(false);
  });
});
