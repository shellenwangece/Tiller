import { readFileSync } from 'node:fs';
import { CARD_WORD } from '@tiller/protocol';
import { describe, expect, test } from 'vitest';
import { ago, show, why, gb, ticketTitle } from './format.ts';
import { makeT, pickLang } from './i18n.ts';

const zh = makeT('zh');
const en = makeT('en');

describe('readouts to text', () => {
  test('unknown is a dash with a reason, never 0', () => {
    expect(show({ unknown: 'stale' }, gb)).toBe('—');
    expect(show({ v: 0, at: 'x' }, String)).toBe('0');
    expect(why({ unknown: 'not_connected', fix: { label: 'x', command: 'tiller node add --name n --factory f' } }, en)).toBe('not connected · tiller node add --name n --factory f');
    expect(why(undefined, zh)).toBe('正在连接');
  });
  test('ages', () => {
    expect(ago(12, zh)).toBe('12 秒前');
    expect(ago(125, en)).toBe('2 min ago');
  });
});

describe('two languages', () => {
  test('language from the URL, then the saved choice, else Chinese', () => {
    expect(pickLang('?lang=en', null)).toBe('en');
    expect(pickLang('', 'en')).toBe('en');
    expect(pickLang('', null)).toBe('zh');
  });
  test('every Chinese text the cockpit passes to t() has an English entry', () => {
    const src = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
    const used = [...src.matchAll(/t\('([^']+)'\)/g)].map((m) => m[1] as string).filter((s) => /[一-鿿]/.test(s));
    const states = ['在跑', '等机器', '等你', '卡住', '已结束', '未知', '登记', '在做', '本机检查', '验收', '完成'];
    const missing = [...used, ...states].filter((s) => en(s) === s);
    expect(missing).toEqual([]);
  });
  test("the page says a card's word as the command line does", () => {
    for (const w of Object.values(CARD_WORD)) expect(en(w.zh)).toBe(w.en);
  });
});

describe('ticket titles in rows', () => {
  test('a nightly failure leads with the spec file, not the runner path', () => {
    expect(ticketTitle('夜间 E2E 失败：specs/invoices/cancel-issued.spec.ts :: a paid invoice is cancelled')).toBe('cancel-issued.spec.ts · a paid invoice is cancelled');
    expect(ticketTitle('夜间 test:db 失败：/opt/actions-runner/_work/x/src/seat.test.ts')).toBe('seat.test.ts');
    expect(ticketTitle('**Fix** the `board`')).toBe('Fix the board');
  });
});
