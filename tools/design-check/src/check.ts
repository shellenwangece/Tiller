import { lint } from '@google/design.md/linter';
import * as B from './bindings.ts';
import { colorsIn, parseCss, px, resolveVars, rootVars, type Rgba, type Rules } from './css.ts';

type State = ReturnType<typeof lint>['designSystem'];
const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.011;
const hex = (c: Rgba): string => `rgba(${c.r},${c.g},${c.b},${+c.a.toFixed(3)})`;

export function checkDesign(designMd: string, cssText: string): string[] {
  const problems: string[] = [];
  const report = lint(designMd);
  // Lint: every error and every warning fails, contrast included. Only info is allowed.
  for (const f of report.findings) {
    if (f.severity === 'info') continue;
    problems.push(`lint ${f.severity}${f.rule ? ` [${f.rule}]` : ''}${f.path ? ` ${f.path}` : ''}: ${f.message}`);
  }
  problems.push(...drift(report.designSystem, parseCss(cssText)));
  return problems;
}

function drift(ds: State, rules: Rules): string[] {
  const out: string[] = [];
  const vars = rootVars(rules);
  const decl = (sel: string, prop: string): string | undefined => {
    const v = rules.get(sel)?.get(prop);
    return v === undefined ? undefined : resolveVars(v, vars);
  };
  const colorOf = (sel: string, prop: string): Rgba | undefined => colorsIn(decl(sel, prop) ?? '')[0];
  const colorEq = (token: Rgba, css: Rgba | undefined, withAlpha: boolean): boolean =>
    !!css && token.r === css.r && token.g === css.g && token.b === css.b && (!withAlpha || same(token.a ?? 1, css.a));
  const miss = (what: string, sel: string, prop: string) => out.push(`${what}: no CSS rule "${sel}" with "${prop}"`);

  // colours
  const seenVars = new Set<string>();
  for (const [name, tok] of ds.colors) {
    const t: Rgba = { r: tok.r, g: tok.g, b: tok.b, a: tok.a ?? 1 };
    const v = B.colorVars[name];
    const r = B.colorRules[name];
    if (v) {
      seenVars.add(v);
      const raw = vars.get(v);
      const css = raw ? colorsIn(raw)[0] : undefined;
      if (!css) out.push(`colors.${name}: CSS variable ${v} not found in :root`);
      else if (!colorEq(t, css, true)) out.push(`colors.${name}: DESIGN.md ${hex(t)} but CSS ${v} is ${hex(css)}`);
    } else if (r) {
      const css = colorOf(...r);
      if (!css) miss(`colors.${name}`, ...r);
      else if (!colorEq(t, css, t.a < 1)) out.push(`colors.${name}: DESIGN.md ${hex(t)} but CSS ${r[0]} { ${r[1]} } is ${hex(css)}`);
    } else out.push(`colors.${name}: no CSS binding in tools/design-check/src/bindings.ts`);
  }

  // overlays: translucent colours, exact match including alpha
  const overlays = (ds.unknownKeyValues?.['overlays'] ?? {}) as Record<string, string>;
  for (const [name, val] of Object.entries(overlays)) {
    const v = B.overlayVars[name];
    const css = v ? colorsIn(vars.get(v) ?? '')[0] : undefined;
    const t = colorsIn(String(val))[0];
    if (!v) out.push(`overlays.${name}: no CSS binding`);
    else if (!t || !css || !colorEq(t, css, true)) out.push(`overlays.${name}: DESIGN.md ${String(val)} but CSS ${v} is ${css ? hex(css) : 'missing'}`);
    else seenVars.add(v);
  }
  for (const [name, v] of Object.entries(B.overlayVars)) if (!(name in overlays)) out.push(`CSS ${v}: no overlays.${name} token in DESIGN.md`);

  for (const [k, v] of vars) {
    if (colorsIn(v).length && !seenVars.has(k)) out.push(`CSS ${k}: no color token in DESIGN.md`);
  }

  // typography
  for (const [name, t] of ds.typography) {
    const b = B.fonts[name];
    if (!b) { out.push(`typography.${name}: no CSS binding`); continue; }
    const shorthand = decl(b.sel, 'font')?.match(/^(?:(\d{3}|bold|normal)\s+)?([\d.]+)px(?:\/([\d.]+))?/);
    const font = {
      size: px(decl(b.sel, 'font-size')) ?? (shorthand ? Number(shorthand[2]) : undefined),
      weight: Number(decl(b.sel, 'font-weight') ?? (shorthand ? (shorthand[1] === 'bold' ? 700 : shorthand[1] && shorthand[1] !== 'normal' ? shorthand[1] : 400) : NaN)),
      lh: Number(decl(b.sel, 'line-height') ?? shorthand?.[3] ?? NaN),
    };
    if (b.size && !(font.size !== undefined && same(t.fontSize?.value ?? NaN, font.size))) out.push(`typography.${name}: size DESIGN.md ${t.fontSize?.value}px, CSS ${b.sel} ${font.size}px`);
    if (b.weight && t.fontWeight !== font.weight) out.push(`typography.${name}: weight DESIGN.md ${t.fontWeight}, CSS ${b.sel} ${font.weight}`);
    if (b.lh && !same(t.lineHeight?.value ?? NaN, font.lh)) out.push(`typography.${name}: line-height DESIGN.md ${t.lineHeight?.value}, CSS ${b.sel} ${font.lh}`);
    if (b.family && !(vars.get('--sans') ?? '').includes(`"${t.fontFamily}"`)) out.push(`typography.${name}: family ${t.fontFamily} is not in CSS --sans`);
    if (b.feature && !(decl(b.sel, 'font-feature-settings') ?? '').includes(t.fontFeature ?? '\u0000')) out.push(`typography.${name}: fontFeature ${t.fontFeature} not in CSS ${b.sel}`);
  }

  // rounded and spacing
  for (const [group, map, bind] of [['rounded', ds.rounded, B.rounded], ['spacing', ds.spacing, B.spacing]] as const) {
    for (const [name, d] of map) {
      const r = bind[name];
      if (!r) { out.push(`${group}.${name}: no CSS binding`); continue; }
      const css = px(decl(...r));
      if (css === undefined) miss(`${group}.${name}`, ...r);
      else if (!same(d.value, css)) out.push(`${group}.${name}: DESIGN.md ${d.value}px but CSS ${r[0]} { ${r[1]} } is ${css}px`);
    }
  }

  // motion: first "<time> cubic-bezier(...)" of the transition
  const bez = (s: string): string => s.replace(/\s/g, '').replace(/[\d.]+/g, (n) => String(Number(n)));
  for (const [name, m] of ds.motion ?? []) {
    const r = B.motion[name];
    if (!r) { out.push(`motion.${name}: no CSS binding`); continue; }
    const mm = decl(...r)?.match(/([\d.]+)(m?s)\s+(cubic-bezier\([^)]*\))/);
    if (!mm) { miss(`motion.${name}`, ...r); continue; }
    const ms = Number(mm[1]) * (mm[2] === 's' ? 1000 : 1);
    if (!same(ms, Number(m.duration?.replace('ms', '')))) out.push(`motion.${name}: duration DESIGN.md ${m.duration}, CSS ${ms}ms`);
    if (bez(mm[3] ?? '') !== bez(m.timingFunction ?? '')) out.push(`motion.${name}: easing DESIGN.md ${m.timingFunction}, CSS ${mm[3]}`);
  }

  // components
  for (const [name, c] of ds.components) {
    const b = B.components[name];
    if (!b) { out.push(`components.${name}: no CSS binding`); continue; }
    for (const [prop, ref] of Object.entries(b) as [keyof typeof b, B.Ref][]) {
      const tok = c.properties.get(prop);
      if (tok === undefined) { out.push(`components.${name}.${prop}: bound in bindings.ts but missing in DESIGN.md`); continue; }
      if (prop === 'backgroundColor' || prop === 'textColor') {
        const t = tok as { r: number; g: number; b: number };
        const css = colorOf(...ref);
        if (!css) miss(`components.${name}.${prop}`, ...ref);
        else if (!colorEq({ ...t, a: 1 }, css, false)) out.push(`components.${name}.${prop}: DESIGN.md ${hex({ ...t, a: 1 })} but CSS ${ref[0]} { ${ref[1]} } is ${hex(css)}`);
      } else {
        const css = px(decl(...ref));
        const val = (tok as { value: number }).value;
        if (css === undefined) miss(`components.${name}.${prop}`, ...ref);
        else if (!same(val, css)) out.push(`components.${name}.${prop}: DESIGN.md ${val}px but CSS ${ref[0]} { ${ref[1]} } is ${css}px`);
      }
    }
  }
  return out;
}
