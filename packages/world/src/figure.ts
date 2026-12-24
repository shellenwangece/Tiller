// The people of the plant: one adult per live AI, drawn with Canvas 2D. The details are those of the old board's 3D
// figures (boots, trousers, jacket with zip, arms with hands, head, hard hat; the coordinator with cap, vest and
// clipboard), shaded here, with a face, a belt, reflective stripes, and what the AI is doing in the pose.

export type FigureKind = 'build' | 'review' | 'lead';
export type FigureTool = 'claude' | 'codex' | 'opencode' | 'other';
/** `work`: it runs now. The others stand still and wear a mark: quiet too long, lost, waiting for a machine or a person. */
export type FigureState = 'work' | 'stalled' | 'lost' | 'wait';
export type FigureLook = { kind: FigureKind; tool: FigureTool; state: FigureState; /** Picks skin and hair. */ seed: number };

/** Jacket colour by the tool that runs the AI (the old board's colours). */
export const TOOL_COLOR: Record<FigureTool, string> = { claude: '#d9773f', codex: '#2a2f3a', opencode: '#7a4fe0', other: '#2f6fe4' };
export const toolOf = (name: string): FigureTool => (name.includes('claude') ? 'claude' : name.includes('codex') ? 'codex' : name.includes('opencode') ? 'opencode' : 'other');
const SKIN =['#f0c9a0', '#d9a47c', '#b57a55', '#8a5a3c', '#f5d6b8'];
const HAIR = ['#2b2118', '#4a3322', '#14151c', '#8a6a3a', '#6b6f7a'];

/** Height of a figure in units of its own drawing: feet at 0, the top of the hat at this. */
export const FIGURE_H = 100;

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/**
 * Draw a figure with its feet at (x, y), `h` px tall. `t` = seconds (0 for a still picture); `walk` = it is on its way.
 */
