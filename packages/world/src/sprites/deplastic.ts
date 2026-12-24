// why-long: one self-contained pixel pass; it is shipped to a browser page as source, so it cannot import helpers.
/**
 * "De-plastic" pass over one baked sprite strip (RGBA, frames side by side, `fw` px each, `S` px per world unit).
 * The c34 baker renders every surface with one constant roughness and a hard-edged shadow map, which reads as
 * moulded plastic. Perception studies (Rademacher et al. 2001) found surface texture and shadow softness, not
 * object count or shape, change how real an image looks; this pass adds exactly those two, keeping every pixel
 * of geometry where it was:
 *
 * - surface: layered value noise in albedo and in the specular hot spot (roughness variation), worn light edges
 *   with a few bare chips on convex edges, grime in creases, uneven dust that gathers low;
 * - light: a top-to-base gradient (warm top, cool bounce at the base), occlusion where the object meets the
 *   floor, a cast shadow whose penumbra widens away from the object and a dark contact line under it.
 *
 * Deterministic (seeded hash noise) and frame-stable: noise is sampled in frame-local x, so animated strips do
 * not shimmer. Must stay free of outside references: the bake tool sends `deplastic.toString()` to a page.
 */
export type DeplasticOpts = { S: number; fw: number; seed: number; /** 0..1.5 overall strength, default 1 */ amt?: number; /** contact shadow strength, default 1 (0 for sprites that bob) */ contact?: number; /** colour step of the surface pass (bigger = smaller PNG), default 4 */ q?: number; /** albedo noise, specular-roughness noise, grime and chips: 0 (default) to 1. Off by default: at sprite resolution it reads as compression noise, not material */ tex?: number };

