// The two frames of the drawing (REQ-725): what only the app store lacks is in the phone's, not in the web one.
import { expect, test } from 'vitest';
import type { Settings } from '../../../factory/src/contract/ports.ts';
import { placesOf } from '../../../factory/src/state/places.ts';
import { at, factory, settings, T0, type At } from '../../../factory/src/testing/words-factory.ts';
import { journeyOf } from './journey.ts';

const [WEB, APP] = ['acme/web', 'acme/app'];
const sha = (c: string): string => c.repeat(40);
const station = (id: string, kind: string) => ({ id, kind, name: id, group: 'out' });
const withPhone = {
  ...settings,
  repos: [...settings.repos, { id: APP, aliases: ['app'], base: 'main' }],
  state: { lines: [...(settings.state.lines as unknown[]), { id: 'phone', repos: ['app'], stage_groups: ['out'], stations: [station('build', 'work'), station('merged', 'merge'), station('cloud', 'cloud'), station('done', 'done')] }] },
} as unknown as Settings;

/** An accepted card with one merge per repository; `out` names those that are released. */
function card(id: string, merges: [string, string][], out: string[] = []): At[] {
  return [
    [-600, { kind: 'card', card: id, data: { by: 'person' } }],
    [-600, { kind: 'field', card: id, ref: 'verify', data: { value: 'works', by: 'person' } }],
    ...merges.map(([repo, c]): At => [-90, { kind: 'pull', ref: `${repo}#${c}`, data: { repo, state: 'merged', head: sha('a'), base: 'dev', branch: id, cards: [id], merge: sha(c) } }]),
    [-60, { kind: 'verdict', card: id, ref: 'v', data: { merges: merges.map(([, c]) => sha(c)), verify: 'works', pass: true, runner: 'agent', clauses: [] } }],
    ...merges.filter(([repo]) => out.includes(repo)).map(([repo, c]): At => [-40, { kind: 'arrived', ref: repo === WEB ? 'production' : 'store', data: { repo, merge: sha(c), build: sha('f') } }]),
  ];
}
const repo = (id: string, production: string): At => [-9999, { kind: 'setting', ref: `repo:${id}`, data: { by: 'tiller', value: { local: false, production, test_site: null } } }];

const read = (set: Settings) => {
  const f = factory([repo(WEB, 'production'), repo(APP, 'store'), ...card('P-1', [[WEB, '1']]), ...card('P-2', [[WEB, '2'], [APP, '3']], [WEB]), ...card('P-3', [[APP, '4']]), ...card('P-4', [[WEB, '5'], [APP, '6']])], set);
  const history = { seen: () => false, told: () => undefined } as unknown as Parameters<typeof journeyOf>[4];
  return journeyOf(f.log, set, { env: 'production', repo: { id: WEB } } as Parameters<typeof journeyOf>[2], 'main', history, T0);
};

test('a card the web has released and only the phone app waits for is counted by the phone frame alone', () => {
  const j = read(withPhone);
  expect(j.gate).toEqual({ waiting: 4, held: 0, since: at(-60), web: { waiting: 2, since: at(-60) }, phone: { waiting: 3, since: at(-60) } });
  expect(j.batch.map((b) => [b.key, b.phone])).toEqual([['P-1', undefined], ['P-2', 'only'], ['P-3', 'only'], ['P-4', 'also']]);
});

test('what only the phone app waits for stands on its line, not at the web gate', () => {
  const f = factory([repo(WEB, 'production'), repo(APP, 'store'), ...card('P-2', [[WEB, '2'], [APP, '3']], [WEB]), ...card('P-4', [[WEB, '5'], [APP, '6']])], withPhone);
  const places = placesOf(f.log, withPhone);
  expect(['P-2', 'P-4'].map((k) => [places.get(k)?.line, places.get(k)?.station])).toEqual([['phone', 'merged'], ['main', 'gate']]);
});

test('without a line that ends at an app store there is one frame, of everything', () => {
  const j = read({ ...withPhone, state: settings.state } as Settings);
  expect([j.gate, j.batch.some((b) => b.phone)]).toEqual([{ waiting: 4, held: 0, since: at(-60) }, false]);
});
