import { describe, expect, test } from 'vitest';
import { makeT } from './i18n.ts';
import { quotaNote, quotaRows, quotaTitle } from './quota.ts';

const zh = makeT('zh');
const NOW = Date.parse('2026-12-22T23:00:00.000Z');

describe('quota in words', () => {
  test('a window the plan does not have has no row; one model has its own name', () => {
    const at = '2026-12-22T22:59:00.000Z';
    const rows = quotaRows({ claude_5h: { unknown: 'not_supported' }, claude_week: { v: { remaining_pct: 40 }, at }, claude_week_fable: { v: { remaining_pct: 97, model: 'Fable' }, at }, codex_5h: { unknown: 'not_connected' }, codex_week: { unknown: 'stale' } }, zh);
    expect(rows.map((r) => r.label)).toEqual(['Claude 周', 'Fable 周', 'Codex 周']);
  });
  test('days without use are said in words, else the reset time, else the age', () => {
    expect(quotaNote({ at: '2026-12-19T18:52:00.000Z', unused_since: '2026-12-19T18:52:00.000Z' }, NOW, zh)).toBe('3 天没用');
    expect(quotaNote({ at: '2026-12-22T17:00:00.000Z', unused_since: '2026-12-22T17:00:00.000Z' }, NOW, zh)).toBe('6 小时没用');
    expect(quotaNote({ at: '2026-12-22T22:58:00.000Z', resets_at: '2026-12-27T03:00:00.000Z' }, NOW, zh)).toMatch(/^重置 12\/2[67]$/);
    expect(quotaNote({ at: '2026-12-22T22:58:00.000Z', resets_at: '2026-12-23T03:00:00.000Z' }, NOW, zh)).toMatch(/^重置 \d\d:\d0$/);
    expect(quotaTitle({ at: '2026-12-22T22:58:00.000Z', resets_at: '2026-12-27T03:00:00.000Z' }, NOW, zh)).toMatch(/^读于 2 分钟前 · 重置 12\/2[67] \d\d:\d0$/);
    expect(quotaNote({ at: '2026-12-22T22:58:00.000Z' }, NOW, zh)).toBe('2 分钟前');
  });
});
