// why-long: the buildings of the release drawn from one set of measures; split, they would pass the same pen and state around.
// The campus of the release (REQ-570): the frame of cards that wait at the gate, main's depot, the build hall, the pad with
// its rocket, the production hall and the yard the finished ones leave from. Each is lit in the state its step has; the
// rocket flies only when the page says that production runs a new build. Drawn with the world's own pen; knows no facts.
import type { Vec3 } from './layout.ts';

export type Box4 = [number, number, number, number];
export type StepState = { state?: string; off?: boolean };
export type BigKind = 'depot' | 'hangar' | 'pad' | 'hall' | 'yard';

/** What the campus draws with: the world's projection and its blocks. */
export type Pen = {
  readonly ctx: CanvasRenderingContext2D;
  readonly K: number;
  readonly SIN: number;
  readonly COS: number;
  readonly t: number;
  readonly reduce: boolean;
  SX(x: number, y: number, z: number): number;
  SY(x: number, y: number, z: number): number;
  poly(pts: Vec3[]): void;
  prism(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, top: string | CanvasGradient, glow?: string, sideX?: string, sideZ?: string): void;
  finish(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number): void;
  softShadow(x0: number, z0: number, x1: number, z1: number, h: number, fy: number, k?: number, contact?: boolean): void;
  tank(t: { k: 'tank'; x: number; z: number; r: number; h: number; top: string; band?: string }): void;
  house(b: Box4, h: number, o: { wall?: string; roof?: string; win?: string[]; rows?: number; lamp?: string; door?: string; unit?: boolean; rise?: number }): void;
  gable(b: Box4, y: number, rise: number, roof: string): void;
  lamp(x: number, y: number, z: number, col: string, h?: number): void;
  ring(x: number, y: number, z: number, r: number, col: string, w: number, a: number): void;
  mix(h: string, t: number): string;
};

const STEP_COL = { running: '#2f62e0', failed: '#e5484d', done: '#1fa77e', unknown: '#d9a520', idle: '#9aa3b5' } as const;
const stepColor = (st?: StepState): string => STEP_COL[(st?.state ?? 'idle') as keyof typeof STEP_COL] ?? STEP_COL.idle;

/** A launch: the burn and the climb, then the sky is empty, then the next rocket is lowered onto the pad. */
const CLIMB_S = 5;
const AWAY_S = 24;
export const FLIGHT_S = 30;
/** How high the rocket is `s` seconds after the launch; undefined while it is away. */
export function altitude(s: number): number | undefined {
  if (s < 0 || s >= FLIGHT_S) return 0;
  if (s < CLIMB_S) return 95 * Math.pow(Math.max(0, s - 0.6) / (CLIMB_S - 0.6), 2.3);
  if (s < AWAY_S) return undefined;
  const k = (s - AWAY_S) / (FLIGHT_S - AWAY_S);
  return 26 * Math.pow(1 - k, 2);
}

const PURPLE = '#7247d8';
const disc = (x: number, y: number, z: number, r: number, n = 28): Vec3[] => Array.from({ length: n }, (_, i) => [x + Math.cos((i / n) * 6.2832) * r, y, z + Math.sin((i / n) * 6.2832) * r] as Vec3);

export class Campus {
  /** When the running launch began (world seconds); undefined: none in the air. */
  private began: number | undefined;
  constructor(private readonly p: Pen) {}
  /** The colour of the production hall's glass: the live site's state. */
  private glass = '#c9d3e6';

  /** The rocket leaves now, or left `ago` seconds ago (a page opened while it flies). */
  launch(ago = 0): void {
    if (!this.p.reduce && ago < FLIGHT_S) this.began = this.p.t - Math.max(0, ago);
  }
  /** Seconds since the launch while one is under way. */
  flying(): number | undefined {
    if (this.began === undefined) return undefined;
    const s = this.p.t - this.began;
    if (s >= FLIGHT_S) this.began = undefined;
    return s < FLIGHT_S ? s : undefined;
  }

