// The release: the gate, the record, the road and its second try, and the test site.
// why-long: one stand with git, GitHub and both sites serves every case; splitting it would build that stand twice
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { alarms } from '../../../factory/src/alerts/alarms.ts';
import { Unsure, type Env } from '../../../factory/src/contract/ports.ts';
import { GithubWrites } from '../../../factory/src/effects/github.ts';
import{ liveRoad, runsOf } from './release-road.ts';
import { PASS, stand } from './testing/release.ts';

/** The reference model of an approval (REQ-696), from the events alone: a live run is of the version a person last approved before it. */
function strayRuns(log: Awaited<ReturnType<typeof stand>>['log']): string[] {
  let asked = '';
  let approved = '';
  const stray = new Set<string>();
  const rows = log.all(`SELECT kind, ref, data FROM event WHERE kind IN ('question', 'answer', 'release') ORDER BY seq`);
  for (const r of rows) {
    const d = JSON.parse(String(r.data)) as { about?: { version: string }; outcome?: string; candidate?: string; live?: boolean };
    if (r.kind === 'question' && r.ref === 'release:production') asked = d.about?.version ?? '';
    else if (r.kind === 'answer' && r.ref === 'release:production' && d.outcome === 'approve') approved = asked;
    else if (r.kind === 'release' && d.live && d.candidate !== approved) stray.add(`${String(r.ref)} ran ${d.candidate}, approved ${approved}`);
  }
  return [...stray];
}

