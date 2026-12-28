// When a turn of the coordinator starts. Each reads its context anew, so things that can wait are collected into one: it
// starts when the oldest has waited long enough, or at once for what is urgent, and takes everything that is open. The
// limits hold back only what can wait. No model is asked whether one is needed, and no row is given to two turns. While
// this is on, a session that waits for the inbox gets only what a turn answered by its model left open (REQ-801).
import type { Stored } from '../contract/events.ts';
import type { Answer, Clock, Doer, Effects, Log, Settings } from '../contract/ports.ts';
import { shownName } from '../contract/projects.ts';
import type { Shapes } from '../contract/shapes.ts';
import { STEP_NAMES, type State } from '../contract/states.ts';
import { scrub } from '../effects/scrub.ts';
import type { CoordinatorSettings, Turns } from '../effects/turn.ts';
import { field, isText, no, ok, type Body } from './cards.ts';
import { fromUser, inboxRows, rowLines, type InboxRow } from './rows.ts';

type Turn = { id: string; at: string; model: string; rows: string[]; end?: Stored<'turn'> };
const DEFAULTS = { batch_minutes: 25, max_per_hour: 6, max_per_day: 40, max_minutes: 30 };
const DEFAULT_MODEL = 'claude-sonnet-5-6';
const MODELS = [DEFAULT_MODEL, 'opus', 'fable', 'haiku'];
/** What is urgent runs beside a turn that runs; at most this many at once. */
const AT_ONCE = 6;
/** What is urgent passes the hourly limit up to this many times it; only the person's own words pass that too. */
const URGENT = 2;
const ROWS = 20;
/** Characters of the person's words one turn is given. */
const WORDS = 12_000;
/** The rows of a turn that never got an answer come back after this. */
const RETRY_MS = 10 * 60_000;
const SUMMARY_CHARS = 90_000;
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

export type WakerDeps = { log: Log; clock: Clock; settings: Settings; effects: Effects; turns: Turns; line: (args: string[]) => string };

