// A factory with a second project: the pages split the cards, the numbers and the benches do not, and the command line can
// rehearse it and take it back.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import type { RepoSettings } from '../contract/ports.ts';
import { sharedRepo } from '../contract/projects.ts';
import { makeState } from '../state/part.ts';
import { factoryOf } from './home.ts';
import { newHome, standIns, stand, type Stand } from './testing/stand.ts';

const CLI = join(__dirname, '../cli.ts');
function tiller(home: string, args: string[]): Promise<{ code: number | null; out: string }> {
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { ...process.env, NODE_OPTIONS: '', TILLER_HOME: home } });
  let out = '';
  for (const s of [c.stdout, c.stderr]) s.on('data', (b: Buffer) => (out += b.toString()));
  c.stdin.end();
  return new Promise((r) => c.once('exit', (code) => r({ code, out })));
}

const repo = (id: string, alias: string): RepoSettings => ({ id, aliases: [alias], path: '/nowhere', base: 'main', local: true, production: null, test_site: null, gate: '', node_bin: '', env: {}, allow: { build: [], verify: [], script: [] } });

function fixture() {
  let home: string;
  let t: Stand;
  let cookie: string;
  beforeEach(async () => {
    home = newHome({ factory: 'old', repos: [repo('me/web', 'web'), repo('local/tiller', 'tiller')] });
    t = await stand({ home, makers: { ...standIns([]), state: makeState } });
    cookie = await t.signIn();
  });
  afterEach(() => t.close());

  const card = async (text: string, of: string): Promise<string> => String((await t.cli('drive/new_item', { text, intent: 'note', done_when: 'it works', repo: of, request: text })).body.item);
  const read = async (path: string) => (await t.api(`/api/views/${path}`, { cookie })).body;
  const keys = async (query = ''): Promise<string[]> => Object.keys((await read(`cockpit${query}`)).items as object).sort();
  return { card, read, keys, at: () => ({ t, home }) };
}

describe('projects', { timeout: SPAWN_TIMEOUT }, () => {
  const f = fixture();
  const { card, read, keys } = f;
  let home: string;
  let t: Stand;
  beforeEach(() => ({ home, t } = f.at()));

  test('a repository under two projects, by id or alias, is not saved', async () => {
    const file = join(home, 'factories/f1/settings.json');
    expect((await tiller(home, ['project', 'add', 'Tiller', '--repo', 'tiller'])).code).toBe(0);
    const before = readFileSync(file, 'utf8');
    for (const word of ['tiller', 'local/tiller']) {
      const refused = await tiller(home, ['project', 'add', 'Other', '--repo', word]);
      expect(refused).toEqual({ code: 1, out: `the repository ${word} is in Tiller and in Other: a repository has one project\n` });
    }
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(sharedRepo([{ name: 'A', repos: ['web'] }, { name: 'B', repos: ['me/web'] }], [repo('me/web', 'web')])).toContain('in A and in B');
    expect(sharedRepo([{ name: 'A', repos: ['web', 'me/web'] }], [repo('me/web', 'web')])).toBeUndefined();
  });

  test('a dry run changes nothing, add splits the pages, remove puts them back', async () => {
    const [web, own] = [await card('the shop', 'web'), await card('the board', 'tiller')];
    const settings = () => readFileSync(join(home, 'factories/f1/settings.json'), 'utf8');
    const before = settings();
    const dry = await tiller(home, ['project', 'add', 'Tiller', '--repo', 'tiller', '--dry-run']);
    expect(dry.out).toBe(`1 of 2 cards, 1 open, go to Tiller; their numbers stay\n${own}\ndry run: nothing changed\n`);
    expect(settings()).toBe(before);

    expect((await tiller(home, ['project', 'add', 'Tiller', '--repo', 'tiller'])).code).toBe(0);
    expect((await tiller(home, ['factory', 'rename', 'old', '--to', 'Acme'])).code).toBe(0);
    // the running daemon reads the settings again on its own round; here it is told at once
    Object.assign(t.env.settings, JSON.parse(settings()));
    t.web.changed(t.board.changed());

    expect(await keys()).toEqual([web, own]);
    expect(await keys('?project=Acme')).toEqual([web]);
    expect(await keys('?project=Tiller')).toEqual([own]);
    expect(await read('meta')).toMatchObject({ projects: [{ name: 'Acme', here: false }, { name: 'Tiller', here: false }] });
    expect(await read('meta?project=Tiller')).toMatchObject({ factory: { name: 'Tiller' }, new_repo: 'tiller', projects: [{ name: 'Acme', here: false }, { name: 'Tiller', here: true }] });
    expect(JSON.stringify(await read('meta'))).not.toContain('"old"');
    // one row of numbers over both, and both words name the factory
    expect(await card('one more', 'tiller')).toBe('REQ-3');
    for (const word of ['f1', 'old', 'Acme']) expect(factoryOf(home, word)).toMatchObject({ id: 'f1', name: 'Acme' });
    // a view that was read before follows a new card, and the phone's copy is of its project
    expect(await keys('?project=Tiller')).toEqual([own, 'REQ-3']);
    expect(await read('ro?project=Tiller')).toMatchObject({ factory: 'Tiller', items: [{ key: own }, { key: 'REQ-3' }] });

    expect((await tiller(home, ['project', 'remove', 'Tiller'])).code).toBe(0);
    expect((await tiller(home, ['factory', 'rename', 'f1', '--to', 'old'])).code).toBe(0);
    expect(JSON.parse(settings())).toEqual(JSON.parse(before));
    Object.assign(t.env.settings, { name: undefined, projects: undefined });
    t.web.changed(t.board.changed());
    expect(await keys('?project=Tiller')).toEqual([web, own, 'REQ-3']);
  });
});

