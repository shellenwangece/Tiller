// The new Tiller: puts the parts together and serves them. The port answers first; then the log opens, the parts are made,
// and what was sent meanwhile is done. One process has a home at a time.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { repoSetting, type Kind } from './contract/events.ts';
import type { Attempts, Caller, Clock, Effects, Env, Log, Outside, Part, Settings } from './contract/ports.ts';
import { projectNames, sharedRepo } from './contract/projects.ts';
import { COMMANDS } from './contract/shapes.ts';
import { guardModelStarts } from './effects/model-gate.ts';
import { alive, claimHome, leaveHome, notLive, pidStart, readServing, ROOT, UI_DIR, type Factory, type Serving } from './front/home.ts';
import { secret } from './front/login.ts';
import { makeFront } from './front/part.ts';
import { Asked } from './front/questions.ts';
import { Board, Web } from './front/web.ts';
import type { Age, ThreadData } from './front/wire.ts';
import { Rounds } from './rounds.ts';
import { Scheduler } from './schedule.ts';
import { SteadyClock } from './state/clock.ts';
import { EventLog } from './state/log.ts';

/** The other parts, each made once. `work` also owns the two ports the others use; `outside` runs a process of its own. */
export type Makers = {
  work(o: { home: string; clock: Clock; log: Log; outside: Outside; settings: Settings; mode: Effects['mode']; url: string; fault: Env['fault'] }): { effects: Effects & { register(doers: NonNullable<Part['doers']>, observers?: Part['observers']): void }; attempts: Attempts; part: Part };
  state(env: Env): Part;
  outside(env: Omit<Env, 'outside'>): { outside: Outside; part: Part; close?(): Promise<void> | void };
};
export type StartOptions = {
  home: string;
  factory: Factory;
  port: number;
  version: string;
  makers: Makers;
  clock?: Clock;
  uiDir?: string;
  /** Asked for by the installed service. It holds only in the home that was taken live (home.ts). */
  live?: boolean;
  phone?: { port: number; token: string };
  /** Where the phone hears of a disk that fails; default: the push address, in a live home. */
  alarm?: ThreadData['alarm'];
  gapMs?: number;
  heartbeatMs?: number;
  takeMs?: number;
  /** A test's way to every round, also to those of the parts made here. */
  tune?: (key: string, r: Round) => Round;
  /** Ends this process so that the service manager starts it again. */
  restart?: () => void;
};
type Round = NonNullable<Part['rounds']>[number];
export type Running ={ port: number; phonePort: number | undefined; url: string; env: Env; web: Web; board: Board; /** The first views are there. */ ready: Promise<void>; /** Every event is in the views an open page has. */ readonly caughtUp: boolean; close(): Promise<void> };

/** Views that change with the clock alone are made again this often. */
const AGAIN_MS = 15_000;
const FAULT_EVERY_MS = 60_000;
const RING_EVERY_MS = 30 * 60_000;
const factoryDir = (f: Factory, name: string): string => join(f.dir, name);

/** `settings.json`, read again when it changes. The object stays the same one, so every part sees the new values. */
class SettingsFile {
  readonly now = {} as Settings;
  private mark = '';
  constructor(private readonly file: string) {}
  /** Throws when it cannot be read; the settings of before then go on. */
  read(): boolean {
    const st = statSync(this.file);
    const mark = `${st.mtimeMs}:${st.size}`;
    if (mark === this.mark) return false;
    this.mark = mark;
    const s = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>;
    const wrong = [typeof s.factory !== 'string' && 'factory', !Array.isArray(s.repos) && 'repos', !Array.isArray(s.tools) && 'tools', (typeof s.drive !== 'object' || !['observe', 'drive'].includes(String(s.drive.mode))) && 'drive'].filter(Boolean);
    if (wrong.length) throw new Error(`settings.json: ${wrong.join(', ')} missing or wrong; the settings of before stay`);
    const twice = sharedRepo(s.projects, s.repos ?? []);
    if (twice) throw new Error(`settings.json: ${twice}; the settings of before stay`);
    for (const k of Object.keys(this.now)) delete (this.now as Record<string, unknown>)[k];
    Object.assign(this.now, { timezone: 'UTC', state: {}, work: {}, outside: {}, front: {} }, s);
    return true;
  }
}

