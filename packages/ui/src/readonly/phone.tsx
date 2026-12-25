// The static phone page (REQ-537, REQ-550): the read-only copy as one HTML file with the data inside, no request but for
// itself. Built beside the cockpit as dist/phone.js; `tiller readonly snapshot` calls `renderPhone` with the daemon's view.
//
// The file is read from the top on a slow phone: first the page as text, ready to read; then the data behind the taps;
// then, after REST, the script and the pictures of the drawing. A page that looks for a newer copy stops reading at REST.
// the edge build: the browser one opens a message channel, which keeps the command alive after its work
import { renderToStaticMarkup } from 'react-dom/server.edge';
import geist from '../style/fonts/geist-latin-wght-normal.woff2?inline';
import base from '../style/c34.css?inline';
import dials from '../style/instruments.css?inline';
import own from './readonly.css?inline';
import versions from '../release/versions.css?inline';
import boot from './phone-client.js?raw';
import app from 'virtual:tiller-phone-app';
import art from './art.json' with { type: 'json' };
import { makeT, wordsOf, type Lang } from '../i18n.ts';
import { MARK } from '../mark.tsx';
import type { RoView } from './view.ts';
import { Board } from './Board.tsx';
import { layoutOf, spritesOf } from './scene.ts';

/** Of the cockpit's style only the tokens and the instruments: the rest is ten times as much and none of it is used here. */
export function pick(css: string): string {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => (sel as string).split(',').every((s) => /^(:root$|\.gauge\b|\.g-|\.lvl\b|\.ring\b|\.rg-|\.sparkbox\b|\.s-)/.test(s.trim()))).map(([, sel, body]) => `${(sel as string).trim()}{${body}}`).join('');
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'";
export const REST = '<!--rest-->';

/** Text made small: raw deflate in base64, which a browser of the last years opens by itself. */
async function pack(text: string): Promise<string> {
  const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
/** A short mark of a build: another one means another page, not newer data. */
const markOf = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

/** The pictures the drawing of this factory can show, each once. */
function picturesOf(v: RoView): unknown {
  const layout = layoutOf(v);
  const names = layout ? spritesOf(layout).filter((n) => n in art.pic) : [];
  const all = art.pic as Record<string, number>;
  const used = [...new Set(names.map((n) => all[n] as number))];
  return { sprites: { ...art.sprites, img: Object.fromEntries(names.map((n) => [n, (art.sprites.img as Record<string, unknown>)[n]])) }, pic: Object.fromEntries(names.map((n) => [n, used.indexOf(all[n] as number)])), pics: used.map((i) => art.pics[i]) };
}

export async function renderPhone(v: RoView, lang: Lang): Promise<string> {
  const style = `@font-face{font-family:"Geist";src:url("${geist}") format("woff2");font-weight:100 900}${pick(base)}${pick(dials)}${`${own}${versions}`.replace(/\/\*[\s\S]*?\*\//g, '')}`;
  const html = renderToStaticMarkup(
    <html lang={lang === 'en' ? 'en' : 'zh-CN'}>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="content-security-policy" content={CSP} />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#10141f" />
        <meta name="robots" content="noindex" />
        <meta name="build" content={markOf(style + boot + app)} />
        <title>Tiller</title>
        <link rel="icon" href={MARK} />
        <style dangerouslySetInnerHTML={{ __html: style }} />
      </head>
      <body className="rop-page">
        <div id="root">
          <Board v={v} t={makeT(lang)} />
        </div>
        <script dangerouslySetInnerHTML={{ __html: boot }} />
      </body>
    </html>,
  );
  const part = (id: string, text: string) => `<script type="text/plain" id="${id}">${text}</script>`;
  const data = part('data', await pack(JSON.stringify(v)));
  const rest = part('app', await pack(JSON.stringify({ app, words: wordsOf(lang) }))) + '<script>tillerStart()</script>' + part('art', JSON.stringify(picturesOf(v)).replaceAll('<', '\\u003c'));
  return `<!doctype html>\n${html.replace('</body></html>', () => `${data}${REST}${rest}</body></html>`)}`;
}
