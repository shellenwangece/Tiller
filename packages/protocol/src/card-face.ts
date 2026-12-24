// One card as the desktop, the phone and `tiller status CARD` all show it (REQ-713). Each takes these facts from its own
// view (the phone's is redacted) and writes where the card is with the one function here.
import type { Shown } from './words.ts';

export type CardFace = {
  holder: Shown;
  priority?: string | undefined;
  /** The names of its line and of the station it stands at, as settings.json has them. */
  line: string;
  station: string;
};

/** The line and station of a card. An accepted card has its word (待放行, 已完成) and no station of its own. */
export const cardWhere = (f: CardFace, t: (name: string) => string = (name) => name): string =>
  [f.line, f.holder === 'release' || f.holder === 'done' ? '' : f.station].filter(Boolean).map(t).join(' · ');

/** A line's and a station's names, looked up by id. A station may be one that only another line names. */
export function placeNames(lines: readonly { id: string; name?: string | undefined; stations: readonly { id: string; name?: string | undefined }[] }[], line: string, station: string): Pick<CardFace, 'line' | 'station'> {
  const id = station.replace(/^before:/, '');
  const own = lines.find((l) => l.id === line);
  const s = own?.stations.find((x) => x.id === id) ?? lines.flatMap((l) => l.stations).find((x) => x.id === id);
  return { line: own?.name || line, station: s?.name || id };
}