export async function start(o: StartOptions): Promise<Running> {
  guardModelStarts();
  const clock = o.clock ?? new SteadyClock();
  const settings = new SettingsFile(factoryDir(o.factory, 'settings.json'));
  settings.read();
  const no = notLive(o.home);
  const mode = o.live && !no ? 'live' : 'withheld';
  const startStamp = pidStart(process.pid);
  const serving: Serving = { pid: process.pid, port: o.port, started_at: clock.now(), control_secret: secret(), version: o.version, ...(startStamp ? { pid_start: startStamp } : {}) };
  const before = readServing(o.home);
  const taken = (): Error => new Error(`a Tiller has this home already (pid ${readServing(o.home)?.pid})`);
  const died = before && `the one before (pid ${before.pid}, since ${before.started_at}) ended without closing`;
  if (alive(before)) throw taken();

  let log: EventLog | undefined;
  let parts: Part[] = [];
  let lastTick: string | null = null;
  let jumped = false;
  let closed = false;
  let closing = false;
  let closeReaders: (() => Promise<void> | void) | undefined;
  let age: { ui: Age; code: Age } = { ui: 'unknown', code: 'unknown' };
  let scheduler: Scheduler | undefined;
  const told = new Map<string, number>();
  /** An error nobody waits for: in the journal always, in the log at most once a minute for one place. */
  const fault = (where: string, error: unknown): void => {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`${where}: ${text}`);
    if (!log || closed || Date.now() - (told.get(where) ?? 0) < FAULT_EVERY_MS) return;
    told.set(where, Date.now());
    try {
      log.append({ kind: 'self', ref: 'fault', data: { text: `${where}: ${text}`.slice(0, 2000) } });
    } catch (e) {
      console.error(`fault not stored: ${String(e)}`);
    }
  };
  const board = new Board(() => parts, fault, () => projectNames(settings.now));
  /** A task that ran over its limit. Set when the log is there. */
  let overdue: (key: string, text: string) => void = (key, text) => console.error(`stuck: ${key}: ${text}`);

  /** Who may send what is decided here, by the way it came in; what it does is the part's. */
  async function command(name: string, body: Record<string, unknown>, who: Caller): Promise<{ status: number; body: unknown }> {
    const ask = name.startsWith('GET ');
    const key = ask ? name.slice(4) : name;
    const known = Object.hasOwn(COMMANDS, key) ? COMMANDS[key] : undefined;
    const run = parts.map((p) => p.commands?.[key]).find(Boolean);
    if (!known || !run || (known.ask === true) !== ask || !allowed(key, who)) return { status: 404, body: { error: 'not found' } };
    const had = Number(log?.one('SELECT max(seq) AS n FROM event')?.n ?? 0);
    const grew = (): boolean => Number(log?.one('SELECT max(seq) AS n FROM event')?.n ?? 0) > had;
    let a: Awaited<ReturnType<typeof run>> | undefined;
    try {
      // what it stored is on the disk when it returns: the answer can say that it is done
      a = await run(body, who);
      return a;
    } catch (e) {
      const stored = grew() || a !== undefined;
      fault(name, e);
      return { status: 500, body: stored ? { code: 'in_doubt', error: 'something went wrong on the way: look on the page, or send the same again' } : { code: 'not_done', error: `nothing was stored: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500) } };
    }
  }

  // a disk that fails or stands: the HTTP thread rings, since nothing can be stored then and this thread may stand (thread.ts)
  const alarm = o.alarm ?? (mode === 'live' && process.env.TILLER_NTFY_URL ? { url: process.env.TILLER_NTFY_URL } : undefined);
  const web = new Web({
    port: o.port, version: o.version, startedAt: Date.now(), controlSecret: serving.control_secret, home: o.home, uiDir: o.uiDir ?? UI_DIR,
    factory: { id: o.factory.id, name: o.factory.name, ...(o.factory.key ? { key: o.factory.key } : {}) }, ...(o.heartbeatMs ? { heartbeatMs: o.heartbeatMs } : {}), ...(o.takeMs ? { takeMs: o.takeMs } : {}), ...(o.phone ? { phone: o.phone } : {}), ...(o.gapMs === undefined ? {} : { gapMs: o.gapMs }),
    beat: () => ({ last_tick: lastTick, ...(log?.trouble() ? { trouble: `记录写不进磁盘：${log.trouble()} · The log is not written` } : {}) }),
    // only the installed service can be started again, and it is given the way to
    ...(o.restart ? { service: true } : {}), board, command, fault, onAge: (a) => { age = a; scheduler?.review(); },onStuck: (key, text) => overdue(key, text),
    ...(alarm ? { alarm } : {}),
  });
  const timers: ReturnType<typeof setInterval>[] = [];
  /** A start that did not get the home leaves the files of the one that has it. */
  let mine = false;
  try {
    await web.listen();
    // only now: whoever reads the file finds the port that answers. Of two that start at once one gets it
    mine = claimHome(o.home, { ...serving, port: web.port });
    if (!mine) throw taken();
    log = await EventLog.open(factoryDir(o.factory, 'log.db'), clock);
    const store = log;
    // what the states must know of a repository (RepoSetting)
    const releaseBranch = (): string => String((settings.now.outside as { release?: { branch?: string } } | undefined)?.release?.branch ?? 'main');
    const repos = (): void => settings.now.repos.forEach((r) => store.appendIfNew({ kind: 'setting', ref: `repo:${r.id}`, data: { by: 'tiller', value: repoSetting(r, releaseBranch()) } }));
    // a disk that takes nothing at the start must not keep the pages and the alarm from being there
    try {
      repos();
    } catch (e) {
      fault('settings', e);
    }
    // `work` asks the readers of `outside`, which store through the effects of `work`
    let readers: Outside | undefined;
    const outside: Outside = { ask: (source, limit) => (readers ? readers.ask(source, limit) : Promise.reject(new Error('the readers do not run yet'))), alive: () => readers?.alive() };
    // the parts keep their files in the folder of the factory
    const base = { home: o.factory.dir, clock, log, settings: settings.now, fault };
    const work = o.makers.work({ ...base, outside, mode, url: `http://127.0.0.1:${web.port}` });
    const env: Env = { ...base, effects: work.effects, attempts: work.attempts, questions: new Asked(log), outside };
    const out = o.makers.outside(env);
    readers = out.outside;
    closeReaders = out.close;
    const front = makeFront(env, { tillerHome: o.home, factory: o.factory, look: (key, project) => board.get(key, project), ask: async (name, body, who) => (await parts.map((p) => p.commands?.[name]).find(Boolean)?.(body, who)) ?? { status: 404, body: {} }, age: () => age, root: ROOT, ...(o.restart ? { restart: o.restart } : {}) });
    parts = [front, o.makers.state(env), work.part, out.part];
    for (const p of parts) work.effects.register(p.doers ?? {}, p.observers);
    log.append({ kind: 'self', ref: 'start', data: { text: `${o.version}, ${mode}${o.live && no ? `: ${no}` : ''}` } });
    // a clean end takes its file along
    if (died) log.append({ kind: 'self', ref: 'crash', data: { text: died } });

    // ---- rounds: each by its own clock and after its events, never twice at the same time, none for ever ----
    let rang = -Infinity;
    overdue = (key, text) => {
      console.error(`stuck: ${key}: ${text}`);
      try {
        store.append({ kind: 'self', ref: 'stuck', data: { text: `${key}: ${text}` } });
        // the alerts tell of every other round; of their own hang only this can, should the next one hang too
        if (key !== 'state/alerts' || performance.now() - rang < RING_EVERY_MS) return;
        rang = performance.now();
        void env.effects.ask('phone.push', `push:stuck:${key}:${clock.now()}`, { title: 'Tiller: tiller-sick', text: `${key}: ${text}` }).catch((e: unknown) => fault('stuck push', e));
      } catch (e) {
        fault('stuck', e);
      }
    };
    const runner = new Rounds({ now: () => clock.now(), fault, overdue: (key, text) => overdue(key, text), closing: () => closing });
    scheduler = new Scheduler({ rounds: runner, fault });
    const schedule = scheduler;
    const rounds = parts.flatMap((p) => (p.rounds ?? []).map((r) => ({ key: `${p.name}/${r.name}`, r }))).map(({ key, r }) => ({ key, r: o.tune ? o.tune(key, r) : r }));
    store.onChange((kinds: ReadonlySet<Kind>) => {
      // after the answer of the command that wrote it; a listener must not fail what is stored
      setImmediate(() => {
        if (closed) return;
        web.changed(board.changed(kinds));
        schedule.changed(kinds);
      });
    });
    timers.push(setInterval(() => {
      lastTick = new Date().toISOString();
      const off = clock instanceof SteadyClock ? Math.round(clock.off / 1000) : 0;
      if (off && !jumped) fault('clock', new Error(`the clock of this machine went ${off} s ${off > 0 ? 'ahead' : 'back'} at once; ours goes on and follows when it stays so for 15 minutes`));
      jumped = off !== 0;
      try {
        if (settings.read()) {
          repos();
          schedule.review();
        }
      } catch (e) {
        fault('settings', e);
      }
      web.changed(board.changed());
    }, AGAIN_MS));
    for (const t of timers) t.unref();
    lastTick = new Date().toISOString();
    web.start();
    // every round is due at once
    for (const { key, r } of rounds) schedule.add(key, r);
    return {
      port: web.port, phonePort: web.phonePort, url: `http://127.0.0.1:${web.port}`, env, web, board, ready: web.ready,
      get caughtUp() {
        return !web.waiting && runner.running === 0;
      },
      async close() {
        if (closing) return;
        closing = true;
        scheduler?.stop();
        for (const t of timers) clearInterval(t);
        await web.close();
        closed = true;
        await closeReaders?.();
        await store.close();
        leaveHome(o.home);
      },
    };
  } catch (e) {
    scheduler?.stop();
    for (const t of timers) clearInterval(t);
    closed = true;
    await web.close();
    await closeReaders?.();
    await log?.close();
    if (mine) leaveHome(o.home);
    throw e;
  }
}

/** What this machine's command line may send; everything else is the signed-in person's alone. */
const CLI = /^(drive\/(new_item|edit_item|drop_item|reopen_item|retry_item|ask_user|withdraw_question|record_answer|mode|ceiling|cancel|login|follow_up|take|coordinator_model|goal_new|goal_first|goal_change|goal_drop|goal_group|wait|ruling_add|ruling_link)|alerts\/ack|inbox(\/(done|reply|read))?|verify\/\w+|link|grant|where|project\/plan)$/;
/** And what the page may not: it is the coordinator's, or a verifier's. */
const NOT_PAGE = /^(drive\/(ask_user|withdraw_question|record_answer|goal_first|ruling_add|ruling_link)|inbox\/(done|reply)|verify\/\w+|where|project\/plan)$/;
/** A session of a worker, by the token Tiller gave it: only this. Whether the token is one is the part's to say. */
const ATTEMPT = /^verify\/(check|pass)$/;
function allowed(name: string, who: Caller): boolean {
  return who.by === 'attempt' ? ATTEMPT.test(name) : who.from === 'browser' ? !NOT_PAGE.test(name) : CLI.test(name);
}
