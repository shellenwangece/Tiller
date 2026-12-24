// The views the pages read, kept as text with a number for every change, and the main thread's side of the HTTP thread: it
// is sent each change, and it hands over the commands. A page that reconnects gets only what it missed.
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { diff, type StreamPatch } from '@tiller/protocol';
import type { Kind } from '../contract/events.ts';
import type { Caller, Part } from '../contract/ports.ts';
import { SCOPED_VIEWS } from '../contract/projects.ts';
import { FILLED_BY, type Shapes } from '../contract/shapes.ts';
import { EMPTY } from './empty.ts';
import { NOT_TAKEN, TAKEN, WAITS, type Age, type ThreadData, type ToMain, type ToThread } from './wire.ts';

type Key = keyof Shapes;
const KEYS = Object.keys(FILLED_BY) as Key[];
const COCKPIT = 'cockpit.';
const VIEWS = [...new Set(KEYS.map((k) => (k.startsWith(COCKPIT) ? 'cockpit' : k)))];
type Fault = (where: string, e: unknown) => void;

/** Every shape by its owner. One that fails keeps what it showed last, and the others do not notice. */
export class Board {
  /** By key, or `key@project` for a view that differs by project. */
  private readonly made = new Map<string, unknown>();
  private readonly behind = new Set<string>(KEYS);
  constructor(private readonly parts: () => Part[], private readonly fault: Fault, private readonly projects: () => string[] = () => []) {}

  /** `project`: as it is for that one. A view that does not differ by project, and every view without one, is of the whole factory. */
  get<K extends Key>(key: K, project?: string): Shapes[K] {
    const own = project === undefined ? undefined : (this.parts().map((p) => p.of?.(project)[key]).find(Boolean) as (() => Shapes[K]) | undefined);
    const id = own ? `${key}@${project}` : key;
    if (this.behind.delete(id) || (own && !this.made.has(id))) {
      const make = own ?? (this.parts().map((p) => p.views[key]).find(Boolean) as (() => Shapes[K]) | undefined);
      try {
        if (make) this.made.set(id, make());
      } catch (e) {
        this.fault(`view ${id}`, e);
      }
    }
    return (this.made.has(id) ? this.made.get(id) : EMPTY[key]) as Shapes[K];
  }
  /** What the pages read: of one project when the name carries one, else of the whole factory. */
  view(name: string): unknown {
    const [base = name, project] = name.split('@');
    return base === 'cockpit' ? Object.fromEntries(KEYS.filter((k) => k.startsWith(COCKPIT)).map((k) => [k.slice(COCKPIT.length), this.get(k, project)])) : this.get(base as Key, project);
  }
  /** The names a change of these views touches: each as it is, and as it is for every project. */
  names(views: string[]): string[] {
    const projects = this.projects();
    return views.flatMap((v) => [v, ...(SCOPED_VIEWS.includes(v) ? projects.map((p) => `${v}@${p}`) : [])]);
  }
  /** These kinds of events came in (without: time went by). Gives the views that may read differently now. */
  changed(kinds?: ReadonlySet<Kind>): string[] {
    const out = new Set<string>(['ro']); // the phone's copy is made of all others
    this.behind.add('ro');
    for (const p of this.parts()) for (const key of Object.keys(p.views) as Key[]) {
      const reads = p.reads?.[key];
      if (kinds && reads && !reads.some((k) => kinds.has(k))) continue;
      this.behind.add(key);
      for (const id of this.made.keys()) if (id.startsWith(`${key}@`)) this.behind.add(id);
      out.add(key.startsWith(COCKPIT) ? 'cockpit' : key);
    }
    return [...out];
  }
}

/** The longest a stop waits for commands that were taken. */
const FINISH_MS = 15_000;

export type WebOptions = Omit<ThreadData, 'started'> & {
  board: Board;
  command: (name: string, body: Record<string, unknown>, who: Caller) => Promise<{ status: number; body: unknown }>;
  fault: Fault;
  beat: () => Omit<Extract<ToThread, { t: 'beat' }>, 't'>;
  onAge?: (age: { ui: Age; code: Age }) => void;
  /** Are the views of what is on the disk? `writing`: in a moment; `stuck`: not for now, the pages keep what they have. */
  disk?: () => 'saved' | 'writing' | 'stuck';
  onStuck?: (key: string, text: string) => void;
  /** Shortest time between two pushes of one view. */
  gapMs?: number;
};

