// Surface textures of the vector floor and walls (REQ-289, D-U56: realness comes from micro-texture and soft layered light,
// not plastic). Three small seamless canvases made once at first use from a seeded hash, so the page is identical on every
// load, and painted onto the still floor layer with `multiply` (they only darken: floors are near white).
//   tiles:  8 x 8 world units, 4 x 4 floor panels with per-panel tint, soft joints and fine grain
//   wear:   28 x 28 world units, scuffs, tyre arcs, stains and a slow blotch, so the 8-unit repeat never shows
//   wall:   4 x 4 world units, fine grain, faint dust streaks and a few scratches
export type Tex = { cv: HTMLCanvasElement; /** world units the canvas spans along each side */ span: number };

const mk = (n: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const cv = document.createElement('canvas');
  cv.width = cv.height = n;
  return [cv, cv.getContext('2d') as CanvasRenderingContext2D];
};

const rng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0;
    s = Math.imul(s ^ (s >>> 13), 3266489917);
    return ((s ^ (s >>> 16)) >>> 0) / 4294967296;
  };
};

/** Run a drawing at the nine wrapped offsets, so a mark crossing an edge continues on the other side. */
const wrap = (n: number, fn: (dx: number, dy: number) => void): void => {
  for (const dx of [-n, 0, n]) for (const dy of [-n, 0, n]) fn(dx, dy);
};

/** Multiply every pixel's grey by a noise field: fine grain. `amp` 0..1 of full range. */
const grainPass = (cv: HTMLCanvasElement, r: () => number, amp: number, speck = 0): void => {
  const c = cv.getContext('2d') as CanvasRenderingContext2D;
  const im = c.getImageData(0, 0, cv.width, cv.height);
  const d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = 1 - amp * (r() * 0.7 + r() * 0.3) - (speck && r() < speck ? 0.12 + r() * 0.1 : 0);
    d[i] = (d[i] as number) * v;
    d[i + 1] = (d[i + 1] as number) * v;
    d[i + 2] = (d[i + 2] as number) * v;
  }
  c.putImageData(im, 0, 0);
};

let tiles: Tex | undefined;
let wear: Tex | undefined;
let wall: Tex | undefined;

export function tileTexture(): Tex {
  if (tiles) return tiles;
  const N = 256;
  const [cv, c] = mk(N);
  const r = rng(9157);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, N, N);
  const P = N / 4;
  // one tint per panel: a cool or warm shade, a few percent
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const t = r();
      c.fillStyle = t < 0.5 ? `rgba(60,76,120,${(0.012 + r() * 0.05).toFixed(3)})` : `rgba(120,100,70,${(0.006 + r() * 0.03).toFixed(3)})`;
      c.fillRect(i * P, j * P, P, P);
      // a panel is a little darker at its far corner: light falls across it
      const g = c.createLinearGradient(i * P, j * P, (i + 1) * P, (j + 1) * P);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(40,52,90,0.045)');
      c.fillStyle = g;
      c.fillRect(i * P, j * P, P, P);
    }
  // joints: a dark core with a soft shoulder
  for (const [w, a] of [[5, 0.03], [2.4, 0.1]] as const) {
    c.fillStyle = `rgba(36,48,86,${a})`;
    for (let k = 0; k < 4; k++) {
      c.fillRect(k * P - w / 2, 0, w, N);
      c.fillRect(0, k * P - w / 2, N, w);
      c.fillRect(N - w / 2, 0, w / 2, N);
      c.fillRect(0, N - w / 2, N, w / 2);
    }
  }
  // joint dirt: short darker runs
  c.fillStyle = 'rgba(30,40,70,0.10)';
  for (let k = 0; k < 18; k++) {
    const a = Math.floor(r() * 4) * P;
    const b = r() * N;
    if (r() < 0.5) c.fillRect(b, a - 1.4, 8 + r() * 26, 2.8);
    else c.fillRect(a - 1.4, b, 2.8, 8 + r() * 26);
  }
  grainPass(cv, rng(41), 0.075, 0.012);
  return (tiles = { cv, span: 8 });
}

