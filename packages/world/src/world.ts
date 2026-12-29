// why-long: one render loop and its scene state; split files would pass the same private fields around.
// The factory world (c25/c34 look): a 2.5D isometric scene of baked sprites drawn with Canvas 2D, no WebGL.
// Ported from c34 world.js; the mock data is gone: what stands where comes from `update(input)`, which the
// page feeds from the `flow`, `sessions` and `decisions` views. Labels are HTML pinned to world points.
//
// Cost control: nothing is drawn while the page is hidden or the world is covered; sprites are drawn from
// the smallest baked level that has the pixels the screen needs; crews above a threshold collapse to one
// counted sprite per station. Frame and draw-call counters are exposed for the perf script.
import { GROW, houseFoot, slab, SLOT, spread } from './footprint.ts';
import { along, distAt, resolveLine, spot, type Layout, type ResolvedLine, type Scenery, type Vec3 } from './layout.ts';
import { Campus, FLIGHT_S, type BigKind, type Box4 } from './campus.ts';
import { drawFigure, TOOL_COLOR, type FigureLook } from './figure.ts';
import type { SpriteManifest, SpriteMeta } from './sprites/types.ts';
import { drawStation, KEEPS_SPRITE, MODEL_TOP, type Look } from './stations.ts';
import { WORLD_CSS } from './css.ts';
import { MachineRoom, type Job } from './machine-room.ts';
import { FX_COLOR, type FxKind, type JobKind, PARCEL } from './jobfx.ts';
import { tileTexture, wallTexture, wearTexture, texAt, type Tex } from './surface.ts';

export const STAGE_W = 1920;
export const STAGE_H = 1080;

export type StationInput = {
  /** Text of the chip (the page translates it). */
  label: string;
  /** Items at the station; null = not known (the chip shows no number). */
  count: number | null;
  /** A second, small text after the count (first line only). */
  sub?: string;
  /** Not open: drawn as a ghost with this text. */
  off?: string;
  /** A release step: running now (lit), failed (marked), passed, or not known. */
  state?: 'running' | 'failed' | 'done' | 'unknown';
  /** The station with the most wait on its line. */
  bottleneck?: boolean;
  /** The worst alert lit on an item standing here (REQ-279). */
  alert?: AlertLamp;
  /** Its machine moves exactly while this is true, whatever stands at it; absent: while somebody works an item there. */
  moves?: boolean;
  /** Small readings in a row under its name. */
  tags?: { text: string; state?: 'ok' | 'warn' | 'bad' | 'busy' }[];
  /** What the pointer is told over its chip. */
  title?: string;
};

/** The height of a big building's chip. */
const BIG_TOP: Record<BigKind, number> = { depot: 12.5, hangar: 13, pad: 21, hall: 14.5, yard: 10 };

/** An alert lamp: red or yellow while nobody has acknowledged it, blue once an AI has. */
export type AlertLamp = 'red' | 'yellow' | 'blue';
export const ALERT_COLOR: Record<AlertLamp, string> = { red: '#e5484d', yellow: '#f2b400', blue: '#3b82f6' };

/** Who holds a parcel: its lamp. */
export type HolderLamp = 'ai' | 'machine' | 'queued' | 'ci' | 'merge' | 'deploy' | 'ship' | 'step' | 'stuck' | 'parked' | 'you' | 'outside' | 'none' | 'backlog' | 'release' | 'done';
/** Lamp colour per holder (the page's legend uses the same). `none` = an open, started item nobody holds. */
export const HOLDER_COLOR: Record<HolderLamp, string> = { ai: '#2f62e0', machine: '#17b3c9', queued: '#8a63e6', ci: '#e0b23a', merge: '#c98a2b', deploy: '#3aa6a0', ship: '#b07cf0', step: '#6f8f7a', parked: '#9aa3b5', you: '#f59a23', outside: '#d0508f', none: '#e5484d', stuck: '#e5484d', backlog: '#8d96b0', release: '#a487ff', done: '#35d0a2' };

/** One AI: who it is (`role`, translated), what it holds, and where that card stands. */
export type WorkerInput = Omit<FigureLook, 'seed'> & { id: string; role: string; card?: string; /** Said in place of the card when it holds none. */ nocard: string; station?: string; /** Its tests run (the word for that): it takes the parcel to the test room. */ testing?: string; /** It waits for CI (the word for that): it stands in the waiting plot beside its parcel. */ waiting?: string; /** It is in a meeting: it sits in a meeting room. */ meeting?: boolean; /** The coordinator: the card whose parcel it stands beside for now. */ visits?: string;/** The whole identity in words (hover, screen readers). */ title: string };

/** A person of a plant that is about to be built anew: the new one goes on from here. */
export type FigureSnapshot = { w: WorkerInput; x: number; z: number; carry?: string | undefined; /** Its parcel, for one whose card has left the plant. */ crate?: { li: number; s: number; d: number } | undefined };

/** A figure that leaves is gone after this long, also when the page did not draw its walk. */
const LEAVE_MS = 8000;

export type WorldInput = {
  /**
   * Chips by station id. With several lines a key may name the line ("<line>/<station>"); a bare id is the
   * first line's station. Items, sessions and beacons name stations the same way.
   */
  stations: Record<string, StationInput>;
  /** One crate per item at its station ("before:<id>" waits at the station before <id>). */
  items: { id: string; station: string; holder?: HolderLamp; /** Not started yet: no lamp. */ idle?: boolean; /** An alert lit on it: a ring round the crate. */ alert?: AlertLamp; /** What the pointer is told over its parcel. */ tip?: string }[];
  /** One person per live AI, and nobody else: each stands where its card is, or at its desk. */
  workers?: WorkerInput[];
  /** Said over a figure whose AI has ended, while it takes its parcel to where the card now stands and leaves. */
  leaving?: string;
  /** Heavy-job bays of the machine room. */
  heavy?: { used: number; total: number; queued?: number; label: string; queue: string; /** What runs in which slot (1 = first bay). */ jobs?: (Job & { slot: number })[]; /** What the pointer is told over each bay, first bay first, and over a waiting parcel. */ tips?: string[]; queueTip?: string; /** The waiting calls, first in line first: each parcel wears its kind's colour and says its own words. */ waiting?: { kind: JobKind; card?: string; tip?: string }[] };
  /** A release is under way: every runner that is online flickers. */
  releasing?: boolean;
  /** The name of the waiting plot beside the machines. */
  waitBay?: string;
  /** The words the machine room writes under its pictures. */
  fxWords?: Partial<Record<FxKind, string>>;
  /** The batch tray at the release gate (already formatted). */
  tray?: { title: string; batch: { key: string; ok: boolean }[]; outside: { key: string }[]; outsideLabel: string; /** Row names: verified, not verified yet. */ okLabel?: string; todoLabel?: string };
  /** The label of the frame at the gate: how many accepted cards wait for a release, since when, and what stands beside them. */
  cage?: { label: string; since?: string; sub?: string; /** Cards wait for the person's release; without them the label is quiet. */ waits?: boolean };
  /** The frame at the end of the phone app's line: how many accepted cards the app store lacks. */
  phoneCage?: { n: number; label: string; since?: string };
  /** A new build runs in production: its id, and how long ago it was seen there. The rocket flies for an id once. */
  launch?: { id: string; ago_s: number };
  /** Cards production got just now (they stand in its hall for a while). */
  landed?: number;
  /** Line signs at the head of each belt: name and a second line. */
  lineSigns?: Record<string, { label: string; sub?: string }>;
  /** One beacon per open decision, at the station of its subject. */
  beacons: { key: string; station: string; n: number; text: string }[];
  /** Connected sites and services, each one unit on a platform: `zone` names the platform it prefers (staging, release). */
  equipment?: { id: string; label: string; text: string; state: 'ok' | 'warn' | 'bad' | 'idle'; kind: 'site' | 'service'; zone?: string; /** Services of one kind share a platform and one card. */ group?: string; /** Sprite of the unit (default machine). */ model?: string; /** Readings under the label of a site (card 30): name, value, colour. */ details?: { k: string; v: string; state?: 'ok' | 'warn' | 'bad' }[] }[];
  /** Floor signs by zone id: name and a second line (the page translates and formats both). */
  zones?: Record<string, { label: string; sub?: string }>;
  /**
   * One machine per physical machine, in the machine room; `text` is its formatted readout and `runs` what runs on it.
   * `runnersOnly`: known only by its CI runners, so its sign opens those.
   */
  machines?: {
    id: string;
    label: string;
    text: string;
    runs?: string;
    runnersOnly?: boolean;
    state: 'ok' | 'warn' | 'bad';
    alert?: AlertLamp;
    /** Processor load, null or absent = not known: it turns the machine's fan. */
    cpu?: number | null;
    /** What runs on it now. */
    jobs?: Job[];
    /** It owns the heavy bays: its jobs are drawn there when their slots are known. */
    bayed?: boolean;
    /** AIs at work on it now. */
    ai?: number;
    /** What the pointer is told over its fan, its AI badge and its fault badge. */
    tips?: { fan?: string; ai?: string; fault?: string };
  }[];
  /** Meeting room tag by line id. */
  meetings?: Record<string, { label: string; sub: string }>;
  /** One rack per CI runner, on the platform of its machine (`host`), each with its name. */
  racks?: { id: string; host: string; name?: string; state: 'busy' | 'idle' | 'off' | /** GitHub cannot be read: nothing is said about it. */ 'unread'; /** What its job is, when known. */ job?: Job['kind']; card?: string; /** What the pointer is told over it. */ tip?: string }[];
  /** The entrance sign (REQ-375): lamp colours with their item counts (each opens its list), rack colours, places. */
  legend?: {
    lampsLabel: string;
    lamps: { key: string; label: string; color: string; n?: number }[];
    racksLabel: string;
    racks: { label: string; color: string; blink?: boolean }[];
    /** The colour of each picture of the machine room. */
    jobsLabel?: string;
    jobs?: { kind: FxKind; label: string }[];
    placesLabel: string;
    places: { id: string; label: string; color: string; on: boolean; off: string }[];
  };
  /** Verified items waiting at the release gate: one parcel each on the gate's pallets (up to 16). */
  waiting?: number;
};

/** A point of the floor. */
type Spot = { x: number; y: number; z: number };

/** A rectangle in stage pixels. */
export type Rect = { x: number; y: number; w: number; h: number };

export type WorldOptions = {
  layout: Layout;
  /** Baked levels; key = pixels per world unit relative to level 1 (1, 2, 4). */
  sprites: Partial<Record<1 | 2 | 4, SpriteManifest>>;
  /** URL of the folder holding `<name>.png` (level 1) and `2x/`, `4x/`. */
  assetBase: string;
  /** A person (or its tag) was pressed. */
  onWorker?: (id: string) => void;
  /** The people of the plant this one replaces (`snapshot()`). */
  figures?: FigureSnapshot[];
  /** Crates drawn per station at most; the chip still counts all. Default 8. */
  maxCrates?: number;
  onBeacon?: (key: string) => void;
  /** A station chip was pressed: its id and its line. */
  onStation?: (id: string, line?: string) => void;
  onLine?: (id: string) => void;
  onRack?: (id: string) => void;
  onMachine?: (id: string) => void;
  onHeavy?: () => void;
  onTray?: () => void;
  /** A lamp of the entrance sign was pressed: the holder it names. */
  onLegend?: (lamp: string) => void;
  /**
   * Panels drawn over the world (stage pixels). Labels and beacons are placed clear of them: a label that
   * would sit under one moves up, and one that would leave the top of the stage moves down instead.
   */
  avoid?: () => Rect[];
  /** The part of the stage the world is framed into (stage pixels); default the whole stage. */
  frame?: (sub?: boolean) => Rect;
  /** Where a sprite's picture is (a page that carries them inside itself); default `<assetBase><level>/<name>.png`. */
  src?: (name: string, level: number) => string;
  /**
   * A small screen under a finger (REQ-550): two fingers zoom, one finger moves the plant once it is zoomed in (before
   * that it scrolls the page), a double tap goes in and out again, and a label with no room is left out, not piled up.
   */
  touch?: boolean;
  /** Furthest zoom, default 4. */
  maxZoom?: number;
  /** Frames a second while nobody moves the plant; default as many as the screen shows. */
  idleFps?: number;
  /** The user's zoom changed. */
  onZoom?: (k: number) => void;
};

type Ent = { n: string; x: number; y: number; z: number; sc: number; p: number; dyn?: boolean; bob?: boolean; yb?: number; dot?: string; /** The dot blinks: the thing runs now. */ blink?: boolean; bias?: number; hide?: boolean; fn?: () => void; dotY?: number; /** An alert ring round the thing. */ alert?: string; /** An animated sprite that holds its first frame (a station nobody works at). */ still?: boolean; /** A person, a desk or a parcel: not grown. */ small?: boolean; /** The foot it grows about, where that is not where it stands for the depth order. */ foot?: [number, number] };
type Pin = { d: HTMLDivElement; x: number; y: number; z: number; k: string; pr: number; w: number; h: number; sx?: number; sy?: number; cx?: number; ty?: number; gone?: boolean; /** Hidden, not moved, when it would cover another label. */ drop?: boolean; /** Hangs under its point instead of standing on it. */ below?: boolean; /** Its middle, not its foot, is at its point. */ centred?: boolean; /** Stands left of its point. */ left?: boolean; /** Where a chip stands while it does not hang: its y and z. */ stand?: [number, number] };
type Truck = { e: Ent; li: number; si: number; bad: boolean; hx?: number; hz?: number };
/** A building on a lot of the yard: a connected site or a group of services. */
type Fac = { lot: number; kind: 'site' | 'store' | 'tower' | 'office'; units: string[]; e: Ent; pin: Pin | null };
const STATE_COL: Record<string, string> = { ok: '#35d0a2', warn: '#f2c94c', bad: '#ff5d62', idle: '#9aa3b5' };
type Crate = { id: string; li: number; s: number; d: number; e: Ent; from?: number; to?: number; t?: number; /** Its card left the plant: it stays until the figure that takes it away has gone. */ gone?: boolean; tip?: string | undefined };
/** An AI's person: where it goes (`path` is what is left of the way) and its tag. */
type Figure = { w: WorkerInput; e: Ent; pin: Pin; to: Vec3; path: Vec3[]; desk?: Ent; seed: number; /** Where its card's station last had it stand. */ post?: Vec3; /** The card whose parcel it watches or brings back. */ carry?: string | undefined; /** Its parcel is on its desk. */ desking?: boolean; /** Its AI has ended: first it delivers its parcel, then it walks out. */ bye?: { out: boolean; speed: number; until: number } };
const cardOf = (w: WorkerInput): string | undefined => w.card?.split(' ')[0];
/** Its hands are on its card's parcel: the coordinator and an AI in a meeting carry none. */
const handles = (w: WorkerInput): boolean => w.kind !== 'lead' && !w.meeting;
const TOPH: Record<string, number> = { split: 5, desk: 6.5, rack: 7.5, arm: 8.5, scan: 8.2, lens: 8, chamber: 7.6, finish: 8.8, gate: 7.2 };
/** Below this many pixels per floor unit the machine room shows names only. */
const FAR_K = 7;
const TAG_SCALE = 0.4;
const TAG_MAX = 1.2;
/** A worker's tag is as wide as the worker stands, boot to boot, in heights of the figure (user, 2026-12-24). */
const FEET_W = 0.3;
/** Parcels that one machine works on stand this far apart on the belt, at most this many in a row. */
const DOCK_GAP = 2.1;
const DOCK_ROW = 7;
const FIGURE_PX = 30;
/** The edge colour of a machine's platform and of its sign, by its place. */
const HOST_COL = ['#2aa5b8', '#7a8bd6', '#b68a5c', '#5aa66a', '#c0739a', '#8892a8'];
/** A mark inside the state dot, so a state is never told by colour alone. */
const GLYPH: Record<string, string> = { ok: '', warn: '!', bad: '×', idle: '' };
const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** Label, text and readings of a site's tag. */
const eqHtml = (q: NonNullable<WorldInput['equipment']>[number]): string =>
  `<i>${GLYPH[q.state]}</i>${esc(q.label)}${q.text ? `<b>${esc(q.text)}</b>` : ''}${q.details?.length ? `<p>${q.details.map((d) => (d.v === '—' ? `<u class="unk" title="${esc(d.k)}" aria-label="${esc(d.k)}"></u>` : `<u class="${d.state ?? ''}">${esc(d.k)} ${esc(d.v)}</u>`)).join('')}</p>` : ''}`;

/** The gate's tray shows this many keys per group; the rest is a count (the tray opens the full list). */
const TRAY_MAX = 6;

