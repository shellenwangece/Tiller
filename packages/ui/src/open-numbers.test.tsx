// @vitest-environment happy-dom
// What opens behind a number on a tap (REQ-646): each is clicked in a live page and the rows it shows are counted.
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { Alerts } from './alerts/Alerts.tsx';
import { Goals } from './goals/Goals.tsx';
import { makeT } from './i18n.ts';
import { Lists } from './lists/Lists.tsx';
import { Sheets } from './readonly/client/sheets.ts';
import { Goals as PhoneGoals } from './readonly/Goals.tsx';
import { Fold } from './readonly/parts.tsx';
import type { RoView } from './readonly/view.ts';
import { ReleaseDrawer } from './release/Journey.tsx';
import { TestRoom } from './release/Release.tsx';
import { Versions } from './release/Versions.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const t = makeT('zh');
const nothing = (): void => undefined;
const NOW = Date.parse('2026-01-02T12:00:00Z');
afterEach(() => void (document.body.innerHTML = ''));

function mount(x: ReactElement): HTMLElement {
  const box = document.body.appendChild(document.createElement('div'));
  act(() => createRoot(box).render(x));
  return box;
}
const one = (box: ParentNode, css: string): HTMLElement => {
  const el = box.querySelector<HTMLElement>(css);
  if (!el) throw new Error(`nothing at ${css}`);
  return el;
};
const tap = (el: HTMLElement): void => act(() => el.click());
const rows = (box: ParentNode, css: string): number => box.querySelectorAll(css).length;
/** The first number written on an element. */
const num = (el: Element): number => Number(/\d+/.exec(el.textContent ?? '')?.[0] ?? Number.NaN);
const many = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

const goal = (key: string, status: string, group = 'm') => ({ key, title: key, status, group, total: 2, done: 1, pct: 50, items: [], in_work: [], chips: {}, dispatchable: 0 });
const inGroup = (key: string, status: string) => ({ key, title: key, status, total: 2, done: 1, pct: 50 });
const group = (name: string, live: number, done: number) => ({ name, goals: [...many(live, (i) => inGroup(`${name}-L${i}`, 'active')), ...many(done, (i) => inGroup(`${name}-D${i}`, 'done'))], total: 0, done: 0, pct: 0, working: 0, waiting: 0, other: 0, goals_done: done });

test('the desk: finished goals behind their line, on the list, in a group and among the groups', () => {
  const ck = { goals: { rows: [goal('G-1', 'active'), ...many(3, (i) => goal(`G-${i + 2}`, 'done'))], groups: [group('a', 1, 2), group('b', 0, 1), group('c', 0, 1)], unassigned: { total: 0, open: 0, items: [] } } };
  const page = (tab: 'active' | 'groups') => mount(<Goals t={t} factory="f" lines={[]} now={NOW} ck={ck as never} free={1} goal={undefined} setGoal={nothing} openTicket={nothing} first={{ tab }} />);

  const list = page('active');
  const before = rows(list, '[data-goal]');
  const line = one(list, '[data-testid="goals-done"]');
  expect(num(line)).toBe(3);
  tap(line);
  expect(rows(list, '[data-goal]') - before).toBe(num(line));

  const groups = page('groups');
  const inA = one(groups, '[data-testid="done-a"]');
  const was = rows(groups, '[data-group="a"] [data-goal]');
  tap(inA);
  expect(rows(groups, '[data-group="a"] [data-goal]') - was).toBe(num(inA));
  const over = one(groups, '[data-testid="groups-done"]');
  const shown = rows(groups, '[data-group]');
  tap(over);
  expect([num(over), rows(groups, '[data-group]') - shown]).toEqual([2, 2]);
});

test('the desk: a fold of a list, and a group of alerts', () => {
  const list = many(9, (i) => ({ key: `A-${i}`, title: 'Nightly fails: spec', station: 'do', line: 'main', holder: 'ai' }));
  const box = mount(<Lists t={t} ck={{ lists: { all: list, ai: list } } as never} list="ai" setList={nothing} open={nothing} close={nothing} />);
  const fold = one(box, '[data-fold]');
  tap(fold);
  expect([num(one(fold, 'b')), rows(box, '[data-item]')]).toEqual([9, 9]);

  const alert = (i: number) => ({ id: `x@A-${i}`, code: 'card-stuck', sev: 'warn', state: 'lit', on: { kind: 'item', ref: `A-${i}` }, since: '2026-01-02T11:00:00Z', due: '2026-01-02T13:00:00Z', text: 'x' });
  const alerts = mount(<Alerts t={t} now={NOW} close={nothing} open={nothing} ck={undefined} v={{ alerts: many(4, alert), unacked: 4, acked: 0, assigned: 0, asked: 0, lamps: {}, patrol: { stopped: false } } as never} />);
  const g = one(alerts, '.al-gt');
  tap(g);
  expect([num(one(g, 'u')), rows(alerts, '[data-alert]')]).toEqual([4, 4]);
});

test('the desk: what can be verified, and the rest of a long list of the release drawer', () => {
  const room = mount(<TestRoom t={t} open={nothing} site={{ decision: { action: 'hold', reason: 'x' }, overdue: { overdue: false, oldest_h: 0, items: [] }, waiting: [], verifiable: many(7, (i) => `A-${i}`) } as never} />);
  const tog = one(room, '.tog');
  tap(tog);
  expect([num(tog), rows(one(room, '[data-testid="can-verify"]'), 'button:not(.tog)')]).toEqual([7, 7]);

  const batch = many(40, (i) => ({ key: `A-${i}`, title: `t ${i}`, verified: true }));
  const drawer = mount(<ReleaseDrawer t={t} now={NOW} open={nothing} ck={{ release_journey: { batch, stages: [], shipped: [], outside: [], gate: { waiting: 40, held: 0 }, env: 'production' } } as never} />);
  const more = one(drawer, '.dmore');
  const short = rows(drawer, '.dlist [data-item]');
  const hidden = num(more);
  tap(more);
  expect([short + hidden, rows(drawer, '.dlist [data-item]')]).toEqual([40, 40]);
});

