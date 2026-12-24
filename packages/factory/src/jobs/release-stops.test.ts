// What stops a release: it waits for the person only when a start would go through, and says why when it does not.
import { describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { questionPart } from '../front/questions.ts';
import { PASS, stand } from './testing/release.ts';

/** The queue as the page has it, over the gate of this stand. */
const waiting = (s: Awaited<ReturnType<typeof stand>>) => {
  const q = questionPart({ log: s.log, clock: { now: () => new Date().toISOString() }, effects: s.effects, asked: s.asked, factory: () => 'f1', releasable: () => s.gate()?.blockers?.length === 0 });
  return { you: q.needsYou().map((r) => r.id), held: (q.decisions().held ?? []).map((d) => d.id) };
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

  test('no version to release', async () => {
    const s = await stand();
    await s.r.round();
    expect(s.gate()?.blockers).toEqual([{ id: 'no_build', cards: [] }]);
    expect(waiting(s)).toEqual({ you: [], held: [] });
  });
});