describe('what a project view holds', () => {
  const f = fixture();
  const { card, read, keys } = f;
  let t: Stand;
  beforeEach(() => ({ t } = f.at()));

  test('a project view has the lines, stations, decisions and check of its own cards and repositories only', async () => {
    const [web, own] = [await card('the shop', 'web'), await card('the board', 'tiller')];
    Object.assign(t.env.settings, {
      projects: [{ name: 'Tiller', repos: ['tiller'] }],
      repos: [{ ...repo('me/web', 'web'), local: false, production: 'production', test_site: 'staging' }, repo('local/tiller', 'tiller')],
      state: { lines: [
        { id: 'web', name: 'web', stations: [{ id: 'ready', name: 'ready', group: 'make' }, { id: 'released', name: 'released', group: 'ship', release: true }], stage_groups: ['make', 'ship'] },
        { id: 'board', name: 'board', repos: ['tiller'], stations: [{ id: 'ready', name: 'ready', group: 'make' }, { id: 'released', name: 'released', group: 'ship', release: true }], stage_groups: ['make', 'ship'] },
      ] },
    });
    t.web.changed(t.board.changed());

    const lines = async (query: string) => ((await read(`flow${query}`)).lines as { id: string; stations: { id: string }[]; stage_groups: unknown[] }[]).map((l) => [l.id, l.stations.map((x) => x.id), l.stage_groups]);
    expect((await lines('')).map((l) => l[0])).toEqual(['web', 'board']);
    // no repository of it releases anything: no release step, and no stage that would be empty
    expect(await lines('?project=Tiller')).toEqual([['board', ['ready'], ['make']]]);
    Object.assign(t.env.settings, { name: 'Acme' });
    t.web.changed(t.board.changed());
    expect(await lines('?project=Acme')).toEqual([['web', ['ready', 'released'], ['make', 'ship']]]);
    expect(await keys('?project=Acme')).toEqual([web]);
    expect(await keys('?project=Tiller')).toEqual([own]);
    expect((await read('meta?project=Tiller')).scope).toEqual({ first: false, github: false, test_site: false });
    expect((await read('meta?project=Acme')).scope).toEqual({ first: true, github: true, test_site: true });
    expect((await read('meta')).scope).toBeUndefined();
  });

  test.each([2, 8])('with %i projects, one that is picked has only its own line, cards and numbers', async (n) => {
    const names = ['old', ...Array.from({ length: n - 1 }, (_, i) => `p${i + 2}`)];
    const repos = names.map((name) => repo(`local/${name}`, name));
    const stations = [{ id: 'ready', name: 'ready', group: 'make' }];
    Object.assign(t.env.settings, {
      repos,
      projects: names.slice(1).map((name) => ({ name, repos: [name] })),
      state: { lines: names.map((name) => ({ id: name, name, repos: [name], stations, stage_groups: ['make'] })) },
    });
    const made: string[] = [];
    for (const name of names) made.push(await card(`card of ${name}`, name));
    t.web.changed(t.board.changed());
    // the pages are served by a thread of their own: the new lines reach it a moment later
    await waitFor(async () => ((await read('flow?project=old')).lines as { id: string }[])[0]?.id === 'old', 'the lines of the settings');

    for (const [i, name] of names.entries()) {
      const query = `?project=${name}`;
      expect(((await read(`flow${query}`)).lines as { id: string }[]).map((l) => l.id)).toEqual([name]);
      const cockpit = await read(`cockpit${query}`);
      expect(Object.keys(cockpit.items as object)).toEqual([made[i]]);
      // the numbers on the left are the lengths of these lists
      const listed = Object.values(cockpit.lists as Record<string, { key: string }[]>).flat().map((r) => r.key);
      expect([...new Set(listed)]).toEqual([made[i]]);
    }
    expect(await keys()).toHaveLength(n);
  });
});