export function deplastic(px: Uint8ClampedArray, W: number, H: number, o: DeplasticOpts): void {
  const S = o.S, fw = o.fw, amt = o.amt ?? 1, contact = o.contact ?? 1, N = W * H;
  const seed = (o.seed >>> 0) || 1;
  const hash = (x: number, y: number, k: number): number => {
    let h = (x * 374761393 + y * 668265263 + k * 2147483647 + seed * 144665) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  const vnoise = (x: number, y: number, k: number): number => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, k), b = hash(xi + 1, yi, k), c = hash(xi, yi + 1, k), d = hash(xi + 1, yi + 1, k);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, y: number, k: number): number => (vnoise(x, y, k) * 0.57 + vnoise(x * 2.03, y * 2.03, k + 7) * 0.29 + vnoise(x * 4.1, y * 4.1, k + 13) * 0.14);
  const sstep = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // classify: object (opaque, coloured), baked shadow (black, translucent), empty
  const obj = new Uint8Array(N), sh = new Float32Array(N), L = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = px[i * 4] as number, g = px[i * 4 + 1] as number, b = px[i * 4 + 2] as number, a = px[i * 4 + 3] as number;
    if (a >= 200) obj[i] = 1;
    else if (a > 0 && Math.max(r, g, b) < 30) sh[i] = a / 255;
    L[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  // frame-local separable box blur of a field (clamped at frame edges, so frames never bleed into each other)
  const blur = (src: Float32Array, r: number): Float32Array => {
    if (r < 1) return src.slice();
    const tmp = new Float32Array(N), out = new Float32Array(N), n = 2 * r + 1;
    for (let y = 0; y < H; y++) for (let f0 = 0; f0 < W; f0 += fw) {
      const f1 = Math.min(W, f0 + fw);
      for (let x = f0; x < f1; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += src[y * W + Math.min(f1 - 1, Math.max(f0, x + k))] as number;
        tmp[y * W + x] = s / n;
      }
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(H - 1, Math.max(0, y + k)) * W + x] as number;
      out[y * W + x] = s / n;
    }
    return out;
  };

  // ── light 1: soft cast shadow and contact occlusion (empty and shadow pixels only) ──
  // masked blur: the object itself does not seed shadow, so no grey halo grows around its silhouette
  const valid = new Float32Array(N), shV = new Float32Array(N);
  for (let i = 0; i < N; i++) { valid[i] = obj[i] ? 0 : 1; shV[i] = obj[i] ? 0 : (sh[i] as number); }
  // a small blur pyramid; each shadow pixel picks its penumbra by its distance from the object (contact-hardening)
  const radii = [0.03, 0.1, 0.2, 0.34].map((k) => Math.max(1, Math.round(k * S)));
  const lvS = radii.map((r) => blur(blur(shV, r), Math.max(1, r >> 1))), lvV = radii.map((r) => blur(blur(valid, r), Math.max(1, r >> 1)));
  // floor below the lowest object pixel of a column is where the object stands: the contact line goes there only
  const bot = new Int32Array(W).fill(-1);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (obj[y * W + x]) bot[x] = y;
  // distance to the nearest object pixel (two-pass chamfer transform, frame-local): the penumbra widens with it
  const R = Math.ceil(0.6 * S), near = new Float32Array(N);
  for (let i = 0; i < N; i++) near[i] = obj[i] ? 0 : 1e9;
  const D1 = 1, D2 = 1.414;
  for (let f0 = 0; f0 < W; f0 += fw) {
    const f1 = Math.min(W, f0 + fw);
    for (let y = 0; y < H; y++) for (let x = f0; x < f1; x++) {
      const i = y * W + x;
      let m = near[i] as number;
      if (x > f0) m = Math.min(m, (near[i - 1] as number) + D1);
      if (y > 0) { m = Math.min(m, (near[i - W] as number) + D1); if (x > f0) m = Math.min(m, (near[i - W - 1] as number) + D2); if (x < f1 - 1) m = Math.min(m, (near[i - W + 1] as number) + D2); }
      near[i] = m;
    }
    for (let y = H - 1; y >= 0; y--) for (let x = f1 - 1; x >= f0; x--) {
      const i = y * W + x;
      let m = near[i] as number;
      if (x < f1 - 1) m = Math.min(m, (near[i + 1] as number) + D1);
      if (y < H - 1) { m = Math.min(m, (near[i + W] as number) + D1); if (x < f1 - 1) m = Math.min(m, (near[i + W + 1] as number) + D2); if (x > f0) m = Math.min(m, (near[i + W - 1] as number) + D2); }
      near[i] = m;
    }
  }
  for (let i = 0; i < N; i++) {
    if (obj[i]) continue;
    const a0 = px[i * 4 + 3] as number;
    if (a0 > 0 && !sh[i]) continue;             // antialiased silhouette pixel: keep
    const x = i % W, y = (i - x) / W;
    const f = Math.min(2.999, (Math.min(near[i] as number, 3 * S) / (3 * S)) * 3), k0 = Math.floor(f), fr = f - k0;
    const lv = (k: number) => ((lvV[k] as Float32Array)[i] as number) > 0.01 ? ((lvS[k] as Float32Array)[i] as number) / ((lvV[k] as Float32Array)[i] as number) : 0;
    let s = lv(k0) * (1 - fr) + lv(k0 + 1) * fr;
    if (!sh[i] && s < 0.03) s = 0;
    const b = bot[x] as number, d = b >= 0 && y > b ? Math.hypot(y - b, 0) : 1e9;
    const ao = d < R ? contact * (0.32 * Math.exp(-d / (0.045 * S)) + 0.06 * Math.exp(-d / (0.18 * S))) : 0;
    const a = 1 - (1 - Math.min(0.5, s * (1 + 0.45 * amt))) * (1 - Math.min(0.6, ao * amt));
    if (a < 0.008) { px[i * 4 + 3] = 0; continue; }
    // shadow takes the cool ambient of the floor instead of pure black
    px[i * 4] = 22; px[i * 4 + 1] = 30; px[i * 4 + 2] = 58; px[i * 4 + 3] = Math.round((a * 255) / 6) * 6;
  }

  // ── surface + light 2 on the object ──
  // edge/crease detector: luminance against a small local mean of object pixels only (silhouette ignored)
  const rr = Math.max(1, Math.round(0.06 * S)), sum = new Float32Array(N), cnt = new Float32Array(N);
  for (let i = 0; i < N; i++) { sum[i] = obj[i] ? (L[i] as number) : 0; cnt[i] = obj[i] ? 1 : 0; }
  const bs = blur(sum, rr), bc = blur(cnt, rr);
  const k1 = 0.4 * amt, k2 = 0.9 * amt, Q = o.q ?? 4, tex = o.tex ?? 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!obj[i]) continue;
    const r0 = px[i * 4] as number, g0 = px[i * 4 + 1] as number, b0 = px[i * 4 + 2] as number;
    const mx = Math.max(r0, g0, b0), mn = Math.min(r0, g0, b0), sat = mx ? (mx - mn) / mx : 0;
    const emissive = sat > 0.38 && mx > 200 && (L[i] as number) > 0.55 ? 0.25 : 1;
    const lx = x % fw, s = S;
    const n1 = fbm(lx / (0.45 * s), y / (0.45 * s), 1), n2 = fbm(lx / (1.6 * s), y / (1.6 * s), 2);
    const n3 = vnoise(lx / (0.3 * s), y / (0.3 * s), 4), n4 = fbm(lx / (2.4 * s), y / (2.4 * s), 5), n5 = hash(lx >> 1, y >> 1, 6);
    // height above the base, in world units (smooth along the base: no column banding under tall parts)
    const bt = bot[x] as number, hu = Math.max(0, (bt - y) / s), t = 1 - Math.min(1, hu / 3);
    const Li = L[i] as number;
    // albedo micro variation (three octaves) and roughness variation inside the specular hot spot
    let m = 1 + (0.012 * (n1 - 0.5) + 0.016 * (n2 - 0.5)) * tex * emissive;
    const hot = sstep(0.8, 0.97, Li) * (1 - sat);
    m -= 0.035 * hot * n3 * tex * emissive;
    // top-to-base light gradient
    m *= 1 + 0.035 * (0.5 - t) * amt * emissive;
    // edges catch light, creases hold grime; both uneven
    // edges inside the object only: at the silhouette the mean is one-sided and would draw a fringe
    const inner = (bc[i] as number) > 0.97, mean = (bc[i] as number) > 0 ? (bs[i] as number) / (bc[i] as number) : Li, d = inner ? Li - mean : 0;
    const wearN = 0.45 + 1.1 * vnoise(lx / (0.3 * s), y / (0.3 * s), 8);
    let add = 0;
    if (d > 0) add += k1 * d * wearN * emissive;
    else m *= 1 + k2 * d * (0.55 + 0.9 * n2) * emissive;
    // dust and grime blotches, gathering low
    const grime = sstep(0.52, 0.78, n4) * t * t * 0.035 * tex * emissive;
    m *= 1 - grime;
    // occlusion and cool bounce at the base (the floor is blue-grey)
    const db = bt - y, ao = 0.12 * Math.exp(-db / (0.16 * s)) * amt * emissive;
    let r = r0 * m * (1 - ao), g = g0 * m * (1 - ao), b = b0 * m * (1 - ao * 0.6);
    // cool fill bounced up from the blue-grey floor on the lower part (no warm shift on top: whites must stay white)
    const tint = Math.min(0, 0.5 - t) * 0.03 * amt * emissive;
    r *= 1 + tint; b *= 1 - tint;
    // a few bare chips on convex edges: lighter, desaturated
    if (tex > 0 && S >= 40 && d > 0.035 && n5 > 0.9 - 0.05 * amt && emissive === 1) { const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; const c = 0.55; r += (l * 1.12 + 18 - r) * c; g += (l * 1.12 + 18 - g) * c; b += (l * 1.12 + 22 - b) * c; }
    // quantised to steps of Q: the texture survives, the PNG stays small
    px[i * 4] = Math.min(255, Math.round((r + add * 255) / Q) * Q);
    px[i * 4 + 1] = Math.min(255, Math.round((g + add * 255) / Q) * Q);
    px[i * 4 + 2] = Math.min(255, Math.round((b + add * 255) / Q) * Q);
  }
}