describe('the gate',{ timeout: SPAWN_TIMEOUT }, () => {
  test('a hotfix is no part of the release of the main line: not its main step, not its batch, not the test site', async () => {
    const s = await stand();
    s.put({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging', hotfix: { base: 'dev', branch: 'main' } } } });
    await s.r.round();
    const before = s.r.journey();
    s.put({ kind: 'card', card: 'REQ-9', data: { by: 'person' } }, { kind: 'field', card: 'REQ-9', ref: 'verify', data: { value: 'v', by: 'person' } },
      { kind: 'pull', ref: 'me/web#50', data: { repo: 'me/web', state: 'open', head: 'a'.repeat(40), base: 'main', branch: 'req-9', cards: ['REQ-9'], checks: 'green' } });
    await s.r.round();
    expect(s.r.journey()?.stages).toEqual(before?.stages);
    s.put({ kind: 'pull', ref: 'me/web#50', data: { repo: 'me/web', state: 'merged', head: 'a'.repeat(40), base: 'main', branch: 'req-9', cards: ['REQ-9'], merge: 'c'.repeat(40) } });
    await s.r.round();
    expect(s.r.journey()).toMatchObject({ sha: before?.sha, stages: before?.stages, batch: [], outside: [] });
    expect(s.r.pipeline()?.test_site.waiting).toEqual([]);
  });

  test('an unaccepted card holds every build that has it; the newest clean one goes', async () => {
    const s = await stand();
    const one = s.card('REQ-1', { file: 'prisma/migrations/1/m.sql' });
    s.build('staging', one);
    s.runOf(one, 'check', 'green');
    const two = s.card('REQ-2', { accepted: false });
    s.build('staging', two);
    await s.r.round();
    expect(s.gate()).toMatchObject({ pick: { sha: one, base: s.base, commits: 1, items: ['REQ-1'], migrations: ['prisma/migrations/1/m.sql'] }, can_start: true, batches: [{ sha: two, held: 'unverified', items: [{ key: 'REQ-2', verdict: 'not_verified' }, { key: 'REQ-1', verdict: 'ok' }] }, { sha: one, ok: true }] });
    expect(s.asked.state('release:production')?.q.data.about).toMatchObject({ version: one, scope: { items: ['REQ-1'] }, evidence: expect.arrayContaining([expect.objectContaining({ id: 'risk:database', text: 'count:1', irreversible: true }), expect.objectContaining({ id: 'staging', status: 'gap' })]) });
    s.accept('REQ-2');
    await s.r.round();
    expect(s.gate()).toMatchObject({ pick: { sha: two, commits: 2 }, can_start: false, checks: expect.arrayContaining([{ id: 'ci', ok: false, text: 'no_checks_on_version' }]) });
    expect(s.r.ahead()).toMatchObject({ commits: { v: 2 }, items: { v: 2 } });
  });

  test('one pull request with two cards ships when both are accepted, a dropped one is out; a change of nobody is accepted by name', async () => {
    const s = await stand();
    const both = s.card('REQ-1', { with: 'REQ-2' });
    s.build('staging', both);
    await s.r.round();
    expect(s.gate()?.pick).toBeUndefined();
    s.put({ kind: 'dropped', card: 'REQ-2', data: { by: 'person', reason: 'no' } });
    await s.r.round();
    expect(s.gate()?.pick?.sha).toBe(both);
    const nobody = s.commit('stray.txt', 'a stray change');
    s.build('staging', nobody);
    await s.r.round();
    expect(s.gate()?.batches[0]).toMatchObject({ sha: nobody, ok: false, items: [{ title: 'a stray change', verdict: 'no_item' }, { verdict: 'ok' }] });
    s.put({ kind: 'answer', ref: `release:production:change:${nobody}`, data: { by: 'person', outcome: 'approve', text: nobody } });
    await s.r.round();
    expect(s.gate()?.pick?.sha).toBe(nobody);
  });

  test('a change only production has is refused; the merge a release makes is none', async () => {
    const s = await stand();
    const sha = await s.ready();
    s.git('checkout', '-q', 'main');
    s.git('merge', '-q', '--no-ff', '-m', 'release', sha);
    s.build('production', s.git('rev-parse', 'HEAD'));
    s.git('checkout', '-q', 'dev');
    const next = s.card('REQ-3');
    s.build('staging', next);
    await s.r.round();
    expect(s.gate()?.pick).toMatchObject({ sha: next, commits: 1 });
    s.git('checkout', '-q', 'main');
    s.build('production', s.commit('hotfix.txt'));
    s.git('checkout', '-q', 'dev');
    await s.r.round();
    expect(s.gate()?.batches[0]).toMatchObject({ sha: next, ok: false, held: 'base_not_in_candidate' });
    s.build('production', 'f'.repeat(40));
    await s.r.round();
    expect(s.gate()?.batches[0]).toMatchObject({ held: 'history_unknown' });
  });

  test('a scope git cannot read is never clean: it names what the log knows, and neither a rehearsal nor a release starts', async () => {
    const s = await stand();
    await s.ready();
    s.card('REQ-2', { accepted: false });
    // the test site runs a commit that is in no checkout; what is on it was seen before
    s.build('staging', s.git('rev-parse', 'dev'));
    s.put({ kind: 'build', ref: 'staging', data: { repo: 'me/web', sha: 'e'.repeat(40) } });
    await s.r.round();
    const about = () => s.asked.state('release:production')?.q.data.about as { version: string; scope: { changes: { commit: string; attributed_to: unknown; approved: boolean }[] } };
    // REQ-1 alone is clean and stands further back; without it the unknown build is what is asked about
    expect(s.gate()?.batches[0]).toMatchObject({ sha: 'e'.repeat(40), ok: false, held: 'history_unknown' });
    s.put({ kind: 'sent_back', card: 'REQ-1', data: { by: 'person', reason: 'x' } });
    await s.r.round();
    expect(about().version).toBe('e'.repeat(40));
    expect(about().scope.changes.map((c) => [c.commit === 'e'.repeat(40) ? 'build' : c.attributed_to, c.approved])).toEqual([['build', false], [{ item: 'REQ-2' }, false], [{ item: 'REQ-1' }, false]]);
    expect(s.r.ahead().commits).toHaveProperty('unknown');
    for (const mode of ['rehearsal', 'live']) expect(await s.start({ mode, passphrase: PASS }), mode).toMatchObject({ status: 409, body: { code: 'scope_unclean' } });
    expect([s.hub.calls, s.runs()]).toEqual([[], []]);
  });

  test('a scope that is not known stays closed when everything in its list is accepted', async () => {
    const s = await stand();
    const sha = 'e'.repeat(40);
    s.put({ kind: 'build', ref: 'staging', data: { repo: 'me/web', sha } }, { kind: 'answer', ref: `release:production:change:${sha}`, data: { by: 'person', outcome: 'approve', text: sha } });
    await s.r.round();
    expect(s.asked.state('release:production')?.q.data.about).toMatchObject({ version: sha, scope: { changes: [{ approved: true }] } });
    expect(s.gate()).toMatchObject({ can_start: false, batches: [{ ok: false, held: 'history_unknown' }] });
    for (const mode of ['rehearsal', 'live']) expect(await s.start({ mode, passphrase: PASS }), mode).toMatchObject({ status: 409, body: { code: 'scope_unclean' } });
    expect([s.hub.calls, s.runs()]).toEqual([[], []]);
  });

  test('the question is put once, not again after a no, and taken back when nothing is left', async () => {
    const s = await stand();
    await s.r.round();
    expect(s.asked.state('release:production')).toBeUndefined();
    const sha = await s.ready();
    await s.r.round();
    s.later(300);
    await s.r.round();
    expect(s.asked.state('release:production')).toMatchObject({ revision: 1 });
    s.asked.answer('release:production', { by: 'person', outcome: 'send_back', text: 'not now' });
    await s.r.round();
    expect(s.asked.open()).toEqual([]);
    s.build('staging', s.card('REQ-9'));
    await s.r.round();
    expect(s.asked.open()).toHaveLength(1);
    s.build('production', s.git('rev-parse', 'dev'));
    await s.r.round();
    expect(s.asked.open()).toEqual([]);
    expect(sha).toHaveLength(40);
  });
});

describe('a rehearsal', { timeout: SPAWN_TIMEOUT }, () => {
  test('walks every stage; one that failed at the build is tried again and keeps what was done; nothing goes out', async () => {
    const s = await stand();
    await s.ready();
    expect(await s.start({ mode: 'rehearsal', fail_at: 'build' })).toMatchObject({ status: 200, body: { mode: 'rehearsal' } });
    expect(await s.start({ mode: 'rehearsal' })).toMatchObject({ status: 409, body: { code: 'run_in_progress' } });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the failed run');
    expect(s.runs()[0]).toMatchObject({ failed_stage: 'build', stages: ['ok', 'ok', 'ok', 'ok', 'failed', 'waiting'].map((state) => ({ state })) });
    expect(await s.start({ mode: 'live', retry_of: s.runs()[0]?.id })).toMatchObject({ status: 422, body: { code: 'mode_differs' } });
    expect((await s.start({ mode: 'rehearsal', retry_of: s.runs()[0]?.id })).status).toBe(200);
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the second try');
    expect(s.runs()[0]?.stages.every((x) => x.state === 'ok')).toBe(true);
    // the page tells what was kept from what was done again; what they left is the same
    expect(s.runs()[0]?.stages.map((x) => x.detail?.endsWith('kept from the run before'))).toEqual([true, true, true, true, false, false]);
    const [again, first] = runsOf(s.log);
    expect(again?.left).toEqual({ ...first?.left, build: 'rehearsal', rocket: 'rehearsal' });
    expect(await s.start({ mode: 'rehearsal', retry_of: s.runs()[0]?.id })).toMatchObject({ body: { code: 'not_failed' } });
    expect([s.hub.calls, s.log.events('effect'), s.asked.open().length]).toEqual([[], [], 1]);
  });

  test('a Tiller that ended on the way: the run is closed as failed and can be tried again', async () => {
    const s = await stand();
    const candidate = await s.ready();
    s.put({ kind: 'release', ref: 'rehearsal-1', data: { stage: 'pr', state: 'ok', candidate, live: false, by: 'person', detail: 'rehearsal' } }, { kind: 'release', ref: 'rehearsal-1', data: { stage: 'pr_ci', state: 'running', candidate, live: false, by: 'person' } });
    s.again();
    await s.r.round();
    expect(s.runs()[0]).toMatchObject({ outcome: 'failed', failed_stage: 'pr_ci' });
    await s.start({ mode: 'rehearsal', retry_of: 'rehearsal-1' });
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the second try');
  });
});

describe('a release, with a stand-in for GitHub', { timeout: SPAWN_TIMEOUT }, () => {
  test('pull request, checks, merge; the run that the merge started; the version in production; nothing is dispatched', async () => {
    const s = await stand();
    const sha = await s.ready();
    expect(await s.start({ mode: 'live', passphrase: PASS })).toMatchObject({ status: 200, body: { mode: 'live' } });
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release');
    expect(s.hub.calls.filter((c) => c !== 'building')).toEqual(['holds', 'pull into main', 'merge #901']);
    expect(s.runs()[0]).toMatchObject({ mode: 'live', candidate: sha });
    await s.r.round();
    expect(s.asked.open()).toEqual([]);
    expect(s.log.one(`SELECT state FROM card WHERE card = 'REQ-1'`)?.state).toBe('done');
    expect(s.r.journey()).toMatchObject({ sha: s.hub.merge, production: { sha: s.hub.merge, up: false }, landed: { from: s.base, cards: ['REQ-1'] }, batch: [], stages: [{ id: 'gate', state: 'idle' }, { state: 'done' }, { state: 'done' }, { state: 'done' }, { id: 'prod', state: 'done', count: 1 }] });
    expect(s.faults).toEqual([]);
  });

  test('the deploy fails: the question comes again, and the second try goes on after the merge', async () => {
    const s = await stand();
    await s.ready();
    s.hub.deploy = 'red';
    await s.start({ mode: 'live', passphrase: PASS });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the failed release');
    expect(s.runs()[0]).toMatchObject({ failed_stage: 'build' });
    await s.r.round();
    expect(s.r.journey()?.stages.map((x) => x.state)).toEqual(['idle', 'done', 'unknown', 'failed', 'waiting']);
    expect(s.asked.open()).toHaveLength(1);
    // somebody mended it and ran the workflow again
    s.runOf(s.hub.merge, 'deploy', 'green', 'main');
    s.hub.calls = [];
    expect((await s.start({ mode: 'live', passphrase: PASS, retry_of: s.runs()[0]?.id })).status).toBe(200);
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the second try');
    expect(s.hub.calls.filter((c) => c !== 'building')).toEqual([]);
  });

  /** The road only watches the run that the push to main started. `dispatch` is what would start another one. */
  const started = (s: Awaited<ReturnType<typeof stand>>): number => s.hub.calls.filter((c) => /dispatch|repeat/.test(c)).length;
  const merges = (s: Awaited<ReturnType<typeof stand>>): number => s.hub.calls.filter((c) => c.startsWith('merge')).length;

  test('no deploy appears: the stage fails and says so, the second try too, and none is ever started', async () => {
    const s = await stand();
    await s.ready();
    s.hub.deploys = false;
    await s.start({ mode: 'live', passphrase: PASS });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'no deploy');
    expect(s.runs()[0]).toMatchObject({ failed_stage: 'trigger', stages: expect.arrayContaining([expect.objectContaining({ detail: expect.stringContaining('started no deploy') })]) });
    await s.r.round();
    await s.start({ mode: 'live', passphrase: PASS, retry_of: s.runs()[0]?.id });
    await waitFor(() => s.runs().length === 2 && s.runs()[0]?.outcome === 'failed', 'the second try');
    expect([s.runs()[0]?.failed_stage, started(s), merges(s)]).toEqual(['trigger', 0, 1]);
  });

  test('the deploy shows up late: the second try finds it and starts none', async () => {
    const s = await stand();
    await s.ready();
    s.hub.deploys = false;
    await s.start({ mode: 'live', passphrase: PASS });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'no deploy');
    s.runOf(s.hub.merge, 'deploy', 'running', 'main');
    await s.r.round();
    await s.start({ mode: 'live', passphrase: PASS, retry_of: s.runs()[0]?.id });
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the second try');
    expect([started(s), merges(s)]).toEqual([0, 1]);
  });

  test('Tiller ends in the middle, at any stage: what was merged is carried to its end, what was not is failed and tried again; one merge, no start of its own', async () => {
    for (const at of ['pr', 'merge', 'trigger', 'build', 'rocket']) {
      const s = await stand();
      await s.ready();
      const append = s.log.append.bind(s.log);
      // as when the process is gone: from this stage on nothing is written, by nobody
      let gone = false;
      const spy = s.log as { append: typeof append };
      spy.append = (...e) => {
        if (gone) return 0;
        const n = append(...e);
        gone = e.some((x) => x.kind === 'release' && x.data.stage === at && x.data.state === 'running');
        return n;
      };
      await s.start({ mode: 'live', passphrase: PASS });
      await waitFor(() => gone, `the end at ${at}`);
      await waitFor(() => at === 'pr' || s.hub.merge !== '' || at === 'merge', 'the merge');
      // what GitHub did meanwhile is read again by the next one
      await new Promise((r) => setTimeout(r, 300));
      spy.append = append;
      if (s.hub.merge) {
        s.put({ kind: 'pull', ref: 'me/web#901', data: { repo: 'me/web', state: 'merged', head: s.git('rev-parse', 'dev'), base: 'main', branch: 'release/x', cards: [], merge: s.hub.merge } });
        s.runOf(s.hub.merge, 'deploy', at === 'rocket' ? 'green' : 'running', 'main');
      }
      const merged = s.hub.merge !== '';
      s.github.holds = async () => merged;
      s.restart();
      // not looked up yet: the run stays open, and no other one starts
      await s.r.round();
      expect([at, s.runs()[0]?.outcome]).toEqual([at, 'running']);
      await s.effects.settle();
      await s.r.round();
      if (!merged) {
        expect(s.runs()[0], at).toMatchObject({ outcome: 'failed', failed_stage: at });
        expect(s.log.events('effect').at(-1)?.data.phase, at).toBe('not_done');
        s.github.holds = async () => false;
        expect((await s.start({ mode: 'live', passphrase: PASS, retry_of: s.runs()[0]?.id })).status, at).toBe(200);
      }
      await waitFor(() => s.runs()[0]?.outcome === 'done', `the end after ${at}`);
      expect([at, started(s), merges(s), s.runs().length]).toEqual([at, 0, 1, merged ? 1 : 2]);
    }
  });

  test('red checks on the pull request stop it before the merge', async () => {
    const s = await stand();
    await s.ready();
    s.hub.checks = 'red';
    await s.start({ mode: 'live', passphrase: PASS });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the red checks');
    expect([s.runs()[0]?.failed_stage, s.hub.merge]).toEqual(['pr_ci', '']);
  });

  test('it does not start: wrong passphrase, an old look, the command line, an open gate check, the switch off', async () => {
    const s = await stand();
    await s.ready();
    expect(await s.start({ mode: 'live', passphrase: 'no' })).toMatchObject({ status: 403, body: { code: 'wrong_passphrase', left: 4 } });
    expect(await s.start({ mode: 'live', passphrase: PASS, decision_hash: 'old' })).toMatchObject({ status: 409, body: { code: 'stale' } });
    expect(await s.start({ mode: 'live', passphrase: PASS, revision: 7 })).toMatchObject({ body: { code: 'stale' } });
    expect(await s.start({ mode: 'live', passphrase: PASS }, { by: 'coordinator', from: 'cli' })).toMatchObject({ body: { code: 'no_right' } });
    expect(await s.start({ mode: 'live', passphrase: PASS, decision: 'release:other' })).toMatchObject({ status: 404 });
    s.runOf(s.git('rev-parse', 'dev'), 'check', 'red');
    expect(await s.start({ mode: 'live', passphrase: PASS })).toMatchObject({ body: { code: 'gate_closed', checks: ['ci'] } });
    s.runOf(s.git('rev-parse', 'dev'), 'check', 'green');
    s.jobs.release.live = false;
    expect(await s.start({ mode: 'live', passphrase: PASS })).toMatchObject({ body: { code: 'gate_closed' } });
    await expect(s.r.doers['release.production']({ run: 'x', candidate: s.base, by: 'x' })).rejects.toThrow(/switched off/);
    expect([s.hub.calls, s.log.events('effect'), s.runs()]).toEqual([[], [], []]);
  });

  /** A release of `first` that failed on the red checks of its pull request, and then a newer version that is asked about. */
  const movedOn = async (s: Awaited<ReturnType<typeof stand>>) => {
    const first = await s.ready();
    s.hub.checks = 'red';
    await s.start({ mode: 'live', passphrase: PASS, idempotency_key: 'once' });
    await waitFor(() => s.runs()[0]?.outcome === 'failed', 'the failed release');
    s.hub.checks = 'green';
    const next = s.card('REQ-2');
    s.build('staging', next);
    s.runOf(next, 'check', 'green');
    await s.r.round();
    expect(s.asked.state('release:production')?.q.data.about).toMatchObject({ version: next });
    s.hub.calls = [];
    return { first, next, failed: s.runs()[0]?.id };
  };

  test('the version moved after a failed release: the second try is refused, only the version now approved goes', async () => {
    const s = await stand();
    const { next, failed } = await movedOn(s);
    expect(await s.start({ mode: 'live', passphrase: PASS, retry_of: failed })).toMatchObject({ status: 409, body: { code: 'version_changed' } });
    expect([s.hub.calls, s.runs().length, s.asked.open().length]).toEqual([[], 1, 1]);
    // approved anew, as a run of its own
    expect((await s.start({ mode: 'live', passphrase: PASS })).status).toBe(200);
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release of the new version');
    expect(s.runs()[0]).toMatchObject({ candidate: next });
    expect(strayRuns(s.log)).toEqual([]);
  });

  test('a request sent a second time under its key does not stand for the approval of another version', async () => {
    const s = await stand();
    await movedOn(s);
    expect(await s.start({ mode: 'live', passphrase: PASS, idempotency_key: 'once', decision_hash: 'old' })).toMatchObject({ status: 409, body: { code: 'stale' } });
    expect([s.hub.calls, s.runs().length]).toEqual([[], 1]);
  });

  test('the order to release refuses to go on from the run of another version', async () => {
    const s = await stand();
    const { next, failed } = await movedOn(s);
    await expect(s.r.doers['release.production']({ run: 'x', candidate: next, by: 'x', retry_of: failed })).rejects.toThrow(/another version/);
    expect([s.hub.calls, s.runs().length]).toEqual([[], 1]);
  });

  test('a pull request that was merged with another head is not taken for the approved version', async () => {
    const s = await stand();
    const sha = await s.ready();
    s.put({ kind: 'pull', ref: 'me/web#901', data: { repo: 'me/web', state: 'merged', head: 'd'.repeat(40), base: 'main', branch: 'release/x', cards: [], merge: 'c'.repeat(40) } });
    const road = liveRoad({ log: s.log, outside: { alive: () => '', ask: async (source) => ({ source, asked_at: '', answered_at: '', late_ms: 0, ok: true, events: [] }) }, github: { holds: async () => false, releasePull: async () => 901, merge: async () => 'm' }, now: () => 0, wait: async () => {}, repo: 'me/web', branch: 'main', env: 'production' }, sha);
    await expect(road('merge', { pr: '#901' })).rejects.toThrow(/another version/);
  });

  test('beside the old Tiller it only says what it would do', async () => {
    const s = await stand({ mode: 'withheld' });
    const sha = await s.ready();
    expect(await s.start({ mode: 'live', passphrase: PASS })).toEqual({ status: 200, body: { mode: 'shadow', would_have: `release ${sha.slice(0, 7)}` } });
    expect([s.hub.calls, s.runs()]).toEqual([[], []]);
  });
});

