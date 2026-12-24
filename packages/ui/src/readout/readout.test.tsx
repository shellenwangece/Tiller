import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { Readout as R } from '@tiller/protocol';
import { UNKNOWN_REASONS } from '@tiller/protocol';
import { Cockpit } from '../App.tsx';
import { makeT } from '../i18n.ts';
import { Readout } from './Readout.tsx';
import { formOf } from './readout.ts';
import { ALL_UNKNOWN } from './fixtures.ts';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const iso = (secAgo: number) => new Date(NOW - secAgo * 1000).toISOString();
const U = (unknown: (typeof UNKNOWN_REASONS)[number], label?: string): R<never> => ({ unknown, ...(label ? { fix: { label } } : {}) });

/** The text of every readout on a rendered page: readout spans, gauge values, sparkline values. */
function readouts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/class="(?:rd [^"]*|g-val[^"]*)"[^>]*>(.*?)<\/(?:span|b)>/g)) out.push((m[1] as string).replace(/<[^>]+>/g, ' '));
  return out;
}

describe('readout', () => {
  test.each(['zh', 'en'] as const)('home screen, every readout unknown (%s): none shows a digit', (lang) => {
    for (const views of [{}, ALL_UNKNOWN]) {
      const html = renderToStaticMarkup(<Cockpit lang={lang} views={views} connected now={NOW} />);
      const ros = readouts(html);
      expect(ros.length).toBeGreaterThanOrEqual(views === ALL_UNKNOWN ? 20 : 8);
      for (const r of ros) expect(r, html.slice(Math.max(0, html.indexOf(`>${r}<`) - 200), html.indexOf(`>${r}<`) + 20)).not.toMatch(/\d/);
      expect(html).toContain(lang === 'zh' ? '未知' : 'unknown');
    }
  });

  test('the step that fixes it is shown with the reason', () => {
    const html = renderToStaticMarkup(<Readout r={U('not_connected', '接上 AI 工具')} fmt={String} t={makeT('zh')} now={NOW} fix />);
    expect(html).toContain('未知');
    expect(html).toContain('未接上');
    expect(html).toContain('接上 AI 工具');
  });

  test.each(['zh', 'en'] as const)('every reason of data §6 has its own text (%s), no digit', (lang) => {
    const t = makeT(lang);
    const texts = new Set<string>();
    for (const reason of UNKNOWN_REASONS) {
      const html = renderToStaticMarkup(<Readout r={U(reason)} fmt={String} t={t} now={NOW} />);
      expect(html).not.toMatch(/>[^<]*\d/);
      texts.add(html);
    }
    expect(texts.size).toBe(UNKNOWN_REASONS.length);
  });

  test('freshness: S10 shows its age after 30 s and is unknown after 3 min; event readouts never age', () => {
    expect(formOf({ v: 3, at: iso(10) }, 'S10', NOW)).toEqual({ form: 'value', v: 3 });
    expect(formOf({ v: 3, at: iso(60) }, 'S10', NOW)).toEqual({ form: 'aged', v: 3, age_s: 60 });
    expect(formOf({ v: 3, at: iso(200) }, 'S10', NOW)).toEqual({ form: 'unknown', reason: 'stale' });
    expect(formOf({ v: 3, at: iso(400) }, 'P30', NOW)).toEqual({ form: 'unknown', reason: 'stale' });
    expect(formOf({ v: 3, at: iso(100) }, 'P30', NOW).form).toBe('aged');
    expect(formOf({ v: 3, at: iso(86_400) }, 'E', NOW)).toEqual({ form: 'value', v: 3 });
    const html = renderToStaticMarkup(<Readout r={{ v: 2.5, at: iso(60) }} fmt={String} t={makeT('zh')} now={NOW} fresh="S10" />);
    expect(html).toContain('2.5');
    // a young age stays in the tooltip, not next to the number
    expect(html).not.toContain('<small>');
    expect(html).toContain('title="数据年龄 1 分钟前"');
    const old = renderToStaticMarkup(<Readout r={{ v: 2.5, at: iso(400) }} fmt={String} t={makeT('zh')} now={NOW} fresh="P120" />);
    expect(old).toContain('6 分钟前');
  });
});
