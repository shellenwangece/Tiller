// why-long: one model per thing that happens at a station, all drawn from one set of measures and the same pen.
// Every station is a building the belt runs into and out of: a back half (drawn before the parcels) and a near half
// (drawn after them), with a doorway in the middle of both end walls, so a parcel goes in one side, is seen through
// the front window and comes out the other. A barrier is drawn only at the release gate; the rest look like their work.
import type { Vec3 } from './layout.ts';
import type { Pen } from './campus.ts';

export type Model = 'intake' | 'ready' | 'work' | 'rig' | 'probe' | 'merge' | 'press' | 'kiln' | 'testroom' | 'inspect' | 'phone' | 'review' | 'gate' | 'depot' | 'ship' | 'servers' | 'yard' | 'dock';

/** How high each model stands (its name tag goes above), in world units. */
export const MODEL_TOP: Record<Model, number> = { intake: 8, ready: 7.6, work: 8.4, rig: 7.6, probe: 7, merge: 8.2, press: 10.4, kiln: 9.8, testroom: 7, inspect: 9.2, phone: 10.2, review: 8.6, gate: 7.4, depot: 7.8, ship: 9.2, servers: 7.8, yard: 10, dock: 4.6 };

/** These buildings keep their station's sprite behind them: the desk with its screen, lamp and paper, the arm at its screens. */
export const KEEPS_SPRITE: ReadonlySet<Model> = new Set(['intake', 'ready', 'work']);

/** The building of a step: by its kind, and for an acceptance step by what it is called (emulator, store review). */
export function modelOf(kind: string, words: string): Model {
  if (kind === 'accept') return /review|审核|store/i.test(words) ? 'review' : /local|emul|模拟|本地/i.test(words) ? 'phone' : 'inspect';
  // the same building for the same step on the test side and in production (user, 2026-12-28); the dev CI looks as the PR check
  if (/dev_ci/.test(words)) return 'rig';
  if (kind === 'build' && /test_build/.test(words)) return 'kiln';
  const by: Record<string, Model> = { intake: 'intake', ready: 'ready', work: 'work', review: 'rig', check: 'probe', merge: 'merge', backmerge: 'merge', build: 'press', cloud: 'kiln', deploy: 'servers', gate: 'gate', main: 'depot', launch: 'ship', prod: 'servers', done: 'yard' };
  return by[kind] ?? 'probe';
}

export type Look = {
  /** The line's colour. */
  col: string;
  /** Someone works here now: the moving part moves. Idle is still. */
  live: boolean;
  /** The release gate waits for a person. */
  hot?: boolean;
};

const WHITE = '#f4f6fb';
const STEEL = '#c6cedd';
const DARK = '#38435e';
const GLOW = '#8ff0e4';

