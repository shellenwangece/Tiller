// What a machine of the machine room is doing, drawn over it: one badge per kind of job, each with its own picture and its own
// motion (never told by colour alone), and the fan and smoke of a machine. Screen space: the world says where and how big.
export type JobKind = 'test' | 'typecheck' | 'build' | 'deploy' | 'e2e' | 'lint' | 'other' | 'unknown';
export type FxKind = JobKind | 'ai' | 'fault' | 'unread';

/** A parcel is one picture at one size wherever it is: on a belt, in a hand, on a desk, in a heavy slot. */
export const PARCEL = 1.5;

export const FX_COLOR: Record<FxKind, string> = { test: '#12a574', typecheck: '#2f8cff', build: '#f07a12', deploy: '#e0489e', e2e: '#8a63e6', lint: '#c99400', other: '#5b6478', unknown: '#8d96b0', ai: '#2f62e0', fault: '#e5484d', unread: '#c2740a' };

export type Box = { x: number; y: number; w: number; h: number };
/**
 * Where each of `boxes` stands so that it covers no other box and no `taken` one: in the order given, a box that would
 * cover something moves to the nearest free place beside, above or below what is in its way.
 */
export function settle(boxes: Box[], taken: Box[] = []): Box[] {
  const placed = [...taken];
  return boxes.map((b) => {
    const far = (p: Box) => (p.x - b.x) ** 2 + (p.y - b.y) ** 2;
    const open = [{ ...b }];
    const seen = new Set<string>();
    for (;;) {
      // nearest first and no place twice; a place further out than everything is free, so this ends
      open.sort((p, q) => far(q) - far(p));
      const at = open.pop() as Box;
      const q = placed.find((o) => at.x < o.x + o.w && at.x + at.w > o.x && at.y < o.y + o.h && at.y + at.h > o.y);
      if (!q) {
        placed.push(at);
        return at;
      }
      for (const next of [{ ...at, y: q.y - at.h - 2 }, { ...at, x: q.x - at.w - 2 }, { ...at, x: q.x + q.w + 2 }, { ...at, y: q.y + q.h + 2 }])
        if (!seen.has(`${next.x},${next.y}`)) {
          seen.add(`${next.x},${next.y}`);
          open.push(next);
        }
    }
  });
}

const TAU = 6.2832;

function dot(c: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
}

function line(c: CanvasRenderingContext2D, pts: [number, number][]): void {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.stroke();
}

/** The picture of one kind, inside a box of radius `r` round (x, y); `t` is the world's clock in seconds (it stands still with reduced motion). */
const PICTURE: Record<FxKind, (c: CanvasRenderingContext2D, x: number, y: number, r: number, t: number) => void> = {
  // three ticks that come one after the other
  test: (c, x, y, r, t) => {
    const n = 1 + (Math.floor(t * 2.5) % 3);
    for (let i = 0; i < n; i++) {
      const yy = y - r * 0.45 + i * r * 0.45;
      line(c, [[x - r * 0.45, yy], [x - r * 0.2, yy + r * 0.2], [x + r * 0.45, yy - r * 0.2]]);
    }
  },
  // lines of code under a scan bar that goes up and down
  typecheck: (c, x, y, r, t) => {
    [0.7, 0.45, 0.6, 0.3].forEach((w, i) => line(c, [[x - r * 0.5, y - r * 0.45 + i * r * 0.3], [x - r * 0.5 + r * 1.4 * w, y - r * 0.45 + i * r * 0.3]]));
    const yy = y + Math.sin(t * 3) * r * 0.55;
    c.fillRect(x - r * 0.7, yy - r * 0.07, r * 1.4, r * 0.14);
  },
  // a turning gear
  build: (c, x, y, r, t) => {
    const a = t * 2.2;
    for (let i = 0; i < 8; i++) {
      const g = a + (i / 8) * TAU;
      line(c, [[x + Math.cos(g) * r * 0.35, y + Math.sin(g) * r * 0.35], [x + Math.cos(g) * r * 0.65, y + Math.sin(g) * r * 0.65]]);
    }
    c.beginPath();
    c.arc(x, y, r * 0.3, 0, TAU);
    c.stroke();
  },
  // arrows that rise, again and again
  deploy: (c, x, y, r, t) => {
    for (let i = 0; i < 3; i++) {
      const p = (t * 0.9 + i / 3) % 1;
      const yy = y + r * 0.55 - p * r * 1.05;
      c.globalAlpha = 1 - p * 0.75;
      line(c, [[x - r * 0.4, yy + r * 0.2], [x, yy - r * 0.15], [x + r * 0.4, yy + r * 0.2]]);
    }
    c.globalAlpha = 1;
  },
  // a browser window with a pointer that moves about in it
  e2e: (c, x, y, r, t) => {
    c.strokeRect(x - r * 0.65, y - r * 0.5, r * 1.3, r);
    c.fillRect(x - r * 0.65, y - r * 0.5, r * 1.3, r * 0.22);
    const px = x + Math.cos(t * 2.4) * r * 0.32;
    const py = y + r * 0.1 + Math.sin(t * 3.1) * r * 0.18;
    c.beginPath();
    c.moveTo(px, py);
    c.lineTo(px + r * 0.34, py + r * 0.2);
    c.lineTo(px + r * 0.14, py + r * 0.24);
    c.lineTo(px + r * 0.08, py + r * 0.44);
    c.closePath();
    c.fill();
  },
  // a brush that sweeps from side to side
  lint: (c, x, y, r, t) => {
    const dx = Math.sin(t * 4) * r * 0.32;
    line(c, [[x + dx * 1.6, y - r * 0.6], [x + dx, y]]);
    c.fillRect(x + dx - r * 0.35, y, r * 0.7, r * 0.18);
    for (let i = -2; i <= 2; i++) line(c, [[x + dx + i * r * 0.15, y + r * 0.2], [x + dx * 0.4 + i * r * 0.17, y + r * 0.55]]);
  },
  // three dots that hop
  other: (c, x, y, r, t) => {
    for (let i = 0; i < 3; i++) dot(c, x + (i - 1) * r * 0.45, y - Math.max(0, Math.sin(t * 5 - i * 0.9)) * r * 0.3, r * 0.15);
  },
  // a question mark that rocks: something runs, what it is cannot be read
  unknown: (c, x, y, r, t) => {
    c.save();
    c.translate(x, y);
    c.rotate(Math.sin(t * 2) * 0.3);
    c.beginPath();
    c.arc(0, -r * 0.2, r * 0.27, Math.PI, Math.PI * 2.5);
    c.lineTo(0, r * 0.22);
    c.stroke();
    dot(c, 0, r * 0.48, r * 0.1);
    c.restore();
  },
  // a robot's head with a spark going round it
  ai: (c, x, y, r, t) => {
    c.strokeRect(x - r * 0.4, y - r * 0.2, r * 0.8, r * 0.6);
    line(c, [[x, y - r * 0.2], [x, y - r * 0.42]]);
    const blink = t % 2.6 < 0.14 ? 0.03 : 0.09;
    c.fillRect(x - r * 0.24, y + r * 0.02, r * 0.14, r * blink);
    c.fillRect(x + r * 0.1, y + r * 0.02, r * 0.14, r * blink);
    dot(c, x + Math.cos(t * 3) * r * 0.66, y + Math.sin(t * 3) * r * 0.66, r * 0.13);
  },
  // a broken line between two ends: nothing comes through
  unread: (c, x, y, r, t) => {
    const gap = r * (0.14 + 0.08 * Math.abs(Math.sin(t * 2)));
    line(c, [[x - r * 0.62, y], [x - gap, y]]);
    line(c, [[x + gap, y], [x + r * 0.62, y]]);
    dot(c, x - r * 0.62, y, r * 0.14);
    dot(c, x + r * 0.62, y, r * 0.14);
    line(c, [[x - r * 0.12, y - r * 0.4], [x + r * 0.12, y + r * 0.4]]);
  },
  // a warning triangle that flashes
  fault: (c, x, y, r, t) => {
    c.globalAlpha = 0.45 + 0.55 * Math.abs(Math.cos(t * 4));
    c.beginPath();
    c.moveTo(x, y - r * 0.6);
    c.lineTo(x + r * 0.62, y + r * 0.45);
    c.lineTo(x - r * 0.62, y + r * 0.45);
    c.closePath();
    c.stroke();
    c.fillRect(x - r * 0.07, y - r * 0.22, r * 0.14, r * 0.36);
    dot(c, x, y + r * 0.28, r * 0.09);
    c.globalAlpha = 1;
  },
};

