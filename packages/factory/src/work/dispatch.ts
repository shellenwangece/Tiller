// Who starts next. The order and who may start at all stand in the view `queue`; here is only how many, and when again.
import { NEVER_STARTED, ROOM_REF, type Effects, type Log, type RoomValue, type Settings } from '../contract/ports.ts';
import { roomFor, type Machine, type Room } from './limits.ts';
import type { Workers } from './attempts.ts';
import type { Role } from './claude.ts';
import type { Refusal } from './place.ts';
import { needsLine } from '../state/done-when.ts';
import { idleNow, seatsFree } from '../state/idle.ts';
import { PASSES } from '../front/questions.ts';

/** After an end or a refused start the card rests, so that what it left arrives first and the place goes to the next one. */
export const REST_MS = 60_000;
/** A round waits this long for its starts. A worktree that takes minutes to prepare must not leave the other places empty. */
const HOLD_MS = 10_000;
const ENDS_MS = 250;
/** Says in the card itself that nobody but Tiller wrote the line. */
const DRAFTED = '(drafted by Tiller)';
/** The same run is asked to go again this often; then somebody has to look at the machines. */
const REPEATS = 3;

export type Next = { card: string; role: Role; why?: Refusal };

export class Dispatcher {
  private readonly tried = new Map<string, number>();
  /** Starts that have not come to an end yet. */
  private readonly going = new Set<string>();

  constructor(private readonly d: { log: Log; effects: Effects; settings: Settings; workers: Workers; machine: () => Machine; now: () => string; uptime: () => number; rest_ms: number; hold_ms?: number; fault(where: string, error: unknown): void }) {}

  room(): Room {
    return roomFor(this.d.log, this.d.settings, this.d.machine(), this.d.now());
  }

  /** The queue in its order, each with what keeps it from starting. */
  next(): Next[] {
    const { log, settings, workers } = this.d;
    const now = Date.parse(this.d.now());
    const ended = new Map(log.all(`SELECT l.card, max(l.end_at) AS at FROM lease l JOIN event e ON e.pos = l.end_pos WHERE coalesce(e.data ->> 'why', '') <> ? GROUP BY l.card`, NEVER_STARTED).map((r) => [r.card, Date.parse(String(r.at))]));
    const lacks = workers.lacking();
    return log.all('SELECT card, role FROM queue').map((q) => {
      const [card, role] = [String(q.card), q.role as Role];
      const only = settings.drive.only;
      // an end that lies ahead was stored before the clock was set back: it holds nobody
      const end = ended.get(card) ?? 0;
      const rests = (end <= now && now - end < this.d.rest_ms) || this.d.uptime() - (this.tried.get(card) ?? -Infinity) < this.d.rest_ms;
      const why = only && !only.includes(card) ? { code: 'not_in_only', step: 'drive.only names other cards' } : (lacks(card, role) ??(rests ? (workers.refusals.get(card) ?? { code: 'rests', step: 'it starts again within a minute' }) : undefined));
      return { card, role, ...(why ? { why } : {}) };
    });
  }

  /** Switched off: what would have started, in its order. */
  withheld(): string[] {
    return this.d.effects.mode === 'withheld' ? this.next().filter((n) => this.d.workers.refusals.get(n.card)?.code === 'withheld').map((n) => n.card).slice(0, this.room().free) : [];
  }

  async round(): Promise<void> {
    await this.d.workers.watch();
    await this.repeat();
    this.settle();
    this.passed();
    this.redispatch();
    const room = this.room();
    let next = this.waiting();
    const free = this.places(room.free);
    if (this.draft(free - next.filter((n) => !n.why).length)) next = this.waiting();
    const starts = next.filter((n) => !n.why).slice(0, free);
    await this.held(starts.map((n) => this.launch(n)));
    // only a start, tried or done, has changed the queue and the room: else both are still what they were
    this.record(room.blocks, starts.length ? { next: this.waiting(), free: this.places(this.room().free) } : { next, free });
    // what the idle minutes are counted from: looked at after this round has had its turn
    const { log, settings, effects, workers } = this.d;
    log.appendIfNew({ kind: 'reading', ref: 'idle', data: { ok: true, value: { ...idleNow({ log, settings, effects, attempts: workers }) } } });
  }