  private fill(col: string, pts: Vec3[], a = 1): void {
    const c = this.p.ctx;
    c.globalAlpha = a * this.base;
    c.fillStyle = col;
    this.p.poly(pts);
    c.fill();
    c.globalAlpha = this.base;
  }
  private line(col: string, w: number, a: Vec3, b: Vec3): void {
    const { ctx: c, K } = this.p;
    c.strokeStyle = col;
    c.lineWidth = Math.max(0.8, w * K);
    c.beginPath();
    c.moveTo(this.p.SX(...a), this.p.SY(...a));
    c.lineTo(this.p.SX(...b), this.p.SY(...b));
    c.stroke();
  }
  /**
   * How solid what is drawn now is. Never a canvas filter: it goes over every single shape on a layer of its own, and a page
   * with four unconnected steps stood still under load (screen check e2e-nightly, 94 s).
   */
  private base = 1;
  private faint(on?: boolean): void {
    this.base = on ? 0.45 : 1;
    this.p.ctx.globalAlpha = this.base;
  }
  private circle(x: number, y: number, z: number, r: number, col: string, w: number): void {
    this.p.ring(x, y, z, r, col, w, this.base);
    this.p.ctx.globalAlpha = this.base;
  }
  /** Soft balls that rise, widen and fade. */
  private puffs(x: number, y: number, z: number, o: { n: number; rate: number; up: number; r: number; spread: number; col: string; a: number }): void {
    const { ctx: c, K, t } = this.p;
    if (this.p.reduce) return;
    for (let i = 0; i < o.n; i++) {
      const k = (t * o.rate + i / o.n) % 1;
      const g = i * 2.1;
      const X = x + Math.cos(g) * o.spread * (0.3 + k);
      const Z = z + Math.sin(g) * o.spread * (0.3 + k);
      c.globalAlpha = o.a * (1 - k);
      c.fillStyle = o.col;
      c.beginPath();
      c.arc(this.p.SX(X, y + k * o.up, Z), this.p.SY(X, y + k * o.up, Z), o.r * (0.5 + k) * K, 0, 6.2832);
      c.fill();
    }
    c.globalAlpha = this.base;
  }
  /** A crate of the batch. */
  private crate(x: number, y: number, z: number, s: number, col: string): void {
    this.p.prism(x, z, x + s, z + s, y, y + s * 0.92, col);
    this.line('rgba(255,255,255,.55)', 0.05, [x, y + s * 0.92, z + s], [x + s, y + s * 0.92, z + s]);
  }
  /** Rows, columns and layers of crates on a pallet; `cols` gives each crate its colour, front first. */
  private pallet(x: number, z: number, w: number, d: number, y: number, s: number, cols: string[]): void {
    const nx = Math.max(1, Math.floor(w / (s * 1.08)));
    const nz = Math.max(1, Math.floor(d / (s * 1.08)));
    this.p.prism(x - 0.15, z - 0.15, x + w + 0.15, z + d + 0.15, y - 0.3, y, '#c9a36a');
    // back to front, bottom to top
    for (let l = 0; l * nx * nz < cols.length; l++)
      for (let iz = 0; iz < nz; iz++)
        for (let ix = 0; ix < nx; ix++) {
          const col = cols[l * nx * nz + iz * nx + ix];
          if (col) this.crate(x + ix * s * 1.08, y + l * s * 0.94, z + iz * s * 1.08, s, col);
        }
  }

  /** The frame beside the gate: one crate per accepted card that waits (green), the ones held back (blue) on top of them. */
  cage(b: Box4, ok: number, held: number, hot: boolean): void {
    const c = this.p.ctx;
    const [x0, z0, x1, z1] = b;
    const y0 = 0.9;
    const h = 5.4;
    const n = ok + held;
    this.p.softShadow(x0, z0, x1, z1, n ? 4 : 1, 0.62, 1);
    const s = 1.62;
    const per = 40;
    const k = Math.min(1, per / Math.max(1, n));
    const okN = Math.round(ok * k);
    const cols = [...Array<string>(okN).fill('#35b98f'), ...Array<string>(Math.min(per, n) - okN).fill('#4f86ff')];
    const col = hot ? '#f59a23' : '#9aa3b5';
    const E = (a: Vec3, q: Vec3) => this.line(col, 0.17, a, q);
    this.p.prism(x0 - 0.2, z0 - 0.2, x1 + 0.2, z1 + 0.2, 0.6, y0, '#c9a36a');
    // the far edges of the frame, the crates, then the near ones
    E([x0, y0, z0], [x0, h, z0]);
    E([x0, h, z0], [x1, h, z0]);
    E([x0, h, z0], [x0, h, z1]);
    this.pallet(x0 + 0.35, z0 + 0.3, x1 - x0 - 0.4, z1 - z0 - 0.4, y0 + 0.3, s, cols);
    if (hot) this.fill('#f59a23', [[x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1]], 0.14);
    for (const [a, q] of [[[x1, y0, z0], [x1, h, z0]], [[x0, y0, z1], [x0, h, z1]], [[x1, y0, z1], [x1, h, z1]], [[x0, h, z1], [x1, h, z1]], [[x1, h, z0], [x1, h, z1]]] as [Vec3, Vec3][]) E(a, q);
    c.globalAlpha = this.base;
  }

