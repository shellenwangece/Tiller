import { expect, test } from 'vitest';
import { makeT } from '../i18n.ts';
import { deferChoices, rowText, waited } from './words.ts';

const t = makeT('zh');

test('risk counts read as certain numbers; unknown stays unknown', () => {
  const row = { id: 'risk:database', claim: 'database', status: 'warn', needs: 'observed', has: 'observed' } as const;
  expect(rowText({ ...row, text: 'count:1', irreversible: true }, t)).toBe('1 项 · 发出后不能自动回退');
  expect(rowText({ ...row, text: 'count:0' }, t)).toBe('0 · 已查');
  expect(rowText({ ...row, text: 'unknown', status: 'unknown' }, t)).toBe('未知');
});

test('defer choices are all in the future; tonight drops out late in the day', () => {
  const morning = new Date(2026, 11, 20, 9, 0).getTime();
  const late = new Date(2026, 11, 20, 21, 0).getTime();
  expect(deferChoices(morning).map((c) => c.label)).toEqual(['1 小时后', '今晚 20:00', '明早 9:00']);
  expect(deferChoices(late).map((c) => c.label)).toEqual(['1 小时后', '明早 9:00']);
  for (const now of [morning, late]) for (const c of deferChoices(now)) expect(Date.parse(c.until)).toBeGreaterThan(now);
});

test('waiting time', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  expect(waited('2026-12-20T11:48:00Z', now, t)).toBe('12 分');
  expect(waited('2026-12-20T09:00:00Z', now, t)).toBe('3 小时');
  expect(waited('2026-12-18T12:00:00Z', now, t)).toBe('2 天');
});