test('the folds of the phone page and of the version line', () => {
  const fold = mount(<Fold id="x" show={4} t={t} rows={many(11, (i) => <p key={i} />)} />);
  expect([num(one(fold, 'summary')), rows(fold, 'details p')]).toEqual([7, 7]);
  expect(rows(fold, 'p')).toBe(11);

  const cards = many(12, (i) => ({ key: `A-${i}`, title: `card ${i}` }));
  const v = { names: { main: 'main', dev: 'dev' }, tonight: cards, ready: [], verifying: [], queued: [] };
  const box = mount(<Versions v={v as never} t={t} />);
  const part = one(box, '[data-part="tonight"]');
  expect([num(one(part, '[data-count]')), rows(part, 'button')]).toEqual([12, 12]);
  expect(num(one(part, 'summary'))).toBe(rows(part, 'details button'));
  const night = many(3, (i) => ({ key: `N-${i}`, title: `Nightly E2E fails: ${i}` }));
  const line = one(mount(<Versions v={{ ...v, tonight: night } as never} t={t} />), '.ver-night');
  expect([num(line), rows(line, 'button')]).toEqual([3, 3]);
});

test('the version line: a title keeps its brackets, and nothing goes out tonight when the release branch holds nothing new', () => {
  const titles = ['服务顾问（SA）可以取消已开票的工单', '手机端（Android）扫不出车架号（含旧车）。第二句'];
  const v = { names: { main: 'main', dev: 'dev' }, tonight: [], ready: titles.map((title, i) => ({ key: `A-${i}`, title })), verifying: [], queued: [] };
  const box = mount(<Versions v={v as never} t={t} />);
  expect([...box.querySelectorAll('[data-part="ready"] button')].map((b) => b.textContent)).toEqual(['服务顾问（SA）可以取消已开票的工单', '手机端（Android）扫不出车架号']);
  expect(box.textContent).not.toContain('今晚要上线');
  expect(one(box, '.ver-line > .tonight').textContent).toBe('验过，等进 main');
});

const card = (s: string, h: string, d?: string) => ({ t: 't', l: 'main', s, h, g: 'G-1', ...(d ? { d } : {}) });
const roGoal = (key: string, cards: string[], over: boolean) => ({ key, title: key, done: over ? cards.length : 2, total: cards.length, pct: 50, ai: 0, you: 0, group: 'm', cards, ...(over ? { over: true } : {}) });
const view = {
  at: '2026-01-02T12:00:00Z',
  lines: [{ id: 'main', name: 'Main', cards: ['A-1', 'A-2'], stations: [{ id: 'do', name: 'do', count: 2, kind: 'work' }] }],
  items: [{ key: 'A-1', title: 't', line: 'main', station: 'do', holder: 'ai' }, { key: 'A-2', title: 't', line: 'main', station: 'do', holder: 'ai' }],
  cards: { 'A-1': card('do', 'ai'), 'A-2': card('do', 'ai'), 'A-3': card('done', 'done', '2026-01-01T12:00:00Z'), 'A-4': card('done', 'done', '2026-01-02T10:00:00Z'), 'A-5': card('done', 'done', '2026-01-02T11:00:00Z') },
  goals: [roGoal('G-1', ['A-1', 'A-2', 'A-3', 'A-4'], false), roGoal('G-2', ['A-5'], true), roGoal('G-3', ['A-3'], true)],
  groups: [{ name: 'm', goals: ['G-1', 'G-2', 'G-3'], done: 4, total: 6, pct: 66, working: 0, waiting: 0 }],
  needs: [], workers: [], backlog: [], done: [], versions: undefined,
} as unknown as RoView;

test('the phone: each sheet that says a number shows that many rows', () => {
  mount(<PhoneGoals v={view} t={t} />);
  const sheets = new Sheets(t, nothing, nothing);
  sheets.data(view);
  const sheet = () => one(document, '.ro-sheet');
  const open = (spec: string) => sheets.open(spec);
  const title = () => num(one(sheet(), 'h2 > b:not(.k)'));

  // the line under the live goals, and the list it opens
  const all = one(document, '[data-open="goals"]');
  open('goals');
  expect([num(all), title(), rows(sheet(), '.ro-goal')]).toEqual([2, 2, 2]);

  // a group: its live goals as its button says, the finished ones behind their line
  open('group:m');
  const summary = one(sheet(), 'summary');
  expect([num(summary), rows(sheet(), 'details .ro-goal')]).toEqual([2, 2]);
  expect(rows(sheet(), '.ro-goal') - num(summary)).toBe(num(one(document, '[data-open="group:m"] span > small')));

  open('goal:G-1');
  const parts = [...sheet().querySelectorAll('section')];
  expect(parts.length).toBe(2);
  for (const part of parts) expect(num(one(part, 'h3 b'))).toBe(rows(part, '.ro-it'));

  for (const spec of ['holder:ai', 'line:main', 'station:main/do']) {
    open(spec);
    expect([spec, title(), rows(sheet(), '.ro-it')]).toEqual([spec, 2, 2]);
  }

  // all done cards, and each day's own number
  open('done');
  expect([title(), rows(sheet(), '.ro-it')]).toEqual([3, 3]);
  const days = [...sheet().querySelectorAll('.ro-day b')].map((b) => num(b));
  expect(days).toEqual([2, 1]);
  sheets.destroy();
});