export function drawFigure(c: CanvasRenderingContext2D, x: number, y: number, h: number, look: FigureLook, t: number, walk: boolean): void {
  const { kind, state, seed } = look;
  const u = h / FIGURE_H;
  const jacket = kind === 'lead' ? '#3e5f8a' : TOOL_COLOR[look.tool];
  const skin = SKIN[seed % SKIN.length] as string;
  const hair = HAIR[(seed >> 2) % HAIR.length] as string;
  const busy = state === 'work' && !walk;
  const step = walk ? Math.sin(t * 9 + seed) : 0;
  const bob = walk ? Math.abs(step) * 1.6 : busy ? (Math.sin(t * 3.9 + seed) + 1) * 0.7 : 0;

  const box = (bx: number, by: number, w: number, hh: number, r: number, fill: string | CanvasGradient) => {
    c.fillStyle = fill;
    c.beginPath();
    c.roundRect(x + bx * u, y + by * u, w * u, hh * u, r * u);
    c.fill();
  };
  const dot = (cx: number, cy: number, r: number, fill: string) => {
    c.fillStyle = fill;
    c.beginPath();
    c.arc(x + cx * u, y + cy * u, r * u, 0, 6.2832);
    c.fill();
  };
  const line = (pts: [number, number][], col: string, w: number) => {
    c.strokeStyle = col;
    c.lineWidth = Math.max(0.6, w * u);
    c.beginPath();
    pts.forEach(([px, py], i) => (i ? c.lineTo(x + px * u, y + py * u) : c.moveTo(x + px * u, y + py * u)));
    c.stroke();
  };
  /** Light comes from the upper left. */
  const lit = (from: number, to: number, col: string) => {
    const g = c.createLinearGradient(x + from * u, 0, x + to * u, 0);
    g.addColorStop(0, shade(col, 0.22));
    g.addColorStop(0.5, col);
    g.addColorStop(1, shade(col, -0.26));
    return g;
  };
  c.lineCap = 'round';
  c.lineJoin = 'round';

  c.fillStyle = 'rgba(22,32,66,.24)';
  c.beginPath();
  c.ellipse(x + 5 * u, y, 24 * u, 8 * u, 0, 0, 6.2832);
  c.fill();

  // legs and boots
  for (const side of [-1, 1] as const) {
    const lift = Math.max(0, step * side) * 5;
    line([[side * 6, -40], [side * (7 + step * side * 3), -7 - lift]], side < 0 ? '#3a465e' : '#2b3449', 10);
    box(side * (7 + step * side * 3) - 6.5, -8 - lift, 14, 8, 3, '#1d232d');
    box(side * (7 + step * side * 3) - 6.5, -2 - lift, 14, 2.4, 1, '#565f70');
  }

  const up = -bob;
  // the far arm hangs; the near one works, or swings on the way
  const swing = walk ? step * 7 : 0;
  const hand = (side: -1 | 1, hx: number, hy: number) => {
    line([[side * 14, -68 + up], [side * 19, -55 + up], [hx, hy + up]], shade(jacket, side < 0 ? 0.08 : -0.18), 7.4);
    dot(hx, hy + up, 3.8, skin);
  };
  const tap = busy ? Math.sin(t * 9 + seed) * 2 : 0;
  if (kind === 'lead') {
    hand(-1, -20 + swing, -43);
    hand(1, 13, -53);
  } else if (busy) {
    hand(-1, -9, -50 + tap);
    hand(1, 9, -50 - tap);
  } else {
    hand(-1, -20 + swing, -42);
    hand(1, 20 - swing, -42);
  }

  // jacket, collar, zip, belt, pocket, reflective stripe
  box(-15, -73 + up, 30, 36, 9, lit(-15, 15, jacket));
  box(-13, -42 + up, 26, 5, 1.5, '#232a3a');
  box(-3, -42 + up, 6, 5, 1, '#c9a24a');
  line([[-7, -72 + up], [0, -65 + up], [7, -72 + up]], shade(jacket, 0.45), 2.6);
  line([[0, -65 + up], [0, -42 + up]], shade(jacket, 0.55), 1.4);
  box(4, -62 + up, 8, 7, 1.5, shade(jacket, -0.22));
  line([[5, -62 + up], [5, -67 + up]], '#e8edf7', 1.6);
  if (kind === 'lead') {
    // the vest and the clipboard
    for (const side of [-1, 1]) line([[side * 9, -72 + up], [side * 7, -39 + up]], '#ffd23f', 4.2);
    line([[-14, -52 + up], [14, -52 + up]], '#ffd23f', 3.4);
    box(10, -62 + up, 15, 19, 2, '#8a7a55');
    box(11.5, -59 + up, 12, 14.5, 1, '#f6f1e4');
    box(14.5, -63.5 + up, 6, 4, 1, '#565f70');
    for (let i = 0; i < 3; i++) line([[13.5, -55 + i * 3.6 + up], [21.5, -55 + i * 3.6 + up]], '#8a93a6', 1);
  } else {
    line([[-14, -48 + up], [-3, -48 + up]], '#eef7a8', 2.6);
    line([[3, -48 + up], [14, -48 + up]], '#eef7a8', 2.6);
  }
  if (kind !== 'lead' && busy) {
    // a tablet in both hands; a review holds a glass over it
    box(-12, -57 + up, 24, 10, 2, '#1c2233');
    box(-10, -55.5 + up, 20, 7, 1, kind === 'review' ? '#b8f2e6' : '#8fe9ff');
    line([[-7, -53.5 + up], [3 + (Math.floor(t * 3 + seed) % 3) * 2, -53.5 + up]], '#2f62e0', 1.4);
    line([[-7, -51 + up], [1, -51 + up]], '#2f62e0', 1.4);
    if (kind === 'review') {
      c.strokeStyle = '#0b7a72';
      c.lineWidth = Math.max(0.8, 2.4 * u);
      c.beginPath();
      c.arc(x + 9 * u, y + (-58 + up + tap) * u, 6.5 * u, 0, 6.2832);
      c.stroke();
      line([[13.5, -53.5 + up + tap], [19, -48 + up + tap]], '#0b7a72', 3);
    }
  }

  // neck, ears, head, hair, face
  box(-4, -78 + up, 8, 8, 2, shade(skin, -0.14));
  dot(-11, -83 + up, 2.6, shade(skin, -0.08));
  dot(11, -83 + up, 2.6, shade(skin, -0.14));
  dot(0, -83 + up, 11, skin);
  box(-11.4, -91 + up, 4, 10, 2, hair);
  box(7.4, -91 + up, 4, 10, 2, hair);
  dot(-4, -83 + up, 1.5, '#1c2233');
  dot(4, -83 + up, 1.5, '#1c2233');
  line([[-6.2, -86.4 + up], [-2.4, -86.8 + up]], hair, 1.1);
  line([[2.4, -86.8 + up], [6.2, -86.4 + up]], hair, 1.1);
  line([[-3, -77.6 + up], [0, -76.6 + up], [3, -77.6 + up]], shade(skin, -0.45), 1.1);

  // hard hat with a brim and a ridge; the coordinator wears a cap
  const hat = kind === 'lead' ? '#ffc233' : kind === 'review' ? '#14b3a6' : '#ffffff';
  c.fillStyle = lit(-13, 13, hat === '#ffffff' ? '#f1f3f8' : hat);
  c.beginPath();
  c.ellipse(x, y + (-89 + up) * u, 12.5 * u, 11 * u, 0, Math.PI, 0);
  c.fill();
  if (kind === 'lead') box(2, -91 + up, 17, 3.6, 1.8, '#d99b00');
  else {
    box(-15.5, -90.5 + up, 31, 3.6, 1.8, shade(hat === '#ffffff' ? '#e3e7ef' : hat, -0.08));
    box(-2, -100 + up, 4, 9, 2, hat === '#ffffff' ? '#ffffff' : shade(hat, 0.25));
    box(-11, -93 + up, 22, 2, 1, TOOL_COLOR[look.tool]);
  }

  if (state === 'work') return;
  const my = -116;
  if (state === 'wait') {
    // an hourglass
    dot(0, my, 11, '#fff');
    c.fillStyle = '#b26a00';
    c.beginPath();
    c.moveTo(x - 5 * u, y + (my - 6) * u);
    c.lineTo(x + 5 * u, y + (my - 6) * u);
    c.lineTo(x - 5 * u, y + (my + 6) * u);
    c.lineTo(x + 5 * u, y + (my + 6) * u);
    c.closePath();
    c.fill();
    return;
  }
  dot(0, my, 11.5, '#fff');
  dot(0, my, 9.5, state === 'lost' ? '#e0383e' : '#ec8f00');
  c.fillStyle = '#fff';
  c.font = `800 ${14 * u}px Geist, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(state === 'lost' ? '?' : '!', x, y + (my + 0.5) * u);
  c.textAlign = 'start';
  c.textBaseline = 'alphabetic';
}