test('the journey, step by step: from the merge of main over the deploy to production, with one that fails between', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  for (let i = 1; i <= 5; i++) s.card(`REQ-${i}`);
  const candidate = s.card('REQ-6', { accepted: false });
  s.build('staging', candidate);
  s.log.seen({ ref: 'site:production', asked_at: 'x', answered_at: 'x', late_ms: 0, ok: true });
  const floor = async (): Promise<string> => (await s.r.round(), (s.r.journey()?.stages ?? []).map((x) => `${x.state}:${x.count}`).join(' '));
  expect(await floor()).toBe('waiting:5 done:0 done:0 done:0 done:0');
  expect(s.r.journey()).toMatchObject({ gate: { waiting: 5, held: 1 } });
  const pull = (state: 'open' | 'merged', merge?: string): void => s.put({ kind: 'pull', ref: 'me/web#90', data: { repo: 'me/web', state, head: candidate, base: 'main', branch: 'dev', cards: [], ...(merge ? { merge } : {}) } });
  pull('open');
  expect(await floor()).toBe('waiting:5 running:0 waiting:0 waiting:0 waiting:0');
  s.git('checkout', '-q', 'main');
  s.git('merge', '-q', '--no-ff', '-m', 'Release', candidate);
  const release = s.git('rev-parse', 'HEAD');
  s.git('checkout', '-q', 'dev');
  pull('merged', release);
  expect(await floor()).toBe('idle:5 done:5 waiting:0 waiting:0 waiting:0');
  s.runOf(release, 'deploy', 'running', 'main');
  expect(await floor()).toBe('idle:5 done:0 running:5 waiting:0 waiting:0');
  s.runOf(release, 'deploy', 'red', 'main');
  expect(await floor()).toBe('idle:5 done:0 unknown:0 failed:5 waiting:0');
  s.runOf(release, 'deploy', 'green', 'main');
  expect(await floor()).toBe('idle:5 done:0 done:0 running:5 waiting:0');
  s.build('production', release);
  expect(await floor()).toBe('idle:0 done:0 done:0 done:0 done:5');
  expect(s.r.journey()?.landed?.cards).toHaveLength(5);
});

