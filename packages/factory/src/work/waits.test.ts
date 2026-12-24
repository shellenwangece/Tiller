// A card that waits is started by nobody, through the real start rule: the dispatcher's round with stand-in agents.
import { afterEach, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import { cardCommands, waitsThatEnd } from '../front/cards.ts';
import { BUILD, standIn, type Stand } from './testing/factory.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => s?.close());
const sha = (c: string): string => c.repeat(40);
const WEB = 'acme/webapp';
const HOUR = 3_600_000;
const inHours = (h: number): string => new Date(Date.now() + h * HOUR).toISOString();
const CARDS = ['A-1', 'A-2'];

/** A-1 is to be built, A-2 is merged and to be verified; both would start at once. */
async function two(): Promise<void> {
  s = await standIn(makeTemp('factory-waits-'));
  s.log.append({ kind: 'setting', ref: `repo:${WEB}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } });
  for (const c of CARDS) s.card(c, 'tool');
  s.log.append({ kind: 'pull', ref: 'local/tool:a-2-1', data: { repo: 'local/tool', state: 'merged', head: sha('a'), base: 'main', branch: 'a-2-1', cards: ['A-2'], merge: sha('b') } });
  expect(s.log.all('SELECT card, role FROM queue ORDER BY card').map((q) => `${q.card} ${q.role}`)).toEqual(['A-1 build', 'A-2 verify']);
}
const started = async (): Promise<string[]> => {
  await s.work().dispatcher.round();
  return s.log.events('lease').map((l) => `${l.card} ${l.data.role}`).sort();
};
const BOTH = ['A-1 build', 'A-2 verify'];
const commands = () => cardCommands({ log: s.log, clock: s.clock, settings: s.settings, outlook: async () => ({}) } as never);
const set = async (on: string, more = {}): Promise<{ status: number; body: unknown }[]> => Promise.all(CARDS.map(async (item) => (await commands()['drive/wait']?.({ item, on, ...more }, { by: 'coordinator', from: 'cli' })) as { status: number; body: unknown }));

const merged: EventIn = { kind: 'pull', ref: `${WEB}#77`, data: { repo: WEB, state: 'merged', head: sha('c'), base: 'dev', branch: 'x', cards: [], merge: sha('d') } };
const run = (state: 'red' | 'green' | 'running' | 'cancelled', more: { no_machine?: boolean } = {}): EventIn => ({ kind: 'run', ref: `${WEB}:run-77`, data: { repo: WEB, workflow: 'ci', branch: 'x', sha: sha('c'), state, what: 'check', ...more } });
const build = (ref: string): EventIn => ({ kind: 'build', ref, data: { repo: WEB, sha: sha('d') } });
/** What the command takes, and what ends it. */
const ON: [on: string, there: EventIn][] = [['pr:77', merged], ['ci:run-77', run('green')], [`deploy:${sha('d').slice(0, 7)}`, build('staging')], [`deploy-prod:${sha('d').slice(0, 7)}`, build('production')]];

test.each(ON)('a wait on %s holds builder and verifier until that is there, however long', slow, async (on, there) => {
  await two();
  expect((await set(on)).map((r) => r.status)).toEqual([200, 200]);
  expect(await started()).toEqual([]);
  s.clock.ahead = 100 * HOUR;
  // neither a run that goes (again) nor one no machine took is there
  s.log.append(run('red'), run('running'));
  waitsThatEnd(s.log);
  expect(await started()).toEqual([]);
  s.log.append(run('red', { no_machine: true }));
  waitsThatEnd(s.log);
  expect(await started()).toEqual([]);
  s.log.append(there);
  waitsThatEnd(s.log);
  expect(await started()).toEqual(BOTH);
});

test.each(['red', 'cancelled'] as const)('a wait on a run ends when the run ends %s: what it left can be looked at now', slow, async (state) => {
  await two();
  await set('ci:run-77');
  s.log.append(run(state));
  waitsThatEnd(s.log);
  expect(await started()).toEqual(BOTH);
});

test('a wait on a time holds both until then, and "none" only with a time; cleared, they start', slow, async () => {
  await two();
  const refused = await set('none', { note: 'hold until I say so' });
  expect(refused.map((r) => r.status)).toEqual([422, 422]);
  expect(JSON.stringify(refused[0]?.body)).toMatch(/time:ISO.*wait clear/);
  expect(s.log.events('wait')).toEqual([]);
  await set(`time:${inHours(2)}`);
  expect(await started()).toEqual([]);
  await set('none', { check_at: inHours(9) });
  s.clock.ahead = 3 * HOUR;
  expect(await started()).toEqual([]);
  await set('', { action: 'clear' });
  expect(await started()).toEqual(BOTH);
});

test.each([['a person', { person: 'designer' }], ['a card', { cards: ['A-9'] }], ['nothing at all', {}], ['nothing, with a note', { note: 'later', cards: [] }]])('a wait on %s holds both, whatever the time, until it ends', slow, async (_name, data) => {
  await two();
  // a card without a text never starts by itself
  s.card('A-9', 'tool', { verify: '', text: '' });
  s.log.append(...CARDS.map((card): EventIn => ({ kind: 'wait', card, data: { by: 'person', ...data } })));
  s.clock.ahead = 100 * HOUR;
  expect(await started()).toEqual([]);
  s.log.append(...('cards' in data && data.cards.length ? [{ kind: 'dropped', card: 'A-9', data: { by: 'person', reason: '' } } as EventIn] : CARDS.map((card): EventIn => ({ kind: 'wait_end', card, data: { by: 'person' } }))));
  expect(await started()).toEqual(BOTH);
});

test('when the time a merged card waited for is over, a verifier goes again, also after three that gave nothing', slow, async () => {
  await two();
  const idle = ['v1', 'v2', 'v3'].flatMap((ref): EventIn[] => [{ kind: 'lease', card: 'A-2', ref, data: { role: 'verify', by: 'tiller' } }, { kind: 'lease_end', card: 'A-2', ref, data: { how: 'nothing' } }]);
  s.log.append(...idle, { kind: 'wait', card: 'A-2', data: { by: 'coordinator', until: inHours(1), check_at: inHours(1) } });
  const verifiers = async (): Promise<number> => (await started()).filter((l) => l === 'A-2 verify').length;
  expect(await verifiers()).toBe(3);
  s.clock.ahead = 2 * HOUR;
  expect(await verifiers()).toBe(4);
  expect(s.log.events('wait_end', { card: 'A-2' })).toHaveLength(1);
});

test('a hold holds builder and verifier; released, they start; set while one runs, it stops nobody', slow, async () => {
  await two();
  const hold = (value: string): Promise<unknown> => Promise.all(CARDS.map((item) => commands()['drive/edit_item']?.({ item, hold: value }, { by: 'coordinator', from: 'cli' })));
  await hold('for you');
  expect(await started()).toEqual([]);
  s.plan('build', `while [ ! -e "$PLAN/go" ]; do sleep 0.1; done; ${BUILD}`);
  await hold('none');
  expect(await started()).toEqual(BOTH);
  await hold('stop here');
  await started();
  expect(s.leases('A-1')).toEqual(['A-1.1 build open']);
  s.plan('go', '');
  await s.until('it ended by itself', () => s.leases('A-1')[0] === 'A-1.1 build handed_over');
  // what it left waits, and nobody comes after it
  expect(s.state('A-1')).toBe('to_start');
  await started();
  expect(s.leases('A-1')).toHaveLength(1);
});

test('通过 picked on a plain card question accepts the card; any other choice does not', slow, async () => {
  await two();
  const ask = (card: string, n: number, options: string[]): void => {
    s.log.append({ kind: 'question', card, ref: `ask:${card}:q${n}`, data: { kind: 'answer', by: 'coordinator', text: 'Passed?', options, about: {} } });
  };
  const say = (card: string, n: number, text: string): void => {
    s.log.append({ kind: 'answer', ref: `ask:${card}:q${n}`, data: { by: 'person', outcome: 'answer', text } });
  };
  ask('A-2', 1, ['通过', '打回']);
  say('A-2', 1, '打回');
  ask('A-1', 1, ['不通过', '再看']);
  say('A-1', 1, '不通过');
  await s.work().dispatcher.round();
  expect(s.log.events('verdict')).toEqual([]);
  ask('A-2', 2, ['三项都通过', '有一项不通过']);
  say('A-2', 2, '三项都通过');
  await s.work().dispatcher.round();
  await s.work().dispatcher.round();
  expect(s.log.events('verdict').map((v) => [v.card, v.data.pass, v.data.runner])).toEqual([['A-2', true, 'person']]);
});