export class World {
  readonly root: HTMLDivElement;
  private readonly cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  private readonly plateEl: HTMLImageElement;
  private readonly labels: HTMLDivElement;
  private readonly lines: ResolvedLine[];
  private readonly M1: SpriteManifest;
  private readonly R0: number[];
  private readonly U0: number[];
  readonly SIN: number;
  readonly COS: number;
  private readonly imgs = new Map<string, HTMLImageElement>();
  private readonly ents: Ent[] = [];
  private readonly pins: Pin[] = [];
  private readonly chips = new Map<string, Pin>();
  private readonly stationKey = new Map<string, [number, number]>();
  private readonly crates = new Map<string, Crate>();
  private readonly beaconPins = new Map<string, { pin: Pin; x: number; y: number; z: number; p: number }>();
  K = 1;
  /** Label scale: tags are tiny at the framed view and grow with the user's zoom (user, 2026-12-24). */
  private ls = TAG_SCALE;
  readonly reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private cx = 0;
  private cy = 0;
  /** The stage size in stage pixels (the host's layout size; the page scales the stage as a whole). */
  private W = STAGE_W;
  private H = STAGE_H;
  private viewId = 'all';
  /** The user's pan and zoom on top of the framed view: factor and offset in stage pixels. */
  private user = { k: 1, dx: 0, dy: 0 };
  private drag: { x: number; y: number; dx: number; dy: number } | null = null;
  private readonly fingers = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; k: number } | null = null;
  private movedAt = -1e9;
  private lastDraw = 0;
  private BS = 1;
  private floorCv: HTMLCanvasElement | null = null;
  private floorKey = '';
  private floorCam: { k: number; x: number; y: number } | null = null;
  private camSeen = { k: 0, x: 0, y: 0 };
  private camMoved = 0;
  private camDirty = true;
  private pinsDirty = true;
  private measure = true;
  private raf = 0;
  private lastT = 0;
  t = 0;
  private covered = false;
  private destroyed = false;
  private frameCount = 0;
  private fpsFrames = 0;
  private fpsT = 0;
  private fpsNow = 0;
  private calls = 0;
  private lastCalls = 0;
  private readonly zoneSigns = new Map<string, Pin>();
  private readonly meetPins = new Map<string, Pin>();
  private readonly machines = new Map<string, { e: Ent; pin: Pin }>();
  private readonly racks = new Map<string, { e: Ent; busy: boolean; pin: Pin }>();
  private readonly equip = new Map<string, { e: Ent; pin: Pin | null; slot: number }>();
  private readonly groupPins = new Map<string, Pin>();
  private gatePin: Pin | null = null;
  private waitPin: Pin | null = null;
  private readonly figures = new Map<string, Figure>();
  private figuresSeen = false;
  private downAt = { x: 0, y: 0 };
  private readonly bays: { e: Ent; at: Vec3 }[] = [];
  private bayUsed = 0;
  /** The bays in use by slot number, when the slots are known. */
  private baySlots = new Set<number>();
  private readonly room = new MachineRoom(this);
  /** Each machine's dock on the belt, and the colour of the job it works on now. */
  private readonly docks = new Map<string, { e: Ent; col: string | undefined }>();
  /** Where the parcel of a card stands while a machine works on it. */
  private readonly onDock = new Map<string, Spot>();
  private readonly tip: HTMLDivElement;
  private heavyPin: Pin | null = null;
  private trayPin: Pin | null = null;
  private legendPin: Pin | null = null;
  private readonly signPins = new Map<string, Pin>();
  private readonly runStations: Vec3[] = [];
  /** Items being worked on (AI or machine) per line: its belt runs only while there are some. */
  private lineAct: number[] = [];
  private lineT: number[] = [];
  /** Release-step state by "line/station" (big buildings, trucks on the road). */
  private readonly stepState = new Map<string, { state?: string; off?: boolean }>();
  private readonly facs = new Map<string, Fac>();
  private gateHot = false;
  private batchN = 0;
  private batchOk = 0;
  private readonly campus = new Campus(this);
  private cagePin: Pin | null = null;
  private phonePin: Pin | null = null;
  private phoneN = 0;
  /** Cards at each release step, finished in the last day, and brought to production just now. */
  private readonly carried = new Map<string, number>();
  private finished = 0;
  private landed = 0;
  /** The launch the page last showed; null until the first look, which starts none that is over. */
  private launchId: string | null = null;
  private readonly trucks: Truck[] = [];
  private readonly pallet: Ent[] = [];
  private readonly stationEnts = new Map<string, Ent>();
  /** Boxes of the release steps' big buildings ("x0,z0,x1,z1"): a site lot on one of them lights it instead of building again. */
  private readonly bigBoxes = new Set<string>();
  private prodSite: string | undefined;
  private readonly zcol = new Map<string, string>();
  private readonly onVis = () => {
    this.lastT = 0;
  };
  private readonly onDown = (ev: PointerEvent) => {
    this.downAt = { x: ev.clientX, y: ev.clientY };
    this.fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    this.root.addEventListener('pointermove', this.onMove);
    if (this.o.touch && this.fingers.size === 2) {
      this.pinch = { d: this.spread(), k: this.user.k };
      this.drag = null;
      return;
    }
    if ((ev.target as HTMLElement).closest('.beacon, .st, [role=button]')) return;
    if (this.o.touch && ev.pointerType === 'touch' && this.user.k <= 1) return; // the page scrolls
    this.grab(ev);
    this.root.setPointerCapture?.(ev.pointerId);
  };
  private grab(at: { clientX: number; clientY: number }): void {
    this.drag = { x: at.clientX, y: at.clientY, dx: this.user.dx, dy: this.user.dy };
  }
  private spread(): number {
    const [a, b] = [...this.fingers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }
  private readonly onMove = (ev: PointerEvent) => {
    const was = this.fingers.get(ev.pointerId);
    if (!was) return;
    this.fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pinch && this.fingers.size === 2) {
      // half of each finger's way moves the plant, their distance scales it about the middle between them
      const [a, b] = [...this.fingers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const s = this.scale();
      this.user.dx += (ev.clientX - was.x) / 2 / s;
      this.user.dy += (ev.clientY - was.y) / 2 / s;
      this.zoomAt((this.pinch.k * this.spread()) / this.pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (!this.drag) return;
    const s = this.scale();
    this.user.dx = this.drag.dx + (ev.clientX - this.drag.x) / s;
    this.user.dy = this.drag.dy + (ev.clientY - this.drag.y) / s;
    this.moved();
  };
  private readonly onHover = (ev: PointerEvent) => {
    const r = this.root.getBoundingClientRect();
    const s = this.scale();
    const x = (ev.clientX - r.left) / s;
    const y = (ev.clientY - r.top) / s;
    // a person says who it is and what it does, over the figure as over its tag
    const under = (ev.target as HTMLElement).closest<HTMLElement>('.tw-labels > *');
    const who = under ? this.figures.get(under.dataset.worker ?? '') : this.figureAt(ev.clientX, ev.clientY);
    const text = this.drag ? undefined : (who?.w.title ?? (under ? undefined : (this.crateAt(x, y)?.tip ?? this.room.tipAt(x, y) ?? this.stationTipAt(x, y))));
    this.tip.hidden = !text;
    if (!text) return;
    this.tip.textContent = text;
    this.tip.style.left = `${Math.max(4, Math.min(this.W - this.tip.offsetWidth * this.ls - 4, x + 14))}px`;
    this.tip.style.top = `${Math.max(4, Math.min(this.H - this.tip.offsetHeight * this.ls - 4, y + 14))}px`;
  };
  private readonly onUp = (ev: PointerEvent) => {
    this.fingers.delete(ev.pointerId);
    this.drag = null;
    this.pinch = null;
    // one finger stays after a pinch: it goes on moving the plant
    const left = [...this.fingers.values()][0];
    if (left) this.grab({ clientX: left.x, clientY: left.y });
    else this.root.removeEventListener('pointermove', this.onMove);
  };
  /** Two fingers belong to the plant, also while one would scroll the page. */
  private readonly onTouch = (ev: TouchEvent) => {
    if (ev.touches.length > 1) ev.preventDefault();
  };
  private readonly onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    this.zoomAt(this.user.k * Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
  };
  /** Zoom to `k` and keep the point of the screen where it is. */
  private zoomAt(k: number, clientX: number, clientY: number): void {
    const r = this.root.getBoundingClientRect();
    const s = this.scale();
    const px = (clientX - r.left) / s;
    const py = (clientY - r.top) / s;
    const k0 = this.user.k;
    const k1 = Math.max(this.o.touch ? 1 : 0.2, Math.min(this.o.maxZoom ?? 4, k));
    const f = this.framed();
    this.user.dx = px - f.mx - (k1 / k0) * (px - f.mx - this.user.dx);
    this.user.dy = py - f.my - (k1 / k0) * (py - f.my - this.user.dy);
    this.user.k = k1;
    this.moved();
  }
  /** The user's zoom on top of the framed view. */
  get zoom(): number {
    return this.user.k;
  }
  /** Zoom about the middle of the picture (a button). */
  zoomBy(f: number): void {
    const r = this.root.getBoundingClientRect();
    this.zoomAt(this.user.k * f, r.left + r.width / 2, r.top + r.height / 2);
  }
  private stageFit(): number {
    return Math.max(1, 10.2 / (12 * this.scale()));
  }
  private scaleTags(): void {
    this.ls = this.stageFit() * Math.min(TAG_MAX, TAG_SCALE * Math.max(1, this.user.k));
    this.root.style.setProperty('--ls', this.ls.toFixed(3));
    this.measure = true;
  }
  private moved(): void {
    this.scaleTags();
    if (this.o.touch) {
      // the plant never leaves the picture; at its own size it stands where it was framed
      const f = this.framed();
      const [l, t, r, b] = this.viewBox();
      const u = this.user;
      const hold = (d: number, a: number, z: number) => Math.max(-z * u.k, Math.min(-a * u.k, d));
      u.dx = u.k <= 1 ? 0 : hold(u.dx, f.cx + f.K * l - f.mx, f.cx + f.K * r - f.mx);
      u.dy = u.k <= 1 ? 0 : hold(u.dy, f.cy + f.K * t - f.my, f.cy + f.K * b - f.my);
      this.root.style.touchAction = u.k <= 1 ? 'pan-y' : 'none';
    }
    this.movedAt = performance.now();
    this.camDirty = true;
    this.o.onZoom?.(this.user.k);
  }
  private readonly onDbl = (ev: MouseEvent) => {
    if (!this.o.touch || this.user.k > 1) return this.setView(this.viewId);
    this.zoomAt(3, ev.clientX, ev.clientY);
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly o: WorldOptions,
  ) {
    const m1 = o.sprites[1];
    if (!m1) throw new Error('world: level-1 sprites are required');
    this.M1 = m1;
    this.R0 = m1.r as number[];
    this.U0 = m1.u as number[];
    const az = (m1.az * Math.PI) / 180;
    this.SIN = Math.sin(az);
    this.COS = Math.cos(az);
    this.lines = o.layout.lines.map(resolveLine);

    if (!document.getElementById('tiller-world-css')) {
      const st = document.createElement('style');
      st.id = 'tiller-world-css';
      st.textContent = WORLD_CSS;
      document.head.appendChild(st);
    }
    this.root = document.createElement('div');
    this.root.className = 'tw-root';
    this.plateEl = document.createElement('img');
    this.plateEl.className = 'tw-plate';
    this.plateEl.alt = '';
    if (o.layout.plate) this.plateEl.src = this.url(o.layout.plate, 1);
    else this.plateEl.style.display = 'none';
    this.cv = document.createElement('canvas');
    this.cv.className = 'tw-canvas';
    this.cv.setAttribute('aria-hidden', 'true');
    this.labels = document.createElement('div');
    this.labels.className = 'tw-labels';
    this.tip = document.createElement('div');
    this.tip.className = 'tw-tip';
    this.tip.setAttribute('role', 'tooltip');
    this.tip.hidden = true;
    this.root.append(this.plateEl, this.cv, this.labels, this.tip);
    // a mouse is told what it rests on, a finger what it taps
    for (const type of ['pointermove', 'pointerdown'] as const) this.root.addEventListener(type, this.onHover);
    this.root.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType === 'mouse') this.tip.hidden = true;
    });
    host.appendChild(this.root);
    const ctx = this.cv.getContext('2d');
    if (!ctx) throw new Error('world: no 2D canvas');
    this.ctx = ctx;

    this.lines.forEach((L, li) =>
      L.stations.forEach((s, si) => {
        const p = spot(L, si);
        this.stationKey.set(`${L.id}/${s.id}`, [li, si]);
        if (!this.stationKey.has(s.id)) this.stationKey.set(s.id, [li, si]);
        const big = s.big;
        const key = `${L.id}/${s.id}`;
        if (big) this.bigBoxes.add(big.box.join(','));
        if (big) {
          // body and front grow about one point of the road, so the doorway stays on it and the two halves meet
          const foot: [number, number] = [(big.box[0] + big.box[2]) / 2, big.road ?? s.at[2]];
          const e = this.ent('', foot[0], 0, (big.box[1] + big.box[3]) / 2, 1, { foot });
          e.fn = big.k === 'pad' ? () => this.campus.pad(big.box, this.stepState.get(key), this.carried.get(key) ?? 0) : () => this.campus.house(big.k, big.box, this.stepState.get(key), { css: L.css, glass: this.prodSite ? (STATE_COL[this.prodSite] ?? (STATE_COL.idle as string)) : '#c9d3e6', landed: this.landed, done: this.finished, carried: this.carried.get(key) ?? 0 });
          const road = big.road ?? s.at[2];
          const front = this.ent('', p[0], 0, road + 3.5, 1, { bias: big.road === undefined ? (big.box[2] - big.box[0]) * 0.25 : 0, foot });
          front.fn = () => this.campus.through(big.k, big.box, road, this.stepState.get(key), L.css, this.carried.get(key) ?? 0);
        } else if (s.model) {
          const look = (e: Ent): Look => ({ col: L.css, live: !e.still, ...(this.o.layout.auto ? { hot: false } : {}) });
          this.stationEnts.set(`${li}:${si}`, this.standing(p[0], p[2], s.model, look, !!s.ghost));
          if (KEEPS_SPRITE.has(s.model)) this.stationEnts.set(`${li}:${si}:sprite`, this.ent((s.ghost ? 'g-' : 'k-') + s.kind, p[0] + (s.model === 'intake' ? 10 : 2), p[1], p[2] - 8, L.sc, { still: true })); // intake's desk stands clear of the chimneys
        } else this.stationEnts.set(`${li}:${si}`, this.ent((s.ghost ? 'g-' : 'k-') + s.kind, p[0], p[1], p[2], L.sc, { still: true }));
        const top = big ? BIG_TOP[big.k] : s.model ? MODEL_TOP[s.model] + 0.6 : (TOPH[s.kind.split('-')[0] as string] ?? 8) * L.sc + 0.6;
        // the release road's chips are placed before the belts' (they stand south, under the belts' labels)
        const chip = this.pin('st' + (s.ghost ? ' off' : ''), '', p[0], p[1] + top * GROW, big ? s.at[2] + GROW * (p[2] - s.at[2]) : p[2], L.road ? 2.5 : 3);
        chip.d.style.display = 'none';
        chip.d.dataset.station = s.id;
        chip.d.dataset.line = L.id;
        chip.d.style.setProperty('--lc', L.css);
        this.press(chip.d, () => this.o.onStation?.(s.id, L.id));
        this.chips.set(`${L.id}/${s.id}`, chip);
      }),
    );
    (o.layout.bays ?? []).forEach((b, i) => {
      const host = HOST_COL[i % HOST_COL.length] as string;
      const dock: { e: Ent; col: string | undefined } = { col: undefined, e: this.standing(b.dock[0], b.dock[2], 'dock', () => ({ col: dock.col ?? host, live: !!dock.col })) };
      this.docks.set(b.id, dock);
    });
    for (const [n, x, y, z, sc] of o.layout.props) this.ent(n, x, y, z, sc);
    const gh = o.layout.gatehouse;
    const cage = o.layout.cage;
    if (cage) {
      this.ent('', (cage[0] + cage[2]) / 2, 0, (cage[1] + cage[3]) / 2, 1).fn = () => this.campus.cage(cage, this.batchOk, this.batchN - this.batchOk, this.gateHot || this.batchOk > 0);
      this.cagePin = this.pin('cage', '', (cage[0] + cage[2]) / 2, 0.6, cage[3] + 14, 1.5);
      this.cagePin.d.style.display = 'none';
      this.press(this.cagePin.d, () => this.o.onTray?.());
    }
    const phone = o.layout.phoneCage;
    if (phone) {
      const [x0, z0, x1, z1] = phone;
      this.ent('', (x0 + x1) / 2, 0, (z0 + z1) / 2, 1).fn = () => this.campus.cage(phone, this.phoneN, 0, false);
      // nobody releases it from this page, so its label is the quiet one
      this.phonePin = this.pin('cage', '', (x0 + x1) / 2, 0.6, z1 + 6, 1.5);
      this.phonePin.d.classList.add('quiet');
      this.phonePin.d.style.display = 'none';
      this.press(this.phonePin.d, () => this.o.onTray?.());
    }
    if (gh) this.ent('', (gh[0] + gh[2]) / 2, 0, (gh[1] + gh[3]) / 2, 1).fn = () => this.gatehouse(gh);
    if (gh && !cage) {
      // the pallets of the batch waiting at the gate: in front of the gatehouse, two layers of eight
      for (let i = 0; i < 16; i++) this.pallet.push(this.ent('crate0', gh[0] + 0.9 + (i % 4) * 1.15, 0.7 + Math.floor(i / 8) * 0.95, gh[3] + 1.2 + (Math.floor(i / 4) % 2) * 1.3, 0.9, { hide: true, small: true }));
    }
    this.lineAct = this.lines.map(() => 0);
    this.lineT = this.lines.map(() => 0);
    for (const sc of o.layout.scenery ?? []) this.scenery(sc);
    // the plate's layout has no scenery of its own
    if (o.layout.plate) this.dress();
    if (o.layout.release) {
      const r = o.layout.release;
      this.gatePin = this.pin('st gate', '', r[0], 6.9, r[2] - 1, 3);
      this.gatePin.d.style.display = 'none';
    }
    for (const z of o.layout.zones ?? []) {
      if (z.color) this.zcol.set(z.id, z.color);
      if (!z.sign) continue;
      const p = this.pin('zs', '', z.sign[0], z.sign[1], z.sign[2], 5);
      p.d.style.display = 'none';
      this.zoneSigns.set(z.id, p);
    }
    if (o.layout.waitBay) {
      const [x0, , x1, z1] = o.layout.waitBay;
      this.waitPin = this.pin('zs wait', '', (x0 + x1) / 2, 0.9, z1, 5);
      this.waitPin.d.style.display = 'none';
    }
    for (const [line, x, y, z, sc] of o.layout.meetings ?? []) {
      this.ent('meeting0', x, y, z, sc);
      const p = this.pin('st meet', '', x, y + 6.5 * sc, z, 3);
      p.d.style.display = 'none';
      this.meetPins.set(line, p);
    }
    for (const [line, x, y, z] of o.layout.lineSigns ?? []) {
      const p = this.pin('st sign', '', x, y + 3, z, this.o.touch ? 0.5 : 2);
      p.d.style.display = 'none';
      p.d.dataset.line = line;
      this.press(p.d, () => this.o.onLine?.(line));
      this.signPins.set(`${line}@${x}`, p);
    }
    for (const at of o.layout.heavySlots ?? []) {
      // a mark on the floor: under everything that stands, and as large as its cell of the grid
      const e = this.ent('', at[0], 0, at[2], 1, { bias: -1000, small: true });
      const bay = { e, at };
      e.fn = () => this.bay(bay.at, this.baySlots.size ? this.baySlots.has(this.bays.indexOf(bay) + 1) : this.bays.indexOf(bay) < this.bayUsed);
      this.bays.push(bay);
    }
    if (o.layout.heavySlots?.length) {
      const h = o.layout.heavySlots;
      const mid = h[Math.floor((h.length - 1) / 2)] as Vec3;
      // on a platform it lists what runs in the bays, so it hangs in front of the platform and covers nothing on it
      const bay = o.layout.bays?.find((b) => mid[0] > b.box[0] && mid[0] < b.box[2] && mid[2] > b.box[1] && mid[2] < b.box[3]);
      this.heavyPin = bay ? this.pin('mtag heavy list', '', (bay.box[0] + bay.box[2]) / 2, 0.9, bay.box[3], 4) : this.pin('mtag heavy', '', mid[0], 6.5, mid[2], 4);
      if (bay) {
        this.heavyPin.below = true;
        this.heavyPin.d.style.borderTopColor = HOST_COL[(o.layout.bays ?? []).indexOf(bay) % HOST_COL.length] as string;
      }
      this.heavyPin.d.style.display = 'none';
      this.press(this.heavyPin.d, () => this.o.onHeavy?.());
    }
    if (o.layout.tray) {
      const t = o.layout.tray;
      this.trayPin = this.pin('tray', '', t[0], 0.8, t[2], 2);
      this.trayPin.d.style.display = 'none';
      this.press(this.trayPin.d, () => this.o.onTray?.());
    }
    if (o.layout.legend) {
      const l = o.layout.legend;
      this.legendPin = this.pin('legend', '', l[0], l[1], l[2], 0);
      this.legendPin.d.style.display = 'none';
      const go = (el: Element | null) => {
        const lamp = (el?.closest('[data-lamp]') as HTMLElement | null)?.dataset.lamp;
        if (lamp) this.o.onLegend?.(lamp);
      };
      this.legendPin.d.addEventListener('click', (ev) => go(ev.target as Element));
      this.legendPin.d.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        go(ev.target as Element);
      });
    }
    this.root.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('.beacon, .st, [role=button]')) return;
      if (Math.hypot(ev.clientX - this.downAt.x, ev.clientY - this.downAt.y) > 6) return; // that was a drag
      const f = this.figureAt(ev.clientX, ev.clientY);
      if (f) this.o.onWorker?.(f.w.id);
    });
    this.root.addEventListener('pointerdown', this.onDown);
    this.root.addEventListener('pointerup', this.onUp);
    this.root.addEventListener('pointercancel', this.onUp);
    if (o.touch) {
      this.root.style.touchAction = 'pan-y';
      this.root.addEventListener('touchstart', this.onTouch, { passive: false });
      this.root.addEventListener('touchmove', this.onTouch, { passive: false });
    }
    this.root.addEventListener('wheel', this.onWheel, { passive: false });
    this.root.addEventListener('dblclick', this.onDbl);
    document.addEventListener('visibilitychange', this.onVis);
    this.resize();
    this.raf = requestAnimationFrame((n) => this.frame(n));
  }

  private url(name: string, level: number): string {
    return this.o.src?.(name, level) ?? `${this.o.assetBase}${level > 1 ? `${level}x/` : ''}${name}.png`;
  }

  /** A model that stands on a belt: what is behind the belt is drawn before the parcels on it, the rest after them. */
  private standing(x: number, z: number, model: Parameters<typeof drawStation>[1], look: (e: Ent) => Look, ghost = false): Ent {
    const draw = (e: Ent, front: boolean) => () => {
      if (ghost) this.ctx.globalAlpha = 0.38;
      drawStation(this, model, front, x, z, look(e));
      this.ctx.globalAlpha = 1;
    };
    const back = this.ent('', x, 0, z - 2.4, 1, { still: true, foot: [x, z] });
    const front = this.ent('', x, 0, z + 2.4, 1, { still: true, foot: [x, z] });
    back.fn = draw(back, false);
    // one flag for both halves: the one behind is what `update` sets
    front.fn = draw(back, true);
    return back;
  }

  private ent(n: string, x: number, y: number, z: number, sc: number, extra: Partial<Ent> = {}): Ent {
    const e: Ent = { n, x, y, z, sc, p: (this.ents.length * 2.39996) % 6, ...extra };
    this.ents.push(e);
    return e;
  }

  private pin(cls: string, html: string, x: number, y: number, z: number, pr: number): Pin {
    const d = document.createElement('div');
    d.className = cls;
    d.innerHTML = html;
    this.labels.appendChild(d);
    const p: Pin = { d, x, y, z, k: cls.split(' ')[0] as string, pr, w: 0, h: 0 };
    this.pins.push(p);
    this.pinsDirty = this.measure = true;
    return p;
  }

  /** A label that acts: reachable by keyboard (Tab, Enter, Space) as well as by pointer. */
  private press(d: HTMLElement, fn: () => void): void {
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    d.addEventListener('click', fn);
    d.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      fn();
    });
  }

  private unpin(p: Pin): void {
    p.d.remove();
    this.pins.splice(this.pins.indexOf(p), 1);
    this.pinsDirty = true;
  }

  /** Screen pixels per stage pixel (the page scales the stage as a whole). */
  private scale(): number {
    const r = this.host.getBoundingClientRect();
    return r.width > 0 && this.W > 0 ? r.width / this.W : 1;
  }

  /** Call when the stage or the panels over it change size. The world takes the host's size and reframes. */
  resize(): void {
    this.W = this.host.clientWidth || STAGE_W;
    this.H = this.host.clientHeight || STAGE_H;
    this.root.style.width = `${this.W}px`;
    this.root.style.height = `${this.H}px`;
    this.cv.style.width = `${this.W}px`;
    this.cv.style.height = `${this.H}px`;
    // a stage shrunk by its page keeps the same size on screen
    this.root.classList.toggle('tw-lo', this.stageFit() > 1.25);
    this.scaleTags();
    this.BS = Math.min(2, Math.max(1, this.scale() * (globalThis.devicePixelRatio || 1)));
    const w = Math.round(this.W * this.BS);
    const h = Math.round(this.H * this.BS);
    if (this.cv.width !== w || this.cv.height !== h) {
      this.cv.width = w;
      this.cv.height = h;
    }
    this.camDirty = this.pinsDirty = true;
  }

  /** The camera views of the layout (id and untranslated label). */
  views(): { id: string; label: string }[] {
    return (this.o.layout.views ?? [{ id: 'all', label: '全景', zones: 'all' }]).map((v) => ({ id: v.id, label: v.label }));
  }

  /** Frame one view; the user's pan and zoom are reset. */
  setView(id: string): void {
    this.viewId = id;
    this.user = { k: 1, dx: 0, dy: 0 };
    this.scaleTags();
    this.moved();
  }

  /** The box of a view in projected units (before the scale K): left, top, right, bottom. */
  private viewBox(): [number, number, number, number] {
    const v = (this.o.layout.views ?? []).find((x) => x.id === this.viewId);
    // "all" frames every zone (tighter than the plate's own image, which has a margin and a shadow)
    const zones = !v || v.zones === 'all' ? (this.o.layout.zones ?? []) : (this.o.layout.zones ?? []).filter((z) => (v.zones as string[]).includes(z.id));
    if (!zones.length) {
      const m = this.M1.img[this.o.layout.plate];
      if (!m) return [-60, -30, 60, 30];
      return [-m.ax / m.S, -m.ay / m.S, (m.w - m.ax) / m.S, (m.h - m.ay) / m.S];
    }
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    // a close-up frames what stands in its zones (their fixed things and labels), not the empty floor of a big zone (REQ-308)
    const sub = !!v && v.zones !== 'all';
    const hit = sub ? (v.box ?? this.contentBox(zones.map((z) => z.box))) : null;
    for (const z of zones)
      // the slab runs 2.2 units past the zones and casts a shadow: frame that too
      for (const x of hit ? [hit[0], hit[2]] : [z.box[0] - 3, z.box[2] + 3])
        for (const zz of hit ? [hit[1], hit[3]] : [z.box[1] - 3, z.box[3] + 3])
          for (const y of [-1.8, 8]) {
            const X = this.PX(x, y, zz);
            const Y = this.PY(x, y, zz);
            l = Math.min(l, X);
            r = Math.max(r, X);
            t = Math.min(t, Y);
            b = Math.max(b, Y);
          }
    return [l, t, r, b];
  }

  private contentKey = '';
  private contentVal: Box4 | null = null;

  /** The box ([x0, z0, x1, z1]) round the fixed things and labels inside the given floor boxes, padded; null when there are none. */
  private contentBox(boxes: Box4[]): Box4 | null {
    const key = `${this.viewId}|${this.ents.length}|${this.pins.length}`;
    if (key === this.contentKey) return this.contentVal;
    const inZ = (x: number, z: number) => boxes.some((q) => x >= q[0] && x <= q[2] && z >= q[1] && z <= q[3]);
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    const add = (x: number, z: number) => {
      if (!inZ(x, z)) return;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    };
    for (const e of this.ents) if (!e.dyn && !e.hide) add(e.x, e.z);
    for (const p of this.pins) add(p.x, p.z);
    const out: Box4 | null = x0 === Infinity ? null : [Math.max(x0 - 7, Math.min(...boxes.map((q) => q[0])) - 3), Math.max(z0 - 7, Math.min(...boxes.map((q) => q[1])) - 3), Math.min(x1 + 7, Math.max(...boxes.map((q) => q[2])) + 3), Math.min(z1 + 6, Math.max(...boxes.map((q) => q[3])) + 3)];
    this.contentKey = key;
    this.contentVal = out;
    return out;
  }

  /** The floor boxes whose labels a close-up keeps (its zones plus a margin); null on the whole plant. */
  private viewKeep(): [number, number, number, number][] | null {
    const v = (this.o.layout.views ?? []).find((x) => x.id === this.viewId);
    if (!v || v.zones === 'all') return null;
    const ids = [...(v.zones as string[]), ...(v.keep ?? [])];
    return (this.o.layout.zones ?? []).filter((z) => ids.includes(z.id)).map((z) => [z.box[0] - 3, z.box[1] - 11, z.box[2] + 3, z.box[3] + 3] as [number, number, number, number]);
  }

  /** Scale and centre that fit the current view into the frame rectangle. */
  private framed(): { K: number; cx: number; cy: number; mx: number; my: number } {
    const [l, t, r, b] = this.viewBox();
    const sub = !!this.viewId && this.viewId !== 'all' && ((this.o.layout.views ?? []).find((x) => x.id === this.viewId)?.zones ?? 'all') !== 'all';
    const f = this.o.frame?.(sub) ?? { x: 0, y: 0, w: this.W, h: this.H };
    const mx = f.x + f.w / 2;
    const my = f.y + f.h / 2;
    if (sub) {
      // a close-up shows its zones whole: pills and signs stand out past the geometry, so keep a margin of pixels, centred in the free area
      const px = this.o.touch ? 16 : 110;
      const pt = this.o.touch ? 40 : 70;
      // the front row of platforms hangs its signs below them
      const pb = this.o.touch ? 12 : this.o.layout.bays && this.viewId === 'room' ? 90 : 40;
      // a close-up of a small area stays a close-up, not a magnifier: at most 2.6 times the scale of the whole plant
      const whole = this.viewId === 'all' || this.o.touch ? null : this.fitAll(this.o.frame?.(false) ?? f);
      const K = Math.max(0.3, Math.min((f.w - 2 * px) / (r - l), (f.h - pt - pb) / (b - t), whole ? whole.K * 2.6 : Infinity));
      return { K, cx: mx - (K * (l + r)) / 2, cy: my + (pt - pb) / 2 - (K * (t + b)) / 2, mx, my };
    }
    const fit = this.o.touch ? null : this.fitAll(f);
    if (fit) return { ...fit, mx, my };
    // the whole plant (meeting rooms to release gate) always fits the frame
    const K = Math.max(0.3, Math.min((f.w * (this.o.touch ? 0.99 : 0.93)) / (r - l), (f.h * 0.97) / (b - t)));
    // wider than the frame: the left side bleeds off (the plant starts there), the right end (release gate, beacon) stays inside
    const cx = K * (r - l) > f.w ? f.x + f.w - K * r : mx - (K * (l + r)) / 2;
    return { K, cx, cy: my - (K * (t + b)) / 2, mx, my };
  }

  private fitKey = '';
  private fitVal: { K: number; cx: number; cy: number } | null = null;

  /**
   * Fit of the whole plant (REQ-308): the slab is a rhombus on screen, so a bounding box wastes the corners. Find the
   * largest scale at which the slab's outline (ground edge and the height of the walls) stays on the free stage and clear
   * of the panels that sit in its empty corners (the view bar, the route strip, the legend, the left nav), and place it
   * as near the middle of the free area as that allows.
   */
  private fitAll(f: Rect): { K: number; cx: number; cy: number } | null {
    const zones = this.o.layout.zones ?? [];
    if (!zones.length) return null;
    const panels = this.o.avoid?.() ?? [];
    const key = [this.viewId, this.W, this.H, f.x, f.y, f.w, f.h, zones.length, ...panels.map((p) => `${p.x | 0},${p.y | 0},${p.w | 0},${p.h | 0}`)].join('|');
    if (key === this.fitKey && this.fitVal) return this.fitVal;
    const x0 = Math.min(...zones.map((z) => z.box[0])) - 2.2;
    const z0 = Math.min(...zones.map((z) => z.box[1])) - 2.2;
    const x1 = Math.max(...zones.map((z) => z.box[2])) + 2.2;
    const z1 = Math.max(...zones.map((z) => z.box[3])) + 2.2;
    const hMax = Math.max(3, ...(this.o.layout.scenery ?? []).map((s) => (s.k === 'box' ? (s.y0 ?? 0) + s.h : 'h' in s ? s.h : 0)));
    // the outline in projected units: the ground edge, and the same edge at the height of the tallest thing
    const pts: [number, number][] = [];
    const N = 24;
    for (const y of [-1.8, Math.min(hMax, 5)])
      for (let i = 0; i <= N; i++) {
        const u = i / N;
        for (const [a, b] of [[x0 + (x1 - x0) * u, z0], [x0 + (x1 - x0) * u, z1], [x0, z0 + (z1 - z0) * u], [x1, z0 + (z1 - z0) * u]] as const) pts.push([this.PX(a, y, b), this.PY(a, y, b)]);
      }
    // the region: the free frame, widened to the stage edge on the left and up to the header
    const head = panels.filter((p) => p.y < 30 && p.h < 140).reduce((m, p) => Math.max(m, p.y + p.h), 0);
    const reg = { l: 22, t: Math.max(head + 6, 74), r: f.x + f.w, b: f.y + f.h };
    const obst = panels
      .filter((p) => !(p.y < 30 && p.h < 140) && p.x + p.w < f.x + f.w - 4 && p.y + p.h <= f.y + f.h + 2 && p.w < f.w && !(p.h > this.H * 0.5))
      .map((p) => ({ l: p.x - 8, t: p.y - 6, r: p.x + p.w + 8, b: p.y + p.h + 4 }));
    const ok = (K: number, ox: number, oy: number) => {
      for (const [px, py] of pts) {
        const X = ox + K * px;
        const Y = oy + K * py;
        if (X < reg.l || X > reg.r || Y < reg.t || Y > reg.b) return false;
        for (const o of obst) if (X > o.l && X < o.r && Y > o.t && Y < o.b) return false;
      }
      return true;
    };
    let bl = Infinity;
    let br = -Infinity;
    let bt = Infinity;
    let bb = -Infinity;
    for (const [px, py] of pts) {
      bl = Math.min(bl, px);
      br = Math.max(br, px);
      bt = Math.min(bt, py);
      bb = Math.max(bb, py);
    }
    const mx = f.x + f.w / 2;
    const my = f.y + f.h / 2;
    let best: { K: number; cx: number; cy: number } | null = null;
    // from the biggest scale down; at each, the position nearest the middle of the free area
    for (let K = Math.min((reg.r - reg.l) / (br - bl), (reg.b - reg.t) / (bb - bt)) * 1.3; K > 0.3 && !best; K *= 0.985) {
      let d = Infinity;
      const gx = -K * ((bl + br) / 2) + mx;
      const gy = -K * ((bt + bb) / 2) + my;
      for (let dx = -240; dx <= 240; dx += 12)
        for (let dy = -160; dy <= 160; dy += 8) {
          const dd = dx * dx + dy * dy;
          if (dd < d && ok(K, gx + dx, gy + dy)) {
            d = dd;
            best = { K, cx: gx + dx, cy: gy + dy };
          }
        }
    }
    this.fitKey = key;
    this.fitVal = best;
    return best;
  }

  // ── projection: fixed isometric camera; world -> screen is one affine map ──
  private PX(x: number, y: number, z: number) {
    const R = this.R0;
    return x * (R[0] as number) + y * (R[1] as number) + z * (R[2] as number);
  }
  private PY(x: number, y: number, z: number) {
    const U = this.U0;
    return -(x * (U[0] as number) + y * (U[1] as number) + z * (U[2] as number));
  }
  private applyCam(): void {
    // the framed view, zoomed by the user about the frame's centre, then panned
    const f = this.framed();
    const u = this.user;
    this.K = f.K * u.k;
    this.cx = f.mx + u.k * (f.cx - f.mx) + u.dx;
    this.cy = f.my + u.k * (f.cy - f.my) + u.dy;
  }
  SX(x: number, y: number, z: number): number {
    return this.cx + this.K * this.PX(x, y, z);
  }
  SY(x: number, y: number, z: number): number {
    return this.cy + this.K * this.PY(x, y, z);
  }

  private img(n: string, L: number): HTMLImageElement | null {
    const k = `${L}:${n}`;
    let i = this.imgs.get(k);
    if (!i) {
      i = new Image();
      i.src = this.url(n, L);
      this.imgs.set(k, i);
    }
    return i.complete && i.naturalWidth ? i : null;
  }

  /** Draw a sprite from the smallest level with enough pixels; off-screen sprites cost nothing. */
  draw(n: string, fr: number, x: number, y: number, z: number, sc: number): boolean {
    const m1 = this.M1.img[n];
    if (!m1) return false;
    const q1 = (this.K * sc) / m1.S;
    const X = this.SX(x, y, z);
    const Y = this.SY(x, y, z);
    if (X - m1.ax * q1 > this.W || Y - m1.ay * q1 > this.H || X + (m1.w - m1.ax) * q1 < 0 || Y + (m1.h - m1.ay) * q1 < 0) return true;
    const need = q1 * this.BS;
    for (let L = need > 2.1 ? 4 : need > 1.05 ? 2 : 1; L >= 1; L >>= 1) {
      const m: SpriteMeta | undefined = this.o.sprites[L as 1 | 2 | 4]?.img[n];
      const im = m && this.img(n, L);
      if (!m || !im) continue;
      const q = (this.K * sc) / m.S;
      this.ctx.drawImage(im, fr * m.w, 0, m.w, m.h, X - m.ax * q, Y - m.ay * q, m.w * q, m.h * q);
      this.calls++;
      return true;
    }
    return false;
  }

  private placePlate(): void {
    const m = this.M1.img[this.o.layout.plate];
    if (!m) return;
    const q = this.K / m.S;
    this.plateEl.style.transform = `translate(${(this.SX(0, 0, 0) - m.ax * q).toFixed(2)}px,${(this.SY(0, 0, 0) - m.ay * q).toFixed(2)}px) scale(${q.toFixed(5)})`;
  }

  private placePins(): void {
    // zoomed out, a machine's sign is its name alone: its readings and runner names would pile up over the next ones
    const far = !!this.o.layout.bays && this.K < FAR_K;
    if (far !== this.root.classList.contains('tw-far')) {
      this.root.classList.toggle('tw-far', far);
      this.measure = true;
    }
    const fr = this.o.frame?.();
    // the legend is never wider than the free stage: a long one (English) wraps instead of running under a panel
    const wide = fr && !this.o.touch ? `${Math.floor(fr.w / this.ls)}px` : '';
    if (this.legendPin && this.legendPin.d.style.maxWidth !== wide) {
      this.legendPin.d.style.maxWidth = wide;
      this.measure = true;
    }
    if (this.measure) {
      for (const p of this.pins) {
        p.w = p.d.offsetWidth * (p.k === 'wk' ? 1 : this.ls);
        p.h = (p.d.offsetHeight + (p.k === 'beacon' ? 10 : 0)) * this.ls;
      }
      this.measure = false;
    }
    for (const p of this.pins) {
      p.sx = this.SX(p.x, p.y, p.z);
      p.sy = this.SY(p.x, p.y, p.z);
    }
    const keepBoxes = this.viewKeep();
    const panels = this.o.avoid?.() ?? [];
    const right = fr ? Math.min(this.W, fr.x + fr.w) : this.W;
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const hitAt = (x: number, y: number, w: number, h: number) => [...panels, ...placed].find((q) => x < q.x + q.w + 4 && x + w + 4 > q.x && y < q.y + q.h + 3 && y + h + 3 > q.y);
    // a worker's tag stays under its own feet, too narrow to meet the next one: no stacking
    for (const p of this.pins) {
      if (p.k !== 'wk' || !p.w) continue;
      p.cx = p.sx as number;
      p.ty = p.sy as number;
      p.d.style.setProperty('--ls', ((this.figureH() * FEET_W) / p.w).toFixed(4));
    }
    [...this.pins]
      .filter((p) => p.w && p.k !== 'wk')
      .sort((a, b) => a.pr - b.pr || (b.sy as number) - (a.sy as number))
      .forEach((p) => {
        // the legend is no label of a place: it stands in the lower left corner of the free stage, under the plant (REQ-660)
        if (p.k === 'legend' && fr && !this.o.touch) {
          p.d.style.setProperty('--ls', (this.stageFit() * TAG_SCALE).toFixed(3));
          p.cx = fr.x + p.w / 2;
          p.ty = fr.y + fr.h;
          p.gone = false;
          p.d.style.visibility = '';
          placed.push({ x: fr.x, y: p.ty - p.h, w: p.w, h: p.h });
          return;
        }
        // a label never leaves the stage sideways
        p.cx = Math.max(p.w / 2 + 4, Math.min(right - p.w / 2 - 4, (p.sx as number) - (p.left ? p.w / 2 + 8 : 0)));
        const x = p.cx - p.w * 0.5;
        const own = (p.sy as number) - (p.below ? 0 : p.centred ? p.h / 2 : p.h);
        let y = own;
        let n = 0;
        // a small chip that would cover another label is hidden, not moved (no stacked diagonal of chips); a
        // label whose point is off the stage (a zoomed view) is hidden, not piled up at the edge
        // a close-up keeps only the labels of its own zones, so the labels of the rest of the plant do not pile at its edges (REQ-305)
        const outZone = !!keepBoxes && p.k !== 'beacon' && p.k !== 'legend' && !keepBoxes.some((b) => p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]);
        const off = outZone || (p.sx as number) < -8 || (p.sx as number) > right + 8 || (p.sy as number) < 0 || (p.sy as number) > this.H + 30;
        const gone = off || ((!!p.drop || (!!this.o.touch && p.k !== 'beacon')) && !!hitAt(x, y, p.w, p.h));
        if (p.gone !== gone) {
          p.gone = gone;
          p.d.style.visibility = gone ? 'hidden' : '';
        }
        if (gone) {
          p.ty = p.sy as number;
          return;
        }
        // stack upwards over what is already there (a hanging label: downwards)
        for (let hit = hitAt(x, y, p.w, p.h); hit && n++ < 12; hit = hitAt(x, y, p.w, p.h)) y = p.below ? hit.y + hit.h + 4 : hit.y - p.h - 4;
        // pushed off the top of the stage: stack downwards from the anchor instead
        if (y < 0 || hitAt(x, y, p.w, p.h)) {
          y = own;
          n = 0;
          for (let hit = hitAt(x, y, p.w, p.h); hit && n++ < 12; hit = hitAt(x, y, p.w, p.h)) y = hit.y + hit.h + 4;
        }
        // still on a panel or off the bottom of the stage after stacking: nobody could read it, so it hides (the lowest priority went first)
        const stuck = y + p.h > this.H || panels.some((q) => x < q.x + q.w && x + p.w > q.x && y < q.y + q.h && y + p.h > q.y);
        if (stuck !== (p.gone === true)) {
          p.gone = stuck;
          p.d.style.visibility = stuck ? 'hidden' : '';
        }
        if (stuck) {
          p.ty = p.sy as number;
          return;
        }
        p.ty = y + p.h;
        placed.push({ x, y, w: p.w, h: p.h });
      });
    for (const p of this.pins) {
      p.d.style.left = `${(p.cx ?? (p.sx as number)).toFixed(1)}px`;
      p.d.style.top = `${(p.w ? (p.ty as number) : (p.sy as number)).toFixed(1)}px`;
    }
    this.pinsDirty = false;
  }

  /** Where items of a station queue: the n-th parcel stands n slots before the station on the route. */
  private slotD(li: number, s: number, k: number): number {
    const L = this.lines[li] as ResolvedLine;
    return (L.sd[s] ?? 0) - (L.stations[s]?.model ? 3.9 : 2.6) - k * 2.1;
  }

  private stationOf(station: string): [number, number] | undefined {
    const before = /^(?:([^/]+)\/)?before:(.+)$/.exec(station);
    if (before) {
      const t = this.stationKey.get(before[1] ? `${before[1]}/${before[2]}` : (before[2] as string));
      return t ? [t[0], Math.max(0, t[1] - 1)] : undefined;
    }
    // a step of the release stands on the road, whatever line's card it is
    return this.stationKey.get(station) ?? this.stationKey.get(`release/${station.slice(station.indexOf('/') + 1)}`);
  }

  /**
   * The cards a machine of the room works on now: which machine, what kind of job, and which in its row. The heavy bays
   * say it first, then the runners' racks, then the machine's own jobs.
   */
  private atMachines(input: WorldInput): Map<string, { host: string; kind: JobKind; k: number }> {
    const out = new Map<string, { host: string; kind: JobKind; k: number }>();
    const row = new Map<string, number>();
    const add = (card: string | undefined, host: string | undefined, kind: JobKind) => {
      if (!card || !host || out.has(card) || !this.docks.has(host)) return;
      const k = row.get(host) ?? 0;
      row.set(host, k + 1);
      out.set(card, { host, kind, k: Math.min(k, DOCK_ROW - 1) });
    };
    const hostOfSlot = (slot: number) => {
      const at = this.bays[slot - 1]?.at;
      return at && this.o.layout.bays?.find((b) => at[0] > b.box[0] && at[0] < b.box[2])?.id;
    };
    for (const j of input.heavy?.jobs ?? []) add(j.card, hostOfSlot(j.slot), j.kind);
    for (const r of input.racks ?? []) if (r.state === 'busy') add(r.card, r.host, r.job ?? 'unknown');
    for (const m of input.machines ?? []) for (const j of m.jobs ?? []) add(j.card, m.id, j.kind);
    return out;
  }

  /** New views arrived. Only what changed moves; a parcel that changed station rides the belt there. */
  update(input: WorldInput): void {
    this.says = input.stations;
    // stations that wait for a decision: their chip gets the amber outline
    const act = new Set<string>();
    for (const b of input.beacons) {
      const at = this.stationOf(b.station);
      if (at) act.add(`${at[0]}:${at[1]}`);
    }
    this.landed = input.landed ?? 0;
    const up = input.launch;
    // the first look joins a flight under way; later an id it did not know flies from the pad, unless the page slept through it
    if (up && up.id !== this.launchId && up.ago_s < (this.launchId === null ? FLIGHT_S : 600)) this.campus.launch(this.launchId === null ? up.ago_s : 0);
    if (up) this.launchId = up.id;
    // chips: the longest line carries the numbered journey; the other lines show a small coloured count
    const primary = this.primary();
    this.runStations.length = 0;
    this.stepState.clear();
    for (const [id, chip] of this.chips) {
      const [li, si] = this.stationKey.get(id) as [number, number];
      const s = input.stations[id] ?? (li === 0 ? input.stations[id.slice(id.indexOf('/') + 1)] : undefined);
      const L = this.lines[li] as ResolvedLine;
      const ghost = L.stations[si]?.ghost;
      // numbered on the route: the longest line's steps and the release road's; other lines show a small count
      const num = L.stations[si]?.n ?? (li === primary ? si + 1 : undefined);
      const mini = num === undefined;
      const none = mini && !s?.count && !s?.state;
      if (s?.state === 'running' && !L.stations[si]?.big) this.runStations.push(spot(L, si));
      if (L.stations[si]?.big) this.carried.set(id, s?.count ?? 0);
      if (L.stations[si]?.big?.k === 'yard') this.finished = s?.count ?? 0;
      if (L.road || L.stations[si]?.big) this.stepState.set(id, { ...(s?.state ? { state: s.state } : {}), off: !!(ghost || s?.off) });
      chip.drop = mini || !!(ghost || s?.off);
      // a step that says something of itself is named also when no card stands at it
      const zero = !mini && !ghost && !s?.off && s && s.moves === undefined && !s.tags &&s.count === 0 && (!s.state || s.state === 'done') && !s.alert && !s.bottleneck && !act.has(`${li}:${si}`);
      // a small chip that counts cards is placed before the empty steps: 22 merged cards do not hide behind a 0 (REQ-532)
      // where the release runs or stopped is named first when there is no room for every step
      if (L.road && this.o.touch) chip.pr = s?.state === 'running' || s?.state === 'failed' ? 1.4 : 2.5;
      if (!L.road) chip.pr = mini ? 3.1 : zero ? 3.2 : 3;
      const cls = `st${ghost || s?.off ? ' off' : ''}${mini ? ' mini' : ''}${zero ? ' zero' : ''}${act.has(`${li}:${si}`) ? ' act' : ''}${s?.state ? ` ${s.state}` : ''}${s?.bottleneck ? ' neck' : ''}${s?.tags?.length ? ' tagged' : ''}${s?.alert ? ` al-${s.alert}` : ''}`;
      if (chip.d.className !== cls) {
        // a chip with tags is two rows high: it hangs in front of its building and covers nothing behind it
        chip.stand ??= [chip.y, chip.z];
        chip.below = !!s?.tags?.length;
        [chip.y, chip.z] = chip.below ? [0, chip.stand[1] + 5] : chip.stand;
        chip.d.className = cls;
        this.measure = this.pinsDirty = true;
      }
      const html = s
        ? s.off || ghost
          ? `${num !== undefined ? `<em>${num}</em>` : ''}${esc(s.label)}<u>${esc(s.off ?? '')}</u>`
          : none
            ? ''
            : this.o.touch && L.road && s.state !== 'running' && s.state !== 'failed'
              ? `<em>${num ?? ''}</em>${s.count ? `<b>${s.count}</b>` : ''}` // a small screen has room for the names of the steps that matter now
              : `${num !== undefined ? `<em>${num}</em>` : `<i style="background:${L.css}"></i>`}${esc(s.label)}<b>${s.count === null ? '' : s.count}</b>${s.sub ? `<u>${esc(s.sub)}</u>` : ''}${s.tags?.length ? `<p>${s.tags.map((g) => `<u class="${g.state ?? ''}">${esc(g.text)}</u>`).join('')}</p>` : ''}`
        : '';
      if (chip.d.title !== (s?.title ?? '')) chip.d.title = s?.title ?? '';
      if (chip.d.innerHTML !== html) {
        chip.d.innerHTML = html;
        chip.d.style.display = html ? '' : 'none';
        this.measure = this.pinsDirty = true;
      }
    }
    // crates
    const max = this.o.maxCrates ?? 8;
    const per = new Map<string, number>();
    const keep = new Set<string>();
    const busy = new Set<string>();
    this.lineAct = this.lines.map((L) => (L.road ? L.stations.filter((st) => input.stations[`${L.id}/${st.id}`]?.state === 'running').length : 0));
    const running = this.atMachines(input);
    const docked = this.onDock;
    docked.clear();
    for (const [id, d] of this.docks) {
      const first = [...running.values()].find((r) => r.host === id);
      d.col = first && FX_COLOR[first.kind];
    }
    for (const it of input.items) {
      const at = this.stationOf(it.station);
      if (!at) continue;
      // a card whose tests or build run now: its parcel rides the belt to that machine and waits there
      const job = running.get(it.id);
      const dock = job && this.o.layout.bays?.find((b) => b.id === job.host)?.dock;
      const L = this.lines[at[0]] as ResolvedLine;
      const onDock = dock ? distAt(L, [dock[0] + (job as { k: number }).k * DOCK_GAP, 0, dock[2]]) : undefined;
      if (onDock !== undefined) {
        const p = along(L, onDock);
        docked.set(it.id, { x: p[0], y: p[1] + 0.9, z: p[2] });
      }
      if (it.holder === 'ai' || it.holder === 'machine') {
        this.lineAct[at[0]] = (this.lineAct[at[0]] ?? 0) + 1;
        busy.add(`${at[0]}:${at[1]}`);
      }
      const key = `${at[0]}:${at[1]}`;
      const k = per.get(key) ?? 0;
      // the parcel an AI works on is drawn also where the station has more than it shows
      if (onDock === undefined && k >= max && !input.workers?.some((w) => cardOf(w) === it.id)) continue;
      // one at a machine leaves no gap in its station's row
      if (onDock === undefined) per.set(key, k + 1);
      keep.add(it.id);
      const d = onDock ?? this.slotD(at[0], at[1], k);
      const dot = it.idle || !it.holder ? undefined : HOLDER_COLOR[it.holder];
      let c = this.crates.get(it.id);
      if (!c) {
        c = { id: it.id, li: at[0], s: at[1], d, e: this.ent((this.lines[at[0]] as ResolvedLine).crate ?? 'crate0', 0, 0, 0, PARCEL, { dyn: true, bias: 0.4, small: true }) };
        this.crates.set(it.id, c);
        this.setD(c, d);
      } else if (c.li !== at[0] || c.s !== at[1] || Math.abs(c.d - d) > 0.01) {
        if (c.li !== at[0]) {
          c.li = at[0];
          c.e.n = (this.lines[at[0]] as ResolvedLine).crate ?? 'crate0';
          this.setD(c, d);
        }
        else if (c.to !== d) Object.assign(c, { from: c.d, to: d, t: 0 });
        c.li = at[0];
        c.s = at[1];
      }
      // what the machines know of this card: its job's slot or rack, or its place in the queue
      const machine = [...(input.heavy?.jobs ?? []), ...(input.heavy?.waiting ?? []), ...(input.racks ?? [])].find((j) => j.card === it.id)?.tip;
      c.tip = it.tip && machine ? `${it.tip}\n${machine}` : it.tip;
      if (dot) c.e.dot = dot;
      else delete c.e.dot;
      if (it.alert) c.e.alert = ALERT_COLOR[it.alert];
      else delete c.e.alert;
    }
    // a station's machine runs only while someone works an item there (or its release step runs)
    for (const [k, e] of this.stationEnts) {
      const [li, si] = k.split(':').map(Number) as [number, number];
      const L = this.lines[li] as ResolvedLine;
      const s = input.stations[`${L.id}/${(L.stations[si] as { id: string }).id}`];
      e.still = s?.moves === undefined ? !busy.has(`${li}:${si}`) && s?.state !== 'running' : !s.moves;
    }
    for (const [id, c] of this.crates) {
      if (keep.has(id)) {
        delete c.gone;
        continue;
      }
      // a figure of this card still has it to take away, whether its AI ends now or runs on after the card is done
      if ([...this.figures.values()].some((f) => cardOf(f.w) === id && handles(f.w))) {
        c.gone = true;
        delete c.e.dot;
        delete c.e.alert;
        continue;
      }
      this.dropCrate(id);
    }
    // trucks on the release road: one drives to each running step (its bed carries the batch), one stands
    // before each failed step with its hazard lamp on; none when nothing moves on the road
    for (const t of this.trucks.splice(0)) this.ents.splice(this.ents.indexOf(t.e), 1);
    this.lines.forEach((L, li) => {
      if (!L.road) return;
      L.stations.forEach((st, si) => {
        const s = input.stations[`${L.id}/${st.id}`]?.state;
        if (s !== 'running' && s !== 'failed') return;
        const t: Truck = { e: this.ent('', 0, 0, 0, 1, { dyn: true }), li, si, bad: s === 'failed' };
        t.e.fn = () => this.drawTruck(t);
        this.trucks.push(t);
        this.placeTruck(t);
      });
    });
    // beacons
    const keepB = new Set<string>();
    for (const b of input.beacons) {
      const rel = b.station === 'release' ? this.o.layout.release : undefined;
      const at: [number, number] | undefined = rel ? [0, 0] : this.stationOf(b.station);
      if (!at) continue;
      keepB.add(b.key);
      const p = rel ?? spot(this.lines[at[0]] as ResolvedLine, at[1]);
      const html = `<span class="tag"><i>${b.n}</i>${esc(b.text)}</span>`;
      const have = this.beaconPins.get(b.key);
      if (have) {
        if (have.pin.d.innerHTML !== html) {
          have.pin.d.innerHTML = html;
          this.measure = this.pinsDirty = true;
        }
        continue;
      }
      const pin = this.pin('beacon', html, p[0], p[1] + (rel ? 11 : 14), p[2] - (rel ? 1 : 0), 1);
      this.press(pin.d, () => this.o.onBeacon?.(b.key));
      this.beaconPins.set(b.key, { pin, x: p[0], y: p[1] + 0.3, z: p[2], p: this.beaconPins.size * 0.37 });
    }
    for (const [key, b] of this.beaconPins) {
      if (keepB.has(key)) continue;
      this.unpin(b.pin);
      this.beaconPins.delete(key);
    }
    // floor signs and meeting room tags
    for (const [id, p] of this.zoneSigns) this.setPin(p, input.zones?.[id] ? `<i style="background:${this.zcol.get(id) ?? '#c3cbdc'}"></i>${esc(input.zones[id].label)}${input.zones[id].sub ? `<b>${esc(input.zones[id].sub as string)}</b>` : ''}` : '');
    if (this.gatePin) {
      const g = input.stations.release;
      const hot = input.beacons.some((b) => b.station === 'release');
      this.gatePin.d.classList.toggle('act', hot);
      this.setPin(this.gatePin, g ? esc(g.label) : '');
    }
    for (const [id, p] of this.meetPins) {
      const L = this.lines.find((x) => x.id === id);
      const m = input.meetings?.[id];
      this.setPin(p, m ? `${L && this.lines.length > 1 ? `<i style="background:${L.css}"></i>` : ''}${esc(m.label)}<b>${esc(m.sub)}</b>` : '');
    }
    // connected sites and services: one unit each on the platforms of the right-hand side. A site is a landmark
    // with its own tag; services are grouped by kind, one group per platform, with one card that lists them.
    if (this.o.layout.lots) this.updateLots(input);
    else {
      const eslots = this.o.layout.equipSlots ?? [];
      const eq = input.equipment ?? [];
      const used = new Set<number>();
      for (const q of eq) {
        const h = this.equip.get(q.id);
        if (h) used.add(h.slot);
      }
      const zonesOfSlots = [...new Set(eslots.map((s) => s.zone))];
      const freeIn = (zone: string) => eslots.map((s, k) => (s.zone === zone && !used.has(k) ? k : -1)).filter((k) => k >= 0);
      const groups = new Map<string, typeof eq>();
      for (const q of eq) if (!this.equip.has(q.id)) groups.set(q.kind === 'site' ? q.id : (q.group ?? q.id), [...(groups.get(q.kind === 'site' ? q.id : (q.group ?? q.id)) ?? []), q]);
      const ordered = [...groups.values()].sort((a, b) => Number(b[0]?.kind === 'site') - Number(a[0]?.kind === 'site') || b.length - a.length);
      for (const g of ordered) {
        const want = (g[0] as (typeof eq)[number]).zone;
        const cand = [...(want ? [want] : []), ...zonesOfSlots];
        const zone = cand.find((z) => freeIn(z).length >= g.length) ?? cand.find((z) => freeIn(z).length > 0);
        if (!zone) continue;
        const ks = freeIn(zone);
        g.forEach((q, i) => {
          const k = ks[i] ?? ks[ks.length - 1];
          if (k === undefined || used.has(k)) return;
          used.add(k);
          const at = (eslots[k] as { at: Vec3 }).at;
          const e = this.ent(q.model ?? 'machine', at[0], at[1], at[2], q.model?.startsWith('k-') ? 0.46 : q.model === 'rk-idle' ? 0.6 : 0.5, { dyn: true });
          this.equip.set(q.id, { e, slot: k, pin: q.kind === 'site' ? this.pin('mtag', '', at[0], at[1] + 4.6 * GROW, at[2], 4) : null });
        });
      }
      const keepE = new Set<string>();
      for (const q of eq) {
        keepE.add(q.id);
        const have = this.equip.get(q.id);
        if (!have) continue;
        have.e.n = q.state === 'bad' && !q.model?.startsWith('k-') ? 'machine0' : (q.model ?? 'machine');
        if (have.pin) {
          have.pin.d.className = `mtag ${q.state}${q.details?.length ? ' det' : ''}`;
          this.setPin(have.pin, eqHtml(q));
        }
      }
      for (const [id, q] of this.equip) {
        if (keepE.has(id)) continue;
        this.ents.splice(this.ents.indexOf(q.e), 1);
        if (q.pin) this.unpin(q.pin);
        this.equip.delete(id);
      }
      // one card per group of services, over its first unit
      const byGroup = new Map<string, typeof eq>();
      for (const q of eq) if (q.kind === 'service' && this.equip.has(q.id)) byGroup.set(q.group ?? q.id, [...(byGroup.get(q.group ?? q.id) ?? []), q]);
      for (const [name, list] of byGroup) {
        // the card stands on the floor in front of its units, so it hides none of them
        const last = list.map((q) => this.equip.get(q.id) as { slot: number }).sort((x, y) => y.slot - x.slot)[0] as { slot: number };
        const at = (eslots[last.slot] as { at: Vec3 }).at;
        let p = this.groupPins.get(name);
        if (!p) this.groupPins.set(name, (p = this.pin('grp', '', at[0], 0.6, at[2] + 4.6, 4)));
        Object.assign(p, { x: at[0], y: 0.6, z: at[2] + 4.6 });
        this.setPin(p, `<strong>${esc(name)}</strong>${list.map((q) => `<div class="${q.state}"><i>${GLYPH[q.state]}</i>${esc(q.label)}</div>`).join('')}`);
      }
      for (const [name, p] of this.groupPins) {
        if (byGroup.has(name)) continue;
        this.unpin(p);
        this.groupPins.delete(name);
      }
    }
    // the machine room: each machine on its own platform, its name on the sign at the back of it; a layout with
    // slots instead takes them in order and counts the rest on the last one
    const bays = this.o.layout.bays;
    const slots = this.o.layout.machineSlots ?? [];
    const sc = this.o.layout.machineScale ?? 0.7;
    const want = (input.machines ?? []).filter((m, i) => (bays ? bays.some((b) => b.id === m.id) : i < slots.length));
    const extra = (input.machines ?? []).length - want.length;
    const keepM = new Set<string>();
    want.forEach((m, i) => {
      const bay = bays?.find((b) => b.id === m.id);
      const at = bay ? bay.machine : (slots[i] as Vec3);
      // a platform's sign stands along its back edge: behind the machines, clear of the belt
      const sign: Vec3 = !bay ? [at[0], at[1] + 7.5 * sc, at[2]] : [(bay.box[0] + bay.box[2]) / 2, 6 * GROW, bay.box[1] + 0.6];
      keepM.add(m.id);
      let have = this.machines.get(m.id);
      if (!have) {
        have = { e: this.ent('machine', at[0], at[1], at[2], sc), pin: this.pin(bay ? 'mtag bay' : 'mtag', '', sign[0], sign[1], sign[2], bay ? 2 : 4) };
        const [id, runnersOnly] = [m.id, m.runnersOnly];
        this.press(have.pin.d, () => (runnersOnly ? this.o.onRack?.(id) : this.o.onMachine?.(id)));
        this.machines.set(m.id, have);
      }
      Object.assign(have.e, { x: at[0], y: at[1], z: at[2], n: m.state === 'bad' ? 'machine0' : 'machine' });
      Object.assign(have.pin, { x: sign[0], y: sign[1], z: sign[2] });
      have.pin.d.className = `mtag ${bay ? 'bay ' : ''}${m.state}${m.alert ? ` al-${m.alert}` : ''}`;
      if (bay) have.pin.d.style.borderTopColor = HOST_COL[bays!.indexOf(bay) % HOST_COL.length] as string;
      if (m.alert) have.e.alert = ALERT_COLOR[m.alert];
      else delete have.e.alert;
      this.setPin(have.pin, `<i>${GLYPH[m.state]}</i>${esc(m.label)}<b>${m.text.split(' · ').map((x) => `<span>${esc(x)}</span>`).join(' · ')}</b>${m.runs ? `<p>${m.runs.split(' · ').map((x) => `<span>${esc(x)}</span>`).join(' · ')}</p>` : ''}${!bays && i === want.length - 1 && extra > 0 ? `<u>+${extra}</u>` : ''}`);
    });
    for (const [id, m] of this.machines) {
      if (keepM.has(id)) continue;
      this.ents.splice(this.ents.indexOf(m.e), 1);
      this.unpin(m.pin);
      this.machines.delete(id);
    }
    // runner racks on the platform of their machine, each with its name: busy ones run their fans and get a ring
    const keepR = new Set<string>();
    const onBay = new Map<string, number>();
    for (const r of input.racks ?? []) {
      const i = onBay.get(r.host) ?? 0;
      onBay.set(r.host, i + 1);
      const at = bays?.find((b) => b.id === r.host)?.racks[i];
      if (!at) continue;
      // racks stand closer than their names are long: every second name is over its rack, the others hang in front,
      // under the job's badge
      const below = i % 2 === 0;
      const [ty, tz] = below ? [0.9, at[2] + 2.2 * GROW] : [4.6 * GROW, at[2]];
      keepR.add(r.id);
      const n = r.state === 'busy' ? 'rk-on' : r.state === 'idle' ? 'rk-idle' : 'rk-off';
      let have = this.racks.get(r.id);
      if (!have) {
        have = { e: this.ent(n, at[0], at[1], at[2], this.o.layout.rackScale ?? 0.62), busy: false, pin: this.pin('rn', '', at[0], ty, tz, 6) };
        have.pin.drop = true;
        const host = r.host;
        this.press(have.pin.d, () => this.o.onRack?.(host));
        this.racks.set(r.id, have);
      }
      Object.assign(have.e, { n, x: at[0], y: at[1], z: at[2] });
      Object.assign(have.pin, { x: at[0], y: ty, z: tz, below });
      have.e.dot = r.state === 'busy' ? '#2f62e0' : r.state === 'idle' ? '#35d0a2' : undefined;
      have.e.blink = r.state === 'busy';
      have.e.dotY = 4.6 * (this.o.layout.rackScale ?? 0.62);
      have.busy = r.state === 'busy';
      have.pin.d.className = `rn ${r.state}`;
      this.setPin(have.pin, esc(r.name ?? r.id));
    }
    for (const [id, r] of this.racks) {
      if (keepR.has(id)) continue;
      this.ents.splice(this.ents.indexOf(r.e), 1);
      this.unpin(r.pin);
      this.racks.delete(id);
    }
    this.updateWest(input);
    if (this.waitPin) this.setPin(this.waitPin, esc(input.waitBay ?? ''));
    this.updateFigures(input, running);
    this.room.update(
      input,
      new Map([...this.machines].map(([id, m]) => [id, m.e])),
      new Map([...this.racks].map(([id, r]) => [id, r.e])),
      this.bays.map((b) => b.at),
      (card) => docked.get(card) ?? this.crates.get(card)?.e,
      !!this.o.layout.bays,
      this.o.layout.waitBay,
    );
    // idle is still: a cabinet's picture moves only while something runs on it
    for (const m of input.machines ?? []) {
      const e = this.machines.get(m.id)?.e;
      if (e) e.still = !m.jobs?.length && !m.ai && (m.cpu ?? 0) < 10;
    }
    for (const r of input.racks ?? []) {
      const e = this.racks.get(r.id)?.e;
      if (e) e.still = r.state !== 'busy';
    }
  }

  /** The line whose chips carry the step numbers: the one with the most stations (the first on a tie). */
  private primary(): number {
    let best = 0;
    this.lines.forEach((L, i) => {
      if (L.stations.length > (this.lines[best] as ResolvedLine).stations.length) best = i;
    });
    return best;
  }

  /** Heavy bays, the gate's batch tray and the line signs. */
  private updateWest(input: WorldInput): void {
    // heavy bays: the first `used` are lit; the queue waits on the tag
    const h = input.heavy;
    this.bayUsed = h ? h.used : 0;
    this.baySlots = new Set((h?.jobs ?? []).map((j) => j.slot));
    if (this.heavyPin) {
      this.heavyPin.d.className = `mtag heavy${this.heavyPin.below ? ' list' : ''}${h && h.queued ? ' warn' : ''}`;
      // the jobs one by one, in words: under the pictures on the floor there is room for their cards only
      const jobs = this.heavyPin.below &&h?.jobs?.length ? `<ol>${[...h.jobs].sort((a, b) => a.slot - b.slot).map((j) => `<li><s style="background:${FX_COLOR[j.kind]}"></s>${esc([input.fxWords?.[j.kind] ?? j.kind, j.card].filter(Boolean).join(' '))}</li>`).join('')}</ol>` : '';
      this.setPin(this.heavyPin, h ? `<i></i>${esc(h.label)}<b>${h.used} / ${h.total}</b>${h.queued ? `<u>${esc(h.queue)}</u>` : ''}${jobs}` : '');
    }
    this.gateHot = input.beacons.some((b) => b.station === 'release');
    this.pallet.forEach((e, i) => (e.hide = i >= (input.waiting ?? 0)));
    this.batchN = input.tray ? input.tray.batch.length : 0;
    this.batchOk = input.tray ? input.tray.batch.filter((b) => b.ok).length : 0;
    if (this.cagePin && this.cagePin.d.classList.contains('quiet') === !!input.cage?.waits) {
      this.cagePin.d.classList.toggle('quiet', !input.cage?.waits);
      this.measure = this.pinsDirty = true;
    }
    if (this.cagePin) this.setPin(this.cagePin, input.cage ? `<p>${esc(input.cage.label)}${input.cage.since ? `<b>${esc(input.cage.since)}</b>` : ''}</p>${input.cage.sub ? `<small>${esc(input.cage.sub)}</small>` : ''}` : '');
    this.phoneN = input.phoneCage?.n ?? 0;
    if (this.phonePin) this.setPin(this.phonePin, input.phoneCage ? `<p>${esc(input.phoneCage.label)}${input.phoneCage.since ? `<b>${esc(input.phoneCage.since)}</b>` : ''}</p>` : '');
    if (this.trayPin) {
      const t = input.tray;
      this.setPin(
        this.trayPin,
        t && (t.batch.length || t.outside.length)
          ? `<strong>${esc(t.title)}</strong>${[
              [t.okLabel ?? '', t.batch.filter((b) => b.ok), 'ok'],
              [t.todoLabel ?? '', t.batch.filter((b) => !b.ok), ''],
              [t.outsideLabel, t.outside, 'out'],
            ]
              .filter(([, xs]) => (xs as unknown[]).length)
              .map(([label, xs, c]) => `<p class="${c}"><em>${esc(label as string)}</em><span>${(xs as { key: string }[]).slice(0, TRAY_MAX).map((b) => `<span class="${c}">${c === 'ok' ? '<i>✓</i>' : ''}${esc(b.key)}</span>`).join('')}${(xs as unknown[]).length > TRAY_MAX ? `<span class="more">+${(xs as unknown[]).length - TRAY_MAX}</span>` : ''}</span></p>`)
              .join('')}`
          : '',
      );
    }
    if (this.legendPin) {
      const g = input.legend;
      this.setPin(
        this.legendPin,
        g
          ? `<div><em>${esc(g.lampsLabel)}</em>${g.lamps.map((h) => `<span data-lamp="${esc(h.key)}" role="button" tabindex="0"><i style="background:${esc(h.color)}"></i>${esc(h.label)}${h.n === undefined ? '' : `<b>${h.n}</b>`}</span>`).join('')}${g.racks.length ? `<span class="lg-racks"><em class="sep">${esc(g.racksLabel)}</em>${g.racks.map((r) => `<span><i class="${r.blink ? 'lg-blink' : ''}" style="background:${esc(r.color)}"></i>${esc(r.label)}</span>`).join('')}</span>` : ''}</div>${g.jobs?.length ? `<div data-testid="jobs-row"><em>${esc(g.jobsLabel ?? '')}</em>${g.jobs.map((j) => `<span data-job="${j.kind}"><i style="background:${FX_COLOR[j.kind]}"></i>${esc(j.label)}</span>`).join('')}</div>` : ''}${g.places.length ? `<div data-testid="places-row"><em>${esc(g.placesLabel)}</em>${g.places.map((q) => `<span data-place="${esc(q.id)}" data-on="${q.on ? '1' : '0'}"${q.on ? '' : ` title="${esc(q.off)}" style="opacity:.55"`}><i style="background:${esc(q.color)}"></i>${esc(q.label)}</span>`).join('')}</div>` : ''}`
          : '',
      );
    }
    for (const p of this.signPins.values()) {
      const id = p.d.dataset.line as string;
      const L = this.lines.find((x) => x.id === id);
      const sg = input.lineSigns?.[id];
      this.setPin(p, sg ? `<i style="background:${L?.css ?? '#8892a8'}"></i>${esc(sg.label)}${sg.sub ? `<b>${esc(sg.sub)}</b>` : ''}` : '');
    }
  }

  /**
   * Sites and services on the yard's lots: a site in its house, production in the production hall, one building per
   * group of services (the biggest group first). A lot with no fact stays empty floor.
   */
  private updateLots(input: WorldInput): void {
    const lots = this.o.layout.lots ?? [];
    const eq = input.equipment ?? [];
    const used = new Set<number>();
    const take = (id: string) => {
      const k = lots.findIndex((l, i) => l.id === id && !used.has(i));
      if (k >= 0) used.add(k);
      return k;
    };
    const want = new Map<string, { kind: Fac['kind']; units: string[]; lot: number; html: string; cls: string }>();
    for (const q of eq.filter((x) => x.kind === 'site')) {
      let k = take(q.zone === 'release' ? 'site:prod' : 'site:staging');
      if (k < 0) k = take('svc');
      if (k < 0) continue;
      want.set(q.id, { kind: 'site', units: [q.state], lot: k, cls: `mtag ${q.state}${q.details?.length ? ' det' : ''}${q.zone === 'release' ? '' : ' read'}`, html: eqHtml(q) });
    }
    const groups = new Map<string, typeof eq>();
    for (const q of eq) if (q.kind === 'service') groups.set(q.group ?? q.id, [...(groups.get(q.group ?? q.id) ?? []), q]);
    for (const [name, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      const k = take('svc');
      if (k < 0) break;
      const m = list[0]?.model ?? '';
      const kind: Fac['kind'] = m === 'rk-idle' ? 'store' : m === 'k-lens' ? 'tower' : 'office';
      const dots = list.map((q) => `<i class="${q.state}" title="${esc(q.label)}"></i>`).join('');
      want.set(`grp:${name}`, { kind, units: list.map((q) => q.state), lot: k, cls: 'tw-svc', html: `${esc(name)}<span>${dots}</span><b>${list.length}</b>` });
    }
    for (const [id, f] of this.facs) {
      const w = want.get(id);
      if (w && w.lot === f.lot && w.kind === f.kind) continue;
      this.ents.splice(this.ents.indexOf(f.e), 1);
      if (f.pin) this.unpin(f.pin);
      this.facs.delete(id);
    }
    this.prodSite = undefined;
    for (const [id, w] of want) {
      const b = (lots[w.lot] as { box: Box4 }).box;
      const shared = this.bigBoxes.has(b.join(','));
      if (shared && w.kind === 'site') this.prodSite = w.units[0];
      let f = this.facs.get(id);
      if (!f) {
        const e = this.ent('', (b[0] + b[2]) / 2, 0, (b[1] + b[3]) / 2, 1);
        const top = shared ? 12 : w.kind === 'tower' ? 12.5 : w.kind === 'office' ? 7.5 : 6.5;
        // a hall of the release road grows about the road
        const road = shared ? this.lines.find((l) => l.road)?.stations[0]?.at[2] : undefined;
        const zm = (b[1] + b[3]) / 2;
        f = { lot: w.lot, kind: w.kind, units: w.units, e, pin: w.html ? this.pin(w.cls, '', (b[0] + b[2]) / 2, top * GROW, road === undefined ? zm : road + GROW * (zm - road), 4) : null };
        const ff = f;
        if (!shared) e.fn = () => this.facility(ff, b);
        this.facs.set(id, f);
      }
      f.units = w.units;
      if (f.pin) {
        if (f.pin.d.className !== w.cls) {
          f.pin.d.className = w.cls;
          this.measure = this.pinsDirty = true;
        }
        this.setPin(f.pin, w.html);
      }
    }
  }

  /** A building: plinth, walls, a flat roof with a rim and a unit; windows on the front face, one per entry of `win` (its colour). */
  house(b: Box4, h: number, o: { wall?: string; roof?: string; win?: string[]; rows?: number; lamp?: string; door?: string; unit?: boolean; /** height of a roof drawn on top (gable, arch, sawtooth): it lengthens the shadow */ rise?: number }): void {
    const c = this.ctx;
    const [x0, z0, x1, z1] = b;
    const y0 = 0.6;
    const y1 = y0 + h;
    // soft cast shadow and a contact band on the yard floor, then the plinth
    this.softShadow(x0 - 0.35, z0 - 0.35, x1 + 0.35, z1 + 0.35, h + (o.rise ?? 0), y0 - 0.09, 1.3);
    this.prism(x0 - 0.35, z0 - 0.35, x1 + 0.35, z1 + 0.35, y0 - 0.1, y0 + 0.3, '#d3dae9');
    const wall = o.wall ?? '#e6ebf4';
    this.prism(x0, z0, x1, z1, y0 + 0.3, y1, o.roof ?? '#f5f7fc', undefined, World.mix(wall, -0.18), wall);
    this.finish(x0, z0, x1, z1, y0 + 0.3, y1);
    // side windows: a dark glass band on the +x face
    c.fillStyle = 'rgba(70,92,140,.55)';
    this.poly([[x1 + 0.01, y0 + h * 0.45, z0 + 0.8], [x1 + 0.01, y0 + h * 0.45, z1 - 0.8], [x1 + 0.01, y0 + h * 0.7, z1 - 0.8], [x1 + 0.01, y0 + h * 0.7, z0 + 0.8]]);
    c.fill();
    const win = o.win ?? [];
    const rows = o.rows ?? 1;
    const z = z1 + 0.02;
    if (win.length) {
      const pad = 0.7;
      const w = (x1 - x0 - pad * 2) / win.length;
      for (let r = 0; r < rows; r++) {
        const ya = y0 + 0.3 + (h - 0.3) * (rows === 1 ? 0.32 : 0.2 + r * 0.42);
        const yb = ya + (h - 0.3) * (rows === 1 ? 0.42 : 0.28);
        win.forEach((col, i) => {
          const wa = x0 + pad + i * w + Math.min(0.25, w * 0.12);
          const wb = wa + w - Math.min(0.5, w * 0.24);
          c.fillStyle = col;
          this.poly([[wa, ya, z], [wb, ya, z], [wb, yb, z], [wa, yb, z]]);
          c.fill();
          c.fillStyle = 'rgba(255,255,255,.45)';
          this.poly([[wa, yb - (yb - ya) * 0.18, z], [wb, yb - (yb - ya) * 0.18, z], [wb, yb, z], [wa, yb, z]]);
          c.fill();
        });
      }
    }
    if (o.door) {
      const m = (x0 + x1) / 2;
      const dw = Math.min(2.4, (x1 - x0) * 0.25);
      c.fillStyle = o.door;
      this.poly([[m - dw / 2, y0 + 0.3, z], [m + dw / 2, y0 + 0.3, z], [m + dw / 2, y0 + 0.3 + h * 0.6, z], [m - dw / 2, y0 + 0.3 + h * 0.6, z]]);
      c.fill();
    }
    c.strokeStyle = 'rgba(120,136,170,.55)';
    c.lineWidth = Math.max(1, 0.08 * this.K);
    this.poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]);
    c.stroke();
    if (o.unit !== false) {
      const ux = x0 + (x1 - x0) * 0.28;
      const uz = z0 + (z1 - z0) * 0.4;
      this.prism(ux - 1, uz - 0.8, ux + 1, uz + 0.8, y1, y1 + 0.9, '#dfe5f0');
      c.fillStyle = 'rgba(60,72,100,.35)';
      for (let k = 0; k < 3; k++) {
        const xx = ux - 0.7 + k * 0.6;
        this.poly([[xx, y1 + 0.2, uz + 0.81], [xx + 0.35, y1 + 0.2, uz + 0.81], [xx + 0.35, y1 + 0.7, uz + 0.81], [xx, y1 + 0.7, uz + 0.81]]);
        c.fill();
      }
    }
    if (o.lamp) this.lamp(x1 - 1, y1, z0 + 1, o.lamp);
  }

  /** A mast with a lit tip in a state colour. */
  lamp(x: number, y: number, z: number, col: string, h = 2.2): void {
    const c = this.ctx;
    this.prism(x - 0.12, z - 0.12, x + 0.12, z + 0.12, y, y + h, '#cfd7e6');
    this.prism(x - 0.3, z - 0.3, x + 0.3, z + 0.3, y + h, y + h + 0.5, col, col);
    c.globalAlpha = 0.3;
    c.fillStyle = col;
    c.beginPath();
    c.arc(this.SX(x, y + h + 0.25, z), this.SY(x, y + h + 0.25, z), 1.1 * this.K, 0, 6.2832);
    c.fill();
    c.globalAlpha = 1;
  }

  /** A gable roof along x over a box: two slopes and the front gable. */
  gable(b: Box4, y: number, rise: number, roof: string): void {
    const c = this.ctx;
    const [x0, z0, x1, z1] = b;
    const zm = (z0 + z1) / 2;
    c.fillStyle = World.mix(roof, -0.2);
    this.poly([[x0, y, z0], [x1, y, z0], [x1, y + rise, zm], [x0, y + rise, zm]]);
    c.fill();
    c.fillStyle = roof;
    this.poly([[x0, y + rise, zm], [x1, y + rise, zm], [x1, y, z1], [x0, y, z1]]);
    c.fill();
    c.fillStyle = World.mix(roof, -0.32);
    this.poly([[x1, y, z0], [x1, y, z1], [x1, y + rise, zm]]);
    c.fill();
    c.strokeStyle = 'rgba(80,96,130,.35)';
    c.lineWidth = Math.max(1, 0.06 * this.K);
    for (let x = x0 + 1; x < x1; x += 1.1) {
      c.beginPath();
      c.moveTo(this.SX(x, y + rise, zm), this.SY(x, y + rise, zm));
      c.lineTo(this.SX(x, y, z1), this.SY(x, y, z1));
      c.stroke();
    }
  }

  /** A building on a yard lot. */
  private facility(f: Fac, b: Box4): void {
    const c = this.ctx;
    const [x0, z0, x1, z1] = b;
    const u = f.units.map((s) => STATE_COL[s] ?? STATE_COL.idle) as string[];
    if (f.kind === 'site') {
      // a site: a glass-fronted block, the glass lit in the site's state, a dish on the roof
      this.house(b, 5.2, { win: [u[0] ?? '#9aa3b5', u[0] ?? '#9aa3b5', u[0] ?? '#9aa3b5'], lamp: u[0], door: '#3a4762' });
      this.tank({ k: 'tank', x: x0 + 1.8, z: z1 - 1.8, r: 0.9, h: 6.6, top: '#eef1f8', band: u[0] as string });
    } else if (f.kind === 'store') {
      // storage and backups: a warehouse with one roll-up door per store, its lamp in the store's state
      const h = 3.6;
      this.house(b, h, { unit: false, rise: 1.6 });
      this.gable(b, 0.6 + h, 1.6, '#dfe5f0');
      const n = Math.max(1, u.length);
      const w = (x1 - x0 - 1.2) / n;
      u.forEach((col, i) => {
        const a = x0 + 0.6 + i * w + 0.3;
        const d = a + w - 0.6;
        c.fillStyle = '#9aa6bf';
        this.poly([[a, 0.9, z1 + 0.02], [d, 0.9, z1 + 0.02], [d, 3.2, z1 + 0.02], [a, 3.2, z1 + 0.02]]);
        c.fill();
        c.strokeStyle = 'rgba(255,255,255,.5)';
        c.lineWidth = Math.max(1, 0.05 * this.K);
        for (let y = 1.2; y < 3.2; y += 0.35) {
          c.beginPath();
          c.moveTo(this.SX(a, y, z1 + 0.03), this.SY(a, y, z1 + 0.03));
          c.lineTo(this.SX(d, y, z1 + 0.03), this.SY(d, y, z1 + 0.03));
          c.stroke();
        }
        this.prism(a + (d - a) / 2 - 0.3, z1 + 0.05, a + (d - a) / 2 + 0.3, z1 + 0.35, 3.5, 3.9, col, col);
      });
    } else if (f.kind === 'tower') {
      // checks: a low block and a mast with one lit ring per check
      this.house([x0, z0 + 2, x1 - 3.4, z1], 3, { win: u.length ? u : ['#9aa3b5'] });
      const tx = x1 - 1.7;
      const tz = (z0 + z1) / 2;
      this.softShadow(tx - 0.6, tz - 0.6, tx + 0.6, tz + 0.6, 10.5, 0.51, 1.1);
      this.prism(tx - 0.6, tz - 0.6, tx + 0.6, tz + 0.6, 0.6, 10.5, '#e3e9f3', undefined, '#b9c3d8', '#d2dae9');
      this.finish(tx - 0.6, tz - 0.6, tx + 0.6, tz + 0.6, 0.6, 10.5);
      u.forEach((col, i) => this.prism(tx - 0.75, tz - 0.75, tx + 0.75, tz + 0.75, 4.5 + i * 1.6, 5.1 + i * 1.6, col, col));
      this.lamp(tx, 10.5, tz, u.some((x) => x === STATE_COL.bad) ? (STATE_COL.bad as string) : '#46d6f0', 1.2);
    } else {
      // balances, quotas, other services: an office block, two rows of windows lit in each service's state
      this.house(b, 6, { win: u.length ? u : ['#9aa3b5'], rows: 2, lamp: u.some((x) => x === STATE_COL.bad) ? STATE_COL.bad : undefined });
    }
  }

  /** The gatehouse of the release gate: lit amber while a release waits for you. */
  private gatehouse(b: Box4): void {
    const hot = this.gateHot;
    this.house(b, 3.6, { win: [hot ? '#f59a23' : '#c9d3e6', hot ? '#f59a23' : '#c9d3e6'], unit: false, roof: hot ? '#fff1dc' : '#f5f7fc', lamp: hot ? '#f59a23' : '#9aa3b5' });
  }

  /** A truck on the road heading along x or z; `loads` crates on its bed; a red hazard lamp when its step failed. */
  private truck(x: number, z: number, alongX: boolean, sg: number, loads: number, bad: boolean): void {
    const box = (a0: number, a1: number, w: number, y0: number, y1: number, top: string, glow?: string) => {
      const [p, q] = [Math.min(a0, a1), Math.max(a0, a1)];
      if (alongX) this.prism(x + p, z - w, x + q, z + w, y0, y1, top, glow);
      else this.prism(x - w, z + p, x + w, z + q, y0, y1, top, glow);
    };
    const c = this.ctx;
    c.fillStyle = 'rgba(20,30,60,.22)';
    if (alongX) this.poly([[x - 2.3, 1.02, z - 0.7], [x + 2.6, 1.02, z - 0.7], [x + 2.6, 1.02, z + 1.4], [x - 2.3, 1.02, z + 1.4]]);
    else this.poly([[x - 0.7, 1.02, z - 2.3], [x + 1.4, 1.02, z - 2.3], [x + 1.4, 1.02, z + 2.6], [x - 0.7, 1.02, z + 2.6]]);
    c.fill();
    for (const a of [-1.5, 1.4]) box(sg * a - 0.35, sg * a + 0.35, 0.95, 1.05, 1.6, '#232a3d');
    box(-2.2 * sg, 1.1 * sg, 0.85, 1.45, 1.85, '#5b6478');
    box(1.1 * sg, 2.3 * sg, 0.85, 1.45, 3.1, '#ff6a1f', '#ffd2b8');
    box(1.95 * sg, 2.3 * sg, 0.7, 2.3, 2.95, '#2b3a5c');
    for (let i = 0; i < Math.min(3, loads); i++) box((-1.9 + i * 1) * sg, (-1.05 + i * 1) * sg, 0.6, 1.85, 2.6, ['#d9a520', '#c98a3a', '#e0b54a'][i] as string);
    if (bad) {
      const [lx, lz] = alongX ? [x + 1.7 * sg, z] : [x, z + 1.7 * sg];
      this.prism(lx - 0.25, lz - 0.25, lx + 0.25, lz + 0.25, 3.1, 3.5, '#e5484d', '#e5484d');
    }
  }

  /** Where a truck is now: driving from the gate to its running step, again and again; parked when failed or motion is reduced. */
  private placeTruck(t: Truck): void {
    const L = this.lines[t.li] as ResolvedLine;
    const d1 = (L.sd[t.si] ?? 0) - 3.6;
    // the batch rides from the gate: the whole road up to the running step
    const d0 = 0;
    let d = d1;
    if (!t.bad && !this.reduce) {
      const T = Math.max(2, (d1 - d0) / 6);
      const u = (this.t + t.si * 1.3) % (T + 1.8);
      const f = Math.min(1, u / T);
      d = d0 + (d1 - d0) * (f < 0.5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2);
    }
    const p = along(L, d);
    const q = along(L, d + 0.3);
    t.e.x = p[0];
    t.e.z = p[2];
    t.hx = q[0] - p[0];
    t.hz = q[2] - p[2];
  }

  private drawTruck(t: Truck): void {
    const ax = Math.abs(t.hx ?? 1) >= Math.abs(t.hz ?? 0);
    this.truck(t.e.x, t.e.z, ax, (ax ? (t.hx ?? 1) : (t.hz ?? 1)) >= 0 ? 1 : -1, this.batchN, t.bad);
  }

  /** The marked plot beside the machines: a tinted floor with a dashed edge. */
  private drawWaitBay(): void {
    const b = this.o.layout.waitBay;
    if (!b) return;
    const c = this.ctx;
    const [x0, z0, x1, z1] = b;
    const y = this.floorAt((x0 + x1) / 2, (z0 + z1) / 2) + 0.03;
    this.poly([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]);
    c.fillStyle = 'rgba(47,111,228,.12)';
    c.fill();
    c.strokeStyle = 'rgba(47,111,228,.75)';
    c.lineWidth = Math.max(1, 0.12 * this.K);
    c.setLineDash([0.7 * this.K, 0.4 * this.K]);
    c.stroke();
    c.setLineDash([]);
  }

  /** One heavy-job bay: a parking space dashed on the floor, filled blue while its slot is taken. */
  private bay(at: Vec3, lit: boolean): void {
    const c = this.ctx;
    const h = this.o.layout.heavySlots ?? [];
    // the cell of the grid, from the spacing of the slots; a single row has no depth to measure
    // capped: with one slot to a platform the next slot is a whole platform away
    const w = Math.min(7.5, h.length > 1 ? Math.abs((h[1] as Vec3)[0] - (h[0] as Vec3)[0]) : 4) * 0.82;
    const next = h.find((p) => p[2] !== (h[0] as Vec3)[2]);
    const d = (next ? Math.abs(next[2] - (h[0] as Vec3)[2]) : 5) * 0.82;
    // on a platform every bay is one size; the plate's small plant takes it from the spacing of its slots
    const [wide, deep] = this.o.layout.bays ? SLOT : [w, d];
    const [x0, x1, z0, z1, y] = [at[0] - wide / 2, at[0] + wide / 2, at[2] - deep / 2, at[2] + deep / 2, at[1] + 0.6];
    this.poly([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]);
    c.fillStyle = lit ? 'rgba(47,98,224,.22)' : 'rgba(255,255,255,.28)';
    c.fill();
    c.strokeStyle = lit ? '#2f62e0' : '#8d9ab8';
    c.lineWidth = Math.max(1, 0.18 * this.K);
    c.setLineDash([0.9 * this.K, 0.6 * this.K]);
    c.stroke();
    c.setLineDash([]);
  }

  /** Scenery that stands up (tanks, posts, raised bars) is depth-sorted with the sprites; flat floor-level blocks and walls are drawn with the floor. */
  private scenery(sc: Scenery): void {
    if (sc.k === 'glass') return void this.ent('meeting0', sc.x, this.floorAt(sc.x, sc.z) + 0.02, sc.z, sc.sc);
    if (sc.k === 'wall' || (sc.k === 'box' && !sc.y0 && sc.h <= 0.3)) return;
    const [cx, cz] = sc.k === 'box' ? [(sc.x0 + sc.x1) / 2, (sc.z0 + sc.z1) / 2] : sc.k === 'pipe' ? [(sc.x0 + sc.x1) / 2, sc.z] : [sc.x, sc.z];
    const e = this.ent('', cx, 0, cz, 1);
    e.fn = () => {
      const c = this.ctx;
      if ('ghost' in sc && sc.ghost) c.globalAlpha = 0.38;
      if (sc.k === 'box') {
        this.prism(sc.x0, sc.z0, sc.x1, sc.z1, sc.y0 ?? 0, (sc.y0 ?? 0) + sc.h, sc.top, sc.glow);
        if (sc.h > 0.3) this.finish(sc.x0, sc.z0, sc.x1, sc.z1, Math.max(sc.y0 ?? 0, this.floorAt(cx, cz)), (sc.y0 ?? 0) + sc.h);
      }
      else if (sc.k === 'tank') {
        this.tank(sc);
        this.finishTank(sc);
      } else if (sc.k === 'stack') this.stack(sc.x, sc.z, sc.r, sc.h, sc.ph);
      else if (sc.k === 'pipe') this.pipe(sc.x0, sc.z, sc.x1, sc.z, this.floorAt(cx, cz) + 1, 0.3);
      else if (sc.k === 'post') {
        this.prism(sc.x - 0.18, sc.z - 0.18, sc.x + 0.18, sc.z + 0.18, 0, sc.h, '#dfe6f3');
        this.prism(sc.x - 0.3, sc.z - 0.3, sc.x + 0.3, sc.z + 0.3, sc.h, sc.h + 0.5, sc.tip, sc.tip);
        c.globalAlpha = 0.28;
        c.fillStyle = sc.tip;
        c.beginPath();
        c.arc(this.SX(sc.x, sc.h + 0.25, sc.z), this.SY(sc.x, sc.h + 0.25, sc.z), 1.1 * this.K, 0, 6.2832);
        c.fill();
      }
      c.globalAlpha = 1;
    };
  }

  mix(h: string, t: number): string {
    return World.mix(h, t);
  }
  private static mix(h: string, t: number): string {
    const v = parseInt(h.slice(1), 16);
    const f = (a: number) => Math.round(t >= 0 ? a + (255 - a) * t : a * (1 + t));
    return `rgb(${f(v >> 16)},${f((v >> 8) & 255)},${f(v & 255)})`;
  }

  poly(pts: Vec3[]): void {
    const c = this.ctx;
    c.beginPath();
    pts.forEach((p, i) => (i ? c.lineTo(this.SX(p[0], p[1], p[2]), this.SY(p[0], p[1], p[2])) : c.moveTo(this.SX(p[0], p[1], p[2]), this.SY(p[0], p[1], p[2]))));
    c.closePath();
  }

  /**
   * Soft shadow of a block on the floor at `fy`: the footprint swept away from the sun, drawn in widening, fading layers
   * (penumbra grows with distance), plus a tight dark contact band along the faces that stand on the floor.
   */
  softShadow(x0: number, z0: number, x1: number, z1: number, h: number, fy: number, k = 1, contact = true): void {
    const c = this.ctx;
    const L = Math.min(6, h * 0.62);
    for (const [f, a, g] of [[1.15, 0.05, 0.5], [1, 0.07, 0.25], [0.85, 0.08, 0]] as const) {
      const dx = L * f, dz = L * f * 0.6;
      c.fillStyle = `rgba(24,34,66,${(a * k).toFixed(3)})`;
      this.poly([[x0 - g, fy, z0 - g], [x1 + g, fy, z0 - g], [x1 + dx + g, fy, z0 + dz - g], [x1 + dx + g, fy, z1 + dz + g], [x0 + dx - g, fy, z1 + dz + g], [x0 - g, fy, z1 + g]]);
      c.fill();
    }
    // contact: the floor right at the foot of the two visible faces
    if (!contact) return;
    for (const [w, a] of [[0.55, 0.08], [0.22, 0.12]] as const) {
      c.fillStyle = `rgba(18,26,52,${(a * k).toFixed(3)})`;
      this.poly([[x0 - w * 0.4, fy, z1], [x1, fy, z1], [x1, fy, z0 - w * 0.4], [x1 + w, fy, z0 - w * 0.4], [x1 + w, fy, z1 + w], [x0 - w * 0.4, fy, z1 + w]]);
      c.fill();
    }
  }

  /** Top of the floor under a point: the platform it stands on, else the slab. */
  private floorAt(x: number, z: number): number {
    let y = 0;
    for (const zn of this.o.layout.zones ?? []) if (zn.color && x >= zn.box[0] && x <= zn.box[2] && z >= zn.box[1] && z <= zn.box[3]) y = Math.max(y, zn.lift ?? 0.5);
    return y;
  }

  /** Finish of a lit block: light-to-shade gradient down its faces (occlusion at the foot), a worn light edge on top. */
  finish(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number): void {
    const c = this.ctx;
    const h = y1 - y0;
    if (h > 0.2) {
      for (const face of [[[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]] as Vec3[][]) {
        // gradient axis across the face's slanted top edge, so every point at one height gets one shade
        const [p0, p1, p2, p3] = face as [Vec3, Vec3, Vec3, Vec3];
        const ex = this.SX(...p2) - this.SX(...p3);
        const ey = this.SY(...p2) - this.SY(...p3);
        const el = Math.hypot(ex, ey) || 1;
        const nx = -ey / el;
        const ny = ex / el;
        const tx = (this.SX(...p2) + this.SX(...p3)) / 2;
        const ty = (this.SY(...p2) + this.SY(...p3)) / 2;
        const dd = ((this.SX(...p0) + this.SX(...p1)) / 2 - tx) * nx + ((this.SY(...p0) + this.SY(...p1)) / 2 - ty) * ny;
        const gr = c.createLinearGradient(tx, ty, tx + nx * dd, ty + ny * dd);
        gr.addColorStop(0, 'rgba(255,255,255,0.10)');
        gr.addColorStop(0.55, 'rgba(255,255,255,0)');
        gr.addColorStop(1, `rgba(20,30,62,${Math.min(0.2, 0.06 + h * 0.03).toFixed(3)})`);
        c.fillStyle = gr;
        this.poly(face);
        c.fill();
      }
    }
    // edges that face the light catch it: a thin bright line, slightly broken, on the top's two front edges
    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = Math.max(0.6, 0.06 * this.K);
    c.setLineDash([2.2 * this.K, 0.25 * this.K, 0.9 * this.K, 0.18 * this.K]);
    c.beginPath();
    c.moveTo(this.SX(x0, y1, z1), this.SY(x0, y1, z1));
    c.lineTo(this.SX(x1, y1, z1), this.SY(x1, y1, z1));
    c.lineTo(this.SX(x1, y1, z0), this.SY(x1, y1, z0));
    c.stroke();
    c.setLineDash([]);
  }

  /** A block seen from the camera: top and the two faces that turn towards it (+x and +z). `glow` = a lit strip on the +z face. */
  prism(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, top: string | CanvasGradient, glow?: string, sideX?: string, sideZ?: string): void {
    const c = this.ctx;
    const base = typeof top === 'string' && top[0] === '#' ? top : '#8892a8';
    c.fillStyle = sideX ?? World.mix(base, -0.3);
    this.poly([[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]]);
    c.fill();
    c.fillStyle = sideZ ?? World.mix(base, -0.15);
    this.poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
    c.fill();
    if (glow && y1 - y0 > 0.5) {
      c.fillStyle = glow;
      this.poly([[x0 + 0.5, y0 + (y1 - y0) * 0.4, z1 + 0.01], [x1 - 0.5, y0 + (y1 - y0) * 0.4, z1 + 0.01], [x1 - 0.5, y0 + (y1 - y0) * 0.58, z1 + 0.01], [x0 + 0.5, y0 + (y1 - y0) * 0.58, z1 + 0.01]]);
      c.fill();
    }
    c.fillStyle = top;
    this.poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]);
    c.fill();
  }

  tank(t: Extract<Scenery, { k: 'tank' }>): void {
    const c = this.ctx;
    const N = 18;
    const ring = (y: number, r = t.r): Vec3[] => Array.from({ length: N }, (_, i) => [t.x + Math.cos((i / N) * 6.2832) * r, y, t.z + Math.sin((i / N) * 6.2832) * r] as Vec3);
    // soft cast shadow (widening, fading layers) and a tight contact ring at the foot
    const fy = this.floorAt(t.x, t.z) + 0.02;
    const L = Math.min(5, t.h * 0.5);
    for (const [f, a, g] of [[1.15, 0.05, 1.22], [1, 0.07, 1.14], [0.8, 0.08, 1.06], [0.15, 0.13, 1.04]] as const) {
      c.fillStyle = `rgba(24,34,66,${a})`;
      this.poly(ring(fy, t.r * g).map((p) => [p[0] + L * f, p[1], p[2] + L * f * 0.6] as Vec3));
      c.fill();
    }
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * 6.2832;
      const a1 = ((i + 1) / N) * 6.2832;
      const m = (a0 + a1) / 2;
      const nx = Math.cos(m);
      const nz = Math.sin(m);
      if (nx * this.SIN + nz * this.COS <= 0) continue;
      const shade = -0.08 - 0.3 * ((nx * 0.906 - nz * 0.42 + 1) / 2);
      const quad = (ya: number, yb: number): Vec3[] => [[t.x + Math.cos(a0) * t.r, ya, t.z + Math.sin(a0) * t.r], [t.x + Math.cos(a1) * t.r, ya, t.z + Math.sin(a1) * t.r], [t.x + Math.cos(a1) * t.r, yb, t.z + Math.sin(a1) * t.r], [t.x + Math.cos(a0) * t.r, yb, t.z + Math.sin(a0) * t.r]];
      c.fillStyle = World.mix(t.top, shade);
      this.poly(quad(0, t.h));
      c.fill();
      if (t.band) {
        c.fillStyle = t.band;
        this.poly(quad(t.h * 0.58, t.h * 0.7));
        c.fill();
      }
    }
    c.fillStyle = World.mix(t.top, 0.25);
    this.poly(ring(t.h));
    c.fill();
    c.strokeStyle = 'rgba(40,52,84,.35)';
    c.lineWidth = Math.max(0.6, 0.05 * this.K);
    c.stroke();
  }

  /**
   * Paint a texture onto a flat polygon, mapped onto the plane spanned by `u` and `v` (world directions) from `o`, with
   * `unit` world units per texture side. `multiply` only darkens, so near-white floors keep their brightness.
   */
  private texFill(pts: Vec3[], t: Tex, o: Vec3, u: Vec3, v: Vec3, a: number, unit = t.span): void {
    const c = this.ctx;
    const K = this.K;
    const ppu = K * this.BS;
    const img = texAt(t, ppu);
    const pat = c.createPattern(img, 'repeat');
    if (!pat) return;
    const s = img.width / unit;
    const ex = (w: Vec3) => [(K * (this.PX(w[0], w[1], w[2]))) / s, (K * this.PY(w[0], w[1], w[2])) / s] as const;
    const [ux, uy] = ex(u);
    const [vx, vy] = ex(v);
    pat.setTransform(new DOMMatrix([ux, uy, vx, vy, this.SX(o[0], o[1], o[2]), this.SY(o[0], o[1], o[2])]));
    c.save();
    this.poly(pts);
    c.clip();
    c.globalCompositeOperation = 'multiply';
    c.globalAlpha = a;
    c.fillStyle = pat;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of pts) {
      const X = this.SX(p[0], p[1], p[2]), Y = this.SY(p[0], p[1], p[2]);
      x0 = Math.min(x0, X); y0 = Math.min(y0, Y); x1 = Math.max(x1, X); y1 = Math.max(y1, Y);
    }
    c.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
    c.restore();
  }

  /**
   * Paint of a platform (REQ-305): the zone's own colour as a wash and a painted border, and markings by what the zone is
   * for: desk bays and a walkway on the bench floor, carpet stripes in the meeting block, bay lines and oil stains on the
   * yard, a hazard rim round the machine room, loading bays on the release platforms. Clipped to the platform by the caller.
   */
  private zonePaint(id: string, x0: number, z0: number, x1: number, z1: number, h: number, color: string): void {
    const c = this.ctx;
    const K = this.K;
    const Y = h + 0.01;
    const quad = (a: number, b: number, d: number, e: number, col: string, al: number) => {
      c.globalAlpha = al;
      c.fillStyle = col;
      this.poly([[a, Y, b], [d, Y, b], [d, Y, e], [a, Y, e]]);
      c.fill();
      c.globalAlpha = 1;
    };
    const ln = (a: number, b: number, d: number, e: number, col: string, al: number, w: number, dash?: [number, number]) => {
      c.globalAlpha = al;
      c.strokeStyle = col;
      c.lineWidth = Math.max(0.7, w * K);
      if (dash) c.setLineDash([dash[0] * K, dash[1] * K]);
      c.beginPath();
      c.moveTo(this.SX(a, Y, b), this.SY(a, Y, b));
      c.lineTo(this.SX(d, Y, e), this.SY(d, Y, e));
      c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 1;
    };
    const dark = World.mix(color, -0.45);
    const rim = World.mix(color, -0.15);
    // the colour of the zone, deeper towards the rim, and a painted border with a dashed inner line
    quad(x0, z0, x1, z1, color, 0.3);
    for (const [w, a] of [[0.9, 0.2], [2.2, 0.1]] as const) {
      quad(x0, z0, x1, z0 + w, rim, a);
      quad(x0, z1 - w, x1, z1, rim, a);
      quad(x0, z0, x0 + w, z1, rim, a);
      quad(x1 - w, z0, x1, z1, rim, a);
    }
    const bi = 1.5;
    ln(x0 + bi, z0 + bi, x1 - bi, z0 + bi, '#ffffff', 0.5, 0.12, [0.9, 0.7]);
    ln(x0 + bi, z1 - bi, x1 - bi, z1 - bi, '#ffffff', 0.5, 0.12, [0.9, 0.7]);
    ln(x0 + bi, z0 + bi, x0 + bi, z1 - bi, '#ffffff', 0.5, 0.12, [0.9, 0.7]);
    ln(x1 - bi, z0 + bi, x1 - bi, z1 - bi, '#ffffff', 0.5, 0.12, [0.9, 0.7]);
    const rnd = (n: number) => {
      let v = (n * 2654435761) >>> 0;
      v = ((v ^ (v >>> 13)) * 1274126177) >>> 0;
      return (v % 10000) / 10000;
    };
    if (id === 'bench') {
      // desk bays in rows with a yellow walkway between the rows
      for (let zz = z0 + 2; zz + 6 < z1; zz += 7.5)
        for (let xx = x0 + 2.2; xx + 6.4 < x1; xx += 7.5) {
          quad(xx, zz, xx + 6.2, zz + 5.4, '#ffffff', 0.22);
          ln(xx, zz, xx + 6.2, zz, '#ffffff', 0.7, 0.1);
          ln(xx, zz + 5.4, xx + 6.2, zz + 5.4, '#ffffff', 0.7, 0.1);
          ln(xx, zz, xx, zz + 5.4, '#ffffff', 0.7, 0.1);
          ln(xx + 6.2, zz, xx + 6.2, zz + 5.4, '#ffffff', 0.7, 0.1);
        }
      for (let zz = z0 + 7.6; zz < z1 - 3; zz += 7.5) ln(x0 + 1, zz, x1 - 1, zz, '#f2c94c', 0.75, 0.16, [1.3, 0.9]);
    } else if (id === 'meet') {
      for (let xx = x0 + 0.8; xx < x1; xx += 1.7) quad(xx, z0, Math.min(x1, xx + 0.85), z1, dark, 0.13);
    } else if (id === 'yard' || id === 'south') {
      quad(x0, z0, x1, z1, '#4a566f', 0.28);
      for (let xx = x0 + 3; xx < x1 - 1; xx += 3.4) ln(xx, z1 - 5.5, xx, z1 - 0.8, '#ffffff', 0.7, 0.14);
      ln(x0 + 1, z1 - 5.5, x1 - 1, z1 - 5.5, '#ffffff', 0.7, 0.14);
      for (let i = 0; i < 14; i++) {
        const sx = x0 + 3 + rnd(i * 3 + 1) * (x1 - x0 - 6);
        const sz = z0 + 1 + rnd(i * 3 + 2) * (z1 - z0 - 2);
        c.globalAlpha = 0.1 + rnd(i * 3 + 3) * 0.1;
        c.fillStyle = '#1f2638';
        c.beginPath();
        c.ellipse(this.SX(sx, Y, sz), this.SY(sx, Y, sz), (0.5 + rnd(i) * 1.3) * K * 0.9, (0.3 + rnd(i + 9) * 0.7) * K * 0.5, 0, 0, 6.2832);
        c.fill();
        c.globalAlpha = 1;
      }
    } else if (id === 'room') {
      // a hazard rim and cable trays in rows
      const hz = 1.2;
      for (let t = 0; t < (x1 - x0) / hz; t++) {
        const a = x0 + t * hz;
        const col = t % 2 ? '#f2c94c' : '#262c3e';
        quad(a, z0, Math.min(x1, a + hz), z0 + 0.7, col, 0.85);
        quad(a, z1 - 0.7, Math.min(x1, a + hz), z1, col, 0.85);
      }
      for (let zz = z0 + 4; zz < z1 - 3; zz += 4.6) ln(x0 + 1, zz, x1 - 1, zz, dark, 0.35, 0.5);
    } else if (id === 'gates' || id === 'hall') {
      for (let xx = x0 + 3; xx < x1 - 1; xx += 6) ln(xx, z0 + 1, xx, z1 - 1, '#ffffff', 0.18, 0.1);
    } else {
      // loading bays: bay lines along the south edge, a hatched apron on the north edge
      for (let xx = x0 + 2; xx < x1 - 1; xx += 3) ln(xx, z1 - 4.2, xx, z1 - 1, '#ffffff', 0.55, 0.12);
      for (let xx = x0 + 1; xx < x1 - 2; xx += 1.2) ln(xx, z0 + 1, xx + 0.8, z0 + 2.2, dark, 0.3, 0.14);
    }
    c.globalAlpha = 1;
  }

  /** Surface of a raised platform: panels with joints and grain, wear, a light pool, occlusion at the rim, a lit bevel, the lines' coloured lanes. */
  private platformSurface(id: string, x0: number, z0: number, x1: number, z1: number, h: number, color: string): void {
    const c = this.ctx;
    const K = this.K;
    const top: Vec3[] = [[x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1]];
    // each platform starts its panels at its own offset, so neighbours do not line up like one sheet
    let hs = 7;
    for (let i = 0; i < id.length; i++) hs = (hs * 31 + id.charCodeAt(i)) >>> 0;
    const off = (hs % 1000) / 1000;
    // lanes: the floor under each belt takes its line's colour (a painted lane with hazard-striped edges)
    c.save();
    this.poly(top);
    c.clip();
    c.lineJoin = 'round';
    for (const L of this.lines) {
      if (L.road) continue;
      const path = () => {
        c.beginPath();
        L.pts.forEach((p, i) => (i ? c.lineTo(this.SX(p[0], h, p[2]), this.SY(p[0], h, p[2])) : c.moveTo(this.SX(p[0], h, p[2]), this.SY(p[0], h, p[2]))));
      };
      c.lineCap = 'butt';
      c.strokeStyle = L.css;
      c.globalAlpha = 0.1;
      c.lineWidth = 8.6 * K;
      path();
      c.stroke();
      c.globalAlpha = 0.06;
      c.lineWidth = 5.2 * K;
      path();
      c.stroke();
      c.globalAlpha = 0.34;
      c.lineWidth = 0.14 * K;
      c.setLineDash([0.9 * K, 0.6 * K]);
      for (const side of [-4.3, 4.3]) {
        c.save();
        c.translate(0, side * K * 0.857);
        path();
        c.stroke();
        c.restore();
      }
      c.setLineDash([]);
    }
    c.globalAlpha = 1;
    this.zonePaint(id, x0, z0, x1, z1, h, color);
    // light pool: the overhead lamps of the hall fall in broad ovals; the rim of the platform stays darker
    const cxp = (this.SX(x0, h, z0) + this.SX(x1, h, z1)) / 2;
    const cyp = (this.SY(x0, h, z0) + this.SY(x1, h, z1)) / 2;
    const rad = Math.max(x1 - x0, z1 - z0) * 0.55 * K;
    const g = c.createRadialGradient(cxp, cyp, 0, cxp, cyp, rad);
    g.addColorStop(0, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.05)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(cxp - rad, cyp - rad, rad * 2, rad * 2);
    // occlusion along the rim (inner shadow): two strokes of the outline, clipped to the top
    c.strokeStyle = 'rgba(24,34,70,0.10)';
    c.lineWidth = 1.7 * K;
    this.poly(top);
    c.stroke();
    c.strokeStyle = 'rgba(24,34,70,0.10)';
    c.lineWidth = 0.7 * K;
    c.stroke();
    c.restore();
    const U: Vec3 = [1, 0, 0];
    const V: Vec3 = [0, 0, 1];
    this.texFill(top, tileTexture(), [x0 + off * 8, h, z0 + off * 8], U, V, 0.62);
    this.texFill(top, wearTexture(), [x0 + off * 28, h, z0 + off * 28], U, V, 0.8);
    // a worn lit bevel on the two front edges, and the cool fill of the shaded side faces
    c.strokeStyle = 'rgba(255,255,255,0.75)';
    c.lineWidth = Math.max(0.8, 0.09 * K);
    c.beginPath();
    c.moveTo(this.SX(x0, h, z1), this.SY(x0, h, z1));
    c.lineTo(this.SX(x1, h, z1), this.SY(x1, h, z1));
    c.lineTo(this.SX(x1, h, z0), this.SY(x1, h, z0));
    c.stroke();
    c.strokeStyle = 'rgba(30,40,80,0.28)';
    c.lineWidth = Math.max(0.8, 0.07 * K);
    c.beginPath();
    c.moveTo(this.SX(x0, h - 0.08, z1), this.SY(x0, h - 0.08, z1));
    c.lineTo(this.SX(x1, h - 0.08, z1), this.SY(x1, h - 0.08, z1));
    c.lineTo(this.SX(x1, h - 0.08, z0), this.SY(x1, h - 0.08, z0));
    c.stroke();
    if (h > 0.2) {
      const fx: Vec3[] = [[x1, 0, z0], [x1, 0, z1], [x1, h, z1], [x1, h, z0]];
      const fz: Vec3[] = [[x0, 0, z1], [x1, 0, z1], [x1, h, z1], [x0, h, z1]];
      this.texFill(fx, wallTexture(), [x1, 0, z0], [0, 0, 1], [0, 1, 0], 0.9);
      this.texFill(fz, wallTexture(), [x0, 0, z1], [1, 0, 0], [0, 1, 0], 0.9);
      this.finish(x0, z0, x1, z1, 0, h);
    }
    void color;
  }

  /** Back and side walls: grain and dust streaks, panel seams, a lit cap, a dark skirting, a recess under the mint strip. */
  private wallSurface(s: Extract<Scenery, { k: 'wall' }>): void {
    const c = this.ctx;
    const K = this.K;
    const along = s.x1 - s.x0 > s.z1 - s.z0;
    const len = along ? s.x1 - s.x0 : s.z1 - s.z0;
    const P = (t: number, y: number): Vec3 => (along ? [s.x0 + t, y, s.z1] : [s.x1, y, s.z0 + t]);
    const face: Vec3[] = [P(0, 0), P(len, 0), P(len, s.h), P(0, s.h)];
    this.texFill(face, wallTexture(), P(0, 0), along ? [1, 0, 0] : [0, 0, 1], [0, 1, 0], 0.95);
    const line = (t0: number, y0: number, t1: number, y1: number, col: string, w: number) => {
      c.strokeStyle = col;
      c.lineWidth = Math.max(0.6, w * K);
      c.beginPath();
      const a = P(t0, y0), b = P(t1, y1);
      c.moveTo(this.SX(a[0], a[1], a[2]), this.SY(a[0], a[1], a[2]));
      c.lineTo(this.SX(b[0], b[1], b[2]), this.SY(b[0], b[1], b[2]));
      c.stroke();
    };
    // skirting: a darker band at the foot with a lit top edge
    c.fillStyle = 'rgba(30,42,84,0.2)';
    this.poly([P(0, 0), P(len, 0), P(len, 0.42), P(0, 0.42)]);
    c.fill();
    line(0, 0.42, len, 0.42, 'rgba(255,255,255,0.55)', 0.05);
    // panel seams: a dark joint with a lit shoulder, every 6 units
    for (let t = 6; t < len - 1; t += 6) {
      line(t, 0.45, t, s.h - 0.2, 'rgba(30,42,84,0.2)', 0.05);
      line(t + 0.1, 0.45, t + 0.1, s.h - 0.2, 'rgba(255,255,255,0.55)', 0.04);
    }
    // bevel under the cap: a bright cap line over a faint shadow
    line(0, s.h - 0.12, len, s.h - 0.12, 'rgba(30,42,84,0.16)', 0.07);
    line(0, s.h - 0.03, len, s.h - 0.03, 'rgba(255,255,255,0.85)', 0.06);
    // a recess behind the mint strip: a dark rim above and below
    line(1, 1.4, len - 1, 1.4, 'rgba(30,42,84,0.25)', 0.05);
    line(1, 0.85, len - 1, 0.85, 'rgba(255,255,255,0.5)', 0.04);
  }

  /** Soft light of the mint strip: a halo on the wall and a spill on the floor in front of it. */
  private wallGlow(s: Extract<Scenery, { k: 'wall' }>): void {
    const c = this.ctx;
    const along = s.x1 - s.x0 > s.z1 - s.z0;
    const len = along ? s.x1 - s.x0 : s.z1 - s.z0;
    const P = (t: number, y: number, d = 0.012): Vec3 => (along ? [s.x0 + t, y, s.z1 + d] : [s.x1 + d, y, s.z0 + t]);
    c.fillStyle = s.inset;
    for (const [m, a] of [[0.5, 0.1], [1.1, 0.06]] as const) {
      c.globalAlpha = a;
      this.poly([P(1 - m, 0.9 - m), P(len - 1 + m, 0.9 - m), P(len - 1 + m, 1.35 + m), P(1 - m, 1.35 + m)]);
      c.fill();
    }
    c.globalAlpha = 0.05;
    const fy = 0.02;
    this.poly(along ? [[s.x0 + 1, fy, s.z1 + 0.02], [s.x1 - 1, fy, s.z1 + 0.02], [s.x1 - 1, fy, s.z1 + 3.4], [s.x0 + 1, fy, s.z1 + 3.4]] : [[s.x1 + 0.02, fy, s.z0 + 1], [s.x1 + 3.4, fy, s.z0 + 1], [s.x1 + 3.4, fy, s.z1 - 1], [s.x1 + 0.02, fy, s.z1 - 1]]);
    c.fill();
    c.globalAlpha = 1;
  }

  /**
   * Floors, belts and stripes of a layout with no baked plate (drawn first, under every sprite). The still part (slab,
   * platforms, walls, shadows and their surface texture) is painted once per camera into an offscreen layer and blitted;
   * belts, racks and rings move and are drawn live on top.
   */
  private drawFloor(): void {
    const c = this.ctx;
    const m = Math.round(this.W * 0.12);
    const size = `${this.BS}|${this.W}|${this.H}`;
    const now = performance.now();
    if (this.camSeen.k !== this.K || this.camSeen.x !== this.cx || this.camSeen.y !== this.cy) {
      this.camSeen = { k: this.K, x: this.cx, y: this.cy };
      this.camMoved = now;
    }
    const fl = this.floorCam;
    // where the layer lands now: it was painted at camera `fl`; a pure pan only shifts it, a zoom scales it
    const r = fl ? this.K / fl.k : 1;
    const dx = fl ? this.cx + r * (-m - fl.x) : 0;
    const dy = fl ? this.cy + r * (-m - fl.y) : 0;
    const dw = (this.W + 2 * m) * r;
    const dh = (this.H + 2 * m) * r;
    const covered = dx <= 0 && dy <= 0 && dx + dw >= this.W && dy + dh >= this.H;
    // a layer is reused while it covers the screen and the zoom is the same (or the camera is still moving); otherwise repaint it
    const ok = !!this.floorCv && this.floorKey === size && covered && (r === 1 || now - this.camMoved < 160);
    if (!ok) {
      const cv = this.floorCv ?? (this.floorCv = document.createElement('canvas'));
      const w = Math.round((this.W + 2 * m) * this.BS);
      const h = Math.round((this.H + 2 * m) * this.BS);
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      const lc = cv.getContext('2d');
      if (lc) {
        this.ctx = lc;
        lc.setTransform(this.BS, 0, 0, this.BS, m * this.BS, m * this.BS);
        lc.clearRect(-m, -m, this.W + 2 * m, this.H + 2 * m);
        this.floorStatic();
        this.ctx = c;
        this.floorKey = size;
        this.floorCam = { k: this.K, x: this.cx, y: this.cy };
        c.drawImage(cv, -m, -m, this.W + 2 * m, this.H + 2 * m);
      } else this.floorStatic();
    } else if (r === 1) c.drawImage(this.floorCv as HTMLCanvasElement, Math.round(dx * this.BS) / this.BS, Math.round(dy * this.BS) / this.BS, dw, dh);
    else c.drawImage(this.floorCv as HTMLCanvasElement, dx, dy, dw, dh);
    this.floorLive();
  }

  private floorStatic(): void {
    const c = this.ctx;
    const K = this.K;
    const zones = this.o.layout.zones ?? [];
    const sc = this.o.layout.scenery ?? [];
    c.lineJoin = 'round';
    if (zones.length) {
      const x0 = Math.min(...zones.map((z) => z.box[0])) - 2.2;
      const z0 = Math.min(...zones.map((z) => z.box[1])) - 2.2;
      const x1 = Math.max(...zones.map((z) => z.box[2])) + 2.2;
      const z1 = Math.max(...zones.map((z) => z.box[3])) + 2.2;
      // the ground the plant stands on: a quiet grid that fades out a little past the paved apron (REQ-308)
      const G = 34;
      for (const [reach, al] of [[G, 0.045], [G * 0.62, 0.045], [G * 0.3, 0.045]] as const) {
        c.strokeStyle = `rgba(110,128,176,${al})`;
        c.lineWidth = 1;
        c.beginPath();
        const ex = reach + 10;
        for (let g = Math.floor((x0 - ex) / 6) * 6; g <= x1 + ex; g += 6) {
          c.moveTo(this.SX(g, -1.8, z0 - ex), this.SY(g, -1.8, z0 - ex));
          c.lineTo(this.SX(g, -1.8, z1 + ex), this.SY(g, -1.8, z1 + ex));
        }
        for (let g = Math.floor((z0 - ex) / 6) * 6; g <= z1 + ex; g += 6) {
          c.moveTo(this.SX(x0 - ex, -1.8, g), this.SY(x0 - ex, -1.8, g));
          c.lineTo(this.SX(x1 + ex, -1.8, g), this.SY(x1 + ex, -1.8, g));
        }
        c.stroke();
      }
      // raised platforms, back to front
      for (const z of [...zones].sort((a, b) => a.box[0] - b.box[0] || a.box[1] - b.box[1])) {
        if (!z.color || z.id === 'south') continue;
        const [bx0, bz0, bx1, bz1] = slab(z.box);
        const h = z.lift ?? 0.5;
        this.softShadow(bx0, bz0, bx1, bz1, 3, -1.79, 1, false);
        const g = c.createLinearGradient(this.SX(bx0, h, bz0), this.SY(bx0, h, bz0), this.SX(bx1, h, bz1), this.SY(bx1, h, bz1));
        // pale top (white surfaces carry the machines), the zone's own colour on the edge and the keyline
        g.addColorStop(0, World.mix(z.color, 0.78));
        g.addColorStop(0.5, World.mix(z.color, 0.64));
        g.addColorStop(1, World.mix(z.color, 0.5));
        this.prism(bx0, bz0, bx1, bz1, -1.8, h, g, undefined, World.mix(z.color, -0.3), World.mix(z.color, -0.08));
        this.platformSurface(z.id, bx0, bz0, bx1, bz1, h, z.color);
        c.strokeStyle = World.mix(z.color, 0.2);
        c.lineWidth = Math.max(1, 0.1 * K);
        this.poly([[bx0, h, bz0], [bx1, h, bz0], [bx1, h, bz1], [bx0, h, bz1]]);
        c.stroke();
      }
      // one raised slab per machine in the machine room, edged in its own colour: what stands on it is that machine's
      (this.o.layout.bays ?? []).forEach((b, i) => {
        const col = HOST_COL[i % HOST_COL.length] as string;
        const [x0, bz0, x1, bz1] = b.box;
        this.softShadow(x0, bz0, x1, bz1, 1.2, 0.41, 0.9, false);
        this.prism(x0, bz0, x1, bz1, 0.4, 0.9, World.mix(col, 0.72), undefined, World.mix(col, -0.3), World.mix(col, -0.12));
        c.strokeStyle = col;
        c.lineWidth = Math.max(1.5, 0.3 * K);
        this.poly([[x0 + 0.2, 0.9, bz0 + 0.2], [x1 - 0.2, 0.9, bz0 + 0.2], [x1 - 0.2, 0.9, bz1 - 0.2], [x0 + 0.2, 0.9, bz1 - 0.2]]);
        c.stroke();
      });
      // flat floor blocks: the release platform
      for (const s of sc) {
        if (s.k !== 'box' || s.y0 || s.h > 0.3) continue;
        this.prism(s.x0, s.z0, s.x1, s.z1, 0.3, 0.3 + s.h, s.top, undefined, World.mix(s.top, -0.3), World.mix(s.top, -0.15));
        c.strokeStyle = s.glow ?? '#fff';
        c.lineWidth = Math.max(1, 0.12 * K);
        this.poly([[s.x0 + 0.5, 0.56, s.z0 + 0.5], [s.x1 - 0.5, 0.56, s.z0 + 0.5], [s.x1 - 0.5, 0.56, s.z1 - 0.5], [s.x0 + 0.5, 0.56, s.z1 - 0.5]]);
        c.stroke();
      }
      // back walls with a lit mint strip
      for (const s of sc) {
        if (s.k !== 'wall') continue;
        this.prism(s.x0, s.z0, s.x1, s.z1, -1.8, s.h, '#eef2f9', undefined, '#b3bdd2', '#cdd5e6');
        this.finish(s.x0, s.z0, s.x1, s.z1, -1.8, s.h);
        this.wallSurface(s);
        c.fillStyle = s.inset;
        if (s.x1 - s.x0 > s.z1 - s.z0) this.poly([[s.x0 + 1, 0.9, s.z1 + 0.01], [s.x1 - 1, 0.9, s.z1 + 0.01], [s.x1 - 1, 1.35, s.z1 + 0.01], [s.x0 + 1, 1.35, s.z1 + 0.01]]);
        else this.poly([[s.x1 + 0.01, 0.9, s.z0 + 1], [s.x1 + 0.01, 0.9, s.z1 - 1], [s.x1 + 0.01, 1.35, s.z1 - 1], [s.x1 + 0.01, 1.35, s.z0 + 1]]);
        c.fill();
        this.wallGlow(s);
      }
    }
    // occlusion on the floor at the foot of the walls and of standing blocks; soft cast shadows of the standing scenery
    for (const s of sc) {
      if (s.k === 'wall') {
        const along = s.x1 - s.x0 > s.z1 - s.z0;
        const fy = this.floorAt(along ? (s.x0 + s.x1) / 2 : s.x1 + 2, along ? s.z1 + 2 : (s.z0 + s.z1) / 2);
        const q: Vec3[] = along ? [[s.x0, fy, s.z1], [s.x1, fy, s.z1], [s.x1, fy, s.z1 + 2.2], [s.x0, fy, s.z1 + 2.2]] : [[s.x1, fy, s.z0], [s.x1 + 2.2, fy, s.z0], [s.x1 + 2.2, fy, s.z1], [s.x1, fy, s.z1]];
        const a = q[0] as Vec3;
        const b = along ? ([s.x0, fy, s.z1 + 2.2] as Vec3) : ([s.x1 + 2.2, fy, s.z0] as Vec3);
        const gr = c.createLinearGradient(this.SX(a[0], a[1], a[2]), this.SY(a[0], a[1], a[2]), this.SX(b[0], b[1], b[2]), this.SY(b[0], b[1], b[2]));
        gr.addColorStop(0, 'rgba(20,30,62,0.2)');
        gr.addColorStop(0.35, 'rgba(20,30,62,0.07)');
        gr.addColorStop(1, 'rgba(20,30,62,0)');
        c.fillStyle = gr;
        this.poly(q);
        c.fill();
      } else if (s.k === 'box' && s.h > 0.3 && !s.ghost) {
        const fy = this.floorAt((s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2);
        if (!s.y0) this.softShadow(s.x0, s.z0, s.x1, s.z1, s.h, fy + 0.01, 1.4);
      }
    }
  }

  /** The moving part of the floor: belts with their chevrons, roads, junctions, the racks' pads and rings. */
  private floorLive(): void {
    const c = this.ctx;
    const K = this.K;
    c.lineJoin = 'round';
    // belts: soft layered shadow, dark body with a lit rim, moving chevrons
    c.lineCap = 'butt';
    const belt = (pts: Vec3[], w: number, rim: string, inner: string, flow: number | null) => {
      const path = (y: number) => {
        c.beginPath();
        pts.forEach((p, i) => (i ? c.lineTo(this.SX(p[0], y, p[2]), this.SY(p[0], y, p[2])) : c.moveTo(this.SX(p[0], y, p[2]), this.SY(p[0], y, p[2]))));
      };
      // shadow: a wide soft penumbra and a tight dark contact line
      for (const [dx, dy, ww, a] of [[0.7, 0.4, 0.9, 0.1], [0.35, 0.2, 0.12, 0.16]] as const) {
        c.save();
        c.translate(dx * K, dy * K);
        c.strokeStyle = `rgba(20,30,60,${a})`;
        c.lineWidth = (w + ww) * K;
        path(0.5);
        c.stroke();
        c.restore();
      }
      c.strokeStyle = '#0f1628';
      c.lineWidth = w * K;
      path(0.45);
      c.stroke();
      c.strokeStyle = rim;
      c.lineWidth = w * K;
      path(1);
      c.stroke();
      c.strokeStyle = inner;
      c.lineWidth = (w - 0.36) * K;
      path(1);
      c.stroke();
      // a light catch on the rim's far edge and a crease where the belt meets the rim
      const edge = (off: number, col: string, lw: number) => {
        c.strokeStyle = col;
        c.lineWidth = Math.max(0.6, lw * K);
        c.beginPath();
        for (let i = 1; i < pts.length; i++) {
          const p0 = pts[i - 1] as Vec3;
          const p1 = pts[i] as Vec3;
          const dx = p1[0] - p0[0];
          const dz = p1[2] - p0[2];
          const l = Math.hypot(dx, dz) || 1;
          let nx = -dz / l;
          let nz = dx / l;
          if (nx * this.SIN + nz * this.COS > 0) [nx, nz] = [-nx, -nz];
          c.moveTo(this.SX(p0[0] + nx * off, 1, p0[2] + nz * off), this.SY(p0[0] + nx * off, 1, p0[2] + nz * off));
          c.lineTo(this.SX(p1[0] + nx * off, 1, p1[2] + nz * off), this.SY(p1[0] + nx * off, 1, p1[2] + nz * off));
        }
        c.stroke();
      };
      edge(w / 2 - 0.05, 'rgba(255,255,255,.38)', 0.06);
      edge(-(w / 2 - 0.2), 'rgba(0,0,0,.28)', 0.07);
      if (flow !== null) {
        c.strokeStyle = 'rgba(255,255,255,.5)';
        c.lineWidth = 0.13 * K;
        c.setLineDash([0.8 * K, 1.5 * K]);
        c.lineDashOffset = -flow * 2.2 * K;
        path(1);
        c.stroke();
        c.setLineDash([]);
      }
    };
    // roads: asphalt with white edges and a dashed centre line (the release road and the road to production)
    const road = (pts: Vec3[], edge: string) => {
      const path = (y: number) => {
        c.beginPath();
        pts.forEach((p, i) => (i ? c.lineTo(this.SX(p[0], y, p[2]), this.SY(p[0], y, p[2])) : c.moveTo(this.SX(p[0], y, p[2]), this.SY(p[0], y, p[2]))));
      };
      c.lineJoin = 'round';
      for (const [dx, dy, ww, a] of [[0.7, 0.38, 4.4, 0.1], [0.3, 0.16, 3.7, 0.14]] as const) {
        c.save();
        c.translate(dx * K, dy * K);
        c.strokeStyle = `rgba(20,30,60,${a})`;
        c.lineWidth = ww * K;
        path(0.6);
        c.stroke();
        c.restore();
      }
      c.strokeStyle = edge;
      c.lineWidth = 3.6 * K;
      path(0.95);
      c.stroke();
      c.strokeStyle = '#3a4257';
      c.lineWidth = 3.1 * K;
      path(0.95);
      c.stroke();
      c.strokeStyle = '#f2c94c';
      c.lineWidth = 0.14 * K;
      c.setLineDash([1.1 * K, 1.1 * K]);
      path(0.97);
      c.stroke();
      c.setLineDash([]);
    };
    for (const r of this.o.layout.roads ?? []) road(r, '#e9eef8');
    this.lines.forEach((L, li) => (L.road ? road(L.pts, L.css) : belt(L.pts, 1.75, L.css, '#1b2338', this.lineT[li] ?? 0)));
    for (const b of this.o.layout.shared ?? []) belt(b, 1.75, '#8d9ab8', '#1b2338', null);
    for (const r of this.racks.values()) if (r.busy) this.ring(r.e.x, 0.95, r.e.z, 1.6 + 0.2 * Math.sin(this.t * 3), '#2f62e0', 1.5, 0.55);
  }

  private drawEnt(e: Ent): void {
    const ctx = this.ctx;
    const K = this.K;
    if (e.fn) {
      e.fn();
      return;
    }
    const m = this.M1.img[e.n];
    if (!m) return;
    let fr = 0;
    let y = e.y;
    if (m.n > 1 && !e.still) {
      const k = Math.floor(this.t * 7 + e.p * 3) % (2 * m.n - 2);
      fr = k < m.n ? k : 2 * m.n - 2 - k;
    }
    if (e.bob) y = (e.yb ?? e.y) + Math.abs(Math.sin(this.t * 2.2 + e.p)) * 0.28;
    this.draw(e.n, fr, e.x, y, e.z, e.sc);
    if (e.dot) {
      // the dot of a thing that rests stands where it is: idle is still
      const yy = y + (e.dotY ?? 2.1) + (e.still ? 0 : Math.sin(this.t * 3 + e.p) * 0.2);
      const X = this.SX(e.x, yy, e.z);
      const Y = this.SY(e.x, yy, e.z);
      const lit = e.blink ? 0.2 + 0.8 * Math.abs(Math.sin(this.t * 3)) : 1;
      ctx.fillStyle = e.dot;
      ctx.globalAlpha = 0.3 * lit;
      ctx.beginPath();
      ctx.arc(X, Y, 0.55 * K, 0, 6.2832);
      ctx.fill();
      ctx.globalAlpha = lit;
      ctx.beginPath();
      ctx.arc(X, Y, 0.3 * K, 0, 6.2832);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (e.alert) {
      // an alert ring round the thing; red and yellow pulse, blue (acknowledged) holds still
      const X = this.SX(e.x, y + 1.1, e.z);
      const Y = this.SY(e.x, y + 1.1, e.z);
      const pulse = e.alert === ALERT_COLOR.blue ? 0 : Math.sin(this.t * 4 + e.p) * 0.12;
      ctx.strokeStyle = e.alert;
      ctx.lineWidth = Math.max(2, 0.18 * K);
      ctx.beginPath();
      ctx.arc(X, Y, (1.15 + pulse) * K, 0, 6.2832);
      ctx.stroke();
    }
  }

  private setPin(p: Pin, html: string): void {
    if (p.d.innerHTML === html) return;
    p.d.innerHTML = html;
    p.d.style.display = html ? '' : 'none';
    this.measure = this.pinsDirty = true;
  }

  private setD(c: Crate, d: number): void {
    c.d = d;
    const p = along(this.lines[c.li] as ResolvedLine, d);
    c.e.x = p[0];
    c.e.y = p[1] + 0.9;
    c.e.z = p[2];
  }

  // ── set dressing (REQ-289): not data, so it never moves with facts ──

  // ── people: one figure per AI, nobody else (REQ-655) ──

  /** A figure's height in px, the same at every zoom (user, 2026-12-24). */
  private figureH(): number {
    return FIGURE_PX;
  }

  /** Where each AI stands: by its card's station, else at its desk (or, without desks, at the start of the first line). */
  private updateFigures(input: WorldInput, running: ReadonlyMap<string, unknown>): void {
    const slots = this.o.layout.benchSlots ?? [];
    const at = new Map<string, number>();
    const keep = new Set<string>();
    const watched = new Set<string>();
    let tests = 0;
    let seats = 0;
    let met = 0;
    let waiting = 0;
    const plot = this.o.layout.waitBay;
    const many = (input.workers ?? []).filter((w) => w.waiting).length;
    const cols = plot ? Math.max(1, Math.floor((plot[2] - plot[0]) / 3)) : 1;
    const waitSpots = plot ? spread(plot, Array.from({ length: Math.ceil(many / cols) }, (_, r) => Array.from({ length: Math.min(cols, many - r * cols) }, () => [2, 2]))).flat().map(([x, z]) => [x, 0, z] as Vec3) : [];
    const rooms = this.o.layout.meetings ?? [];
    const first = !this.figuresSeen;
    if (first) for (const s of this.o.figures ?? []) this.adopt(s);
    this.figuresSeen ||= !!input.workers?.length || this.figures.size > 0;
    const staying = new Set((input.workers ?? []).map((w) => w.id));
    // a session that is told under a new name (same card, work and tool) is the same person
    for (const w of input.workers ?? []) {
      if (!w.card || this.figures.has(w.id)) continue;
      const old = [...this.figures].find(([id, f]) => !staying.has(id) && !f.bye && f.w.card === w.card && f.w.kind === w.kind && f.w.tool === w.tool);
      if (!old) continue;
      this.figures.delete(old[0]);
      this.figures.set(w.id, old[1]);
    }
    for (const f of this.figures.values()) if (f.bye && f.carry) watched.add(f.carry);
    const going = new Map<Figure, Vec3>();
    (input.workers ?? []).forEach((w) => {
      keep.add(w.id);
      // an AI in a meeting sits in a meeting room, not at a desk
      const room = w.meeting && rooms.length ? rooms[met % rooms.length] : undefined;
      const inRoom = room ? Math.floor(met++ / rooms.length) : 0;
      const i = room ? -1 : seats++;
      const slot = !room && slots.length ? (slots[i % slots.length] as Vec3) : undefined;
      const post = w.station && !room ? this.stationOf(w.station) : undefined;
      let home: Vec3;
      if (room) home = [room[1] - 2 + (inRoom % 3) * 2, 0, room[3] + 5 * room[4] + Math.floor(inRoom / 3) * 2.4];
      else if (slot) home = [slot[0] + 1.4 + Math.floor(i / slots.length) * 1.4, 0, slot[2] + 1.6];
      else {
        const p = spot(this.lines[0] as ResolvedLine, 0);
        home = [p[0] - 3 + (i % 6) * 2.6, 0, p[2] + 8 + Math.floor(i / 6) * 2.8];
      }
      let to = home;
      if (post) {
        const key = `${post[0]}:${post[1]}`;
        const k = at.get(key) ?? 0;
        at.set(key, k + 1);
        const p = spot(this.lines[post[0]] as ResolvedLine, post[1]);
        const near = (this.lines[post[0]] as ResolvedLine).stations[post[1]]?.model ? 4.8 * GROW : 9;
        to = [p[0] - 3.6 + (k % 4) * 2.8, 0, p[2] + near + Math.floor(k / 4) * 3];
      }
      // its card's job is in a bay of the machine room: it stands there
      const job = w.card && !room ? input.heavy?.jobs?.find((j) => j.card && w.card?.split(' ').includes(j.card)) : undefined;
      const bay = job ? this.bays[job.slot - 1]?.at : undefined;
      if (bay) {
        const k = at.get(`bay:${job?.slot}`) ?? 0;
        at.set(`bay:${job?.slot}`, k + 1);
        to = [bay[0] + 1.6 * GROW + k * 1.4, 0, bay[2] + 2.4 * GROW];
      }
      // its tests run: it takes the parcel of its card to the test room and watches it there; one AI per parcel. A test run
      // that holds a heavy slot is watched at that bay instead
      const card = cardOf(w);
      const crate = card ? this.crates.get(card) : undefined;
      // and unless a machine of the room has that parcel on the belt now
      const atMachine = !!card && !!crate && running.has(card);
      const test = !bay && w.testing && crate && !atMachine ? this.testSpot(crate) : undefined;
      if (test) to = [test[0] + (tests++ % 4) * 3, 0, test[2]];
      // its card is done and it still runs: it stays where it worked, its parcel beside it until it ends
      const over = !!crate?.gone && handles(w);
      const was = this.figures.get(w.id);
      if (over && !test && !room && !bay) to = was?.to ?? to;
      // it waits for CI: it stands in the plot beside the machines, its parcel next to it
      const waits = !!w.waiting && !!plot && !room && !bay;
      if (waits) to = waitSpots[waiting++] as Vec3;
      // a builder takes the parcel of its card to its own desk and works on it there: the parcel's colour says which line
      const desking = w.kind === 'build' && !!slot && !!crate && !crate.gone && !bay && !atMachine && !test && !waits && !over;
      if (desking) to = home;
      const f = was ?? this.figure(w, first ? to : desking ? [crate.e.x, 0, crate.e.z] : home);
      f.desking = desking;
      f.w = w;
      delete f.bye;
      if (post && !waits && !desking) f.post = to;
      // and to a bay, where the belt does not take the parcel
      const toBay = !!bay && !!crate && handles(w) && !this.onDock.has(card as string);
      if ((test || toBay || over || desking || (waits && crate && !atMachine)) && !watched.has(card as string)) f.carry = card;
      else if (f.carry && (w.testing || w.waiting || atMachine || f.carry !== card)) this.putBack(f);
      if (f.carry) watched.add(f.carry);
      going.set(f, to);
      if (slot && i < slots.length) {
        f.desk ??= this.ent('k-desk', slot[0], 0.5, slot[2] - 1.2, 0.42, { small: true });
        Object.assign(f.desk, { x: slot[0], z: slot[2] - 1.2 });
      } else if (f.desk) {
        this.ents.splice(this.ents.indexOf(f.desk), 1);
        delete f.desk;
      }
      f.pin.d.className = `wk ${w.state}${w.kind === 'lead' ? ' lead' : w.card ? '' : ' nocard'}`;
      f.pin.d.setAttribute('aria-label', w.title);
      f.pin.d.dataset.worker = w.id;
      this.setPin(f.pin, this.tagOf(w));
    });
    // Whoever works on a card is where its parcel is: it carries it, or it stands beside it (also in a meeting). Where
    // its parcel is, is worked out once, for the parcel.
    const beside = new Map<string, number>();
    for (const [f, place] of going) {
      let to = place;
      const card = f.w.kind === 'lead' ? f.w.visits : cardOf(f.w);
      const c = card && f.carry !== card ? this.crates.get(card) : undefined;
      if (c) {
        const carrier = [...going].find(([x]) => x.carry === c.id);
        const p = carrier ? carrier[1] : along(this.lines[c.li] as ResolvedLine, c.to ?? c.d);
        const k = beside.get(c.id) ?? 0;
        beside.set(c.id, k + 1);
        to = [p[0] + 0.6 + k * 1.4, 0, p[2] + 1.8];
      }
      if (f.to[0] !== to[0] || f.to[2] !== to[2]) this.walk(f, to);
    }
    for (const [id, f] of this.figures) if (!keep.has(id) && !f.bye) this.dismiss(id, f, input.leaving);
  }

  private figure(w: WorkerInput, from: Vec3): Figure {
    const e = this.ent('', from[0], 0, from[2], 1, { dyn: true, bias: 0.6, small: true });
    const pin = this.pin('wk', '', from[0], 0, from[2], 2);
    const made: Figure = { w, e, pin, to: from, path: [], seed: [...w.id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) };
    e.fn = () => this.drawWorker(made);
    this.press(pin.d, () => this.o.onWorker?.(made.w.id));
    this.figures.set(w.id, made);
    return made;
  }

  /** A person of the plant before this one, where it was; its parcel comes back with it when its card has gone since. */
  private adopt(s: FigureSnapshot): void {
    const f = this.figure(s.w, [s.x, 0, s.z]);
    this.setPin(f.pin, this.tagOf(s.w));
    f.pin.d.setAttribute('aria-label', s.w.title);
    f.carry = s.carry;
    const card = cardOf(s.w);
    if (!card || this.crates.has(card) || !s.crate || !this.lines[s.crate.li]) return;
    const c: Crate = { id: card, ...s.crate, gone: true, e: this.ent((this.lines[s.crate.li] as ResolvedLine).crate ?? 'crate0', 0, 0, 0, PARCEL, { dyn: true, bias: 0.4, small: true }) };
    this.crates.set(card, c);
    this.setD(c, c.d);
  }

  /** Who is where, for the plant that is built after this one. A figure already on its way out is not handed on. */
  snapshot(): FigureSnapshot[] {
    return [...this.figures.values()].filter((f) => !f.bye).map((f) => {
      const c = this.crates.get(cardOf(f.w) ?? '');
      return { w: f.w, x: f.e.x, z: f.e.z, carry: f.carry, crate: c && { li: c.li, s: c.s, d: c.d } };
    });
  }

  private tagOf(w: WorkerInput, doing = w.testing ?? w.waiting): string {
    return `<i style="background:${w.kind === 'lead' ? '#3e5f8a' : TOOL_COLOR[w.tool]}"></i>${esc(w.role)}${w.kind === 'lead' && !w.card ? '' : `<b>${esc(w.card ?? w.nocard)}</b>`}${doing ? `<em>${esc(doing)}</em>` : ''}`;
  }

  private walk(f: Figure, to: Vec3): void {
    const aisle = this.o.layout.aisleZ;
    const far = aisle !== undefined && Math.hypot(to[0] - f.e.x, to[2] - f.e.z) > 12;
    f.to = to;
    f.path = far ? [[f.e.x, 0, aisle], [to[0], 0, aisle], to] : [to];
  }

  /**
   * Its AI has ended: it takes the parcel of its card to where the card now stands (a card that left the plant: to the end
   * of its line), puts it down and walks out. With no parcel it only walks out; with reduced motion it is gone at once.
   */
  private dismiss(id: string, f: Figure, leaving: string | undefined): void {
    if (f.desk) this.ents.splice(this.ents.indexOf(f.desk), 1);
    delete f.desk;
    const card = cardOf(f.w);
    const c = card && handles(f.w) ? this.crates.get(card) : undefined;
    // one parcel, one pair of hands
    const taken = c && [...this.figures.values()].some((x) => x !== f && x.carry === c.id);
    if (this.reduce) return this.removeFigure(id, f);
    f.bye = { out: false, speed: 9, until: performance.now() + LEAVE_MS };
    this.setPin(f.pin, this.tagOf(f.w, leaving));
    if (!c || taken) return this.walkOut(f);
    f.carry = c.id;
    const L = this.lines[c.li] as ResolvedLine;
    const p = along(L, c.gone ? this.slotD(c.li, L.stations.length - 1, 0) : (c.to ?? c.d));
    this.walk(f, [p[0], 0, p[2] + 1.4]);
    this.hurry(f);
  }

  private walkOut(f: Figure): void {
    const bye = f.bye as NonNullable<Figure['bye']>;
    bye.out = true;
    const z = this.o.layout.aisleZ ?? f.e.z + 10;
    f.path = [[f.e.x, 0, z], [f.e.x - 8, 0, z]];
    f.to = f.path[1] as Vec3;
    this.hurry(f);
  }

  /** A long way is walked faster: the whole of it takes a few seconds at most. */
  private hurry(f: Figure): void {
    let at: Vec3 = [f.e.x, 0, f.e.z];
    let long = 0;
    for (const q of f.path) {
      long += Math.hypot(q[0] - at[0], q[2] - at[2]);
      at = q;
    }
    (f.bye as NonNullable<Figure['bye']>).speed = Math.max(9, long / 3);
  }

  /** The next leg of a figure that leaves, once it has walked the one before. */
  private leave(id: string, f: Figure): void {
    if (!f.bye || (f.path.length && performance.now() < f.bye.until)) return;
    if (f.bye.out || performance.now() >= f.bye.until) return this.removeFigure(id, f);
    this.putBack(f);
    this.walkOut(f);
  }

  private removeFigure(id: string, f: Figure): void {
    this.putBack(f);
    this.ents.splice(this.ents.indexOf(f.e), 1);
    this.unpin(f.pin);
    this.figures.delete(id);
    const card = cardOf(f.w);
    if (card && this.crates.get(card)?.gone && ![...this.figures.values()].some((x) => x.carry === card || (cardOf(x.w) === card && x.bye))) this.dropCrate(card);
  }

  private dropCrate(id: string): void {
    const c = this.crates.get(id);
    if (!c) return;
    this.ents.splice(this.ents.indexOf(c.e), 1);
    this.crates.delete(id);
  }

  /** Where tests are watched: before the test room of the yard, else at the test station of the parcel's line. */
  private testSpot(c: Crate): Vec3 | undefined {
    const line = this.lines[c.li] as ResolvedLine;
    if (line.testRoom === false) return undefined;
    const lot = this.o.layout.lots?.find((l) => l.id === 'site:staging');
    if (lot) return [(lot.box[0] + lot.box[2]) / 2 - 2, 0, houseFoot(lot.box)[3] + 2];
    const si = line.stations.findIndex((s) => s.kind === 'deploy' || s.kind === 'chamber');
    const p = spot(line, si < 0 ? c.s : si);
    return [p[0] - 2, 0, p[2] + 9];
  }

  /** The parcel is where its card stands again. */
  private putBack(f: Figure): void {
    const c = f.carry ? this.crates.get(f.carry) : undefined;
    if (c) this.setD(c, c.d);
    f.carry = undefined;
  }

  /** The parcel in the hands of a figure that walks, or on the floor beside one that watches it. */
  private placeCarried(f: Figure): void {
    const c = f.carry ? this.crates.get(f.carry) : undefined;
    if (!c) return;
    const walks = f.path.length > 0;
    if (!walks && !f.desking && !f.w.testing && !f.w.waiting && !f.bye && !c.gone) return this.putBack(f);
    // the figure keeps its size at every zoom and the parcel does not: on the way it rides on its head (the parcel reaches 1.25 under its point)
    Object.assign(c.e, walks ? { x: f.e.x + 0.3, y: f.e.y + 1.25 + this.figureH() / (0.86 * this.K), z: f.e.z + 0.5 } : f.desking ? { x: f.e.x + 2.4, y: 0.9, z: f.e.z - 0.4 } : { x: f.e.x + 1.6, y: f.e.y + (f.w.waiting ? 0.1 : 0.9), z: f.e.z });
  }

  /** A step of the way to where it works, and its tag over its head. */
  private placeFigure(f: Figure, dt: number): void {
    const e = f.e;
    if (this.reduce && f.path.length) {
      Object.assign(e, { x: f.to[0], z: f.to[2] });
      f.path = [];
    }
    let way = (f.bye?.speed ?? 9) * dt;
    while (way > 0 && f.path.length) {
      const q = f.path[0] as Vec3;
      const d = Math.hypot(q[0] - e.x, q[2] - e.z);
      if (d <= way) {
        Object.assign(e, { x: q[0], z: q[2] });
        f.path.shift();
        way -= d;
      } else {
        e.x += ((q[0] - e.x) / d) * way;
        e.z += ((q[2] - e.z) / d) * way;
        way = 0;
      }
    }
    e.y = this.floorAt(e.x, e.z) + 0.05;
    const top = e.y; // the tag stands under the feet
    const p = f.pin;
    if (Math.abs(p.x - e.x) + Math.abs(p.z - e.z) + Math.abs(p.y - top) < 0.01) return;
    Object.assign(p, { x: e.x, y: top, z: e.z });
    this.pinsDirty = true;
  }

  private drawWorker(f: Figure): void {
    const h = this.figureH();
    const X = this.SX(f.e.x, f.e.y, f.e.z);
    const Y = this.SY(f.e.x, f.e.y, f.e.z);
    if (X < -h || X > this.W + h || Y < -h || Y > this.H + h * 1.5) return;
    drawFigure(this.ctx, X, Y, h, { kind: f.w.kind, tool: f.w.tool, state: f.w.state, seed: f.seed }, this.t, f.path.length > 0);
    this.calls++;
  }

  /** The figure at a point of the screen (the nearest to the viewer), for a press on the person itself. */
  /** The parcel under a point of the stage, the front one first. */
  /** The words of the building under the pointer: the one drawn nearest the viewer, where two overlap. */
  private stationTipAt(x: number, y: number): string | undefined {
    let best: { text: string; z: number } | undefined;
    for (const L of this.o.layout.lines) for (const s of L.stations) {
      const text = this.says[`${L.id}/${s.id}`]?.title;
      if (!text) continue;
      const [x0, z0, x1, z1] = s.big ? [s.big.box[0], s.big.box[1], s.big.box[2], s.at[2] + 5] : [s.at[0] - 4.5, s.at[2] - 3.5, s.at[0] + 4.5, s.at[2] + 3];
      const corners = [x0, x1].flatMap((cx) => [z0, z1].flatMap((cz) => [0, 7].map((cy) => [this.SX(cx, cy, cz), this.SY(cx, cy, cz)] as const)));
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      if (x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys) && (!best || z1 > best.z)) best = { text, z: z1 };
    }
    return best?.text;
  }

  private says: Record<string, StationInput> = {};

  private crateAt(x: number, y: number): Crate | undefined {
    const K = this.K;
    return [...this.crates.values()]
      .filter((c) => Math.abs(x - this.SX(c.e.x, c.e.y, c.e.z)) < K && y > this.SY(c.e.x, c.e.y, c.e.z) - 1.8 * K && y < this.SY(c.e.x, c.e.y, c.e.z) + 0.6 * K)
      .sort((a, b) => this.SY(b.e.x, b.e.y, b.e.z) - this.SY(a.e.x, a.e.y, a.e.z))[0];
  }

  private figureAt(clientX: number, clientY: number): Figure | undefined {
    const r = this.root.getBoundingClientRect();
    const s = this.scale();
    const x = (clientX - r.left) / s;
    const y = (clientY - r.top) / s;
    const h = this.figureH();
    return [...this.figures.values()]
      .filter((f) => Math.abs(x - this.SX(f.e.x, f.e.y, f.e.z)) < h * 0.24 && y < this.SY(f.e.x, f.e.y, f.e.z) + 4 && y > this.SY(f.e.x, f.e.y, f.e.z) - h)
      .sort((a, b) => this.SY(b.e.x, b.e.y, b.e.z) - this.SY(a.e.x, a.e.y, a.e.z))[0];
  }

  /** Brick-banded chimney with a rim, a ladder line and a drifting plume. */
  private stack(x: number, z: number, r: number, hgt: number, ph: number): void {
    const c = this.ctx;
    const K = this.K;
    const fy = this.floorAt(x, z);
    const N = 16;
    const ring = (y: number, rr = r): Vec3[] => Array.from({ length: N }, (_, i) => [x + Math.cos((i / N) * 6.2832) * rr, y, z + Math.sin((i / N) * 6.2832) * rr] as Vec3);
    // cast shadow: a long soft smear away from the sun
    for (const [f, a] of [[1, 0.05], [0.8, 0.06], [0.55, 0.07]] as const) {
      c.fillStyle = `rgba(24,34,66,${a})`;
      const dx = Math.min(8, hgt * 0.5) * f;
      this.poly([[x - r * 1.1, fy, z - r * 1.1], [x + r * 1.1, fy, z - r * 1.1], [x + r * 1.1 + dx, fy, z - r * 1.1 + dx * 0.6], [x - r * 1.1 + dx, fy, z + r * 1.1 + dx * 0.6], [x - r * 1.1, fy, z + r * 1.1]]);
      c.fill();
    }
    // base block
    this.prism(x - r * 1.5, z - r * 1.5, x + r * 1.5, z + r * 1.5, fy, fy + 1.1, '#cfd6e6');
    this.finish(x - r * 1.5, z - r * 1.5, x + r * 1.5, z + r * 1.5, fy, fy + 1.1);
    const taper = (y: number) => r * (1 - 0.22 * ((y - fy) / hgt));
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * 6.2832;
      const a1 = ((i + 1) / N) * 6.2832;
      const m = (a0 + a1) / 2;
      const nx = Math.cos(m);
      const nz = Math.sin(m);
      if (nx * this.SIN + nz * this.COS <= 0) continue;
      const lit = (nx * 0.906 - nz * 0.42 + 1) / 2;
      const bands = 9;
      for (let b = 0; b < bands; b++) {
        const ya = fy + 1.1 + ((hgt - 1.1) * b) / bands;
        const yb = fy + 1.1 + ((hgt - 1.1) * (b + 1)) / bands;
        const red = b % 2 === 1 && b > 2;
        const base = red ? '#d9573f' : '#eef1f8';
        const rA = taper(ya);
        const rB = taper(yb);
        c.fillStyle = World.mix(base, -0.08 - 0.3 * lit);
        this.poly([[x + Math.cos(a0) * rA, ya, z + Math.sin(a0) * rA], [x + Math.cos(a1) * rA, ya, z + Math.sin(a1) * rA], [x + Math.cos(a1) * rB, yb, z + Math.sin(a1) * rB], [x + Math.cos(a0) * rB, yb, z + Math.sin(a0) * rB]]);
        c.fill();
      }
    }
    // rim: a dark mouth with a lit lip
    const top = fy + hgt;
    c.fillStyle = '#c3cbdd';
    this.poly(ring(top, taper(top) + 0.12));
    c.fill();
    c.fillStyle = '#1d2436';
    this.poly(ring(top, taper(top) - 0.1));
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.7)';
    c.lineWidth = Math.max(0.7, 0.05 * K);
    this.poly(ring(top, taper(top) + 0.12));
    c.stroke();
    // plume: soft puffs that rise, widen and fade (still when motion is reduced)
    for (let i = 0; i < 5; i++) {
      const p = (this.t * 0.16 + ph + i / 5) % 1;
      const py = top + 0.6 + p * 7;
      const X = this.SX(x + p * 1.8, py, z + p * 1.1);
      const Y = this.SY(x + p * 1.8, py, z + p * 1.1);
      const rr = (0.55 + p * 1.5) * K;
      const g = c.createRadialGradient(X, Y, 0, X, Y, rr);
      g.addColorStop(0, `rgba(245,247,252,${(0.55 * (1 - p)).toFixed(3)})`);
      g.addColorStop(1, 'rgba(245,247,252,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(X, Y, rr, 0, 6.2832);
      c.fill();
    }
    this.calls += 1;
  }

  /** A pipe run: a thin box with a lit top and two supports. */
  private pipe(x0: number, z0: number, x1: number, z1: number, y: number, w = 0.32): void {
    const x = Math.min(x0, x1), X = Math.max(x0, x1), z = Math.min(z0, z1), Z = Math.max(z0, z1);
    this.prism(x - w / 2, z - w / 2, X + w / 2, Z + w / 2, y, y + w, '#e5e9f3', undefined, '#9aa5bf', '#bcc5da');
  }

  /**
   * The intake corner and the strips between lines get an industrial look (c34): chimneys and storage tanks with pipes
   * behind the first line's start and glass rooms on the back strip. Everything is derived from the layout. No people:
   * every person in the plant is one AI (REQ-655).
   */
  private dress(): void {
    const L0 = this.lines.find((l) => !l.road);
    const zones = this.o.layout.zones ?? [];
    if (!L0 || !zones.length) return;
    const hall = zones.find((z) => z.id === 'hall');
    const p0 = L0.pts[0] as Vec3;
    const zb = (hall ? hall.box[1] : p0[2] - 8) + 1.1;
    const xs = p0[0];
    const fl = (x: number, z: number) => this.floorAt(x, z);
    const place = (x: number, z: number, fn: () => void) => {
      const e = this.ent('', x, 0, z, 1);
      e.fn = fn;
      return e;
    };
    // storage tanks and pipes at the intake end
    const tanks: [number, number, number][] = [[xs - 6.4, 1.3, 5], [xs - 2.8, 1.15, 4.2], [xs + 0.6, 1, 3.6]];
    for (const [tx, r, h] of tanks) {
      const t: Extract<Scenery, { k: 'tank' }> = { k: 'tank', x: tx, z: zb, r, h, top: '#eef1f8', band: '#46d6f0' };
      place(tx, zb, () => {
        this.tank(t);
        this.finishTank(t);
      });
    }
    place(xs - 2.6, zb, () => this.pipe(xs - 6.4, zb, xs + 0.6, zb, fl(xs, zb) + 1.0, 0.3));
    // chimneys with a plume
    const stacks: [number, number, number][] = [[xs + 10, 0.8, 13], [xs + 13.6, 0.65, 10.5]];
    stacks.forEach(([sx, r, h], i) => place(sx, zb, () => this.stack(sx, zb, r, h, i * 0.37)));
    // glass rooms in the free gaps between the first lines, between two station columns
    const rows = this.lines.filter((l) => !l.road);
    const hx1 = hall ? hall.box[2] - 5 : xs + 40;
    const cols = [...new Set(rows[0]?.stations.map((st) => st.at[0]) ?? [])].sort((a, b) => a - b);
    let made = 0;
    for (let gi = 0; gi + 1 < rows.length && made < 6; gi++) {
      const za = (rows[gi] as ResolvedLine).pts[0]?.[2] ?? 0;
      const zc = (rows[gi + 1] as ResolvedLine).pts[0]?.[2] ?? 0;
      const rz = za + (zc - za) * 0.5;
      for (let ci = 0; ci + 1 < cols.length && made < 6; ci++) {
        if (gi % 2 !== ci % 2) continue;
        const rx = ((cols[ci] as number) + (cols[ci + 1] as number)) / 2;
        if (rx + 3.5 > hx1) continue;
        this.ent('meeting0', rx, fl(rx, rz) + 0.02, rz, 0.3);
        made++;
      }
    }
  }

  /** A band and a light seam on a tank's visible side; the tank sprite itself is plain. */
  private finishTank(t: Extract<Scenery, { k: 'tank' }>): void {
    const c = this.ctx;
    const K = this.K;
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = Math.max(0.6, 0.06 * K);
    const fy = this.floorAt(t.x, t.z);
    const a = Math.atan2(-0.42, 0.906) + 3.14;
    const px = t.x + Math.cos(a) * t.r;
    const pz = t.z + Math.sin(a) * t.r;
    c.beginPath();
    c.moveTo(this.SX(px, fy + 0.1, pz), this.SY(px, fy + 0.1, pz));
    c.lineTo(this.SX(px, fy + t.h, pz), this.SY(px, fy + t.h, pz));
    c.stroke();
  }

  /** A sheet or overlay covers the world: stop drawing until uncovered. */
  setCovered(v: boolean): void {
    this.covered = v;
    this.lastT = 0;
    if (!v && !this.raf && !this.destroyed) this.raf = requestAnimationFrame((n) => this.frame(n));
  }

  /**
   * Frames drawn since start, draw calls of the last frame, frames per second over the last second. `placed`: every label
   * stands where the last frame put it, and nothing changed since. The next frame places the labels before it paints, so an
   * unplaced label is never on screen, but who reads their boxes between two frames must wait for this.
   */
  stats(): { frames: number; placed: boolean; calls: number; fps: number; crates: number; /** Figures: one per AI. */ workers: number; /** Figures of AIs that have ended and are on their way out. */ leaving: number; /** Figures of workers that run now (the coordinator not counted). */ working: number; benches: number; rooms: number; lamps: string[]; bays: number; lit: number; walkers: number; trucks: number; buildings: number; /** Seconds since the rocket left, while one is in the air. */ flight?: number; /** The pictures the machine room shows now. */ fx: string[] } {
    const lamps = [...new Set([...this.crates.values()].map((c) => c.e.dot).filter((d): d is string => !!d))].sort();
    const rooms = [...this.meetPins.values()].filter((p) => p.d.style.display !== 'none').length;
    return { frames: this.frameCount, placed: this.frameCount > 0 && !(this.camDirty || this.pinsDirty || this.measure), calls: this.lastCalls, fps: Math.round(this.fpsNow), crates: this.crates.size, workers: [...this.figures.values()].filter((f) => !f.bye).length, leaving: [...this.figures.values()].filter((f) => f.bye).length, working: [...this.figures.values()].filter((f) => !f.bye && f.w.state === 'work' && f.w.kind !== 'lead').length, benches: [...this.figures.values()].filter((f) => f.desk).length, rooms, lamps, bays: this.bays.length, lit: Math.min(this.bayUsed, this.bays.length), walkers: [...this.figures.values()].filter((f) => f.path.length).length, trucks: this.trucks.length, buildings: this.facs.size, fx: this.room.shown(), ...(this.campus.flying() === undefined ? {} : { flight: this.campus.flying() as number }) };
  }

  ring(x: number, y: number, z: number, r: number, col: string, w: number, a: number): void {
    const c = this.ctx;
    c.globalAlpha = a;
    c.strokeStyle = col;
    c.lineWidth = w;
    c.beginPath();
    for (let i = 0; i <= 24; i++) {
      const g = (i / 24) * Math.PI * 2;
      const X = this.SX(x + Math.cos(g) * r, y, z + Math.sin(g) * r);
      const Y = this.SY(x + Math.cos(g) * r, y, z + Math.sin(g) * r);
      if (i) c.lineTo(X, Y);
      else c.moveTo(X, Y);
    }
    c.stroke();
    c.globalAlpha = 1;
  }

  private frame(now: number): void {
    this.raf = 0;
    if (this.destroyed) return;
    // covered: no frame is asked for until it is uncovered
    if (!this.covered) this.raf = requestAnimationFrame((n) => this.frame(n));
    if (document.hidden || this.covered) {
      this.lastT = 0;
      this.fpsNow = 0;
      return;
    }
    // nobody moves the plant: a phone's battery needs no more than a few frames a second
    if (this.o.idleFps && !this.camDirty && !this.pinsDirty && now - this.movedAt > 400 && now - this.lastDraw < 1000 / this.o.idleFps - 4) return;
    this.lastDraw = now;
    const dt = this.lastT ? Math.min(0.1, (now - this.lastT) / 1000) : 0.016;
    this.lastT = now;
    if (!this.reduce) this.t += dt;
    this.frameCount++;
    this.fpsFrames++;
    if (now - this.fpsT > 1000) {
      this.fpsNow = (this.fpsFrames * 1000) / (now - this.fpsT);
      this.fpsFrames = 0;
      this.fpsT = now;
    }
    if (this.camDirty) {
      this.applyCam();
      this.placePlate();
      this.pinsDirty = true;
    }
    for (const c of this.crates.values()) {
      if (c.to === undefined) continue;
      c.t = (c.t ?? 0) + dt * 1000;
      const p = Math.min(1, c.t / 1800);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      this.setD(c, (c.from as number) + ((c.to as number) - (c.from as number)) * e);
      if (p >= 1) delete c.to;
    }
    const ctx = this.ctx;
    ctx.setTransform(this.BS, 0, 0, this.BS, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    this.calls = 0;
    if (!this.o.layout.plate) this.drawFloor();
    this.drawWaitBay();
    for (const b of this.beaconPins.values()) {
      const k = (this.t * 0.7 + b.p) % 1;
      this.ring(b.x, b.y, b.z, 2.4 * (0.6 + k * 1.6), '#f59a23', 2, 0.9 * (1 - k));
    }
    const g = this.o.layout.cage && this.o.layout.release;
    if (g) this.campus.gateMark(g[0], g[2] - 5, this.gateHot);
    for (const p of this.runStations) {
      const k = (this.t * 0.9) % 1;
      this.ring(p[0], 0.6, p[2], 3 + k * 3, '#2f62e0', 2.5, 0.9 * (1 - k));
    }
    for (const t of this.trucks) this.placeTruck(t);
    for (const [id, f] of this.figures) {
      this.placeFigure(f, this.reduce ? 0 : dt);
      this.placeCarried(f);
      this.leave(id, f);
    }
    if (!this.reduce) this.lineAct.forEach((n, li) => (this.lineT[li] = (this.lineT[li] ?? 0) + (n ? dt * Math.min(1.6, 0.6 + 0.25 * n) : 0)));
    const depth = (e: Ent) => e.x * this.SIN + e.z * this.COS + (e.bias ?? 0);
    this.ents.sort((a, b) => depth(a) - depth(b));
    const K = this.K;
    this.room.drawFans();
    for (const e of this.ents) {
      if (e.hide) continue;
      if (e.small) {
        this.drawEnt(e);
        continue;
      }
      const [x, z] = e.foot ?? [e.x, e.z];
      const [X, Y] = [this.SX(x, 0.6, z), this.SY(x, 0.6, z)];
      ctx.save();
      ctx.translate(X, Y);
      ctx.scale(GROW, GROW);
      ctx.translate(-X, -Y);
      this.drawEnt(e);
      ctx.restore();
    }
    const fh = this.figureH();
    this.room.draw([
      // nor over a parcel a machine works on
      ...[...this.crates.values()].filter((c) => this.onDock.has(c.id)).map((c) => ({ x: this.SX(c.e.x, c.e.y, c.e.z) - K, y: this.SY(c.e.x, c.e.y, c.e.z) - 1.8 * K, w: 2 * K, h: 2.4 * K })),
      ...this.pins.flatMap((p) => (p.w && !p.gone && p.cx !== undefined && p.ty !== undefined ? [{ x: p.cx - p.w / 2, y: p.ty - p.h, w: p.w, h: p.h }] : [])),
      // no badge over a person either
      ...[...this.figures.values()].map((f) => ({ x: this.SX(f.e.x, f.e.y, f.e.z) - fh / 4, y: this.SY(f.e.x, f.e.y, f.e.z) - fh, w: fh / 2, h: fh })),
    ]);
    const pa = 0.13 + 0.07 * Math.sin(this.t * 3);
    for (const b of this.beaconPins.values()) {
      const X = this.SX(b.x, b.y, b.z);
      const Y = this.SY(b.x, b.y, b.z);
      const H = 30 * K * 0.857;
      const g = ctx.createLinearGradient(0, Y - H, 0, Y);
      g.addColorStop(0, 'rgba(245,154,35,0)');
      g.addColorStop(1, `rgba(245,154,35,${pa * 2})`);
      ctx.fillStyle = g;
      ctx.fillRect(X - K, Y - H, 2 * K, H);
    }
    this.lastCalls = this.calls;
    if (this.pinsDirty || this.measure) this.placePins();
    this.camDirty = false;
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVis);
    this.root.remove();
  }
}