  /** The queue without the cards a start is under way for. */
  private waiting(): Next[] {
    return this.next().filter((n) => !this.going.has(n.card));
  }

  /** A start that has no lease yet holds its place all the same. */
  private places(free: number): number {
    const unleased = [...this.going].filter((card) => !this.d.log.one('SELECT 1 AS yes FROM lease WHERE card = ? AND end_pos IS NULL', card));
    return Math.max(0, free - unleased.length);
  }

  private async launch({ card, role }: Next): Promise<void> {
    this.going.add(card);
    try {
      if (!(await this.d.workers.start(card, role))) this.tried.set(card, this.d.uptime());
    } catch (e) {
      this.tried.set(card, this.d.uptime());
      this.d.fault(`start:${card}`, e);
    } finally {
      this.going.delete(card);
    }
  }

  private async held(starts: Promise<void>[]): Promise<void> {
    if (!starts.length) return;
    // a worker that ends meanwhile frees a place, and the round that fills it comes only after this one
    // a position is text: as a number it would differ from itself at every look
    const ends = (): string => String(this.d.log.one(`SELECT max(pos) AS n FROM event WHERE kind = 'lease_end'`)?.n);
    const had = ends();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    await Promise.race([Promise.all(starts), new Promise<void>((done) => {
      timer = setTimeout(done, this.d.hold_ms ?? HOLD_MS);
      poll = setInterval(() => ends() !== had && done(), ENDS_MS);
    })]);
    clearTimeout(timer);
    clearInterval(poll);
  }

  /**
   * A place would stay empty beside cards that lack only the line that says when they are done: Tiller writes the drafted one,
   * marked as such, and the card starts. Not at once: whoever made the card has a minute to write the line. A note is the
   * person's own work and is never drafted for.
   */
  private draft(spare: number): boolean {
    const { log, settings, effects } = this.d;
    if (spare <= 0 || effects.mode !== 'live' || seatsFree(log, settings) <= 0) return false;
    const now = Date.parse(this.d.now());
    const only = settings.drive.only;
    const lines = needsLine(log)
      .filter((l) => (!only || only.includes(l.item)) && now - Date.parse(l.since) >= this.d.rest_ms && !log.one(`SELECT 1 AS yes FROM field WHERE card = ? AND name = 'intent' AND value = 'note'`, l.item))
      .slice(0, spare);
    for (const l of lines) log.append({ kind: 'field', card: l.item, ref: 'verify', data: { value: `${l.draft} ${DRAFTED}`, by: 'tiller' } });
    return lines.length > 0;
  }

  /**
   * Why nobody starts, and whether places are empty beside cards that could: stored when that changes. The numbers are the
   * ones of the moment it changed, since free memory moves all the time.
   */
  private record(blocks: Room['blocks'], now: { next: Next[]; free: number }): void {
    const { log } = this.d;
    const last = log.latest('reading', { ref: ROOM_REF })?.data.value as (RoomValue & { idle?: boolean }) | undefined;
    // a card that rests for a minute is on its way; one that lacks only its line holds a free place too, and must be seen
    const waits = now.next.some((n) => n.why?.code !== 'rests') || needsLine(log).length > 0;
    const idle = now.free > 0 && waits && seatsFree(log, this.d.settings) > 0;
    const kinds = (b: Room['blocks']): string => b.map((x) => x.kind).join();
    if (last && kinds(last.blocks) === kinds(blocks) && last.idle === idle) return;
    log.append({ kind: 'reading', ref: ROOM_REF, data: { ok: true, value: { blocks, idle } } });
  }