export class Waker {
  constructor(private readonly d: WakerDeps) {}
  private get set(): CoordinatorSettings | undefined {
    return this.d.settings.front.coordinator as CoordinatorSettings | undefined;
  }
  private get limits(): typeof DEFAULTS {
    const s = this.set ?? {};
    const pick = (k: keyof typeof DEFAULTS): number => (typeof s[k] === 'number' && s[k] > 0 ? s[k] : DEFAULTS[k]);
    return { batch_minutes: s.batch_minutes === 0 ? 0 : pick('batch_minutes'), max_per_hour: pick('max_per_hour'), max_per_day: pick('max_per_day'), max_minutes: pick('max_minutes') };
  }
  private models(): string[] {
    const s = this.set;
    return [...new Set([s?.model || DEFAULT_MODEL, ...(s?.models?.length ? s.models : MODELS)])];
  }
  /** The one the person chose last, else the one of the settings. A turn that runs keeps its own. */
  private model(): string {
    // not `model`: a choice stored before REQ-699 does not stand above the settings of today
    const chosen = this.d.log.latest('setting', { ref: 'coordinator_model' })?.data.value;
    return typeof chosen === 'string' ? chosen : this.set?.model || DEFAULT_MODEL;
  }
  private list(): Turn[] {
    const all = this.d.log.events('turn');
    const ends = new Map(all.filter((t) => t.data.phase === 'ended').map((t) => [t.ref, t]));
    return all.filter((t) => t.data.phase === 'started').map((t) => {
      const end = ends.get(t.ref);
      return { id: t.ref, at: t.at, model: t.data.model ?? '', rows: t.data.about, ...(end ? { end } : {}) };
    });
  }
  private ago(ms: number): string {
    return new Date(Date.parse(this.d.clock.now()) - ms).toISOString();
  }
  private today(turns: Turn[]): Turn[] {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: this.d.settings.timezone });
    const now = day.format(new Date(this.d.clock.now()));
    return turns.filter((t) => day.format(new Date(t.at)) === now);
  }
  /** Never one an earlier turn had: that one dealt with it, or it stands in the inbox for the coordinator's own session. */
  private rowsFor(turns: Turn[]): InboxRow[] {
    const model = this.model();
    const had = new Set(turns.filter((t) => t.end?.data.why !== 'no_answer' || (t.end.at > this.ago(RETRY_MS) && t.model === model)).flatMap((t) => t.rows));
    let chars = 0;
    return inboxRows(this.d.log).filter((r) => !had.has(r.id)).filter((r) => !fromUser(r) || (chars += r.text.length) <= WORDS || chars === r.text.length).slice(0, ROWS);
  }
  private readonly dueAt = (r: InboxRow): number => Date.parse(r.since) + (r.urgent ? 0 : this.limits.batch_minutes * 60_000);

  private plan(turns: Turn[]): { rows?: InboxRow[]; held?: string } {
    const { max_per_hour: perHour, max_per_day: perDay } = this.limits;
    const hour = turns.filter((t) => t.at > this.ago(3_600_000)).length;
    const day = this.today(turns).length;
    const rows = this.rowsFor(turns);
    const due = rows.filter((r) => this.dueAt(r) <= Date.parse(this.d.clock.now()));
    if (!due.length) return {};
    const urgent = due.some((r) => r.urgent);
    const running = turns.filter((t) => !t.end).length;
    if (running && !urgent) return {};
    const over = day >= perDay ? `${day} wakes today, the most is ${perDay} (coordinator.max_per_day)` : hour >= perHour ? `${hour} wakes within an hour, the most is ${perHour} (coordinator.max_per_hour)` : undefined;
    if (over && !urgent) return { held: `${over}: only what is urgent wakes the coordinator` };
    if (hour >= perHour * URGENT && !due.some(fromUser)) return { held: `${hour} wakes within an hour: only a message of the user wakes the coordinator` };
    return running >= AT_ONCE ? { held: `${running} turns run at once and something urgent waits for one to end` } : { rows };
  }

  /** Turns are started here: switched on, a live Tiller, and nothing missing in the settings. */
  private on(): boolean {
    return this.set?.enabled === true && this.d.effects.mode === 'live' && !this.d.turns.problem(this.set, this.model());
  }
  /** When to look again by the clock; nothing while this is off. */
  next(): number | undefined {
    return this.set?.enabled === true ? 15_000 : undefined;
  }
  /**
   * What `tiller inbox wait` is given, so that two never answer one row. A row of a turn that runs is that turn's, also
   * when waking was switched off meanwhile. While turns are started the session gets only what a turn left open after an
   * answer of its model: a row without one is tried again by the next turn. A copy runs no turn: it gets every row.
   */
  forSession(rows: InboxRow[]): InboxRow[] {
    if (this.d.effects.mode !== 'live') return rows;
    // the last turn that had a row says whose it is
    const last = new Map(this.list().flatMap((t) => t.rows.map((r) => [r, t] as const)));
    const on = this.on();
    return rows.filter((r) => {
      const t = last.get(r.id);
      if (t && !t.end) return false;
      return !on || (t !== undefined && t.end?.data.why !== 'no_answer');
    });
  }

  /** The reason nobody is woken, stored when it changes. */
  private hold(why = ''): void {
    if ((this.d.log.latest('turn', { ref: 'held' })?.data.why ?? '') !== why) this.d.log.append({ kind: 'turn', ref: 'held', data: { phase: 'held', why } });
  }
  /** One look. A turn that runs is watched to its end also when waking was switched off meanwhile. */
  async round(): Promise<void> {
    const { log, effects, turns: units } = this.d;
    if (!this.set) return;
    // the turns in the history of a copy are the live Tiller's: they are neither watched nor stopped
    if (effects.mode !== 'live') return this.hold();
    for (const t of this.list().filter((x) => !x.end && x.at < this.ago(30_000))) {
      const alive = await units.alive(t.id);
      if (alive === 'yes' && t.at < this.ago(this.limits.max_minutes * 60_000)) await units.stop(t.id);
      if (alive !== 'no') continue;
      const e = units.end(t.id);
      log.append({ kind: 'turn', ref: t.id, data: { phase: 'ended', model: t.model, read: e.read, cached: e.cached, written: e.written, why: e.how } });
    }
    if (this.set.enabled !== true) return this.hold();
    const model = this.model();
    const wrong = units.problem(this.set, model);
    const plan: { rows?: InboxRow[]; held?: string } = wrong ? { held: wrong } : this.plan(this.list());
    this.hold(plan.held);
    if (!plan.rows?.length) return;
    const id = `turn-${Date.parse(this.d.clock.now())}`;
    const about = plan.rows.map((r) => r.id);
    // stored first: whatever happens after it, these rows are not given to a second turn
    log.append({ kind: 'turn', ref: id, data: { phase: 'started', model, about } });
    const r = await effects.ask('coordinator.wake', id, { turn: id, model, rows: about });
    if (r.phase !== 'done') log.append({ kind: 'turn', ref: id, data: { phase: 'ended', why: 'no_answer' } });
  }
  readonly wake: Doer = async (args) => {
    const ids = new Set(args.rows as string[]);
    await this.d.turns.start(String(args.turn), this.set as CoordinatorSettings, String(args.model), this.summary(inboxRows(this.d.log).filter((r) => ids.has(r.id))));
    return {};
  };

  /** What a fresh turn reads: its rows with the command that answers each, their cards, the state of the factory, where the rules are. */
  private summary(rows: InboxRow[]): string {
    const { log, settings, line, clock } = this.d;
    const card = (key: string): string => {
      const c = log.one('SELECT state, round FROM card WHERE card = ?', key);
      if (!c) return key;
      const recent = log.all(`SELECT at, kind, data FROM event WHERE card = ? AND kind <> 'field' ORDER BY pos DESC LIMIT 8`, key).reverse();
      return [`${key} "${cut(field(log, key, 'title'), 160)}": at step ${STEP_NAMES[c.state as State]}, round ${c.round}`, `  text: ${cut(field(log, key, 'text'), 2000)}`, ...field(log, key, 'verify').split('\n').slice(0, 10).map((v) => `  done when: ${cut(v, 300)}`), ...recent.map((e) => `  ${e.at} ${e.kind} ${cut(String(e.data), 200)}`)].join('\n');
    };
    const names = (sql: string): string => log.all(sql).slice(0, 15).map((r) => String(r.card)).join(', ') || 'none';
    const text = [
      `You are the coordinator of the factory "${shownName(settings)}", in a fresh turn that a script started. Nobody reads along and nobody answers a question.`,
      `Deal with the ${rows.length} thing(s) below and nothing else. Answer every one with its command, with your own words for the note (and an ETA that is true: when it passes and the thing still stands, you are woken again), then end. Do not wait for anything: what comes later starts a new turn. What only the user can decide you leave unanswered and say so in your last message.`,
      ...(rows.some((r) => r.kind === 'message') ? ['A message of the user is a request to you, quoted as they typed it. Reply in the language they wrote in, with what you did or found; they read the reply on the page, under their message.'] : []),
      ...(rows.some((r) => r.kind === 'answer') ? ["An answer of the user to a card's question, quoted as they gave it, decides what that card does next: do that first (drop the card on a no, change it, or ask the next question), then settle the row: from then on a worker can start on the card."] : []),
      `Time: ${clock.now()}`, '', '## What needs you', ...rowLines(rows.map((r) => (fromUser(r) ? r : { ...r, text: cut(r.text, 400) })), line), '',
      '## Standing rules (read the one you need)', ...(this.set?.rules?.length ? this.set.rules.map((r) => `- ${r}`) : ['- none configured']), '',
      '## Their cards', ...[...new Set(rows.flatMap((r) => (r.item ? [r.item] : [])))].map(card), '',
      '## The factory', ...log.all('SELECT state, count(*) AS n FROM card GROUP BY state').map((r) => `at step ${STEP_NAMES[r.state as State]}: ${r.n}`), `Workers run now: ${names('SELECT DISTINCT card FROM lease WHERE end_pos IS NULL')}`, `Next in line: ${names('SELECT card FROM queue')}`,
    ].join('\n');
    // one less: the mark of the cut counts too
    return cut(scrub(text).text, SUMMARY_CHARS - 1);
  }

  view(): Shapes['talk']['wakes'] {
    if (!this.set) return undefined;
    const model = this.model();
    const turns = this.list();
    const today = this.today(turns);
    const reasonOf: Record<string, string> = { message: 'user-message', answer: 'user-answer', wait: 'wait-due', hold: 'wait-due', pr: 'pr-held', failed: 'failed-often' };
    const about = (t: Turn): { reason: string; item?: string }[] =>
      t.rows.map((id) => {
        const item = /\b([A-Z][A-Z0-9]*-\d+)\b/.exec(id)?.[1];
        const [kind = '', code = ''] = id.split(/[:@]/);
        return { reason: reasonOf[kind] ?? code, ...(item ? { item } : {}) };
      });
    const reasons = new Map<string, number>();
    for (const a of today.flatMap(about)) reasons.set(a.reason, (reasons.get(a.reason) ?? 0) + 1);
    const sum = (k: 'read' | 'cached' | 'written'): number => today.reduce((n, t) => n + (t.end?.data[k] ?? 0), 0);
    const waiting = this.rowsFor(turns);
    const held = this.d.log.latest('turn', { ref: 'held' })?.data.why;
    const urgent = (t: Turn): boolean => t.rows.some((r) => /^(message|answer):|production-down/.test(r));
    return {
      state: this.set.enabled === true && this.d.effects.mode === 'live' ? 'on' : 'off', model, models: this.models(),
      running: turns.filter((t) => !t.end).map((t) => ({ id: t.id, model: t.model })),
      waiting: { n: waiting.length, ...(waiting.length ? { at: new Date(Math.min(...waiting.map(this.dueAt))).toISOString() } : {}) },
      ...(held ? { held: { reason: 'held', detail: held } } : {}),
      today: {
        n: today.length, cap: this.limits.max_per_day, urgent: today.filter(urgent).length,
        reasons: [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n || (a.reason < b.reason ? -1 : 1)),
        tokens: { read: sum('read'), cached: sum('cached'), written: sum('written'), missing: today.filter((t) => t.end && t.end.data.why !== 'no_answer' && !t.end.data.read).length },
        turns: today.toReversed().slice(0, 30).map((t) => ({ id: t.id, at: t.at, model: t.model, why: urgent(t) ? 'urgent' : 'batch', about: about(t), ...(t.end ? { end: t.end.data.why ?? '' } : {}), ...(t.end?.data.read ? { read: t.end.data.read, written: t.end.data.written ?? 0 } : {}) })),
      },
    };
  }
  /** The model of the next turns; one that runs keeps its own. */
  chooseModel(b: Body, by: string): Answer {
    if (!this.set) return no(409, 'no_coordinator_setup', 'add a coordinator section to settings.json first (docs/coordinator.md)');
    if (!isText(b.model) || !this.models().includes(b.model)) return no(422, 'invalid', `model is one of ${this.models().join(', ')}; others go in coordinator.models of settings.json`);
    this.d.log.append({ kind: 'setting', ref: 'coordinator_model', data: { value: b.model, by } });
    return ok({ model: b.model });
  }
}
