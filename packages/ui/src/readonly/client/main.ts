// The part of the static phone page that answers a finger (REQ-550): the drawing, the sheets, what the tabs jump to.
// phone-client.js unpacks and starts it; times, age and the newer copy are that script's. Nothing here asks for anything.
import type { SpriteManifest } from '@tiller/world';
import type { RoView } from '../view.ts';
import { controls } from './controls.ts';
import { Plant } from './plant.ts';
import { Sheets } from './sheets.ts';

type Start = { view: RoView; words: Record<string, string>; art: Promise<{ sprites: SpriteManifest; pic: Record<string, number>; pics: string[] }> };

(window as unknown as { tillerPhone: (s: Start) => (v: RoView) => void }).tillerPhone = ({ view, words, art }) => {
  const t = (zh: string) => words[zh] ?? zh;
  let v = view;
  let plant: Plant | undefined;
  const sheets = new Sheets(t, (yes) => plant?.cover(yes), (id) => controls.go(id));
  const draw = () => plant?.show(document.querySelector('.ro-frame'), v);
  controls.start(() => plant);
  sheets.data(v);
  void art.then((a) => {
    plant = new Plant({ sprites: { 1: a.sprites }, src: (name) => a.pics[a.pic[name] ?? -1] ?? '' }, t, (spec) => sheets.open(spec));
    draw();
    (window as unknown as { TILLER_PLANT?: Plant }).TILLER_PLANT = plant;
  });
  return (next) => {
    v = next;
    sheets.data(v);
    draw();
  };
};
