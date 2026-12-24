import { expect, test } from 'vitest';
import { checkTile, lateSources } from './check.ts';

const NOW = Date.parse('2026-12-23T01:00:00.000Z');
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const t = (x: string) => x;

test('how many differ and for how long; with none, when it was checked; unknown once the check itself is old', () => {
  const c = { at: ago(20), sources: [], cards: [{ card: 'REQ-556', says: 'merged', from: ago(200) }], numbers: [{ id: 'nobody', shown: 6, counted: 4, from: ago(70) }] };
  expect(checkTile(c, NOW, t)).toEqual({ n: 2, small: '3 分', title: 'REQ-556: merged\n没人管: 6 / 4', bad: true });
  expect(checkTile({ at: ago(20), sources: [] }, NOW, t)).toMatchObject({ n: 0, small: '20 秒前', bad: false });
  expect(checkTile({ ...c, at: ago(27 * 3600) }, NOW, t)).toMatchObject({ n: undefined, bad: true });
  expect(checkTile(undefined, NOW, t)).toBeUndefined();
});
test('a source older than its limit shows its age', () => {
  const sources = [{ id: 'github', at: ago(300), limit_s: 180 }, { id: 'git', at: ago(5), limit_s: 60 }, { id: 'sessions', limit_s: 30 }];
  expect(lateSources({ sources }, NOW, t)).toEqual(['GitHub 5 分前', 'AI 会话 还没读到']);
});