/** A white badge with a ring in the kind's colour and the kind's moving picture. (x, y) is its middle. */
export function badge(c: CanvasRenderingContext2D, kind: FxKind, x: number, y: number, r: number, t: number): void {
  c.save();
  c.fillStyle = 'rgba(255,255,255,.96)';
  c.strokeStyle = FX_COLOR[kind];
  c.lineWidth = Math.max(1.5, r * 0.16);
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
  c.stroke();
  c.fillStyle = FX_COLOR[kind];
  c.lineWidth = Math.max(1, r * 0.13);
  c.lineCap = c.lineJoin = 'round';
  PICTURE[kind](c, x, y, r * 0.95, t);
  c.restore();
}

/** Turns a second of a machine's fan by its CPU load; 0: it stands (idle or not known). */
const fanSpeed = (cpu: number | null): number => (cpu === null || cpu < 10 ? 0 : 0.4 + (3.6 * Math.min(100, cpu)) / 100);

/** A machine's fan seen from above (squashed to the floor's plane); grey when the load is not known. */
export function fan(c: CanvasRenderingContext2D, x: number, y: number, r: number, cpu: number | null, t: number): void {
  c.save();
  c.translate(x, y);
  c.scale(1, 0.58);
  c.fillStyle = '#2d3440';
  dot(c, 0, 0, r);
  c.rotate((t * fanSpeed(cpu) * TAU) % TAU);
  c.fillStyle = cpu === null ? '#6b7384' : cpu > 90 ? '#ff8a6a' : '#aebbd6';
  for (let i = 0; i < 3; i++) {
    c.rotate(TAU / 3);
    c.beginPath();
    c.ellipse(0, -r * 0.48, r * 0.24, r * 0.44, 0.35, 0, TAU);
    c.fill();
  }
  c.fillStyle = '#e9eef8';
  dot(c, 0, 0, r * 0.18);
  c.restore();
}

/** Smoke over a machine above 90 % CPU: puffs that rise and fade. */
export function smoke(c: CanvasRenderingContext2D, x: number, y: number, r: number, t: number): void {
  c.save();
  for (let i = 0; i < 3; i++) {
    const p = (t * 0.45 + i / 3) % 1;
    c.fillStyle = `rgba(90,98,118,${(0.45 * (1 - p)).toFixed(3)})`;
    dot(c, x + p * r * 1.4, y - p * r * 3.4, r * (0.45 + p * 0.8));
  }
  c.restore();
}
