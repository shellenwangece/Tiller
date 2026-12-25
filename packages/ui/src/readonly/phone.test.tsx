// The static phone page (REQ-537): one file with everything inside, and an honest page when nothing is known.
import { describe, expect, test } from 'vitest';
import type { RoView } from './view.ts';
import { pick, renderPhone, REST } from './phone.tsx';
import { layoutOf, sceneOf, spritesOf } from './scene.ts';
import { placeWord, shortNames } from './words.ts';
import art from './art.json' with { type: 'json' };

const none = { in_progress: null, ai_cards: null, done_today: null, done_yesterday: null, waiting_for_you: null, waits: null, agents_running: null, benches: null, alerts_open: null, alerts_assigned: null, alerts_acked: null, p0_open: null, per_day: null, lead_min: null, first_right_pct: null };
const empty: RoView = { factory: 'f', at: '2026-12-22T19:00:00.000Z', counts: none, needs: [], alerts: [], workers: [], main: '', lines: [], items: [], backlog: [], cards: {}, goals: [], groups: [], done: [], records: { streak: 0, clean_run: 0, total: 0, next: 1, steps: [], avg: null, rank: null }, trends: [], patrol: { stopped: false }, days: [], release: { ahead: null, envs: [], runs: [], ci_running: null, steps: [] }, quota: [], runners: { online: null, busy: null, total: 0, rows: [] }, certs: [], backups: [], machines: [], targets: [], lamps: [] };
const body = (s: string) => s.slice(s.indexOf('<body'), s.indexOf('<script'));

