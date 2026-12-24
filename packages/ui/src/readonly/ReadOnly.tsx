// The read-only copy with a live stream (REQ-275, parity card 33): the board of Board.tsx, fed by the daemon's `ro` view,
// with the same drawing and sheets as the static page.
import './readonly.css';
import '../release/versions.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SPRITES_1X, SPRITES_2X } from '@tiller/world';
import { openStream } from '../stream.ts';
import { makeT, type Lang } from '../i18n.ts';
import type { RoView } from './view.ts';
import { Board } from './Board.tsx';
import { controls } from './client/controls.ts';
import { Plant } from './client/plant.ts';
import { Sheets } from './client/sheets.ts';

export function isReadonlyPage(): boolean {
  return document.querySelector('meta[name="tiller-readonly"]') !== null;
}

export function ReadOnly({ lang }: { lang: Lang }) {
  const t = useMemo(() => makeT(lang), [lang]);
  const [v, setV] = useState<RoView>();
  const [on, setOn] = useState(false);
  const parts = useRef<{ plant: Plant; sheets: Sheets }>(undefined);
  // relative address: the page also works behind a path prefix
  useEffect(() => openStream(['ro'], (s) => (setV(s.views.ro as RoView | undefined), setOn(s.connected)), undefined, 'ro/stream'), []);
  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = `Tiller · ${v?.factory ?? ''}`;
  }, [lang, v?.factory]);
  useEffect(() => {
    const sheets = new Sheets(t, (yes) => plant.cover(yes), controls.go);
    const plant = new Plant({ sprites: { 1: SPRITES_1X, 2: SPRITES_2X } }, t, (spec) => sheets.open(spec));
    const stop = controls.start(() => plant);
    parts.current = { plant, sheets };
    document.documentElement.classList.add('taps');
    return () => (stop(), sheets.destroy(), plant.destroy());
  }, [t]);
  useEffect(() => {
    if (!v) return;
    parts.current?.sheets.data(v);
    parts.current?.plant.show(document.querySelector('.ro-frame'), v);
  }, [v, t]);
  return <div className="rop-live">{v ? <Board v={v} t={t} live={on} /> : null}</div>;
}