/** A process of its own takes the effect, sends it or not, and is SIGKILLed before it can store how it ended. */
function killedInTheMiddle(log: Awaited<ReturnType<typeof stand>>['log'], kind: string, id: string, args: object, sent: boolean): void {
  const db = String(log.one(`SELECT file FROM pragma_database_list WHERE name = 'main'`)?.file);
  const at = new Date(Date.parse(String(log.one('SELECT max(at) AS at FROM event')?.at)) + 1000).toISOString();
  const file = (f: string): string => new URL(f, import.meta.url).href;
  const mark = `${db}.sent`;
  const script = `import { writeFileSync } from 'node:fs';
    const { EventLog } = await import('${file('../../../factory/src/state/log.ts')}'); const { EffectPort } = await import('${file('../../../factory/src/effects/port.ts')}');
    const port = new EffectPort(new EventLog(${JSON.stringify(db)}, { now: () => '${at}' }), 'live');
    port.register({ '${kind}': () => { ${sent ? `writeFileSync(${JSON.stringify(mark)}, 'x'); ` : ''}process.kill(process.pid, 'SIGKILL'); return new Promise(() => {}); } });
    setInterval(() => 0, 1000);
    await port.ask('${kind}', '${id}', ${JSON.stringify(args)});`;
  const child = spawnSync(process.execPath, ['--import', file('../../../../tools/ts.mjs'), '--input-type=module', '-e', script], { stdio: 'inherit' });
  expect([child.signal, existsSync(mark)]).toEqual(['SIGKILL', sent]);
}