describe('renderPhone', () => {
  test('one self-contained file that can do nothing but ask for itself', async () => {
    const s = await renderPhone(empty, 'zh');
    expect(s.startsWith('<!doctype html>')).toBe(true);
    expect(s).not.toMatch(/\b(?:src|href)="(?!data:)/);
    expect(s).not.toMatch(/url\("?(?!data:|")/);
    expect(s).toContain('connect-src &#x27;self&#x27;');
    expect(body(s)).not.toMatch(/<(?:a|input|form|select|textarea)\b/);
    // the mark at which a page that looks for news stops reading stands once, before the parts that never change
    expect(s.split(REST)).toHaveLength(2);
    expect(s.split(REST)[0]).toContain('id="data"');
    expect(s.split(REST)[1]).toContain('id="art"');
  });
  test('what is not known is a dash, never a zero', async () => {
    expect([...body(await renderPhone(empty, 'zh')).matchAll(/data-kpi="(\w+)".*?<b>(.*?)<\/b>/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['needs —', 'running —', 'machine —', 'alerts —']);
  });
  test('the question stands with its card, and a title cannot add markup', async () => {
    const s = body(await renderPhone({ ...empty, needs: [{ kind: 'answer', key: 'A-1', title: '</script><img src=x>', ask: '要不要？', options: ['要', '不要'], since: '2026-12-22T17:00:00.000Z' }] }, 'zh'));
    expect(s).toContain('要不要？');
    expect(s).toContain('要 / 不要');
    expect(s).toContain('已等 2 小时');
    expect(s).not.toContain('<img src=x');
  });
  test('only tokens and instruments are taken from the cockpit style', () => {
    expect(pick('/* x */:root{--a:1}.gauge svg{width:1px}#console .gauge{width:2px}.panel{top:0}@media (x){.y{top:1px}}')).toBe(':root{--a:1}.gauge svg{width:1px}');
  });
});

const st = (id: string, kind: string, release?: string) => ({ id, name: id, count: 0, kind, ...(release ? { release } : {}) });
const item = (key: string, line: string, station: string, holder: string) => ({ key, title: key, line, station, holder });
const plant: RoView = {
  ...empty,
  main: 'web',
  counts: { ...none, ai_cards: 3, agents_running: 2 },
  lines: [
    { id: 'web', name: 'Web', cards: ['A-1', 'A-2'], stations: [st('in', 'intake'), st('do', 'work'), st('ci', 'review'), st('dev', 'merge'), st('gate', 'gate', 'gate'), st('main', 'main', 'base'), st('end', 'done')] },
    { id: 'own', name: 'Own', cards: ['A-3', 'A-4'], stations: [st('in', 'intake'), st('do', 'work'), st('end', 'done')] },
  ],
  items: [item('A-1', 'web', 'do', 'ai'), item('A-2', 'web', 'do', 'ai'), item('A-3', 'own', 'do', 'ai'), item('A-4', 'own', 'dev', 'you')],
  cards: Object.fromEntries(['A-1', 'A-2', 'A-3', 'A-4'].map((k) => [k, { t: `card ${k}`, l: 'web', s: 'do', h: 'ai', b: '2026-12-22T17:00:00.000Z' }])),
  workers: [{ cards: ['A-1', 'A-2'], state: 'running', model: 'claude-x-1-2', since: '2026-12-22T17:00:00.000Z' }, { cards: [], state: 'running' }, { cards: [], state: 'running', lead: true, since: '2026-12-10T17:00:00.000Z' }],
  needs: [{ kind: 'you', key: 'A-4', title: 'x' }, { kind: 'release', release: { env: 'production', changes: 3 } }],
  runners: { online: 2, busy: 1, total: 3, rows: ['box-ci-1', 'box-ci-2', 'box-pc'].map((name, i) => ({ name, host: name, online: i < 2, busy: i === 0 })) },
};

describe('who works (REQ-551)', () => {
  test('cards and AIs are counted apart, the coordinator in neither, and an AI with two cards shows both', async () => {
    const s = body(await renderPhone(plant, 'zh')).replace(/<svg.*?<\/svg>/g, '');
    const run = s.slice(s.indexOf('data-testid="ro-running"'), s.indexOf('data-testid="ro-waits"'));
    const words = run.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(words).toContain('3 张卡 2 个 AI 在干活');
    expect(run).toMatch(/data-ai="A-1 A-2".*1 个 AI · 2 张卡/);
    expect(words).toContain('没挂卡');
    // held by an AI nobody sees at work
    expect(words).toMatch(/没看到 AI 在做 A-3/);
    expect(words).toMatch(/协调员 在线/);
    // the coordinator's twelve days are no working time
    expect(words).not.toContain('12 天');
    expect(words.match(/2 小时/g)).toHaveLength(3);
  });
});

describe('the drawing', () => {
  const layout = layoutOf(plant);
  if (!layout) throw new Error('no plant');
  const scene = sceneOf(plant, layout, (x) => x);
  test('every open card, AI and runner of the view stands in it, and what waits for the person is marked', () => {
    expect(scene.items.map((i) => i.station)).toEqual(['web/do', 'web/do', 'own/do', 'own/dev']);
    // one person per AI and nobody else, each with the cards it holds
    expect(scene.workers?.map((w) => [w.card, w.kind, w.state])).toEqual([['A-1 A-2', 'build', 'work'], [undefined, 'build', 'work'], ['在线', 'lead', 'work']]);
    expect(scene.racks?.map((r) => r.state)).toEqual(['busy', 'idle', 'off']);
    expect(scene.beacons.map((b) => b.key)).toEqual(['own/dev', 'release']);
  });
  test('runners that cannot be read: the page and the machine room say so and why, not busy or idle as before', () => {
    const rows = plant.runners.rows.map((r) => ({ ...r, online: false, busy: false, unread: 'budget' }));
    const lost = { ...plant, runners: { ...plant.runners, online: null, busy: null, rows } };
    const drawn = sceneOf(lost, layout, (x) => x);
    expect(drawn.racks?.map((r) => [r.state, r.tip?.endsWith('读不到 GitHub: budget')])).toEqual(rows.map(() => ['unread', true]));
    expect(drawn.machines?.filter((m) => rows.some((r) => r.host === m.id)).map((m) => [m.runs, m.state === 'bad'])).toEqual(rows.map(() => ['读不到 GitHub: budget', false]));
  });
  test('every sprite a plant can ask for is in the page, with its size', () => {
    const kinds = ['intake', 'ready', 'work', 'review', 'check', 'merge', 'build', 'deploy', 'accept', 'gate', 'main', 'cloud', 'launch', 'prod', 'done'];
    const all = { ...plant, lines: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id, cards: [], stations: kinds.map((k) => st(k, k)) })), main: 'a' };
    const names = spritesOf(layoutOf(all) as NonNullable<typeof layout>);
    expect(names.filter((n) => !(n in art.pic) || !(n in art.sprites.img))).toEqual([]);
  });
});

test('names: what most runners share is left out, and a card at a station of another line keeps its words', () => {
  const s = shortNames(['me-local-pc', 'me-local-pc-2', 'me-local-ci-1', 'me-local-ci-2', 'phone-ci-1']);
  expect(['me-local-pc-2', 'me-local-ci-1', 'phone-ci-1'].map(s)).toEqual(['pc-2', 'ci-1', 'phone-ci-1']);
  expect([placeWord(plant, 'own', 'dev', (x) => x), placeWord(plant, 'own', 'nowhere', (x) => x)]).toEqual(['dev', 'nowhere']);
});

test('release by itself: the phone page shows no gate that waits for the person (REQ-649, REQ-650)', async () => {
  const release = { ...empty.release, envs: [{ name: 'p', label: 'production', role: 'production', status: 'ok', version: 'abc', ms: 1 }], gate: { waiting: 14, held: 0 } };
  const versions = { auto: true, production_at: '03:00', names: { main: 'main', dev: 'dev' }, tonight: [], ready: [], verifying: [], queued: [] };
  const s = body(await renderPhone({ ...plant, release, versions } as RoView, 'zh'));
  const gate = s.slice(s.indexOf('data-testid="ro-gate"') - 120, s.indexOf('data-testid="ro-gate"') + 200);
  expect(gate).toContain('ro-gate zero');
  expect(gate).toContain('<b>待上线</b>');
  expect(s).not.toContain('待放行');
  expect(s).toContain('验过的改动自动进 main，每天 03:00 上生产');
});
