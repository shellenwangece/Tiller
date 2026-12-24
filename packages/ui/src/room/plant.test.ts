import { ONE_REPO_ONE_MACHINE } from '@tiller/world';
import { expect, test } from 'vitest';
import { makeT } from '../i18n.ts';
import { inputOf } from './Plant.tsx';
import { roomOf } from './room.tsx';

test('one person per live AI: those at work are as many as the AIs at work, each with its card', () => {
  const at = '2026-12-23T12:00:00.000Z';
  const row = (id: string, role: string, state: string, item?: string) => ({ id, tool: 'claude-code', machine: 'm', role, state, last_progress: at, ...(item ? { item } : {}) });
  const views = {
    sessions: { sessions: [row('a', 'worker', 'running', 'REQ-1'), row('b', 'review', 'running', 'REQ-2'), row('c', 'worker', 'stalled'), row('d', 'coordinator', 'running'), row('e', 'worker', 'ended', 'REQ-3')], running: { v: 3, at } },
    agents: { at_work: 2 },
  };
  const room = roomOf(views, { t: makeT('zh'), now: Date.parse(at), lang: 'zh', connected: true, go: () => undefined });
  const people = inputOf(room, ONE_REPO_ONE_MACHINE, undefined).workers ?? [];
  expect(people.map((w) => [w.id, w.kind, w.state, w.card])).toEqual([['a', 'build', 'work', 'REQ-1'], ['b', 'review', 'work', 'REQ-2'], ['c', 'build', 'stalled', undefined], ['d', 'lead', 'work', undefined]]);
  expect(people.filter((w) => w.state === 'work' && w.kind !== 'lead')).toHaveLength(2);
  expect(people.map((w) => w.testing)).toEqual([undefined, undefined, undefined, undefined]);
  const testing = roomOf({ ...views, sessions: { ...views.sessions, sessions: [{ ...row('a', 'worker', 'running', 'REQ-1'), testing: true }] } }, { t: makeT('zh'), now: Date.parse(at), lang: 'zh', connected: true, go: () => undefined });
  expect(inputOf(testing, ONE_REPO_ONE_MACHINE, undefined).workers?.[0]?.testing).toBe('跑测试');
  const waiting = roomOf({ ...views, sessions: { ...views.sessions, sessions: [row('a', 'worker', 'waiting_machine', 'REQ-1')] } }, { t: makeT('zh'), now: Date.parse(at), lang: 'zh', connected: true, go: () => undefined });
  const inPlot = inputOf(waiting, ONE_REPO_ONE_MACHINE, undefined);
  expect([inPlot.waitBay, inPlot.workers?.[0]?.waiting, inPlot.workers?.[0]?.state]).toEqual(['等机器', '等机器', 'wait']);
  const talking = roomOf({ ...views, sessions: { ...views.sessions, sessions: [row('a', 'meeting', 'running', 'REQ-1'), row('b', 'meeting', 'running')] } }, { t: makeT('zh'), now: Date.parse(at), lang: 'zh', connected: true, go: () => undefined });
  const seated = inputOf(talking, ONE_REPO_ONE_MACHINE, undefined);
  expect(seated.workers?.map((w) => [w.meeting, w.role])).toEqual([[true, '开会'], [true, '开会']]);
  expect(seated.meetings?.main).toEqual({ label: '会议室', sub: 'AI ×2' });
  expect(inputOf(room, ONE_REPO_ONE_MACHINE, undefined).meetings?.main).toEqual({ label: '会议室', sub: '没有会议' });
});

test('a station without a name is labelled in words, not by its id', () => {
  const line = { id: 'main', stations: [{ id: 'done', kind: 'done', group: 'done' }], stage_groups: ['done'] };
  const label = (lang: 'zh' | 'en') => inputOf(roomOf({ flow: { line, lines: [line], items: {}, station_counts: {} } }, { t: makeT(lang), now: 0, lang, connected: true, go: () => undefined }), ONE_REPO_ONE_MACHINE, undefined).stations.done?.label;
  expect([label('zh'), label('en')]).toEqual(['完成', 'Done']);
});

test('a verifier stands at the acceptance desk, a builder where its card is', () => {
  const at = '2026-12-23T12:00:00.000Z';
  const stations = [['building', 'work'], ['test_room', 'deploy'], ['gate', 'gate']].map(([id, kind]) => ({ id, kind, group: id }));
  const line = { id: 'main', name: 'main', stations, stage_groups: [] };
  const row = (id: string, role: string) => ({ id, tool: 'claude-code', machine: 'm', role, state: 'running', last_progress: at, item: 'REQ-1' });
  const views = {
    flow: { line, lines: [line], items: { 'REQ-1': { key: 'REQ-1', stage: { station: 'test_room' }, holder: 'ai' } }, station_counts: {} },
    sessions: { sessions: [row('a', 'worker'), row('b', 'review')], running: { v: 2, at } },
  };
  const room = roomOf(views, { t: makeT('zh'), now: Date.parse(at), lang: 'zh', connected: true, go: () => undefined });
  expect(inputOf(room, ONE_REPO_ONE_MACHINE, undefined).workers?.map((w) => w.station)).toEqual(['staging', 'accept']);
});
