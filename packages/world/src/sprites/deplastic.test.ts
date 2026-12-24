import { describe, expect, it } from 'vitest';
import { deplastic } from './deplastic.ts';

// a two-frame strip: per frame a 12x12 opaque block with a translucent black shadow to its right, rest empty
const W = 80;
const H = 40;
const FW = 40;
function strip(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let f = 0; f < 2; f++)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < FW; x++) {
        const i = (y * W + f * FW + x) * 4;
        if (x >= 8 && x < 20 && y >= 10 && y < 22) px.set([200, 205, 215, 255], i);
        else if (x >= 20 && x < 30 && y >= 14 && y < 24) px.set([0, 0, 0, 56], i);
      }
  return px;
}

describe('deplastic', () => {
  it('keeps the geometry: opaque stays opaque, far empty stays empty', () => {
    const px = strip();
    deplastic(px, W, H, { S: 20, fw: FW, seed: 7 });
    for (let y = 10; y < 22; y++) for (let x = 8; x < 20; x++) expect(px[(y * W + x) * 4 + 3]).toBe(255);
    expect(px[(2 * W + 2) * 4 + 3]).toBe(0);
    expect(px[(2 * W + 38) * 4 + 3]).toBe(0);
  });

  it('turns the black shadow into a cool tint and is deterministic', () => {
    const a = strip();
    const b = strip();
    deplastic(a, W, H, { S: 20, fw: FW, seed: 7 });
    deplastic(b, W, H, { S: 20, fw: FW, seed: 7 });
    expect(Array.from(a)).toEqual(Array.from(b));
    const i = (18 * W + 24) * 4;
    expect(a[i + 3]).toBeGreaterThan(0);
    expect(a[i + 2]).toBeGreaterThan(a[i] as number);
  });

  it('treats every frame of a strip the same (no shimmer when animated)', () => {
    const px = strip();
    deplastic(px, W, H, { S: 20, fw: FW, seed: 3 });
    for (let y = 0; y < H; y++) for (let x = 0; x < FW; x++) for (let c = 0; c < 4; c++) expect(px[(y * W + x) * 4 + c]).toBe(px[(y * W + FW + x) * 4 + c]);
  });
});
