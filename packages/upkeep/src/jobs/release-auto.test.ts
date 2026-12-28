// The release nobody starts: up to what is accepted and passed the nightly tests, and never past a no or a failure.
import { describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { alarms } from '../../../factory/src/alerts/alarms.ts';
import type { Env } from '../../../factory/src/contract/ports.ts';
import { run } from '../../../factory/src/effects/run.ts';
import { releaseIsYours } from '../../../factory/src/front/questions.ts';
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
  // the change of `ready` is a migration: these tests take it for one that can be undone
  s.jobs.release.risk = [{ dimension: 'database', paths: ['**/migrations/**'] }];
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

/** One accepted change on the test site that passed the nightly tests, and a way back in the settings. */
async function drill(file = 'page.txt', text?: string) {
  const s = await auto();
  // as the product's own workflow asks for it: production is put back from its branch only
  s.jobs.release.rollback = { workflow: 'rollback.yml', ref: 'main', inputs: { target: 'production' } };
  const next = (card: string, path = `${card}.txt`, content?: string): string => {
    const sha = s.card(card, { file: path, ...(content ? { text: content } : {}) });
    s.build('staging', sha);
    s.runOf(sha, 'check', 'green');
    night(s, sha);
    return sha;
  };
  const sha = next('REQ-1', file, text);
  /** One round, so many minutes after the last. */
  const round = async (min = 1): Promise<void> => {
    s.later(min);
    await s.r.round();
  };
  /** Started, walked to its end, and seen by the next round. */
  const released = async (): Promise<void> => {
    await round();
    expect(day()).toMatchObject({ state: 'releasing', candidate: sha, items: ['REQ-1'] });
    await waitFor(() => s.runs()[0]?.outcome !== 'running', 'the end of the run');
    await round();
  };
  const day = () => s.r.pipeline()?.days?.[0];
  const back = () => s.hub.calls.filter((c) => c.startsWith('dispatch'));
  return { ...s, sha, next, round, released, day, back };
}

describe('the drills of the release by itself (REQ-582)', { timeout: SPAWN_TIMEOUT }, () => {
  test('a good one goes, is watched and counts', async () => {
    const s = await drill();
    await s.released();
    expect(s.day()).toMatchObject({ state: 'watching' });
    await s.round(30);
    await s.round();
    expect([s.day(), s.r.pipeline()?.days?.length, s.back(), s.faults]).toMatchObject([{ state: 'released', items: ['REQ-1'] }, 1, [], []]);
  });

  test('one that does not start is taken back, and nothing more goes by itself', async () => {
    const s = await drill();
    s.hub.deploy = 'red';
    await s.released();
    expect(s.day()).toMatchObject({ state: 'rolling_back', why: 'start_failed' });
    expect(s.back()).toEqual([`dispatch rollback.yml main ${JSON.stringify({ target: 'production', sha: s.base })}`]);
    await s.round();
    expect(s.day()).toMatchObject({ state: 'rolled_back' });
    await s.round(24 * 60);
    expect([s.day(), s.runs().length]).toMatchObject([{ state: 'not_released', why: 'release_failed' }, 1]);
  });

  test('errors ten minutes in are taken back, and the next version waits for the person', async () => {
    const s = await drill();
    await s.released();
    s.hub.health = 'bad';
    await s.round(10);
    expect(s.log.events('auto').at(-1)?.data).toMatchObject({ state: 'watching', bad_from: expect.any(String) });
    await s.round(2);
    expect(s.day()).toMatchObject({ state: 'rolling_back', why: 'unhealthy' });
    s.hub.health = 'ok';
    await s.round();
    expect(s.day()).toMatchObject({ state: 'rolled_back', items: ['REQ-1'] });
    s.next('REQ-2');
    await s.round(24 * 60);
    expect([s.day(), s.runs().length, s.r.pipeline()?.taken_back]).toMatchObject([{ state: 'not_released', why: 'taken_back' }, 1, true]);
  });

  test('a silence and a bad answer each have their own time', async () => {
    const s = await drill();
    await s.released();
    s.hub.health = 'silent';
    await s.round();
    await s.round(4);
    // the first bad answer after a silence is no two minutes of bad ones
    s.hub.health = 'bad';
    await s.round();
    expect([s.day()?.state, s.back()]).toEqual(['watching', []]);
    s.hub.health = 'silent';
    await s.round();
    await s.round(4);
    expect(s.back()).toEqual([]);
    await s.round();
    expect(s.day()).toMatchObject({ state: 'rolling_back', why: 'unhealthy' });
  });

  test('nothing is taken back under a release a person started meanwhile', async () => {
    const s = await drill();
    s.hub.deploy = 'red';
    await s.round();
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the failed release');
    s.later(1);
    s.put({ kind: 'release', ref: 'release-mine', data: { stage: 'merge', state: 'running', candidate: 'a'.repeat(40), live: true, by: 'person', detail: '' } });
    await s.round();
    expect([s.day(), s.back()]).toMatchObject([{ state: 'failed', why: 'superseded' }, []]);
  });

  test('a way back that does not get there is told', async () => {
    const s = await drill();
    await s.released();
    s.hub.health = 'bad';
    s.hub.rollback = false;
    await s.round();
    await s.round(3);
    await s.round(60);
    expect(s.day()).toMatchObject({ state: 'rollback_failed' });
  });

  test('paused: nothing goes, and the day says so', async () => {
    const s = await drill();
    s.hub.health = 'bad';
    await s.round();
    expect(s.day()).toMatchObject({ why: 'production_unhealthy' });
    s.hub.health = 'ok';
    s.jobs.release.auto = false;
    await s.round();
    expect([s.day(), s.runs(), s.log.events('effect')]).toMatchObject([{ state: 'not_released', why: 'paused' }, [], []]);
  });

  test('a database change that cannot be undone never goes by itself, also days later', async () => {
    const s = await drill('prisma/migrations/1/m.sql');
    s.jobs.release.risk = [{ dimension: 'database', paths: ['**/migrations/**'], irreversible: true }];
    await s.round();
    await s.round(48 * 60);
    expect([s.day(), s.runs(), s.hub.calls]).toMatchObject([{ state: 'not_released', why: 'irreversible' }, [], []]);
    // so the release is the person's to start, and the queue asks for it
    expect(releaseIsYours(s.r.pipeline(), s.r.journey())).toBe(true);
  });

  test('once the waiting version is merged outside Tiller, the queue asks no more', async () => {
    const s = await drill('prisma/migrations/1/m.sql');
    s.jobs.release.risk = [{ dimension: 'database', paths: ['**/migrations/**'], irreversible: true }];
    await s.round();
    const head = String(s.day() && s.log.events('auto').at(-1)?.data.candidate);
    s.put({ kind: 'pull', ref: 'me/web#990', data: { repo: 'me/web', state: 'merged', head, base: 'main', branch: 'release/by-hand', cards: [], merge: 'f'.repeat(40) } });
    expect(releaseIsYours(s.r.pipeline(), s.r.journey())).toBe(false);
  });

  test('a path that starts with a dot is matched by a rule that names it', async () => {
    const s = await drill('.github/workflows/deploy.yml');
    s.jobs.release.risk = [{ dimension: 'database', paths: ['.github/**'], irreversible: true }];
    await s.round();
    expect([s.day(), s.runs()]).toMatchObject([{ why: 'irreversible' }, []]);
  });

  test('code that deletes data never goes by itself, whatever its file is called (REQ-726)', async () => {
    for (const text of ['await db.user.delete({ where })', 'await tx.note.deleteMany()', 'await softDelete(id)', 'data: { deletedAt: new Date() }']) {
      const s = await drill('src/tidy.ts', text);
      await s.round();
      expect([text, s.day(), s.runs(), s.hub.calls]).toMatchObject([text, { state: 'not_released', why: 'deletes_data' }, [], []]);
      expect(releaseIsYours(s.r.pipeline(), s.r.journey())).toBe(true);
    }
  });

  test('a filter on what was deleted, and a test that deletes, go by themselves (REQ-726)', async () => {
    for (const [file, text] of [['src/list.ts', 'where: { deletedAt: null }, orderBy: { deletedAt: "desc" }'], ['src/list.test.ts', 'await db.user.deleteMany()']] as const) {
      const s = await drill(file, text);
      await s.round();
      expect([file, s.day()?.state]).toEqual([file, 'releasing']);
      await waitFor(() => s.runs()[0]?.outcome !== 'running', 'the end of the run');
    }
  });

  test('never switched on: nothing is written', async () => {
    const s = await drill();
    s.jobs.release.auto = false;
    await s.round();
    expect([s.log.events('auto'), s.runs()]).toEqual([[], []]);
  });

  test('accepted work that waits more than two days lights the alarm, by the time of its verdict', async () => {
    const s = await drill();
    const line = alarms({ log: s.log, settings: { repos: [], outside: {}, drive: {} }, effects: s.effects } as unknown as Env).find((a) => a.code === 'line-stuck');
    const at = (h: number) => line?.evidence(s.log, new Date(Date.parse(s.log.events('verdict')[0]?.at as string) + h * 3_600_000).toISOString()).filter((e) => e.on === 'env:production');
    // never switched on: no alarm
    expect(at(49)).toEqual([]);
    s.hub.health = 'bad';
    await s.round();
    expect([at(47), at(49)]).toMatchObject([[], [{ facts: ['REQ-1'] }]]);
  });
});