  /**
   * The person picked 通过 on a card question that was not put as an acceptance: that is their verdict all the same. Not when
   * the card was merged, sent back or changed after it was asked: they judged something else.
   */
  private passed(): void {
    const { log } = this.d;
    for (const q of log.all(
      `SELECT q.card, q.ref, q.data ->> '$.options[0]' AS yes, coalesce((SELECT value FROM field f WHERE f.card = q.card AND f.name = 'verify'), '') AS verify
       FROM event q JOIN card c ON c.card = q.card AND c.state NOT IN ('done', 'to_release', 'dropped') AND NOT c.part_open
       JOIN event a ON a.kind = 'answer' AND a.ref = q.ref AND a.pos > q.pos AND a.data ->> 'outcome' = 'answer' AND a.data ->> 'text' = q.data ->> '$.options[0]'
       WHERE q.kind = 'question' AND q.data ->> 'kind' = 'answer' AND q.ref LIKE 'ask:%' AND NOT EXISTS (SELECT 1 FROM event x WHERE x.card = q.card AND x.pos > q.pos
         AND (x.kind IN ('sent_back', 'verdict') OR x.kind = 'field' AND x.ref IN ('text', 'verify') OR x.kind = 'question'))
         AND NOT EXISTS (SELECT 1 FROM now_merge m WHERE m.card = q.card AND m.pos > q.pos)`)) {
      if (!PASSES.test(String(q.yes))) continue;
      const card = String(q.card);
      const merges = log.all('SELECT merge_sha FROM merged WHERE card = ?', card).map((m) => String(m.merge_sha));
      log.append({ kind: 'verdict', card, ref: String(q.ref), data: { merges, verify: String(q.verify), pass: true, runner: 'person', clauses: [] } });
    }
  }

  /** A worker that stopped with a question waits for the coordinator; what he or somebody else did to the card since is the answer. */
  private settle(): void {
    const { log } = this.d;
    for (const w of log.all(`SELECT card, pos FROM wait WHERE kind = 'wait' AND person = 'coordinator'`)) {
      const done = log.one(
        `SELECT 1 AS yes FROM event WHERE pos > ?1 AND card = ?2 AND (kind IN ('sent_back', 'verdict') OR kind = 'told' AND data ->> 'text' IS NOT NULL OR kind = 'field' AND ref IN ('text', 'verify'))
         UNION ALL SELECT 1 FROM card_pull WHERE pos > ?1 AND card = ?2 AND state = 'merged'`, String(w.pos), String(w.card));
      if (done) log.append({ kind: 'wait_end', card: String(w.card), data: { by: 'tiller' } });
    }
  }

  /**
   * A merged card whose wait for a time is over goes to a verifier again, also one that had used up its tries before. A wait on
   * a pull request, a run or a deploy (a note in brackets) or on cards holds until that is there.
   */
  private redispatch(): void {
    const { log } = this.d;
    for (const w of log.all(`SELECT c.card, c.idle_verifies FROM wait w JOIN card c ON c.card = w.card AND c.state = 'to_verify' WHERE w.kind = 'wait'
        AND (w.until IS NOT NULL OR w.person IS NOT NULL AND w.person <> 'coordinator') AND coalesce(w.until, w.check_at) <= now()
        AND coalesce(json_array_length(w.cards), 0) = 0 AND coalesce(w.note, '') NOT LIKE '[%' AND NOT EXISTS (SELECT 1 FROM lease l WHERE l.card = c.card AND l.end_pos IS NULL)`)) {
      const card = String(w.card);
      log.append({ kind: 'wait_end', card, data: { by: 'tiller' } }, ...(Number(w.idle_verifies) >= 3 ? [{ kind: 'field', card, ref: 'retry', data: { value: Date.parse(this.d.now()), by: 'tiller' } } as const] : []));
    }
  }

  /** Red only because no machine was free to begin: the run goes again, and nobody is started on the card. */
  private async repeat(): Promise<void> {
    for (const p of this.d.log.all(`SELECT DISTINCT p.ref, p.head FROM card_pull p WHERE p.state = 'open' AND p.checks = 'no_machine'`)) {
      const runs = this.d.log.all(`SELECT ref, max(pos) AS pos, data ->> 'state' AS state, data ->> 'no_machine' AS none FROM event WHERE kind = 'run' AND data ->> 'sha' = ? GROUP BY ref`, String(p.head));
      for (const r of runs.filter((x) => x.none === 1 && x.state !== 'running')) {
        const asked = Number(this.d.log.one(`SELECT count(DISTINCT ref) AS n FROM event WHERE kind = 'effect' AND ref LIKE ? || '%'`, `repeat:${r.ref}:`)?.n);
        const id = `repeat:${r.ref}:${r.pos}`;
        if (asked >= REPEATS && !this.d.log.events('effect', { ref: id }).length) this.d.fault(`repeat:${p.ref}`, `${r.ref} got no machine ${REPEATS + 1} times`);
        else await this.d.effects.ask('run.repeat', id, { run: String(r.ref) });
      }
    }
  }
}