export function wearTexture(): Tex {
  if (wear) return wear;
  const N = 512;
  const [cv, c] = mk(N);
  const r = rng(30211);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, N, N);
  // slow blotches: mopped, trodden floor
  for (let k = 0; k < 26; k++) {
    const x = r() * N;
    const y = r() * N;
    const rad = 40 + r() * 90;
    const a = 0.02 + r() * 0.045;
    wrap(N, (dx, dy) => {
      const g = c.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, rad);
      g.addColorStop(0, `rgba(70,80,110,${a.toFixed(3)})`);
      g.addColorStop(1, 'rgba(70,80,110,0)');
      c.fillStyle = g;
      c.fillRect(x + dx - rad, y + dy - rad, rad * 2, rad * 2);
    });
  }
  // tyre and trolley arcs
  c.lineCap = 'round';
  for (let k = 0; k < 7; k++) {
    const x = r() * N;
    const y = r() * N;
    const rad = 60 + r() * 150;
    const a0 = r() * 6.28;
    const a1 = a0 + 0.5 + r() * 0.9;
    const w = 3 + r() * 3;
    wrap(N, (dx, dy) => {
      c.strokeStyle = 'rgba(40,48,78,0.05)';
      c.lineWidth = w;
      c.beginPath();
      c.arc(x + dx, y + dy, rad, a0, a1);
      c.stroke();
      c.lineWidth = w * 0.35;
      c.strokeStyle = 'rgba(40,48,78,0.06)';
      c.beginPath();
      c.arc(x + dx, y + dy, rad + w * 0.5, a0, a1);
      c.stroke();
    });
  }
  // scuffs: thin short strokes in a few directions, clustered
  for (let k = 0; k < 120; k++) {
    const x = r() * N;
    const y = r() * N;
    const ang = (Math.floor(r() * 3) * Math.PI) / 3 + (r() - 0.5) * 0.5;
    const len = 5 + r() * 24;
    wrap(N, (dx, dy) => {
      c.strokeStyle = `rgba(36,46,80,${(0.05 + r() * 0.1).toFixed(3)})`;
      c.lineWidth = 0.7 + r() * 1.3;
      c.beginPath();
      c.moveTo(x + dx, y + dy);
      c.lineTo(x + dx + Math.cos(ang) * len, y + dy + Math.sin(ang) * len);
      c.stroke();
    });
  }
  // a handful of spills: small dark spots with a lighter ring
  for (let k = 0; k < 9; k++) {
    const x = r() * N;
    const y = r() * N;
    const rad = 3 + r() * 8;
    wrap(N, (dx, dy) => {
      c.fillStyle = 'rgba(50,60,90,0.10)';
      c.beginPath();
      c.ellipse(x + dx, y + dy, rad * 1.6, rad, 0.4, 0, 6.28);
      c.fill();
    });
  }
  grainPass(cv, rng(77), 0.03);
  return (wear = { cv, span: 28 });
}

export function wallTexture(): Tex {
  if (wall) return wall;
  const N = 128;
  const [cv, c] = mk(N);
  const r = rng(5531);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, N, N);
  // dust and wash streaks running down
  for (let k = 0; k < 34; k++) {
    const x = r() * N;
    const len = 20 + r() * 80;
    const y = r() * N;
    wrap(N, (dx, dy) => {
      const g = c.createLinearGradient(0, y + dy, 0, y + dy + len);
      g.addColorStop(0, 'rgba(60,72,110,0)');
      g.addColorStop(0.3, `rgba(60,72,110,${(0.03 + r() * 0.04).toFixed(3)})`);
      g.addColorStop(1, 'rgba(60,72,110,0)');
      c.fillStyle = g;
      c.fillRect(x + dx, y + dy, 1 + r() * 2.2, len);
    });
  }
  for (let k = 0; k < 10; k++) {
    const x = r() * N;
    const y = r() * N;
    const ang = r() * 6.28;
    const len = 6 + r() * 22;
    wrap(N, (dx, dy) => {
      c.strokeStyle = 'rgba(36,46,80,0.11)';
      c.lineWidth = 0.8;
      c.beginPath();
      c.moveTo(x + dx, y + dy);
      c.lineTo(x + dx + Math.cos(ang) * len, y + dy + Math.sin(ang) * len);
      c.stroke();
    });
  }
  grainPass(cv, rng(913), 0.09, 0.008);
  return (wall = { cv, span: 4 });
}

/** The texture drawn at `ppu` pixels per world unit (so the sampler never minifies a lot), cached by size. */
const scaled = new Map<string, HTMLCanvasElement>();
export function texAt(t: Tex, ppu: number): HTMLCanvasElement {
  const n = Math.max(32, Math.min(t.cv.width * 2, Math.round(t.span * ppu)));
  if (n === t.cv.width) return t.cv;
  const key = `${t.span}:${t.cv.width}:${Math.round(n / 8)}`;
  let o = scaled.get(key);
  if (!o) {
    const [cv, c] = mk(n);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    // downscale in halves: bilinear alone would alias the grain
    let src: HTMLCanvasElement = t.cv;
    while (src.width / 2 > n) {
      const [h, hc] = mk(src.width / 2);
      hc.imageSmoothingQuality = 'high';
      hc.drawImage(src, 0, 0, h.width, h.height);
      src = h;
    }
    c.drawImage(src, 0, 0, n, n);
    scaled.set(key, (o = cv));
  }
  return o;
}
