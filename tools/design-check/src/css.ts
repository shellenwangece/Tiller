// Minimal CSS reader for the design check: top-level rules only (at-rules such as @media are skipped on purpose,
// the tokens describe the base look). Later declarations win, as in the cascade for equal selectors.
export type Rules = Map<string, Map<string, string>>;

export function parseCss(text: string): Rules {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rules = new Map();
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('{', i);
    if (open < 0) break;
    const head = src.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') depth--;
      j++;
    }
    const body = src.slice(open + 1, j - 1);
    i = j;
    if (head.startsWith('@')) continue;
    const decls = new Map<string, string>();
    for (const d of body.split(';')) {
      const c = d.indexOf(':');
      if (c < 0) continue;
      decls.set(d.slice(0, c).trim().toLowerCase(), d.slice(c + 1).replace(/!important/, '').trim());
    }
    for (const sel of head.split(',')) {
      const key = sel.trim().replace(/\s+/g, ' ');
      if (!key) continue;
      const cur = rules.get(key) ?? new Map<string, string>();
      for (const [k, v] of decls) cur.set(k, v);
      rules.set(key, cur);
    }
  }
  return rules;
}

export function rootVars(rules: Rules): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of rules.get(':root') ?? []) if (k.startsWith('--')) out.set(k, v);
  return out;
}

/** Replace var(--x) with its :root value. */
export function resolveVars(value: string, vars: Map<string, string>): string {
  let v = value;
  for (let n = 0; n < 5 && v.includes('var('); n++) v = v.replace(/var\((--[\w-]+)\)/g, (m, name: string) => vars.get(name) ?? m);
  return v;
}

export type Rgba = { r: number; g: number; b: number; a: number };

/** Every colour literal in a value, in order: #rgb, #rrggbb, rgb(), rgba(). */
export function colorsIn(value: string): Rgba[] {
  const out: Rgba[] = [];
  const re = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(([^)]*)\)/gi;
  for (const m of value.matchAll(re)) {
    if (m[1]) {
      let h = m[1];
      if (h.length === 3) h = [...h].map((c) => c + c).join('');
      out.push({ r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 });
    } else if (m[2]) {
      const p = m[2].split(/[,\s/]+/).filter(Boolean).map(Number);
      out.push({ r: p[0] ?? NaN, g: p[1] ?? NaN, b: p[2] ?? NaN, a: p[3] ?? 1 });
    }
  }
  return out;
}

export const px = (value: string | undefined): number | undefined => {
  const m = value?.match(/-?[\d.]+(?=px)/);
  return m ? Number(m[0]) : undefined;
};
