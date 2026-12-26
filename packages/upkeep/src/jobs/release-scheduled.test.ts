// Where production deploys on a daily schedule (REQ-726): the merge ends the release, and production is judged when it took it.
import { describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { PASS, stand } from './testing/release.ts';

/** One accepted change that passed the nightly tests; the merge starts no deploy. */
async function nightly() {
  const s = await stand();
  s.jobs.release.auto = true;
  s.jobs.release.deploy_on = 'schedule';
  s.jobs.release.risk = [];
  s.jobs.release.rollback = { workflow: 'rollback.yml', ref: 'main', inputs: { target: 'production' } };
  s.hub.deploys = false;
  s.hub.real = true;
  let nights = 0;
  const next = (card: string): string => {
    const sha = s.card(card);
    s.build('staging', sha);
    s.runOf(sha, 'check', 'green');
    s.put({ kind: 'nightly', ref: `e2e:${++nights}`, data: { suite: 'e2e', repo: 'me/web', sha, full: true, crashed: false, passed: 1, skipped: 0, passed_tests: [], failed: [], flaky: [] } });
    return sha;
  };
  const sha = next('REQ-1');
  const round = async (min = 1): Promise<void> => {
    s.later(min);
    await s.r.round();
  };
  const day = () => s.r.pipeline()?.days?.[0];
  const line = () => s.log.events('auto').findLast((e) => e.data.state !== 'not_released')?.data;
  /** Started, walked to its end, and seen by the next round. */
  const merged = async (): Promise<void> => {
    await round();
    await waitFor(() => s.runs()[0]?.outcome !== 'running', 'the end of the run');
    await round();
  };
  /** To just after the next 03:00, and what the schedule does then. */
  const deploy = async (build?: string): Promise<void> => {
    const at = new Date(line()?.watch_from as string).getTime();
    s.later(Math.ceil((at - Date.parse(s.now())) / 60_000) + 1);
    if (build) s.build('production', build);
    await s.r.round();
  };
  const back = () => s.hub.calls.filter((c) => c.startsWith('dispatch'));
  return { ...s, sha, next, round, day, line, merged, deploy, back };
}

describe('a release where production deploys on a schedule (REQ-726)', { timeout: SPAWN_TIMEOUT }, () => {
  test('through with the merge, no deploy waited for, and the next batch still goes', async () => {
    const s = await nightly();
    await s.merged();
    expect(s.runs()[0]).toMatchObject({ outcome: 'done', stages: [{ stage: 'pr' }, { stage: 'pr_ci' }, { stage: 'merge', state: 'ok' }] });
    expect(s.runs()[0]?.stages).toHaveLength(3);
    expect(s.day()).toMatchObject({ state: 'merged', items: ['REQ-1'] });
    await s.round();
    expect([s.day()?.state, s.runs().length]).toEqual(['merged', 1]);
    s.next('REQ-2');
    await s.merged();
    expect([s.runs().map((r) => r.outcome), s.day(), s.faults]).toMatchObject([['done', 'done'], { state: 'merged' }, []]);
  });

  test('before the hour the old version is no way back; after it the new one is watched and counts', async () => {
    const s = await nightly();
    await s.merged();
    await s.round(60);
    s.hub.health = 'bad';
    await s.round(5);
    await s.round(5);
    expect([s.day()?.state, s.back()]).toEqual(['merged', []]);
    s.hub.health = 'ok';
    await s.deploy(s.hub.merge);
    expect(s.day()).toMatchObject({ state: 'watching' });
    await s.round(30);
    expect([s.day(), s.back()]).toMatchObject([{ state: 'released', items: ['REQ-1'] }, []]);
  });

  test('unwell after the deploy: rollback.yml puts the version before back, for all that went together', async () => {
    const s = await nightly();
    await s.merged();
    s.next('REQ-2');
    await s.merged();
    await s.deploy(s.hub.merge);
    expect(s.day()).toMatchObject({ state: 'watching', items: ['REQ-1', 'REQ-2'] });
    s.hub.health = 'bad';
    await s.round();
    await s.round(3);
    expect(s.day()).toMatchObject({ state: 'rolling_back', why: 'unhealthy' });
    expect(s.back()).toEqual([`dispatch rollback.yml main ${JSON.stringify({ target: 'production', sha: s.base })}`]);
  });

  test('silent after the hour, with no version to be seen: taken back too', async () => {
    const s = await nightly();
    await s.merged();
    s.hub.health = 'silent';
    await s.deploy();
    await s.round(6);
    expect([s.day(), s.back().length]).toMatchObject([{ state: 'rolling_back', why: 'unhealthy' }, 1]);
  });

  test('a deploy that never comes is told after two hours, and nothing is taken back', async () => {
    const s = await nightly();
    await s.merged();
    await s.deploy();
    expect(s.day()).toMatchObject({ state: 'merged' });
    await s.round(120);
    expect([s.day(), s.back()]).toMatchObject([{ state: 'failed', why: 'not_deployed' }, []]);
  });

  test('one merged after the hour waits for the next, when the one before never came', async () => {
    const s = await nightly();
    await s.merged();
    await s.deploy();
    s.next('REQ-2');
    await s.merged();
    await s.round(120);
    expect(s.log.events('auto').filter((e) => e.data.why === 'not_deployed').map((e) => e.data.items)).toEqual([['REQ-1']]);
    expect(s.log.events('auto').findLast((e) => e.data.items.includes('REQ-2'))?.data).toMatchObject({ state: 'merged', why: '' });
  });

  test('the release button ends with the merge too', async () => {
    const s = await nightly();
    s.jobs.release.auto = false;
    await s.r.round();
    expect((await s.start({ mode: 'live', passphrase: PASS })).status).toBe(200);
    await waitFor(() => s.runs()[0]?.outcome !== 'running', 'the end of the run');
    expect([s.runs()[0]?.outcome, s.runs()[0]?.failed_stage, s.faults]).toEqual(['done', undefined, []]);
  });
});
