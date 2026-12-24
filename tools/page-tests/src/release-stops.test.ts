// What stops a release: it waits for the person only when a start would go through, and says why when it does not.
import { describe, expect, test } from 'vitest';
import { roView } from '../../../packages/factory/src/front/phone.ts';
import { questionPart, releaseIsYours } from '../../../packages/factory/src/front/questions.ts';
import { PASS, stand } from '../../../packages/factory/src/jobs/testing/release.ts';
import { phone } from '../../../packages/ui/src/testing/pages.tsx';
import { SPAWN_TIMEOUT } from '../../test-setup/timeouts.ts';
import { waitFor } from '../../test-setup/wait.ts';

const page = (s: Awaited<ReturnType<typeof stand>>) => questionPart({ log: s.log, clock: { now: () => new Date().toISOString() }, effects: s.effects, asked: s.asked, factory: () => 'f1', releasable: () => releaseIsYours(s.r.pipeline(), s.r.journey()) });
/** The queue as the page has it, over the gate of this stand. */
const waiting = (s: Awaited<ReturnType<typeof stand>>) => {
  const q = page(s);
  return { you: q.needsYou().map((r) => r.id), held: (q.decisions().held ?? []).map((d) => d.id) };
};
/** The words of the phone's home page over this stand. */
const home = (s: Awaited<ReturnType<typeof stand>>): string => {
  const q = page(s);
  return phone(roView({ cockpit: { release_journey: s.r.journey(), release_pipeline: s.r.pipeline(), needs_you: q.needsYou() }, decisions: q.decisions() }, new Date().toISOString()));
};

describe('what stops a release', { timeout: SPAWN_TIMEOUT }, () => {
  test('nothing stops a ready one: it waits for the person, and it goes', async () => {
    const s = await stand();
    await s.ready();
    expect(s.gate()?.blockers).toEqual([]);
    expect(waiting(s)).toEqual({ you: ['release:production'], held: [] });
    expect(await s.start({ mode: 'live', passphrase: PASS })).toMatchObject({ status: 200 });
    await waitFor(() => s.runs()[0]?.outcome === 'done', 'the release');
  });

  test('the switch is off: not in the queue, the reason is said, and a start is refused', async () => {
    const s = await stand({ live: false });
    await s.ready();
    expect(s.gate()?.blockers).toEqual([{ id: 'switched_off', cards: [] }]);
    expect(waiting(s)).toEqual({ you: [], held: ['release:production'] });
    expect(await s.start({ mode: 'live', passphrase: PASS })).toMatchObject({ status: 409, body: { code: 'gate_closed' } });
  });

  test('a card that is not accepted, and checks that failed, stand with their card numbers', async () => {
    const s = await stand();
    const sha = s.card('REQ-1', { accepted: false });
    s.build('staging', sha);
    await s.r.round();
    expect(s.gate()?.blockers).toEqual([{ id: 'all_held', cards: ['REQ-1'] }]);
    expect(waiting(s).you).toEqual([]);
    s.accept('REQ-1');
    s.runOf(sha, 'check', 'red');
    await s.r.round();
    expect(s.gate()?.blockers).toEqual([{ id: 'checks_failed', cards: ['REQ-1'] }]);
    expect(waiting(s).you).toEqual([]);
  });

  test('it goes by itself: the phone says so and asks for no release, until one has failed', async () => {
    const s = await stand();
    s.jobs.release.auto = true;
    await s.ready();
    // no nightly tests yet, so nothing has gone, and nothing shuts the gate
    expect([s.gate()?.blockers, s.runs()]).toEqual([[], []]);
    expect(waiting(s)).toEqual({ you: [], held: ['release:production'] });
    expect(home(s)).toContain('验过，自动进 main');
    expect(home(s)).not.toContain('等你放行');
  });

  test('a release by itself that failed waits for the person', async () => {
    const s = await stand();
    s.jobs.release.auto = true;
    await s.ready();
    s.put({ kind: 'release', ref: 'release-1', data: { stage: 'merge', state: 'failed', candidate: 'a'.repeat(40), live: true, by: 'tiller', detail: '' } }, { kind: 'release', ref: 'release-1', data: { stage: 'end', state: 'failed', candidate: 'a'.repeat(40), live: true, by: 'tiller', detail: '' } });
    expect(waiting(s)).toEqual({ you: ['release:production'], held: [] });
    expect(home(s)).toContain('处改动等你放行到生产');
  });

  test('no version to release', async () => {
    const s = await stand();
    await s.r.round();
    expect(s.gate()?.blockers).toEqual([{ id: 'no_build', cards: [] }]);
    expect(waiting(s)).toEqual({ you: [], held: [] });
  });
});