describe('the test site', { timeout: SPAWN_TIMEOUT }, () => {
  const jobs = { deploy_test: { workflow: 'deploy-test.yml', ref: 'dev' } };
  test('it gets the newest merge when its checks are green and nobody verifies there; the rule says why not', async () => {
    const s = await stand({ jobs });
    const say = (): unknown => {
      const d = s.r.pipeline()?.test_site.decision;
      return d?.action === 'hold' ? d.reason : d;
    };
    expect(say()).toBe('nothing_waiting');
    const sha = s.card('REQ-1', { accepted: false });
    s.later(20);
    expect(say()).toBe('not_green');
    s.runOf(sha, 'check', 'green');
    s.put({ kind: 'card', card: 'REQ-5', data: { by: 'person' } }, { kind: 'lease', card: 'REQ-5', ref: 'REQ-5.1', data: { role: 'verify', by: 'tiller' } });
    expect(say()).toBe('verifier_present');
    // asked for a moment before the verifier came: the last look still stops it
    expect(await s.r.doers['deploy.test']({ sha })).toEqual({ held: 'verifier_present' });
    await s.r.round();
    expect(s.hub.calls).toEqual([]);
    s.put({ kind: 'lease_end', card: 'REQ-5', ref: 'REQ-5.1', data: { how: 'handed_over' } });
    expect(say()).toEqual({ action: 'deploy', sha, items: ['REQ-1'] });
    await s.r.round();
    expect(s.hub.calls).toEqual([`dispatch deploy-test.yml dev {"sha":"${sha}"}`]);
    expect(say()).toBe('too_soon');
    s.runOf(sha, 'deploy', 'running');
    s.later(20);
    expect(say()).toBe('run_queued');
    s.later(400);
    s.runOf(sha, 'deploy', 'red');
    s.later(20);
    expect(say()).toBe('failed_before');
    expect(s.r.pipeline()?.test_site.overdue).toMatchObject({ overdue: true, items: ['REQ-1'] });
    s.build('staging', sha);
    expect([say(), s.r.pipeline()?.test_site.verifiable]).toEqual(['nothing_waiting', ['REQ-1']]);
  });

  test('the newest commit not green yet: the newest green one goes, with the cards it holds, and never an older one than the site runs', async () => {
    const s = await stand({ jobs });
    const decision = (): unknown => s.r.pipeline()?.test_site.decision;
    const [a, b] = [s.card('REQ-1', { accepted: false }), s.card('REQ-2', { accepted: false })];
    const c = s.card('REQ-3', { accepted: false });
    s.later(20);
    s.runOf(a, 'check', 'green');
    s.runOf(b, 'check', 'green');
    s.runOf(c, 'check', 'running');
    expect(decision()).toEqual({ action: 'deploy', sha: b, items: ['REQ-1', 'REQ-2'] });
    expect(s.r.pipeline()?.test_site.built).toBe(true);
    // the site already runs a newer one than the only green commit left: nothing goes backwards
    const d = s.card('REQ-4', { accepted: false });
    s.build('staging', c);
    s.later(20);
    expect(decision()).toEqual({ action: 'hold', reason: 'not_green' });
    s.runOf(d, 'check', 'green');
    expect(decision()).toEqual({ action: 'deploy', sha: d, items: ['REQ-4'] });
  });

  test('it says when an image is being built, when one is built and waits, and when it is deployed (REQ-690)', async () => {
    const s = await stand({ jobs });
    const now = (): object => {
      const t = s.r.pipeline()?.test_site;
      return { building: !!t?.building, built: !!t?.built, deploying: !!t?.deploying };
    };
    const runner = (busy: boolean, image?: string): void => s.put({ kind: 'reading', ref: 'runner:me/web:box-1', data: { ok: true, value: { online: true, busy, since: '2026-12-20T00:00:00.000Z',...(image ? { image } : {}) } } });
    const sha = s.card('REQ-1', { accepted: false });
    runner(true);
    expect(now()).toEqual({ building: false, built: false, deploying: false });
    runner(true, 'dev');
    expect(now()).toEqual({ building: true, built: false, deploying: false });
    runner(false);
    s.runOf(sha, 'check', 'green');
    expect(now()).toEqual({ building: false, built: true, deploying: false });
    s.runOf(sha, 'deploy', 'running');
    expect(now()).toEqual({ building: false, built: true, deploying: true });
  });

  test('a real process SIGKILLed around the start of a deploy or of a repeat: done when GitHub shows the run, not done when it shows none, sent once at most', async () => {
    for (const kind of ['deploy.test', 'run.repeat'] as const) {
      for (const sent of [false, true]) {
        const s = await stand({ jobs });
        const sha = s.card('REQ-1', { accepted: false });
        s.runOf(sha, 'check', kind === 'run.repeat' ? 'red' : 'green');
        const run = String(s.log.events('run').at(-1)?.ref);
        s.later(20);
        const id = kind === 'deploy.test' ? `deploy.test:${sha}:1` : 'repeat:x';
        killedInTheMiddle(s.log, kind, id, kind === 'deploy.test' ? { sha } : { run }, sent);
        const what = `${kind}, ${sent ? 'sent' : 'not sent'}`;
        expect(s.log.events('effect').map((e) => e.data.phase), what).toEqual(['asked']);
        if (sent && kind === 'deploy.test') s.runOf(sha, 'deploy', 'running');
        if (sent && kind === 'run.repeat') s.put({ kind: 'run', ref: run, data: { repo: 'me/web', workflow: 'check', branch: 'dev', sha, state: 'running', what: 'check' } });
        s.restart();
        s.later(6);
        expect((await s.effects.settle()).map((r) => r.phase), what).toEqual([sent ? 'done' : 'not_done']);
        s.later(20);
        await s.r.round();
        // what never left is started by the rule, once; what did is not started again
        const starts = s.hub.calls.filter((c) => c.startsWith('dispatch') || c.startsWith('repeat'));
        expect(starts.length + Number(sent), what).toBe(kind === 'deploy.test' ? 1 : Number(sent));
      }
    }
  });

  test('a start whose end nobody saw: done when its run is there, not done when none comes', async () => {
    const s = await stand({ jobs });
    const sha = s.card('REQ-1', { accepted: false });
    s.runOf(sha, 'check', 'green');
    s.later(20);
    const asked = (id: string): void => s.put({ kind: 'effect', ref: id, data: { kind: 'deploy.test', phase: 'asked', args: { sha }, result: {} } });
    asked('deploy.test:one');
    expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['unsure']);
    // while that is open, the rule starts no other one
    s.later(20);
    await s.r.round();
    expect(s.r.pipeline()?.test_site.decision).toMatchObject({ action: 'hold', reason: 'run_queued' });
    s.runOf(sha, 'deploy', 'running');
    expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done']);
    s.later(1);
    asked('deploy.test:two');
    s.later(6);
    expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['not_done']);
    expect(s.hub.calls).toEqual([]);
  });

  test('with `after`, nothing is deployed there until production runs that commit', async () => {
    const first = 'a'.repeat(40);
    const s = await stand({ jobs: { deploy_test: { ...jobs.deploy_test, after: first } } });
    s.runOf(s.card('REQ-1', { accepted: false }), 'check', 'green');
    s.later(20);
    await s.r.round();
    expect(s.hub.calls).toEqual([]);
    s.put({ kind: 'arrived', ref: 'production', src: 'first', data: { repo: 'me/web', merge: first, build: first } });
    await s.r.round();
    expect(s.hub.calls).toHaveLength(1);
  });

  test('a batch nobody deploys: overdue on the page after six hours, and the alert of the line speaks for it', async () => {
    const s = await stand();
    s.runOf(s.card('REQ-1', { accepted: false }), 'check', 'green');
    s.later(7 * 60);
    expect(s.r.pipeline()?.test_site).toMatchObject({ decision: { action: 'deploy' }, overdue: { overdue: true, oldest_h: 7, items: ['REQ-1'] }, waiting: [{ key: 'REQ-1' }] });
    const line = alarms({ log: s.log, settings: { repos: [], outside: {}, drive: {} }, effects: s.effects } as unknown as Env).find((a) => a.code === 'line-stuck');
    expect(line?.evidence(s.log, new Date(Date.parse(String(s.log.one('SELECT max(at) AS at FROM event')?.at)) + 7 * 3_600_000).toISOString())).toMatchObject([{ on: 'env:test-site', facts: ['REQ-1'], text: expect.stringContaining('1 merged cards wait for the test site') }]);
  });

  test('without the workflow in the settings, and withheld, nothing is sent', async () => {
    for (const o of [{}, { jobs, mode: 'withheld' as const }]) {
      const s = await stand(o);
      s.runOf(s.card('REQ-1', { accepted: false }), 'check', 'green');
      s.later(20);
      await s.r.round();
      expect(s.r.pipeline()?.test_site.decision.action === 'deploy' || s.log.events('effect').length > 0).toBe(true);
      expect(s.hub.calls).toEqual([]);
    }
  });
});

