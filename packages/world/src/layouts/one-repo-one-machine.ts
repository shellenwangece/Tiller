// The fresh-install layout (template "one-repo-one-machine", data §5): one machine, one repository, one
// short line of five stations and the one next thing that can be opened (a deploy target). From c34's
// plant-solo; its ground plate (sprite "solo") already holds the floors and belts.
import type { Layout } from '../layout.ts';

const B: [number, number] = [0, -6];
const S0: [number, number] = [0, 0];

export const ONE_REPO_ONE_MACHINE: Layout = {
  plate: 'solo',
  home: { tx: 4, tz: -7, zoom: 1.28, sh: 1 },
  lines: [
    {
      id: 'main',
      css: '#2f62e0',
      sc: 0.9,
      stations: [
        { id: 'intake', kind: 'desk', at: [-40, 0, -10], slot: B },
        { id: 'work', kind: 'arm', at: [-22, 0, -10], slot: B },
        { id: 'check', kind: 'scan', at: [8, 2, -10], slot: S0 },
        { id: 'accept', kind: 'lens', at: [36, 1, -10], slot: B },
        { id: 'done', kind: 'finish', at: [30, 0, 14], slot: S0 },
        { id: 'staging', kind: 'chamber', at: [14, 0, 14], slot: [0, -6.2], ghost: true },
      ],
      path: [[-46, 0, -10], 0, 1, [-8, 0, -10], [-4, 2, -10], 2, [20, 2, -10], [24, 1, -10], 3, [44, 1, -10], [44, 1, 2], [44, 0, 6], [44, 0, 14], 4, 5, [8, 0, 14]],
    },
  ],
  props: [
    ['g-arm', -42, 0.3, -1, 0.66],
    ['g-arm', -32, 0.3, -1, 0.66],
  ],
  zones: [
    { id: 'hall', label: '开发间', box: [-48, -22, -8, 4], sign: [-47, 0, 3] },
    { id: 'check', label: '本机检查', box: [-4, -22, 20, -2], sign: [-3, 2, -3] },
    { id: 'accept', label: '验收台', box: [24, -22, 48, 2], sign: [25, 1, 1] },
    { id: 'done', label: '完成', box: [6, 6, 48, 22], sign: [7, 0, 21] },
    { id: 'room', label: '机房', box: [-48, 8, -22, 22], sign: [-47, 0, 21] },
    { id: 'meet', label: '会议室', box: [-20, 6, 4, 22] },
  ],
  views: [
    { id: 'all', label: '全景', zones: 'all' },
    { id: 'line', label: '主线', zones: ['hall', 'check', 'accept', 'done'] },
    { id: 'front', label: '主线前段', zones: ['hall', 'check'] },
    { id: 'back', label: '主线后段', zones: ['check', 'accept', 'done'] },
    { id: 'room', label: '机房', zones: ['room', 'meet'] },
  ],
  machineSlots: [
    [-35, 0, 15],
    [-43, 0, 15],
    [-27, 0, 15],
    [-35, 0, 20.5],
    [-43, 0, 20.5],
    [-27, 0, 20.5],
  ],
  machineScale: 0.62,
  waitBay: [-32, 12.5, -23, 19.5],
  meetings: [['main', -9, 0, 14, 0.55]],
  legend: [-14, 0, 44],
};

/** The small plant, with heavy bays or without: it stands on the baked plate. */
export const isSolo = (l: Layout): boolean => l.plate === ONE_REPO_ONE_MACHINE.plate;

/**
 * The same plant where the machine has `n` slots for heavy jobs (at most 8): the machine moves to the left end of its
 * room and the bays stand right of it, four to a row, with room between them for the parcels that wait.
 */
export function oneMachineWithBays(n: number): Layout {
  const count = Math.min(8, Math.max(0, n));
  if (!count) return ONE_REPO_ONE_MACHINE;
  const rows = Math.ceil(count / 4);
  return {
    ...ONE_REPO_ONE_MACHINE,
    machineSlots: [[-44, 0, 15]],
    // in front of the machine, left of the bays
    waitBay: [-47.5, 17, -37.5, 22],
    heavySlots: Array.from({ length: count }, (_, h) => [-35.5 + (h % 4) * 3.6, 0, 19 - 5.6 * (rows - 1 - Math.floor(h / 4))]),
  };
}
