// The drawing in the page: one World for as long as the building stays the same, moved along when the page's text is
// replaced by a newer copy, and still while nobody can see it (REQ-550).
import { World, type Layout, type SpriteManifest } from '@tiller/world';
import { layoutKey, layoutOf, sceneOf } from '../scene.ts';
import type { T } from '../parts.tsx';
import type { RoView } from '../view.ts';

export type Pictures = { sprites: Partial<Record<1 | 2 | 4, SpriteManifest>>; src?: (name: string, level: number) => string };
const MAX_ZOOM = 8;
const IDLE_FPS = 12;
/** A picture this wide has room for the labels at once. */
const ROOMY = 900;

export class Plant {
  private readonly box = document.createElement('div');
  private world: World | undefined;
  private layout: Layout | null = null;
  private key = '';
  private at = 'all';
  private shown = false;
  private covered = false;
  private v: RoView | undefined;
  private readonly eye: IntersectionObserver;
  private readonly size: ResizeObserver;

  constructor(
    private readonly pics: Pictures,
    private readonly t: T,
    private readonly open: (spec: string) => void,
  ) {
    this.box.className = 'ro-world';
    this.eye = new IntersectionObserver((es) => {
      this.shown = es[es.length - 1]?.isIntersecting ?? false;
      this.rest();
    });
    this.size = new ResizeObserver(() => {
      this.world?.resize();
      this.near();
    });
    this.size.observe(this.box);
  }

  /** Put the drawing into its frame on the page, and what stands in it to `v`. */
  show(frame: Element | null, v: RoView): void {
    if (!frame) return;
    if (this.box.parentElement !== frame) {
      frame.prepend(this.box);
      // asked anew in its place: a browser may never tell of an element it first saw outside the page
      this.eye.unobserve(this.box);
      this.eye.observe(this.box);
    }
    this.v = v;
    const key = layoutKey(v);
    if (key !== this.key) {
      const figures = this.world?.snapshot() ?? [];
      this.world?.destroy();
      this.key = key;
      this.layout = layoutOf(v);
      const spec = (id: string, line?: string) => this.open(`station:${line ?? v.main}/${id}`);
      this.world = this.layout
        ? new World(this.box, {
            layout: this.layout,
            assetBase: '/spr/',
            ...this.pics,
            touch: true,
            figures,
            maxZoom: MAX_ZOOM,
            idleFps: IDLE_FPS,
            avoid: () => this.over(),
            frame: () => ({ x: 0, y: 48, w: this.box.clientWidth, h: Math.max(100, this.box.clientHeight - 52) }),
            onStation: (id, line) => spec(id, line === 'release' ? this.v?.main : line),
            onLine: (id) => this.open(`line:${id}`),
            onBeacon: (at) => this.open(at === 'release' ? 'go:needs' : `station:${at}`),
            onRack: () => this.open('go:runners'),
            onMachine: () => this.open('go:control'),
            onHeavy: () => this.open('go:control'),
            onWorker: (id) => this.open(`worker:${id}`),
            onZoom: () => this.near(),
          })
        : undefined;
    }
    if (this.layout) this.world?.update(sceneOf(v, this.layout, this.t));
    this.rest();
  }

  /** The buttons that lie on the drawing: no label stands under them. */
  private over(): { x: number; y: number; w: number; h: number }[] {
    const at = this.box.getBoundingClientRect();
    return [...(this.box.closest('.ro-plant')?.querySelectorAll('.ro-views,.ro-zoom') ?? [])].map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height };
    });
  }
  /** From far off only what waits for the person is marked; closer in every label that has room is there. */
  private near(): void {
    const yes = this.at !== 'all' || (this.world?.zoom ?? 1) > 1.5 || this.box.clientWidth > ROOMY;
    const plant = this.box.closest('.ro-plant');
    if (!plant || plant.classList.contains('near') === yes) return;
    plant.classList.toggle('near', yes);
    this.world?.resize();
  }
  view(id: string): void {
    this.at = id;
    this.world?.setView(id);
  }
  zoom(f: number): void {
    this.world?.zoomBy(f);
  }
  /** Something lies over the page: the drawing rests. */
  cover(yes: boolean): void {
    this.covered = yes;
    this.rest();
  }
  private rest(): void {
    this.world?.setCovered(!this.shown || this.covered);
  }
  stats(): ReturnType<World['stats']> | undefined {
    return this.world?.stats();
  }
  destroy(): void {
    this.eye.disconnect();
    this.size.disconnect();
    this.world?.destroy();
    this.box.remove();
  }
}
