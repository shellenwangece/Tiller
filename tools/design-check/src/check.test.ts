import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkDesign } from './check.ts';

const root = resolve(import.meta.dirname, '../../..');
const design = readFileSync(resolve(root, 'DESIGN.md'), 'utf8');
const css = readFileSync(resolve(root, 'packages/ui/src/style/c34.css'), 'utf8');

describe('DESIGN.md', () => {
  test('is clean against the shipped CSS', () => {
    expect(checkDesign(design, css)).toEqual([]);
  });

  test('white text on the orange needs-you button is caught by the contrast check', () => {
    const bad = design.replace(/(needs-you-button:\n    backgroundColor: "\{colors.orange\}"\n    textColor: )"\{colors.ink-dark\}"/, '$1"{colors.white}"');
    expect(bad).not.toBe(design);
    const hits = checkDesign(bad, css).filter((p) => p.includes('contrast-ratio') && p.includes('components.needs-you-button'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/below WCAG AA/);
  });

  test('the original CSS (white text on orange) fails the drift check', () => {
    const old = css.replace('.youpill{height:42px;padding:0 16px 0 8px;border-radius:12px;background:var(--orange);color:#1c2233;', '.youpill{height:42px;padding:0 16px 0 8px;border-radius:12px;background:var(--orange);color:#fff;');
    expect(old).not.toBe(css);
    expect(checkDesign(design, old).some((p) => p.startsWith('components.needs-you-button.textColor'))).toBe(true);
  });

  test('a changed colour in the CSS is reported as drift', () => {
    expect(checkDesign(design, css.replace('--cobalt:#5b8cff', '--cobalt:#5b8cfe')).some((p) => p.startsWith('colors.cobalt'))).toBe(true);
  });

  test('a changed size or timing in the CSS is reported as drift', () => {
    expect(checkDesign(design, css.replace('#rail{right:16px;top:86px;width:404px', '#rail{right:16px;top:86px;width:400px')).some((p) => p.startsWith('spacing.rail-width'))).toBe(true);
    expect(checkDesign(design, css.replace('1.4s cubic-bezier(.22,1,.36,1)', '1.2s cubic-bezier(.22,1,.36,1)')).some((p) => p.startsWith('motion.needle'))).toBe(true);
  });

  test('a new colour variable without a token is reported', () => {
    expect(checkDesign(design, css.replace(':root{', ':root{--teal:#00a;')).some((p) => p.includes('--teal'))).toBe(true);
  });

  test('a token without a CSS binding is reported', () => {
    const extra = design.replace('  violet: "#a487ff"', '  violet: "#a487ff"\n  teal: "#00aaaa"');
    expect(checkDesign(extra, css).some((p) => p.includes('colors.teal'))).toBe(true);
  });
});