export class Web {
  port: number;
  phonePort: number | undefined;
  /** New per start: a number of another run cannot be resumed. */
  readonly epoch = randomBytes(4).toString('hex');
  rev = 0;
  /** False until the log is open and the parts are there: commands wait, the page and the health check answer. */
  private open = false;
  private stopping = false;
  private isReady = (): void => {};
  /** The first views are there and commands are taken. */
  readonly ready = new Promise<void>((r) => (this.isReady = r));
  private readonly values = new Map<string, { value: unknown; text: string }>();
  private readonly behind = new Set<string>(VIEWS);
  private readonly pushed = new Map<string, number>();
  private streams = 0;
  /** The views the open streams listen to. */
  private wanted = new Set<string>();
  private walking = false;
  private readonly early: Extract<ToMain, { t: 'command' }>[] = [];
  private readonly syncs: Extract<ToMain, { t: 'sync' }>[] = [];
  private readonly running = new Set<Promise<void>>();
  private thread: Worker | undefined;
  private gone: Promise<void> = Promise.resolve();
  private started: string | undefined;
  private readonly beat: ReturnType<typeof setInterval>;

  constructor(private readonly o: WebOptions) {
    this.port = o.port;
    this.beat = setInterval(() => this.tell({ t: 'beat', ...o.beat() }), 1000);
    this.beat.unref();
  }

  private tell(m: ToThread): void {
    this.thread?.postMessage(m);
  }