export function drawStation(p: Pen, m: Model, front: boolean, x: number, z: number, look: Look): void {
  const c = p.ctx;
  const t = look.live && !p.reduce ? p.t : 0;
  const col = look.col;
  const box = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, top: string, glow?: string) => p.prism(x + x0, z + z0, x + x1, z + z1, y0, y1, top, glow);
  const quad = (fill: string, ...pts: Vec3[]) => {
    c.fillStyle = fill;
    p.poly(pts.map((q) => [x + q[0], q[1], z + q[2]] as Vec3));
    c.fill();
  };
  /** A flat shape on a face that looks to the viewer (+z), at depth `dz`. */
  const face = (dz: number, x0: number, x1: number, y0: number, y1: number, fill: string) => quad(fill, [x0, y0, dz], [x1, y0, dz], [x1, y1, dz], [x0, y1, dz]);
  const line = (w: number, stroke: string, ...pts: Vec3[]) => {
    c.strokeStyle = stroke;
    c.lineWidth = Math.max(1, w * p.K);
    c.lineCap = 'round';
    c.beginPath();
    pts.forEach((q, i) => (i ? c.lineTo(p.SX(x + q[0], q[1], z + q[2]), p.SY(x + q[0], q[1], z + q[2])) : c.moveTo(p.SX(x + q[0], q[1], z + q[2]), p.SY(x + q[0], q[1], z + q[2]))));
    c.stroke();
  };
  const dot = (dx: number, y: number, dz: number, r: number, fill: string) => {
    c.fillStyle = fill;
    c.beginPath();
    c.arc(p.SX(x + dx, y, z + dz), p.SY(x + dx, y, z + dz), r * p.K, 0, 6.2832);
    c.fill();
  };
  const screen = (dz: number, x0: number, x1: number, y0: number, y1: number, lit = GLOW) => {
    face(dz, x0 - 0.12, x1 + 0.12, y0 - 0.12, y1 + 0.12, DARK);
    face(dz + 0.01, x0, x1, y0, y1, lit);
  };

  if (m === 'gate') {
    // the release gate: the one barrier, a booth on each side of the belt and the boom over it. Amber while it waits.
    const bar = look.hot === false ? '#35d0a2' : '#f59a23';
    if (!front) {
      p.softShadow(x - 1.4, z - 3.4, x + 1.4, z - 1.4, 4, 0.42, 0.8);
      box(-1.2, -3.2, 1.2, -1.3, 0.4, 3.4, WHITE, bar);
      box(-0.45, -2.2, 0.45, -1.4, 3.4, 6, WHITE, bar);
    } else {
      box(-0.45, 1.4, 0.45, 2.2, 0.4, 6, WHITE, bar);
      box(-1, 1.3, 1, 2.6, 0.4, 2.2, WHITE, bar);
      box(-0.45, -2.2, 0.45, 2.2, 5.6, 6.4, bar);
      for (let i = -2; i <= 1; i++) {
        face(2.21, -0.45, 0.45, 5.6, 6.4, bar);
        box(-0.46, i * 1.1 + 0.1, 0.46, i * 1.1 + 0.6, 6.4, 6.45, '#fff');
      }
      dot(0, 7, 0, 0.42, bar);
    }
    return;
  }
  if (m === 'dock') {
    // where a machine works on a parcel: no house and no barrier, an arm from the machine's side holds a head over the
    // belt. Its light falls on the parcel only while a job runs.
    if (!front) {
      box(-1.3, -1.6, 1.3, -1.15, 0.4, 0.95, col);
      box(-0.3, -2.5, 0.3, -1.9, 0.4, 4.4, STEEL);
    } else {
      box(-1.3, 1.15, 1.3, 1.6, 0.4, 0.95, col);
      if (look.live) {
        c.globalAlpha *= 0.3;
        quad(col, [-0.45, 3.5, 0], [0.45, 3.5, 0], [1.1, 1, 0], [-1.1, 1, 0]);
        c.globalAlpha /= 0.3;
      }
      line(0.35, '#8d9ab8', [0, 4.3, -2.2], [0, 4.5, -0.9], [0, 3.9, 0]);
      box(-0.6, -0.45, 0.6, 0.45, 3.4, 3.9, DARK);
      dot(0, 4.15, 0, 0.3, look.live ? col : STEEL);
    }
    return;
  }
  // ── the shell: the same doorway in every building, its size and skin by what happens inside ──
  const W = m === 'probe' ? 2 : 2.7;
  const H = m === 'press' || m === 'kiln' ? 5.8 : 5.4;
  const glass = m === 'testroom';
  const wall = m === 'kiln' ? '#d99a7a' : m === 'press' || m === 'merge' ? '#cfd6e6' : glass ? '#e9f4fb' : '#eef1f8';
  const roof = m === 'kiln' ? '#b5654a' : m === 'testroom' || m === 'intake' ? WHITE : col;
  const SILL = 2;
  const DOOR = 3.6;

  if (!front) {
    p.softShadow(x - W, z - 3, x + W, z + 2.2, H, 0.42, 0.9);
    if (m === 'merge') {
      // the second belt: comes in from the near side and runs into the main one inside this house
      const path: Vec3[] = [[-9, 0, 6], [-5.5, 0, 6], [-1.6, 0, 0.4]];
      const at = (y: number) => path.map((q) => [q[0], y, q[2]] as Vec3);
      line(1.75, '#0f1628', ...at(0.55));
      line(1.75, col, ...at(0.95));
      line(1.35, '#1b2338', ...at(0.95));
      for (let i = 0; i < 3; i++) {
        const k = (t * 0.35 + i / 3) % 1;
        const [ax, az] = k < 0.4 ? [-9 + (k / 0.4) * 3.5, 6] : [-5.5 + ((k - 0.4) / 0.6) * 3.9, 6 - ((k - 0.4) / 0.6) * 5.6];
        box(ax - 0.45, az - 0.45, ax + 0.45, az + 0.45, 1, 1.7, '#e2b15a');
      }
    }
    box(-W, -3, W, 2.2, 0.35, 0.5, STEEL);
    if (m === 'ship') {
      // the van that takes the release away, backed up behind the dock
      box(-8.4, -5.2, -5.2, -3.4, 1, 3.6, WHITE, col);
      box(-5.2, -5.1, -3.8, -3.5, 1, 3, col);
      for (const dx of [-7.6, -4.6]) box(dx - 0.45, -3.45, dx + 0.45, -3.2, 0.5, 1.3, '#232a3d');
    }
    // back wall and the far jambs of both doorways
    box(-W, -3, W, -1.6, 0.5, H, wall);
    for (const dx of [-W, W - 0.35]) box(dx, -1.6, dx + 0.35, -1.15, 0.5, H, wall);
    if (m === 'intake') for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
      face(-1.59, -2 + i * 1.05, -1.1 + i * 1.05, 1 + j * 0.95, 1.8 + j * 0.95, STEEL);
      face(-1.58, -1.75 + i * 1.05, -1.35 + i * 1.05, 1.5 + j * 0.95, 1.66 + j * 0.95, col);
    } else if (m === 'ready') for (const y of [1.1, 2.3]) {
      face(-1.59, -2.3, 2.3, y - 0.15, y, DARK);
      for (let i = 0; i < 4; i++) face(-1.58, -2 + i * 1.15, -1.1 + i * 1.15, y, y + 0.85, '#e2b15a');
    } else if (m === 'work') for (const dx of [-2, 0.25]) screen(-1.58, dx, dx + 1.7, 1.3, 2.9);
    else if (m === 'rig') for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) face(-1.59, -2 + i * 0.85, -1.4 + i * 0.85, 1.2 + j * 0.6, 1.6 + j * 0.6, look.live && (Math.floor(t * 4) + i + j) % 3 === 0 ? '#f2c94c' : '#35d0a2');
    else if (m === 'kiln') face(-1.59, -2.1, 2.1, 0.7, 3.2, look.live ? '#ff8a2f' : '#8a5a4a');
    else if (m === 'testroom' || m === 'inspect' || m === 'review' || m === 'phone') {
      screen(-1.58, -2, -0.3, 1.4, 2.8);
      screen(-1.58, 0.3, 2, 1.4, 2.8, look.live && Math.floor(t * 2) % 2 ? '#35d0a2' : GLOW);
    } else if (m === 'press') face(-1.59, -2.2, 2.2, 1, 1.5, '#f59a23');
    return;
  }

  // what moves inside, seen through the front window
  if (m === 'intake') {
    const down = look.live ? Math.abs(Math.sin(t * 2.4)) * 1.1 : 0;
    box(-0.15, -0.15, 0.15, 0.15, 3.4 - down, H, STEEL);
    box(-0.6, -0.5, 0.6, 0.5, 2.9 - down, 3.4 - down, col);
  } else if (m === 'work') {
    const sw = Math.sin(t * 2.1);
    const elbow: Vec3 = [-1.2 + sw * 0.3, 3.9, -0.5];
    const hand: Vec3 = [0.3 + sw * 0.6, 2.4 + Math.abs(sw) * 0.5, 0.3];
    line(0.4, '#8d9ab8', [-1.7, 2.2, -1.5], elbow, hand);
    dot(elbow[0], elbow[1], elbow[2], 0.35, col);
    line(0.16, '#f0b429', [hand[0] - 0.35, hand[1] - 0.55, 0], hand, [hand[0] + 0.35, hand[1] - 0.55, 0]);
  } else if (m === 'rig' || m === 'probe') {
    const sw = look.live ? Math.sin(t * 2.6) * (W - 0.8) : 0;
    c.globalAlpha *= 0.45;
    quad(GLOW, [sw, 1, -1.2], [sw, 1, 1.2], [sw, H, 1.2], [sw, H, -1.2]);
    c.globalAlpha /= 0.45;
    line(0.18, '#29c7b4', [sw, H - 0.2, -1.2], [sw, H - 0.2, 1.2]);
  } else if (m === 'press') {
    const down = look.live ? Math.pow(Math.abs(Math.sin(t * 2.2)), 3) * 1.5 : 0;
    box(-0.3, -0.3, 0.3, 0.3, 3.8 - down, H, STEEL);
    box(-1.5, -1, 1.5, 1, 3.2 - down, 3.9 - down, DARK);
  } else if (m === 'phone') {
    const tap = look.live ? Math.abs(Math.sin(t * 4)) * 0.5 : 0.5;
    line(0.35, '#8d9ab8', [1.6, H, -0.4], [0.6, 3.6, 0], [0.1, 2.4 + tap, 0]);
    dot(0.1, 2.4 + tap, 0, 0.28, '#f0b429');
  } else if (m === 'inspect' || m === 'review') {
    const sw = look.live ? Math.sin(t * 1.6) * 0.8 : 0;
    line(0.22, STEEL, [-1.8, H, -0.5], [sw, 3, 0]);
    c.strokeStyle = DARK;
    c.lineWidth = Math.max(2, 0.22 * p.K);
    c.fillStyle = 'rgba(190,240,235,.45)';
    c.beginPath();
    c.ellipse(p.SX(x + sw, 2.8, z), p.SY(x + sw, 2.8, z), 0.85 * p.K, 0.55 * p.K, 0, 0, 6.2832);
    c.fill();
    c.stroke();
  }

  // ── the near half: front wall under the window, pillars, both doorways, the roof ──
  if (glass) {
    face(1.9, -W, W, 0.5, H, 'rgba(150,210,235,.28)');
    line(0.08, 'rgba(255,255,255,.85)', [-1.9, 1, 1.91], [-0.7, 4.2, 1.91]);
    box(-W, 1.6, W, 2.2, 0.5, 1.4, STEEL);
  } else {
    box(-W, 1.6, W, 2.2, 0.5, SILL, wall);
    face(2.21, -W, W, SILL - 0.45, SILL - 0.15, col);
  }
  for (const dx of [-W, W - 0.35]) {
    box(dx, 1.15, dx + 0.35, 2.2, 0.5, H, wall);
    box(dx, -1.15, dx + 0.35, 1.15, DOOR, H, wall);
    box(dx - 0.02, -1.2, dx + 0.37, 1.2, DOOR - 0.3, DOOR, col);
  }
  box(-W, 1.6, W, 2.2, H - 0.5, H, wall);
  box(-W - 0.2, -3.1, W + 0.2, 2.35, H, H + 0.5, roof);
  const R = H + 0.5;

  // ── what stands on the roof tells the step from afar ──
  if (m === 'intake') {
    p.gable([x - W - 0.3, z - 3.1, x + W + 0.3, z + 2.4], R, 1.5, '#e9eef8');
    face(2.41, -1.2, 1.2, H + 0.05, H + 0.45, col);
  } else if (m === 'ready') {
    for (const [dx, y] of [[-1.7, 0], [-0.2, 0], [-1, 0.9]] as const) box(dx, -1.4, dx + 1.3, 0, R + y, R + 0.9 + y, '#e2b15a');
    box(1.5, -0.6, 1.8, -0.3, R, R + 1.2, DARK);
    dot(1.65, R + 1.6, -0.45, 0.45, look.live ? '#35d0a2' : '#9fd9c6');
  } else if (m === 'work') {
    for (let i = 0; i < 3; i++) {
      const a = -W + i * (2 * W / 3);
      const b = a + 2 * W / 3;
      quad(WHITE, [a, R, -3], [b, R + 1.5, -3], [b, R + 1.5, 2.2], [a, R, 2.2]);
      quad('#7fd8ee', [b, R, -2.8], [b, R, 2], [b, R + 1.5, 2], [b, R + 1.5, -2.8]);
      quad(STEEL, [a, R, 2.2], [b, R, 2.2], [b, R + 1.5, 2.2]);
    }
  } else if (m === 'rig') {
    for (const [i, lamp] of ['#35d0a2', '#f2c94c', '#e5484d'].entries()) {
      box(-1.8 + i * 1.4, -0.6, -1 + i * 1.4, 0.4, R, R + 0.35, DARK);
      dot(-1.4 + i * 1.4, R + 0.75, -0.1, 0.45, lamp);
    }
  } else if (m === 'probe') {
    box(-0.8, -0.8, 0.8, 0.8, R, R + 0.9, DARK);
    dot(0, R + 0.5, 0.82, 0.38, GLOW);
    dot(0, R + 0.5, 0.82, 0.16, DARK);
  } else if (m === 'merge') {
    // the sign of a junction: two arrows that become one
    box(-2.2, -0.5, 2.2, -0.2, R, R + 2.3, WHITE);
    line(0.34, col, [-1.8, R + 1.9, -0.18], [-0.2, R + 1.1, -0.18], [1.5, R + 1.1, -0.18]);
    line(0.34, col, [-1.8, R + 0.35, -0.18], [-0.2, R + 1.1, -0.18]);
    line(0.34, col, [0.9, R + 1.6, -0.18], [1.8, R + 1.1, -0.18], [0.9, R + 0.6, -0.18]);
  } else if (m === 'press') {
    p.tank({ k: 'tank', x: x - 1.5, z: z - 1.8, r: 0.7, h: R + 3.4, top: '#eef1f8', band: col });
    p.tank({ k: 'tank', x: x + 0.4, z: z - 1.8, r: 0.5, h: R + 2.4, top: '#eef1f8', band: '#f59a23' });
    if (look.live && !p.reduce) for (let i = 0; i < 3; i++) {
      const k = (t * 0.5 + i / 3) % 1;
      c.globalAlpha = 0.5 * (1 - k);
      dot(-1.5 + k, R + 3.6 + k * 2.4, -1.8, 0.45 + k * 0.6, '#8d97ad');
      c.globalAlpha = 1;
    }
    box(1, 0, 2.2, 1.4, R, R + 0.8, '#f59a23');
  } else if (m === 'kiln') {
    box(-1.8, -2.2, 1.8, 1.2, R, R + 0.8, roof);
    box(-0.9, -1.4, 0.9, 0.4, R + 0.8, R + 1.4, roof);
    const bob = look.live ? Math.sin(t * 1.8) * 0.25 : 0;
    for (const [dx, dy, r] of [[-1.2, 0, 0.8], [0, 0.5, 1.15], [1.3, 0.05, 0.85], [0.1, -0.2, 0.95]] as const) dot(dx, R + 2.6 + dy + bob, -0.4, r, look.live ? '#ffffff' : '#e8ecf6');
  } else if (m === 'testroom') {
    box(-1.3, -1.4, 1.3, 0.4, R, R + 0.6, col);
    dot(0, R + 0.9, -0.5, 0.3, look.live ? '#35d0a2' : STEEL);
  } else if (m === 'inspect') {
    box(-0.2, -0.5, 0.2, -0.1, R, R + 1, DARK);
    c.strokeStyle = DARK;
    c.lineWidth = Math.max(2, 0.34 * p.K);
    c.fillStyle = 'rgba(190,240,235,.8)';
    c.beginPath();
    c.arc(p.SX(x, R + 2.1, z - 0.3), p.SY(x, R + 2.1, z - 0.3), 1.2 * p.K, 0, 6.2832);
    c.fill();
    c.stroke();
    line(0.45, col, [0.7, R + 1.3, -0.3], [1.6, R + 0.5, -0.3]);
  } else if (m === 'phone') {
    box(-1.1, -0.7, 1.1, -0.2, R, R + 3.8, DARK);
    face(-0.19, -0.85, 0.85, R + 0.35, R + 3.4, '#dff6ff');
    const n = look.live ? Math.floor(t * 2) % 3 : 1;
    for (let i = 0; i < 3; i++) face(-0.18, -0.65, 0.65, R + 0.6 + i * 0.9, R + 1.25 + i * 0.9, i === n ? '#35d0a2' : col);
  } else if (m === 'review') {
    for (let i = 0; i < 6; i++) quad(i % 2 ? WHITE : col, [-W + (i * W) / 3, H + 0.1, 2.35], [-W + ((i + 1) * W) / 3, H + 0.1, 2.35], [-W + ((i + 1) * W) / 3, H - 0.8, 3.2], [-W + (i * W) / 3, H - 0.8, 3.2]);
    const down = look.live ? Math.abs(Math.sin(t * 3)) * 0.7 : 0.7;
    box(-0.9, -1, 0.9, 0.4, R, R + 0.3, DARK);
    box(-0.6, -0.8, 0.6, 0.2, R + 0.3 + down, R + 1.1 + down, '#35d0a2');
    box(-0.2, -0.45, 0.2, -0.15, R + 1.1 + down, R + 1.9 + down, STEEL);
  } else if (m === 'ship') {
    box(-1.8, -1.6, 0, 0.2, R, R + 1.1, '#e2b15a');
    const up = look.live ? (t * 0.6) % 1 : 0.3;
    line(0.36, '#35d0a2', [1.2, R + 0.4 + up, 0], [1.2, R + 2.2 + up, 0]);
    line(0.36, '#35d0a2', [0.4, R + 1.4 + up, 0], [1.2, R + 2.3 + up, 0], [2, R + 1.4 + up, 0]);
  } else if (m === 'servers') {
    for (let i = 0; i < 3; i++) {
      box(-2.2 + i * 1.6, -1.6, -1 + i * 1.6, 0.2, R, R + 1.3, DARK);
      face(0.21, -2 + i * 1.6, -1.2 + i * 1.6, R + 0.5, R + 0.8, look.live && (Math.floor(t * 4) + i) % 3 === 0 ? '#f2c94c' : '#35d0a2');
    }
  } else if (m === 'depot') p.gable([x - W - 0.3, z - 3.1, x + W + 0.3, z + 2.4], R, 1.5, '#e9eef8');
  else if (m === 'yard') {
    for (const [dx, y] of [[-2.2, 0], [-0.9, 0], [0.4, 0], [-1.55, 1], [-0.25, 1], [-0.9, 2]] as const) box(dx, -1, dx + 1.15, 0.2, R + y, R + 0.95 + y, '#f0b429');
    box(2, -2, 2.2, -1.8, R, R + 3.6, DARK);
    const wave = look.live ? Math.sin(t * 2.4) * 0.3 : 0;
    quad(col, [2.2, R + 3.6, -1.9], [4, R + 3.1 + wave, -1.9], [2.2, R + 2.3, -1.9]);
  }
}
