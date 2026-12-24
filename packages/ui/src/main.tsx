import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { LinksPage } from './links/LinksPage.tsx';
import { ReadOnly, isReadonlyPage } from './readonly/ReadOnly.tsx';
import { pickLang } from './i18n.ts';
import './style/c34.css';
import './style/instruments.css';

const lang = pickLang(location.search, localStorage.getItem('tiller.lang'));

// The cockpit is a stage scaled to the window (c34 look). The stage is 1920 x 1080 stage pixels at 16:9; at
// other shapes it grows to fill the window (no gutters), and on small screens it is scaled no smaller than
// 0.75 (or 1366 stage pixels wide) so text stays readable; the panels then take their narrow layout.
const fit = () => {
  const st = document.getElementById('stage');
  if (!st) return;
  const W = innerWidth;
  const H = innerHeight;
  const k = Math.max(Math.min(W / 1920, H / 1080), Math.min(W / 1366, 0.75));
  const sw = W / k;
  st.style.width = `${sw}px`;
  st.style.height = `${H / k}px`;
  st.style.transform = `scale(${k})`;
  document.body.classList.toggle('narrow', sw < 1700);
};
addEventListener('resize', fit);
const page = new URLSearchParams(location.search).get('page');
createRoot(document.getElementById('root') as HTMLElement).render(isReadonlyPage() ? <ReadOnly lang={lang} /> : page === 'links' ? <LinksPage lang={lang} /> : <App lang={lang} />);
requestAnimationFrame(fit);
new MutationObserver(fit).observe(document.getElementById('root') as HTMLElement, { childList: true });