  /** Resolves when the port answers. Rejects with the listen error's `code`. */
  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const { board: _b, command: _c, fault: _f, beat: _l, onAge: _a, disk: _d, onStuck: _s, gapMs: _g, ...data } = this.o;
      const w = new Worker(new URL('./thread.ts', import.meta.url), { workerData: { ...data, port: this.port, ...(this.started ? { started: this.started } : {}) } satisfies ThreadData });
      this.thread = w;
      this.gone = new Promise((r) => w.once('exit', () => r()));
      let up = false;
      w.on('message', (m: ToMain) => {
        if (m.t === 'failed') return reject(Object.assign(new Error(m.message), { code: m.code }));
        if (m.t !== 'ready') return this.hear(m);
        up = true;
        this.port = m.port;
        this.phonePort = m.phone;
        if (this.open) this.sendAll();
        resolve();
      });
      w.on('error', (e) => (up ? this.o.fault('http thread', e) : reject(e)));
      w.on('exit', () => {
        if (this.stopping || this.thread !== w || !up) return;
        // the page and the health check live there: another one at once, on the same port
        this.o.fault('http thread', new Error('it ended; a new one starts'));
        this.streams = 0;
        this.wanted.clear();
        setTimeout(() => void (this.stopping || this.listen().catch((e: unknown) => this.o.fault('http thread', e))), 200).unref();
      });
    });
  }

  /** The parts are there: the first views go out and the commands that waited run. */
  start(): void {
    for (const v of this.o.board.names(VIEWS)) this.behind.add(v);
    const next = (): void => {
      if (this.stopping) return;
      if (this.o.disk?.() === 'writing') return void setTimeout(next, 5);
      if (this.refreshOne(true)) return void setImmediate(next);
      this.open = true;
      this.sendAll();
      for (const m of this.early.splice(0)) this.take(m);
      this.isReady();
      this.walk();
    };
    next();
  }

  private hear(m: ToMain): void {
    if (m.t === 'open') {
      this.streams = m.streams;
      this.wanted = new Set(m.want);
    } else if (m.t === 'sync') this.syncs.push(m);
    else if (m.t === 'command') return this.open || this.stopping ? this.take(m) : void this.early.push(m);
    else if (m.t === 'age') {
      this.started ??= m.started;
      return this.o.onAge?.({ ui: m.ui, code: m.code });
    } else if (m.t === 'stuck') return this.o.onStuck?.(m.key, m.text);
    this.walk();
  }

  private take(m: Extract<ToMain, { t: 'command' }>): void {
    if (this.stopping) return this.tell({ t: 'answer', n: m.n, ...NOT_TAKEN });
    if (Atomics.compareExchange(m.flag, 0, WAITS, TAKEN) !== WAITS) return;
    const run = this.o.command(m.name, m.body, m.who).then((a) => this.tell({ t: 'answer', n: m.n, status: a.status, body: a.body }));
    this.running.add(run);
    void run.finally(() => this.running.delete(run));
  }

  // ---- the views ----

  /** Something these views read changed. Those somebody listens to are made again soon, one per turn, each at most once in `gapMs`; the others when somebody reads them. */
  changed(views: string[]): void {
    this.forget();
    for (const v of this.o.board.names(views)) this.behind.add(v);
    this.walk();
  }
  /** A project that was taken out of the settings leaves nothing behind: an open page takes a new snapshot. */
  private forget(): void {
    const now = new Set(this.o.board.names(VIEWS));
    const gone = [...this.values.keys()].filter((k) => !now.has(k));
    if (!gone.length) return;
    for (const k of gone) {
      this.values.delete(k);
      this.behind.delete(k);
    }
    this.rev++;
    if (this.open) this.sendAll();
  }
  /** Does an open page still have to be told something? */
  get waiting(): boolean {
    return this.walking || !this.open || (this.streams > 0 && this.due().length > 0);
  }

  /** The views behind that are to be made now: read, listened to, or never made (a new one has to be there to be named). */
  private due(): string[] {
    const read = new Set(this.syncs.flatMap((s) => s.views));
    return [...this.behind].filter((v) => !this.values.has(v) || read.has(v) || (this.streams > 0 && this.wanted.has(v)));
  }

  /** Makes one view that is due; false when there is none. `now`: somebody waits for it, so the gap does not count. */
  private refreshOne(now: boolean): boolean {
    if (this.o.disk && this.o.disk() !== 'saved') return false;
    const t = Date.now();
    const v = this.due().find((x) => now || t >= (this.pushed.get(x) ?? 0) + (this.o.gapMs ?? 1000));
    if (v === undefined) return false;
    this.behind.delete(v);
    const text = JSON.stringify(this.o.board.view(v)) ?? 'null';
    const old = this.values.get(v);
    if (old?.text === text) return true;
    const value = JSON.parse(text) as unknown;
    this.values.set(v, { value, text });
    if (!this.open) return true;
    this.pushed.set(v, t);
    const p: StreamPatch = { rev: ++this.rev, view: v, ops: diff(old?.value, value) };
    this.tell({ t: 'views', epoch: this.epoch, rev: this.rev, full: false, views: { [v]: text }, patches: [{ rev: p.rev, view: v, text: JSON.stringify(p) }] });
    return true;
  }
  /** Goes on while a page is open or a read waits; without either the views stay behind until somebody asks. */
  private walk(): void {
    if (this.walking || !this.open || this.stopping) return;
    this.walking = true;
    const step = (): void => {
      if (this.stopping) return void (this.walking = false);
      const asked = this.syncs.length;
      if ((asked > 0 || (this.streams > 0 && this.due().length > 0)) && this.o.disk?.() === 'writing') return void setTimeout(step, 5);
      if ((asked > 0 || this.streams > 0) && this.refreshOne(asked > 0)) return void setImmediate(step);
      for (const { n } of this.syncs.splice(0, asked)) this.tell({ t: 'synced', n });
      this.walking = false;
      if (this.streams > 0 && this.due().length > 0) setTimeout(() => this.walk(), 100).unref();
    };
    setImmediate(step);
  }
  private sendAll(): void {
    this.tell({ t: 'views', epoch: this.epoch, rev: this.rev, full: true, views: Object.fromEntries([...this.values].map(([k, x]) => [k, x.text])), patches: [] });
  }

  /** What was taken is finished and answered; what was not is told so. Then the port closes. */
  async close(): Promise<void> {
    this.stopping = true;
    clearInterval(this.beat);
    for (const m of this.early.splice(0)) this.take(m);
    await Promise.race([Promise.allSettled(this.running), new Promise((r) => setTimeout(r, FINISH_MS).unref())]);
    this.tell({ t: 'close' });
    const kill = setTimeout(() => void this.thread?.terminate(), 2000);
    await this.gone;
    clearTimeout(kill);
  }
}