test('a repeat whose end nobody saw: done when the run goes again, and not sent twice', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  s.runOf(s.base, 'check', 'red');
  const ref = String(s.log.events('run').at(-1)?.ref);
  s.put({ kind: 'effect', ref: 'repeat:x', data: { kind: 'run.repeat', phase: 'asked', args: { run: ref }, result: {} } });
  expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['unsure']);
  s.put({ kind: 'run', ref, data: { repo: 'me/web', workflow: 'check', branch: 'dev', sha: s.base, state: 'running', what: 'check' } });
  expect([(await s.effects.settle()).map((r) => r.phase), s.hub.calls]).toEqual([['done'], []]);
  // one that went again and failed again before anybody looked was repeated all the same
  s.put({ kind: 'effect', ref: 'repeat:y', data: { kind: 'run.repeat', phase: 'asked', args: { run: ref }, result: {} } });
  s.put({ kind: 'run', ref, data: { repo: 'me/web', workflow: 'check', branch: 'dev', sha: s.base, state: 'red', what: 'check' } });
  s.later(6);
  expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done']);
});

test('the merge of a release that GitHub cannot say anything about stays unsure, and is carried on when it shows: one merge', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  const sha = await s.ready();
  const { merge, holds } = s.github;
  let sent = 0;
  s.github.merge = async () => {
    sent++;
    throw new Unsure('GitHub answered 502');
  };
  await s.start({ mode: 'live', passphrase: PASS });
  await waitFor(() => s.log.events('effect').at(-1)?.data.phase === 'unsure', 'the answer that did not come');
  await s.r.round();
  expect(s.runs()[0]).toMatchObject({ outcome: 'running' });
  s.github.holds = async () => {
    throw new Error('GitHub answered 502');
  };
  expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['unsure']);
  // it had applied the merge
  await merge('me/web', 901, sha);
  s.github.holds = holds;
  expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done']);
  expect([s.runs().length, s.runs()[0]?.outcome, sent]).toEqual([1, 'done', 1]);
});