  /** The gate's own mark on the floor: it breathes while a release waits for the person. */
  gateMark(x: number, z: number, hot: boolean): void {
    if (!hot) return;
    const a = this.p.reduce ? 0.6 : 0.45 + 0.3 * Math.sin(this.p.t * 2.6);
    this.fill('#f59a23', disc(x, 0.62, z, 6.4), 0.16);
    this.p.ring(x, 0.64, z, 6.4, '#f59a23', Math.max(1.5, 0.3 * this.p.K), a);
  }

  /** The light under a step: blue while it runs, red where the release stopped, amber where nobody can tell. */
  stepMark(b: Box4, st?: StepState): void {
    if (!st?.state || !['running', 'failed', 'unknown'].includes(st.state)) return;
    const [x, z] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2 + 1];
    const r = Math.max(b[2] - b[0], b[3] - b[1]) / 2 + 2.6;
    const col = stepColor(st);
    this.fill(col, disc(x, 0.8, z, r), 0.17);
    const { K, t } = this.p;
    this.p.ring(x, 0.82, z, r, col, Math.max(2, 0.34 * K), 0.9);
    if (st.state === 'running' && !this.p.reduce) this.p.ring(x, 0.82, z, r + ((t * 1.6) % 1) * 3, col, Math.max(1.5, 0.22 * K), 0.8 * (1 - ((t * 1.6) % 1)));
  }

  house(k: BigKind, b: Box4, st: StepState | undefined, o: { css: string; glass: string; landed: number; done: number; carried: number }): void {
    this.stepMark(b, st);
    // a step with no source yet is there, but faint
    this.faint(st?.off);
    if (k === 'depot') this.depot(b, st, o.css);
    else if (k === 'hangar') this.hangar(b, st);
    else if (k === 'hall') this.hall(b, st, o.glass, o.landed);
    else if (k === 'yard') this.yard(b, o.done);
    this.faint(false);
  }

  /**
   * The near half of a building of the release, drawn after what drives on the road: the road goes in at a doorway in
   * one end wall, is seen through the front openings and comes out of the other.
   */
  through(k: BigKind, b: Box4, road: number, st: StepState | undefined, css: string, carried = 0): void {
    const [x0, , x1] = b;
    const col = stepColor(st);
    const [near, far] = [road + 2.2, road - 2.3];
    this.faint(st?.off);
    if (k === 'pad') {
      // the road runs through the base of the launch tower: a leg on each side and the deck over it
      const x = (x0 + x1) / 2 - 1.2;
      this.p.prism(x - 1.8, far - 1.2, x + 1.8, far, 0.6, 5, '#cdd6e7', col);
      this.p.prism(x - 1.8, near, x + 1.8, near + 1.6, 0.6, 5, '#cdd6e7', col);
      this.p.prism(x - 2.1, far - 1.2, x + 2.1, near + 1.6, 5, 6.4, '#e2e8f3', col);
      this.p.prism(x - 0.25, road - 9, x + 0.25, far - 1.2, 5.6, 6.1, '#dfe5f0');
      this.p.lamp(x, 6.4, near + 0.6, col, 0.8);
    } else if (k === 'yard') {
      // the walls of the yard, with a gate on the road at each end
      for (const x of [x0, x1]) {
        this.p.prism(x - 0.45, far - 1, x + 0.45, far, 0.6, 4.4, '#d8c79a');
        this.p.prism(x - 0.45, near, x + 0.45, near + 1.6, 0.6, 4.4, '#d8c79a');
        this.p.prism(x - 0.55, far - 1, x + 0.55, near + 1.6, 4.4, 5.3, '#f0b429');
      }
      this.p.prism(x0, near + 0.8, x1, near + 1.6, 0.6, 1.8, '#e8d7ab');
    } else {
      this.wing(k, b, road, st, css);
    }
    // after the near wing, which would hide it
    if (k !== 'yard' && k !== 'hall' && k !== 'pad') this.cargo(x0 + 0.6, b[3] + 9.4, carried, st);
    this.faint(false);
  }

  /**
   * The depot, the hangar and the hall go on past the road: a wing on the near side, end walls with the road's doorway
   * in them, and one roof over the whole of it.
   */
  private wing(k: BigKind, b: Box4, road: number, st: StepState | undefined, css: string): void {
    const { ctx: c } = this.p;
    const [x0, z0, x1] = b;
    const col = stepColor(st);
    const on = st?.state === 'running';
    const [far, near, z1] = [road - 2.3, road + 2.2, road + 5.2];
    const wall = k === 'hall' ? '#eef1f8' : '#dfe5f1';
    const band = k === 'depot' ? css : k === 'hall' ? PURPLE : col;
    const top = k === 'hall' ? 8 : k === 'depot' ? 6.2 : 5.4;
    const post = (x: number, w: number) => this.p.prism(x - w / 2, z1 - 0.8, x + w / 2, z1, 0.6, 4.2, wall);
    // the front: a low wall, open bays that show the road, and the upper wall over them
    this.p.softShadow(x0, near, x1, z1, top, 0.51, 1);
    this.p.prism(x0, z1 - 0.8, x1, z1, 0.6, 1.7, wall);
    for (let i = 0; i <= 3; i++) post(x0 + 0.5 + ((x1 - x0 - 1) * i) / 3, 1);
    this.p.prism(x0, z1 - 0.8, x1, z1, 4.2, top, wall);
    this.fill(band, [[x0, 4.2, z1 + 0.01], [x1, 4.2, z1 + 0.01], [x1, 4.8, z1 + 0.01], [x0, 4.8, z1 + 0.01]]);
    // the end wall that faces the viewer: the near side of the doorway, the far side, and the wall over it
    this.p.prism(x1 - 0.9, near, x1, z1 - 0.8, 0.6, top, wall);
    this.p.prism(x1 - 0.9, far - 0.9, x1, far, 0.6, top, wall);
    this.p.prism(x1 - 0.9, far, x1, near, 4.3, top, wall);
    this.p.prism(x1 - 0.95, far - 0.2, x1 + 0.1, near + 0.2, 3.8, 4.4, band);
    if (k === 'depot') {
      this.p.gable([x0 - 0.5, z0 - 0.4, x1 + 0.5, z1 + 0.4], top, 3, '#e9eef8');
      for (let i = 0; i < 4; i++) {
        const x = x0 + 2 + i * ((x1 - x0 - 4) / 4);
        this.fill(on ? '#7aa2ff' : '#3a4762', [[x, 5, z1 + 0.02], [x + 2.2, 5, z1 + 0.02], [x + 2.2, 5.8, z1 + 0.02], [x, 5.8, z1 + 0.02]]);
      }
      this.p.lamp(x1 - 1.2, top + 0.9, z0 + 2.4, col, 2.6);
    } else if (k === 'hangar') {
      const xm = (x0 + x1) / 2;
      const R = (x1 - x0) / 2;
      const N = 16;
      const at = (a: number, z: number, f = 1): Vec3 => [xm + R * f * Math.cos(a), top + R * 0.45 * f * Math.sin(a), z];
      for (let i = 0; i < N; i++) {
        const [a0, a1] = [(i / N) * Math.PI, ((i + 1) / N) * Math.PI];
        this.fill(this.p.mix('#dfe6f2', -0.03 - 0.24 * ((Math.cos((a0 + a1) / 2) + 1) / 2)), [at(a0, z0), at(a1, z0), at(a1, z1), at(a0, z1)]);
        for (let zz = z0 + 1.5; zz < z1; zz += 2.6) this.line('rgba(80,96,130,.28)', 0.07, at(a0, zz), at(a1, zz));
      }
      const face = (f: number, z: number): Vec3[] => Array.from({ length: N + 1 }, (_, i) => at((i / N) * Math.PI, z, f));
      this.fill('#eef2f9', face(1, z1 + 0.01));
      // the lit window in the gable: the build's rack, busy while it runs
      this.fill(on ? '#8fb2ff' : st?.state === 'failed' ? '#f3b1af' : '#46536f', face(0.8, z1 + 0.02));
      for (let i = 0; i < 8; i++) {
        const x = xm - 6 + i * 1.5;
        const lit = on ? (Math.floor(this.p.t * 3) + i) % 3 !== 0 : st?.state === 'done';
        this.fill(lit ? (on ? '#9fe0ff' : '#35d0a2') : '#59627a', [[x, top + 0.5, z1 + 0.03], [x + 1.1, top + 0.5, z1 + 0.03], [x + 1.1, top + 1.6, z1 + 0.03], [x, top + 1.6, z1 + 0.03]]);
      }
      c.strokeStyle = col;
      c.lineWidth = Math.max(1.5, 0.22 * this.p.K);
      c.beginPath();
      face(0.87, z1 + 0.04).forEach((q, i) => (i ? c.lineTo(this.p.SX(...q), this.p.SY(...q)) : c.moveTo(this.p.SX(...q), this.p.SY(...q))));
      c.stroke();
      this.p.tank({ k: 'tank', x: x0 + 3.2, z: z0 + 1.6, r: 1.15, h: 15, top: '#eef1f8', band: col });
      if (on) this.puffs(x0 + 3.2, 15.4, z0 + 1.6, { n: 7, rate: 0.28, up: 9, r: 1.7, spread: 1.6, col: '#8d97ad', a: 0.55 });
    } else {
      const glass = this.glass;
      const T = 6;
      const w = (x1 - x0) / T;
      for (let i = 0; i < T; i++) {
        const [a, d] = [x0 + i * w, x0 + (i + 1) * w];
        this.fill('#e9eef7', [[a, top, z0], [d, top + 2.4, z0], [d, top + 2.4, z1], [a, top, z1]]);
        this.fill(glass, [[d, top, z0 + 0.3], [d, top, z1 - 0.3], [d, top + 2.4, z1 - 0.3], [d, top + 2.4, z0 + 0.3]], 0.85);
        this.fill('#cdd5e6', [[a, top, z1], [d, top, z1], [d, top + 2.4, z1]]);
      }
      for (let i = 0; i < 8; i++) {
        const x = x0 + 1 + i * ((x1 - x0 - 2) / 8);
        this.fill(glass, [[x + 0.3, 5.4, z1 + 0.02], [x + 2.4, 5.4, z1 + 0.02], [x + 2.4, 7.2, z1 + 0.02], [x + 0.3, 7.2, z1 + 0.02]]);
      }
      this.p.tank({ k: 'tank', x: x0 + 2, z: z0 + 2, r: 0.95, h: 15.4, top: '#eef1f8', band: col });
      this.p.lamp(x1 - 1.4, top + 2.4, z0 + 1.4, col, 2.4);
    }
  }

  /** The batch on its way: it stands at the step the version is at, red where the release stopped. */
  private cargo(x: number, z: number, n: number, st?: StepState): void {
    if (n) this.pallet(x, z, 5.4, 1.9, 1.05, 1.2, Array<string>(Math.min(12, n)).fill(st?.state === 'failed' ? '#e5736f' : '#35b98f'));
  }

  /** Main: a depot, its two dock doors behind the road. The front and the roof are in `wing`. */
  private depot(b: Box4, st: StepState | undefined, css: string): void {
    const [x0, , x1, z1] = b;
    this.p.house(b, 5.6, { unit: false, wall: '#dfe5f1', rise: 3 });
    const z = z1 + 0.03;
    const w = x1 - x0;
    // lit while the merge is on its way
    for (const f of [0.26, 0.62]) {
      const a = x0 + w * f - 1.7;
      this.fill(st?.state === 'running' ? '#7aa2ff' : '#3a4762', [[a, 0.9, z], [a + 3.4, 0.9, z], [a + 3.4, 4.1, z], [a, 4.1, z]]);
      for (let y = 1.3; y < 4; y += 0.5) this.line('rgba(255,255,255,.28)', 0.05, [a, y, z + 0.01], [a + 3.4, y, z + 0.01]);
    }
    this.fill(css, [[x0, 4.6, z], [x1, 4.6, z], [x1, 5.2, z], [x0, 5.2, z]]);
  }

  /** The cloud build: a hall with the build's racks behind the road. The arch and the stack are in `wing`. */
  private hangar(b: Box4, st: StepState | undefined): void {
    const [x0, , x1, z1] = b;
    const on = st?.state === 'running';
    this.p.house(b, 4.8, { unit: false, rise: ((x1 - x0) / 2) * 0.45 });
    for (let i = 0; i < 6; i++) {
      const a = x0 + 3 + i * ((x1 - x0 - 6) / 6);
      const w = (x1 - x0 - 6) / 6 - 0.35;
      this.fill('#2b3550', [[a, 0.9, z1 + 0.05], [a + w, 0.9, z1 + 0.05], [a + w, 4.4, z1 + 0.05], [a, 4.4, z1 + 0.05]]);
      for (let r = 0; r < 4; r++) {
        const lit = on ? (Math.floor(this.p.t * 3) + i + r) % 3 !== 0 : st?.state === 'done';
        this.fill(lit ? (on ? '#9fe0ff' : '#35d0a2') : '#59627a', [[a + 0.25, 1.4 + r * 0.75, z1 + 0.06], [a + w - 0.25, 1.4 + r * 0.75, z1 + 0.06], [a + w - 0.25, 1.75 + r * 0.75, z1 + 0.06], [a + 0.25, 1.75 + r * 0.75, z1 + 0.06]]);
      }
    }
  }

  /** Production: a big glass hall, its glass in the site's state, and the crates that just came in. */
  private hall(b: Box4, st: StepState | undefined, glass: string, landed: number): void {
    const [x0, z0, x1, z1] = b;
    const col = stepColor(st);
    this.glass = glass;
    this.p.house(b, 7.4, { win: Array.from({ length: 8 }, () => glass), rows: 2, unit: false, rise: 2.4 });
    for (const [i, r] of [[0, 1.25], [1, 1.25]] as const) this.p.tank({ k: 'tank', x: x0 + 2 + i * 3, z: z1 + 10, r, h: 2.9, top: '#f1f4fa', band: col });
    if (landed) this.pallet(x1 - 6, z1 + 9.4, 5, 1.8, 0.95, 1.1, Array<string>(Math.min(16, landed)).fill('#f0b429'));
    if (landed) this.p.ring((x0 + x1) / 2, 0.8, (z0 + z1) / 2 + 1, (x1 - x0) / 2 + 2, '#1fa77e', Math.max(2, 0.3 * this.p.K), 0.85);
  }

  /** The yard: a fence, pallets of finished cards, a truck that takes them away, a flag. The end of a card's life. */
  private yard(b: Box4, done: number): void {
    const [x0, z0, x1, z1] = b;
    const y = 0.95;
    this.fill('#efe3c4', [[x0, y - 0.02, z0], [x1, y - 0.02, z0], [x1, y - 0.02, z1], [x0, y - 0.02, z1]]);
    for (let x = x0 + 1; x < x1; x += 2.6) this.line('rgba(168,140,84,.35)', 0.08, [x, y, z0 + 0.6], [x, y, z1 - 0.6]);
    const post = (x: number, z: number) => this.p.prism(x - 0.12, z - 0.12, x + 0.12, z + 0.12, y, y + 1.7, '#d8c79a');
    const rail = (a: Vec3, q: Vec3) => [0.7, 1.35].forEach((dy) => this.line('#c9b88c', 0.13, [a[0], y + dy, a[2]], [q[0], y + dy, q[2]]));
    for (let i = 0; i <= 8; i++) post(x0 + ((x1 - x0) * i) / 8, z0);
    rail([x0, 0, z0], [x1, 0, z0]);
    for (let i = 1; i <= 6; i++) post(x0, z0 + ((z1 - z0) * i) / 6);
    rail([x0, 0, z0], [x0, 0, z1]);
    // one crate for every card finished in the last day, three pallets at most
    const gold = Array<string>(Math.min(81, done)).fill('#f0b429');
    for (let i = 0; i < 3; i++) this.pallet(x0 + 1.2 + i * 5, z0 + 1.6, 4, 4, y + 0.3, 1.24, gold.slice(i * 27, (i + 1) * 27));
    this.lorry(x0 + 2.6, z1 - 5.4, y);
    // the flag
    const fx = x1 - 1.1;
    const fz = z0 + 1.2;
    this.p.prism(fx - 0.1, fz - 0.1, fx + 0.1, fz + 0.1, y, y + 8, '#7f8aa3');
    const wave = this.p.reduce ? 0 : Math.sin(this.p.t * 2.2) * 0.35;
    this.fill('#f0b429', [[fx, y + 8, fz], [fx + 2.1, y + 7.5 + wave, fz + 0.5], [fx + 3.4, y + 7.1 - wave, fz], [fx + 2.1, y + 6.4 + wave, fz + 0.5], [fx, y + 6, fz]]);
  }

  private lorry(x: number, z: number, y: number): void {
    this.p.softShadow(x, z, x + 11, z + 3.6, 3, y + 0.01, 1);
    for (const wx of [x + 1.8, x + 6.2, x + 9.6]) this.p.prism(wx - 0.65, z + 0.1, wx + 0.65, z + 3.75, y, y + 1.15, '#232a3d');
    this.p.prism(x, z, x + 7.8, z + 3.6, y + 0.9, y + 4.6, '#ffffff', undefined, '#d9dde3', '#f1f2f4');
    this.fill('#f0b429', [[x + 0.3, y + 2.3, z + 3.62], [x + 7.5, y + 2.3, z + 3.62], [x + 7.5, y + 3, z + 3.62], [x + 0.3, y + 3, z + 3.62]]);
    this.p.prism(x + 7.9, z + 0.25, x + 10.8, z + 3.4, y + 0.9, y + 3.5, '#f0c44c', undefined, '#c98b06', '#e2a514');
    this.fill('#9fc0e3', [[x + 10.82, y + 2.2, z + 0.6], [x + 10.82, y + 2.2, z + 3.1], [x + 10.82, y + 3.2, z + 3.1], [x + 10.82, y + 3.2, z + 0.6]]);
    this.fill('#9fc0e3', [[x + 8.7, y + 2.2, z + 3.42], [x + 10.3, y + 2.2, z + 3.42], [x + 10.3, y + 3.2, z + 3.42], [x + 8.7, y + 3.2, z + 3.42]]);
  }

  /** The launch step: the pad, its tower and the rocket. */
  pad(b: Box4, st: StepState | undefined, carried: number): void {
    const { K, t, reduce } = this.p;
    const x = (b[0] + b[2]) / 2 - 1.2;
    const z = (b[1] + b[3]) / 2;
    const col = stepColor(st);
    this.stepMark(b, st);
    this.faint(st?.off);
    // the pad: an octagon with a painted ring and the flame trench
    for (const [d, r, a] of [[1.4, 7.6, 0.06], [0.9, 7.2, 0.08], [0.4, 7, 0.12]] as const) this.fill('#182242', disc(x, 0.6, z, r).map((q) => [q[0] + d, q[1], q[2] + d * 0.6] as Vec3), a);
    this.fill('#a9b3c7', disc(x, 0.6, z, 7, 8));
    this.fill('#d3dae8', disc(x, 1.25, z, 6.8, 8));
    this.fill('#c1cadb', disc(x, 1.27, z, 4.6));
    this.circle(x, 1.29, z, 5.6, '#f2c94c', Math.max(1.5, 0.26 * K));
    this.circle(x, 1.29, z, 2.9, 'rgba(60,72,100,.6)', Math.max(1, 0.12 * K));
    this.fill('#5b657d', [[x - 1.1, 1.28, z], [x + 1.1, 1.28, z], [x + 1.1, 1.28, z + 6.2], [x - 1.1, 1.28, z + 6.2]]);
    const s = this.flying();
    const up = s === undefined ? 0 : altitude(s);
    const warm = st?.state === 'running' && s === undefined;
    // the tower: a lattice mast, its arms swing away from a rocket that is about to leave
    const gx = x + 4.6;
    const gz = z - 1.4;
    const gh = 17;
    this.p.softShadow(gx - 0.9, gz - 0.9, gx + 0.9, gz + 0.9, 14, 1.3, 0.9);
    this.p.prism(gx - 0.9, gz - 0.9, gx + 0.9, gz + 0.9, 1.25, gh, '#e2e8f3', undefined, '#aeb9cf', '#cdd6e7');
    this.p.finish(gx - 0.9, gz - 0.9, gx + 0.9, gz + 0.9, 1.25, gh);
    for (let y = 2; y < gh - 1; y += 2) {
      this.line('rgba(90,104,140,.6)', 0.09, [gx - 0.9, y, gz + 0.92], [gx + 0.9, y + 2, gz + 0.92]);
      this.line('rgba(90,104,140,.6)', 0.09, [gx + 0.9, y, gz + 0.92], [gx - 0.9, y + 2, gz + 0.92]);
      this.line('rgba(90,104,140,.45)', 0.09, [gx + 0.92, y, gz - 0.9], [gx + 0.92, y + 2, gz + 0.9]);
    }
    const reach = s !== undefined || warm ? 0.8 : 2.4;
    for (const y of [6.2, 10.4]) this.p.prism(gx - 0.9 - reach, gz - 0.25, gx - 0.8, gz + 0.35, y, y + 0.55, '#dfe5f0');
    if (up !== undefined) this.rocket(x, z, 1.3 + up, { col, burn: warm || (s !== undefined && s < CLIMB_S), failed: st?.state === 'failed', air: up > 0.5 });
    this.p.lamp(gx, gh, gz, col, 1);
    this.cargo(b[0] + 1, b[3] - 3.4, carried, st);
    this.faint(false);
    // steam on the pad: a little while the image travels, a cloud when the rocket leaves
    if (warm) this.puffs(x, 1.6, z + 1.5, { n: 8, rate: 0.45, up: 3.6, r: 1.6, spread: 4.4, col: '#ffffff', a: 0.6 });
    if (s !== undefined && !reduce && s < 9) {
      const fade = s < 5 ? 1 : Math.max(0, 1 - (s - 5) / 4);
      this.puffs(x, 1.4, z + 1, { n: 16, rate: 0.5, up: 4.5, r: 3, spread: 9, col: '#ffffff', a: 0.75 * fade });
      this.trail(x, z, s, up ?? 95, fade);
    }
    if (st?.state === 'failed') this.puffs(x, 2.4, z, { n: 5, rate: 0.22, up: 7, r: 1.5, spread: 1.4, col: '#5b6478', a: 0.4 });
    if (warm && !reduce) this.p.ring(x, 1.3, z, 3.4 + 0.5 * Math.sin(t * 5), '#ff9d3a', Math.max(2, 0.34 * K), 0.85);
  }

  /** The column of smoke the rocket leaves behind, from the pad up to it. */
  private trail(x: number, z: number, s: number, up: number, a: number): void {
    const { ctx: c, K } = this.p;
    const n = 26;
    for (let i = 0; i < n; i++) {
      const y = (up * i) / n;
      const r = (1.1 + (1 - i / n) * 1.9 + s * 0.12) * K;
      const w = Math.sin(i * 1.7 + s) * 0.5;
      c.globalAlpha = a * (0.2 + 0.4 * (i / n));
      c.fillStyle = i > n - 5 && s < CLIMB_S ? '#ffe2a8' : '#ffffff';
      c.beginPath();
      c.arc(this.p.SX(x + w, 1.5 + y, z), this.p.SY(x + w, 1.5 + y, z), r, 0, 6.2832);
      c.fill();
    }
    c.globalAlpha = this.base;
  }

  /** The rocket with its foot at height `y`. */
  private rocket(x: number, z: number, y: number, o: { col: string; burn: boolean; failed: boolean; air: boolean }): void {
    const { ctx: c, SIN, COS, reduce, t } = this.p;
    const R = 1.6;
    const H = 10.6;
    const N = 26;
    if (o.burn) {
      const fl = reduce ? 1 : 0.85 + 0.15 * Math.sin(t * 40) + 0.1 * Math.sin(t * 23);
      for (const [r, l, col] of [[1.25, o.air ? 9 : 2.4, '#ff8a1f'], [0.8, o.air ? 6 : 1.6, '#ffd257'], [0.4, o.air ? 3.4 : 0.9, '#ffffff']] as const) {
        const p = (dx: number, dy: number) => [this.p.SX(x, y + dy, z) + dx * this.p.K, this.p.SY(x, y + dy, z)] as const;
        const [ax, ay] = p(-r, 0.3);
        const [bx, by] = p(r, 0.3);
        const [tx, ty] = p(0, -l * fl);
        c.fillStyle = col;
        c.globalAlpha = 0.92;
        c.beginPath();
        c.moveTo(ax, ay);
        c.quadraticCurveTo(tx, ty + (ty - ay) * 0.35, bx, by);
        c.closePath();
        c.fill();
      }
      c.globalAlpha = this.base;
    }
    const wall = (y0: number, y1: number, r0: number, r1: number, col: string) => {
      for (let i = 0; i < N; i++) {
        const a0 = (i / N) * 6.2832;
        const a1 = ((i + 1) / N) * 6.2832;
        const m = (a0 + a1) / 2;
        if (Math.cos(m) * SIN + Math.sin(m) * COS <= -0.05) continue;
        const f = -0.05 - 0.34 * ((Math.cos(m) * 0.906 - Math.sin(m) * 0.42 + 1) / 2);
        this.fill(this.p.mix(col, f), [[x + Math.cos(a0) * r0, y + y0, z + Math.sin(a0) * r0], [x + Math.cos(a1) * r0, y + y0, z + Math.sin(a1) * r0], [x + Math.cos(a1) * r1, y + y1, z + Math.sin(a1) * r1], [x + Math.cos(a0) * r1, y + y1, z + Math.sin(a0) * r1]]);
      }
    };
    const fin = '#5a3cb8';
    this.p.prism(x - 2.9, z - 0.22, x + 2.9, z + 0.22, y + 0.1, y + 2.6, fin);
    wall(0, 0.7, 1.05, R, '#5b657d');
    wall(0.7, H, R, R, '#f7f8fc');
    wall(H * 0.3, H * 0.42, R + 0.02, R + 0.02, o.failed ? '#e5484d' : PURPLE);
    wall(H * 0.74, H * 0.8, R + 0.02, R + 0.02, o.col);
    // the windows
    for (const wy of [H * 0.58]) {
      const a = Math.atan2(COS, SIN);
      const X = this.p.SX(x + Math.cos(a) * R, y + wy, z + Math.sin(a) * R);
      const Y = this.p.SY(x + Math.cos(a) * R, y + wy, z + Math.sin(a) * R);
      c.fillStyle = '#2b3a5c';
      c.strokeStyle = '#aeb9cf';
      c.lineWidth = Math.max(1, 0.18 * this.p.K);
      c.beginPath();
      c.arc(X, Y, 0.62 * this.p.K, 0, 6.2832);
      c.fill();
      c.stroke();
    }
    // the nose, rounded in three steps
    wall(H, H + 1.6, R, R * 0.82, PURPLE);
    wall(H + 1.6, H + 3, R * 0.82, R * 0.46, PURPLE);
    wall(H + 3, H + 3.9, R * 0.46, 0.02, PURPLE);
    this.p.prism(x - 0.22, z + 0.6, x + 0.22, z + 2.9, y + 0.1, y + 2.6, fin);
  }
}
