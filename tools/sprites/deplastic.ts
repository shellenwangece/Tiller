// `tsx tools/sprites/deplastic.ts <from-dir> [to-dir] [name-prefix]`: runs the de-plastic pass
// (packages/world/src/sprites/deplastic.ts) over the c34 baker output and writes the sprites Tiller ships.
// <from-dir> is the baker's spr/ folder (level 1 PNGs, 2x/ beside them); to-dir defaults to packages/world/assets/spr.
// Ground plates (solo) are skipped: floors are drawn as vectors. Prints KB before and after.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { deplastic } from '../../packages/world/src/sprites/deplastic.ts';
import { SPRITES_1X, SPRITES_2X } from '../../packages/world/src/sprites/manifest.ts';

const from = process.argv[2];
if (!from) throw new Error('usage: deplastic.ts <from-dir> [to-dir] [name-prefix]');
const to = process.argv[3] ?? fileURLToPath(new URL('../../packages/world/assets/spr/', import.meta.url));
const only = process.argv[4] ?? '';
const SKIP = new Set(['solo']);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.addInitScript('globalThis.__name = (f) => f');
await page.goto('about:blank');
await page.evaluate(`globalThis.__name = (f) => f; globalThis.deplastic = ${deplastic.toString()}`);
let before = 0;
let after = 0;
let seed = 0;
for (const [lv, mf] of [['', SPRITES_1X], ['2x', SPRITES_2X]] as const) {
  mkdirSync(join(to, lv), { recursive: true });
  for (const [name, m] of Object.entries(mf.img)) {
    seed++;
    if (SKIP.has(name) || !name.startsWith(only)) continue;
    const src = join(from, lv, `${name}.png`);
    if (!existsSync(src)) continue;
    const buf = readFileSync(src);
    // robots bob up and down at run time: their contact line would travel with them
    const contact = name.startsWith('r-') ? 0.35 : 1;
    const url = await page.evaluate(
      async ([data, o]) => {
        const im = new Image();
        im.src = 'data:image/png;base64,' + data;
        await im.decode();
        const c = document.createElement('canvas');
        c.width = im.width;
        c.height = im.height;
        const x = c.getContext('2d') as CanvasRenderingContext2D;
        x.drawImage(im, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height);
        (globalThis as unknown as { deplastic: typeof deplastic }).deplastic(d.data, c.width, c.height, o);
        x.putImageData(d, 0, 0);
        return c.toDataURL('image/png');
      },
      [buf.toString('base64'), { S: m.S, fw: m.w, seed: hashName(name), contact }] as const,
    );
    const out = Buffer.from(url.split(',')[1] as string, 'base64');
    writeFileSync(join(to, lv, `${name}.png`), out);
    before += buf.length;
    after += out.length;
  }
}
await browser.close();
console.log(`sprites ${seed} kb before ${(before / 1024).toFixed(0)} after ${(after / 1024).toFixed(0)}`);

function hashName(s: string): number {
  // skin variants share the base sprite's noise, so a recoloured desk wears the same way
  const base = s.replace(/-[0-9a-f]{6}$/, '');
  let h = 2166136261;
  for (const ch of base) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
