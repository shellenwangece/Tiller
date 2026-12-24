// The version line (REQ-651): where the four versions stand, and the cards between them, on real git with a stand-in GitHub.
import { expect, test } from 'vitest';
import { roView } from '../../../packages/factory/src/front/phone.ts';
import { stand } from '../../../packages/factory/src/jobs/testing/release.ts';
import { versionsOf } from '../../../packages/factory/src/jobs/versions.ts';
import { desk, phone } from '../../../packages/ui/src/testing/pages.tsx';
import { SPAWN_TIMEOUT } from '../../test-setup/timeouts.ts';

test('accepted cards not in main are ready, not tonight; those on the test site are being accepted, the merged rest is queued; both pages count the rows they show', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  s.put({ kind: 'build', ref: 'staging', data: { repo: 'me/web', sha: s.base } });
  for (let i = 1; i <= 6; i++) s.card(`REQ-${i}`);
  const tested = s.card('REQ-7', { accepted: false });
  s.build('staging', tested);
  const head = s.card('BUG-8', { accepted: false });
  s.put({ kind: 'field', card: 'REQ-6', ref: 'priority', data: { value: 'P0', by: 'person' } }, { kind: 'field', card: 'REQ-5', ref: 'type', data: { value: 'feature', by: 'person' } });
  await s.r.round();

  const journey = s.r.journey();
  const v = journey?.versions;
  expect(v).toMatchObject({ auto: false, names: { main: 'main', dev: 'dev' }, production: { sha: s.base }, main: { sha: s.base }, test: { sha: tested }, dev: { sha: head } });
  expect(v?.tonight).toEqual([]);
  expect(v?.ready.map((c) => c.key)).toEqual(['REQ-6', 'REQ-5', 'REQ-1', 'REQ-2', 'REQ-3', 'REQ-4']);
  expect(v?.ready[1]).toEqual({ key: 'REQ-5', title: 'title of REQ-5', kind: 'new' });
  expect(v?.verifying.map((c) => c.key)).toEqual(['REQ-7']);
  expect(v?.queued).toEqual([{ key: 'BUG-8', title: 'title of BUG-8', kind: 'fix' }]);
  // the same facts, asked in any order of the rows, give the same line
  const shuffled = { ...journey, batch: [...(journey?.batch ?? [])].reverse(), outside: [...(journey?.outside ?? [])].reverse() } as NonNullable<typeof journey>;
  const target = { repo: { id: 'me/web', base: 'dev' }, env: 'production', from: 'staging' } as Parameters<typeof versionsOf>[1];
  expect(versionsOf(s.log, target, 'main', shuffled, undefined)).toEqual(v);

  const ro = roView({ cockpit: { release_journey: journey } }, '2026-12-23T12:00:00.000Z', new Map([['REQ-1', { reporter: 'somebody' }]]));
  expect(ro.versions?.production?.sha).toBe(s.base.slice(0, 7));
  expect(JSON.stringify(ro.versions)).not.toContain('title of REQ-1');
  const deskViews = { cockpit: { release_journey: journey, items: {}, lists: {}, goals: { rows: [] } } };
  for (const html of [phone(ro), desk(deskViews, Date.parse('2026-12-23T12:00:00.000Z')).versions()]) {
    // nothing goes out tonight, so that part is not drawn at all
    expect(html).not.toContain('data-part="tonight"');
    for (const [part, n] of [['ready', 6], ['verifying', 1], ['queued', 1]] as const) {
      const section = new RegExp(`data-part="${part}".*?</section>`, 's').exec(html)?.[0] ?? '';
      expect([part, Number(new RegExp(`data-count="${part}">(\\d+)`).exec(section)?.[1]), [...section.matchAll(/data-open="card:/g)].length]).toEqual([part, n, n]);
    }
  }
});

test('what the release branch has and production has not goes tonight', () => {
  const log = { events: () => [], one: () => undefined } as unknown as Parameters<typeof versionsOf>[0];
  const row = (key: string, step: string) => ({ key, title: key, verified: true, station: 'gate', since: '', step });
  const j = { sha: 'b', production: { sha: 'a', at: '', up: true }, stages: [{ id: 'gate', source: 'gate', count: 2, state: 'waiting' }], batch: [row('REQ-1', 'main'), row('REQ-2', 'gate')], outside: [], shipped: [], gate: { waiting: 2, held: 0 } } as Parameters<typeof versionsOf>[3];
  const target = { repo: { id: 'me/web', base: 'dev' }, env: 'production', from: 'staging' } as Parameters<typeof versionsOf>[1];
  const v = versionsOf(log, target, 'main', j, '03:00');
  expect([v.tonight.map((c) => c.key), v.ready.map((c) => c.key)]).toEqual([['REQ-1'], ['REQ-2']]);
});

test('a version nobody saw is left out, never made up', { timeout: SPAWN_TIMEOUT }, async () => {
  const s = await stand();
  await s.r.round();
  const v = s.r.journey()?.versions;
  expect([v?.test, v?.dev, v?.tonight, v?.ready, v?.queued]).toEqual([undefined, undefined, [], [], []]);
});
