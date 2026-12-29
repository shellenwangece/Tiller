// Which cards a sheet of the phone lists. One place, so that the sheet and the test that holds each number against its
// rows read the same.
import { testSteps } from '@tiller/world';
import type { RoCard, RoGoal, RoItem, RoView } from './view.ts';

const held = (v: RoView, k: string): string => v.cards[k]?.h ?? '';
const isOver = (v: RoView, k: string): boolean => held(v, k) === 'done' || held(v, k) === 'release';

/** Accepted cards, newest first; those without a day of their own last. */
export const accepted = (v: RoView): string[] => Object.keys(v.cards).filter((k) => isOver(v, k)).sort((a, b) => ((v.cards[b]?.d ?? '') < (v.cards[a]?.d ?? '') ? -1 : 1));
/** Those of them that are in production: what 已完成 counts. */
export const finished = (v: RoView): string[] => accepted(v).filter((k) => held(v, k) === 'done');

export const holderRows = (v: RoView, holder: string): RoItem[] => v.items.filter((i) => i.holder === holder);

/** A station (`station`) or a whole line. Undefined when there is none of that name. */
export function stationRows(v: RoView, line: string, station: string | undefined) {
  const l = v.lines.find((x) => x.id === line);
  const s = l?.stations.find((x) => x.id === station);
  if (!l || (station && !s)) return undefined;
  // the test station also has what waits for its acceptance: in the drawing they are one place
  const site = testSteps(l.stations);
  const ids = station && site?.test === station ? [station, ...site.desks] : station ? [station] : undefined;
  const count = l.stations.reduce((n, x) => n + (ids?.includes(x.id) ? x.count : 0), 0);
  const here = v.items.filter((i) => i.line === line && (!ids || ids.includes(i.station)));
  // the finished cards its number counts: at the gate every one that waits for a release, at a step on the way those of
  // this version that stand there, at the end and at production those the view names
  // the yard at the end of the release road counts what every line of the gate finished
  const gated = v.lines.filter((x) => x.stations.some((y) => y.release === 'gate'));
  const yard = s?.kind === 'done' && gated.some((x) => x.id === line) ? gated.flatMap((x) => x.stations.find((y) => y.id === s.id)?.cards ?? []) : s?.cards;
  const done = !s ? l.cards.filter((k) => !here.some((i) => i.key === k)) : yard?.length ? yard : s.release === 'gate' ? accepted(v).filter((k) => held(v, k) === 'release') : s.release ? accepted(v).filter((k) => v.cards[k]?.s === s.id) : [];
  // a whole line lists both: what is in hand, then what is over
  return { l, s, here, done, n: s ? done.length || here.length || count : l.cards.length };
}

/** The cards of a goal's sheet: what is still to do, the person's first, and what is done. */
export function goalRows(v: RoView, g: RoGoal): { open: string[]; done: string[] } {
  const order: RoCard['h'][] = ['you', 'outside', 'ai', 'machine', 'queued', 'ci', 'deploy', 'step', 'stuck', 'none', 'parked', 'backlog'];
  const rank = (k: string) => order.indexOf(held(v, k));
  return { open: g.cards.filter((k) => !isOver(v, k)).sort((a, b) => rank(a) - rank(b)), done: accepted(v).filter((k) => v.cards[k]?.g === g.key) };
}
