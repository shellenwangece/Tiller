// Tabs, jumps and the buttons round the drawing. They stay as they are when a newer copy replaces the page's text.
import { openProject } from '../../stream.ts';
import type { Plant } from './plant.ts';

const main = () => document.querySelector<HTMLElement>('main.rop');
let plant: () => Plant | undefined = () => undefined;

function tab(id: string): void {
  const m = main();
  if (!m || m.dataset.tab === id) return;
  m.dataset.tab = id;
  mark();
  (document.querySelector('.rop-live') ?? window).scrollTo(0, 0);
}
/** The pressed tab and view follow what is shown. */
function mark(): void {
  for (const b of document.querySelectorAll<HTMLElement>('[data-tab-to]')) b.setAttribute('aria-current', String(b.dataset.tabTo === main()?.dataset.tab));
}
function go(id: string): void {
  const el = document.querySelector<HTMLElement>(`[data-panel="${id}"]`);
  const home = el?.closest<HTMLElement>('[data-of]')?.dataset.of;
  if (!el || !home) return;
  tab(home);
  el.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function wide(yes: boolean): void {
  document.querySelector('.ro-plant')?.classList.toggle('wide', yes);
  document.documentElement.classList.toggle('ro-still', yes);
}
const onClick = (e: MouseEvent) => {
  const el = (e.target as Element).closest<HTMLElement>('[data-tab-to],[data-view],[data-zoom],[data-wide],[data-project]');
  if (!el) return;
  const { tabTo, view, zoom, wide: w, project } = el.dataset;
  if (project !== undefined) openProject(project);
  if (tabTo) tab(tabTo);
  if (zoom) plant()?.zoom(Number(zoom));
  if (w) wide(!el.closest('.ro-plant')?.classList.contains('wide'));
  if (view) {
    plant()?.view(view);
    for (const b of el.parentElement?.children ?? []) b.setAttribute('aria-pressed', String(b === el));
  }
};

/** The list of projects, when they are too many for buttons; its first line is all of them. */
const onChange = (e: Event) => {
  const el = e.target as HTMLSelectElement;
  if (el.matches('[data-project-list]')) openProject(el.value);
};

export const controls = {
  start(of: () => Plant | undefined): () => void {
    plant = of;
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    return () => (document.removeEventListener('click', onClick), document.removeEventListener('change', onChange));
  },
  go,
};
