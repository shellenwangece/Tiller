import { describe, expect, test } from 'vitest';
import { formatRow, headline } from './Services.tsx';
import type { ServiceRow } from '../views.ts';

const t = (x: string) => x;
const row = (r: Partial<ServiceRow>): ServiceRow => ({ key: 'k', label: 'L', kind: 'size', value: { v: 1, at: 'x' }, status: 'ok', ...r });

describe('services formatting', () => {
  test('balance with unit, bytes, state words, partial counts', () => {
    expect(formatRow(row({ kind: 'balance', unit: 'CNY' }), t)(72.36)).toBe('CNY 72.36');
    expect(formatRow(row({ unit: 'B' }), t)(25_084_873)).toBe('23.9 MB');
    expect(formatRow(row({ unit: 'B', text: 'at least' }), t)(2 ** 31)).toBe('≥ 2.0 GB');
    expect(formatRow(row({ kind: 'check', unit: 'h', text: 'up' }), t)(15)).toBe('up · 15 小时前');
    expect(formatRow(row({ kind: 'monitor', text: 'down' }), t)(0)).toBe('down');
    expect(formatRow(row({ kind: 'quota' }), t)(2570)).toBe('2,570');
  });
  test('a list of checks is headed by the one that is not well, else says all are', () => {
    const check = (label: string, status: ServiceRow['status']) => row({ label, status, kind: 'check', unit: 'h' });
    const say = (rows: ServiceRow[]) => headline(rows, t).fmt?.(0);
    expect(say([check('a', 'ok'), check('b', 'ok')])).toBe('全部正常');
    expect(say([check('a', 'ok'), check('b', 'warn'), check('c', 'error')])).toBe('c');
    expect(say([row({ kind: 'balance' })])).toBeUndefined();
  });
});