test('no answer to the merge of a release is not a no: GitHub is asked before the stage is called failed', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  await s.ready();
  const { merge } = s.github;
  s.github.merge = async (...a) => {
    await merge(...a);
    throw new Unsure('GitHub did not answer');
  };
  await s.start({ mode: 'live', passphrase: PASS });
  await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release');
  expect(s.hub.calls.filter((c) => c.startsWith('merge'))).toHaveLength(1);
});

test('failed checks run again, by run or by commit', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  s.runOf(s.base, 'check', 'red');
  const ref = s.log.events('run').at(-1)?.ref;
  await s.r.doers['run.repeat']({ command: 'rerun_checks', sha: s.base });
  await s.r.doers['run.repeat']({ run: ref });
  expect(s.hub.calls).toEqual([`repeat ${ref}`, `repeat ${ref}`]);
  // to repeat the deploy of production is to deploy it
  s.runOf(s.base, 'deploy', 'red', 'main');
  await expect(s.r.doers['run.repeat']({ run: s.log.events('run').at(-1)?.ref })).rejects.toThrow('no failed check');
  await expect(s.r.doers['run.repeat']({ command: 'assess_risk', sha: s.base })).rejects.toThrow(/nobody does/);
});

test('what is sent to GitHub, word by word; an answer that is a refusal is an error', async () => {
  const sent: string[] = [];
  const answers: [number, object][] = [[201, {}], [422, { message: 'exists' }], [200, { object: { sha: 'a'.repeat(40) } }], [200, []], [201, { number: 7 }], [200, { sha: 'm' }], [409, { message: 'moved' }], [204, {}], [200, { status: 'behind' }]];
  const g = new GithubWrites({ token: async () => 't', fetch: async (url, i) => (sent.push(`${i.method} ${url.replace('https://api.github.com/repos/me/web', '')} ${i.body ?? ''}`), { status: answers[0]?.[0] ?? 0, text: async () => JSON.stringify(answers.shift()?.[1]) }) });
  await g.repeat('me/web:12');
  expect(await g.releasePull('me/web', 'main', 'a'.repeat(40), 'b')).toBe(7);
  expect(await g.merge('me/web', 7, 'a'.repeat(40))).toBe('m');
  await expect(g.merge('me/web', 7, 'a')).rejects.toThrow('GitHub answered 409, moved');
  await g.dispatch('me/web', 'deploy-test.yml', 'dev', { sha: 'x' });
  await expect(g.dispatch('me/web', 'deploy-prod.yml', 'main', {})).rejects.toThrow('nothing is started on main');
  // only the way back may run on the branch of production
  answers.unshift([204, {}]);
  await g.dispatch('me/web', 'rollback.yml', 'main', { target: 'production', sha: 'x' }, { back: true });
  expect(sent.pop()).toBe('POST /actions/workflows/rollback.yml/dispatches {"ref":"main","inputs":{"target":"production","sha":"x"}}');
  expect(await g.holds('me/web', 'main', 'x')).toBe(false);
  await expect(g.repeat('me/web:1/../..')).rejects.toThrow('not a run');
  // a server error to a change says nothing about whether it was applied; to a look it is only an error
  answers.push([502, { message: 'bad gateway' }], [502, { message: 'bad gateway' }]);
  await expect(g.merge('me/web', 7, 'a')).rejects.toBeInstanceOf(Unsure);
  await expect(g.holds('me/web', 'main', 'x')).rejects.not.toBeInstanceOf(Unsure);
  sent.splice(-2);
  expect(sent).toEqual([
    'POST /actions/runs/12/rerun-failed-jobs ', `POST /git/refs {"ref":"refs/heads/release/aaaaaaa","sha":"${'a'.repeat(40)}"}`, 'GET /git/ref/heads/release/aaaaaaa ', 'GET /pulls?state=open&base=main&head=me%3Arelease%2Faaaaaaa ',
    'POST /pulls {"base":"main","head":"release/aaaaaaa","title":"Release aaaaaaa","body":"b"}', `PUT /pulls/7/merge {"merge_method":"merge","sha":"${'a'.repeat(40)}"}`, 'PUT /pulls/7/merge {"merge_method":"merge","sha":"a"}',
    'POST /actions/workflows/deploy-test.yml/dispatches {"ref":"dev","inputs":{"sha":"x"}}', 'GET /compare/x...main?per_page=1 ',
  ]);
});
