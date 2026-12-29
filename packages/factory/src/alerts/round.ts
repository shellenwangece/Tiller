// Lights and clears the eleven alerts, and brings a lit one to somebody: the coordinator at once, through his inbox; the phone, when
// it is one of those; the person and their phone, when nobody took it for half an hour.
import type { Alarm, Answer, Caller, Env, Evidence, Witness } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { Cards } from '../state/cards.ts';
import { alarms } from './alarms.ts';
import { agentHeld, coordinatorWaits, trackCoordinator } from './coordinator.ts';
import { notYet } from './not-yet.ts';
import { redCard } from './red-card.ts';

type AlertsView = NonNullable<Shapes['cockpit.alerts']>;
type Row = AlertsView['alerts'][number];
/** An alert as the log has it: its last event, and when it was lit. */
type Lit = { ref: string; code: string; on: string; phase: 'lit' | 'given'; text: string; lit_at: string; since: string; at: string; to?: string; until?: string; note?: string };

/** The coordinator's time before the person is asked. */
const TURN_MS = 30 * 60_000;
/** A witness that said no or nothing is asked again after this. */
const ASK_AGAIN_MS = 60_000;
/** A time the coordinator named for the card holds the phone until it is there, if it is this near: a farther one only puts it off. */
const NAMED_MS = 48 * 60 * 60_000;
/** A card that waited this long for the coordinator rings the phone, once. */
const PHONE_MS = 4 * 60 * 60_000;
/** A push that did not get through is sent again after so long. */
const PUSH_AGAIN_MS = 30 * 60_000;
/** The push of an alert does not wait that long: something is broken now. */
const ALERT_AGAIN_MS = 5 * 60_000;
/** A witness that could not say for this long is told to the phone. */
const BLIND_MS = 5 * 60_000;
/** A reading for each thing that no witness can speak about: `ok` false from when that began. */
const BLIND = 'blind:';
/** Without a round for so long the page says that nobody looks. */
const STOPPED_MS = 10 * 60_000;
const later = (iso: string, by: number): string => new Date(Date.parse(iso) + by).toISOString();
const split = (on: string): { kind: string; ref: string } => ({ kind: on.slice(0, on.indexOf(':')), ref: on.slice(on.indexOf(':') + 1) });

export class Alerts {
  private readonly all: Alarm[];
  private readonly heard = new Map<string, { e: Evidence; w: Witness }>();
  private last = '';
  private readonly cards: Cards;
  /** Pushes that the log refused to take: kept here, or each round would ring again. */
  private readonly unstored = new Map<string, { at: string; done: boolean }>();
  /** `cards`: those the views are drawn of, so that the places of all cards are in memory once (REQ-722). */
  constructor(private readonly env: Env, list?: Alarm[], cards = new Cards(env)) {
    this.all = list ?? alarms(env, undefined, cards);
    this.cards = cards;
  }

  lit(): Lit[] {
    return this.env.log.all(`SELECT e.ref, e.at, e.data, (SELECT max(l.pos) FROM event l WHERE l.kind = 'alert' AND l.ref = e.ref AND l.data ->> 'phase' = 'lit') AS lit, max(e.pos) AS pos
      FROM event e WHERE e.kind = 'alert' GROUP BY e.ref`).flatMap((r) => {
      const d = JSON.parse(String(r.data)) as { code: string; on: string; phase: string; text: string; evidence: string[]; to?: string; until?: string };
      if (d.phase === 'cleared' || !r.lit) return [];
      const first = this.env.log.one('SELECT at, data FROM event WHERE pos = ?', r.lit) as { at: string; data: string };
      const was = JSON.parse(first.data) as { text: string; evidence: string[] };
      return [{ ref: String(r.ref), code: d.code, on: d.on, phase: d.phase as 'lit', text: was.text, lit_at: first.at, since: was.evidence[0] ?? first.at, at: String(r.at), ...(d.to ? { to: d.to } : {}), ...(d.until ? { until: d.until } : {}), ...(d.phase === 'given' ? { note: d.text } : {}) }];
    });
  }

  /** An alert that is lit or heard has times of its own: witnesses asked again, escalation, pushes sent again. */
  due(): number | undefined {
    return this.heard.size || this.lit().length ? 15_000 : undefined;
  }

  async round(): Promise<void> {
    const { log, clock, fault } = this.env;
    const lit = new Map(this.lit().map((l) => [l.ref, l]));
    const seen = new Set<string>();
    // before the alarms, which read what it writes; one that fails leaves the waits as they were
    try {
      trackCoordinator(this.cards);
      await this.ringForWaits();
    } catch (e) {
      fault('coordinator waits', e);
    }
    let reds: Evidence[] = [];
    for (const a of this.all) {
      let found: Evidence[];
      try {
        found = a.evidence(log, clock.now());
      } catch (e) {
        // one rule that fails says nothing about its alerts: they stay as they are
        fault(`alert ${a.code}`, e);
        for (const l of lit.values()) if (l.code === a.code) seen.add(l.ref);
        continue;
      }
      if (a.code === 'base-red') reds = found;
      await Promise.all(found.map(async (e) => {
        const ref = `${a.code}@${e.on}`;
        seen.add(ref);
        const had = this.heard.get(ref);
        if (lit.has(ref) && (await a.over?.(e, this.env.attempts).catch((x: unknown) => (fault(`witness of ${a.code}`, x), false)))) seen.delete(ref);
        if (lit.has(ref) || (had && clock.now() < later(had.w.at, ASK_AGAIN_MS)) || notYet(a.code, e, log, clock.now())) return;
        const w = await a.witness(e, this.env.outside, this.env.attempts, clock.now()).catch((x: unknown): Witness => (fault(`witness of ${a.code}`, x), { from: 'nobody', at: clock.now(), says: 'unknown' }));
        this.heard.set(ref, { e, w });
        if (w.says !== 'yes') return;
        await this.apart(`alert ${a.code}`, async () => {
          log.append({ kind: 'alert', ref, data: { code: a.code, on: e.on, phase: 'lit', text: e.text, evidence: [e.since, ...e.facts], witness: w } });
          const l = a.phone && this.lit().find((x) => x.ref === ref);
          if (l) await this.ringAlert(l);
        });
      }));
    }
    for (const ref of [...this.heard.keys()]) if (!seen.has(ref)) this.heard.delete(ref);
    // a card's alert stays while its wait is open and nobody works on it: a delay or a hold can take its reason off the list, and changes nothing
    const worked = agentHeld(log);
    const owed = new Set(coordinatorWaits(log).filter((w) => !worked.has(w.card)).map((w) => `card-stuck@item:${w.card}`));
    for (const l of lit.values()) if (!seen.has(l.ref) && !owed.has(l.ref)) await this.apart(`alert ${l.code}`, () => this.clear(l));
    // each round while it is lit: a card that could not be stored is made the next time
    for (const l of this.lit()) {
      const e = reds.find((x) => l.ref === `base-red@${x.on}`);
      if (e) await this.apart('card of a red check', () => redCard(this.env, e, l.lit_at));
    }
    // lit and not delivered: sent again, whoever has taken it
    for (const l of this.lit()) if (this.all.find((a) => a.code === l.code)?.phone) await this.apart(`alert ${l.code}`, () => this.ringAlert(l));
    await this.apart('blind alerts', () => this.ringForBlind());
    await this.handOn();
    this.last = clock.now();
  }

  /** What cannot be stored (a full queue for the disk) must not keep the others from being told. */
  private async apart(what: string, run: () => unknown): Promise<void> {
    try {
      await run();
    } catch (x) {
      this.env.fault(what, x);
    }
  }

  /** Whether or not an alert is lit and whoever took it: after four hours the user hears of it, unless an agent works on the card then. */
  private async ringForWaits(): Promise<void> {
    const { log, clock } = this.env;
    const now = clock.now();
    const worked = agentHeld(log);
    for (const w of coordinatorWaits(log)) {
      // a card that waits for a named time (the run of tonight, REQ-704) is not one that nobody sees to
      const wait = log.one(`SELECT kind, data ->> 'person' AS person, data ->> 'check_at' AS at FROM event WHERE card = ? AND kind IN ('wait', 'wait_end') ORDER BY pos DESC LIMIT 1`, w.card);
      const named = wait?.kind === 'wait' && wait.person === null && String(wait.at) > now && String(wait.at) <= later(now, NAMED_MS);
      if (worked.has(w.card) || named || later(w.since, PHONE_MS) >= now) continue;
      await this.ringOnce(`push:coordinator:${w.card}:${w.since}`, 'Tiller: waiting for the coordinator', `${w.card} has waited for the coordinator for over 4 hours`, w.card);
    }
  }

  private ringAlert(l: Lit): Promise<void> {
    return this.ringOnce(`push:${l.ref}:${l.lit_at}`, `Tiller: ${l.code}`, l.text, undefined, ALERT_AGAIN_MS);
  }

  /**
   * An alert that rings the phone, and its witness cannot say: whether it is so is not known, and the page alone would tell
   * nobody. One push for each such time, when it has lasted.
   */
  private async ringForBlind(): Promise<void> {
    const { log, clock } = this.env;
    const open = new Map(log.all(`SELECT ref, data, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE ? || '%' GROUP BY ref`, BLIND).flatMap((r) => {
      const d = JSON.parse(String(r.data)) as { ok: boolean; value: { since: string } };
      return d.ok ? [] : [[String(r.ref).slice(BLIND.length), d.value.since] as const];
    }));
    const lit = new Set(this.lit().map((l) => l.ref));
    for (const [ref, { e, w }] of this.heard) {
      const a = this.all.find((x) => ref.startsWith(`${x.code}@`));
      if (!a?.phone || w.says !== 'unknown' || lit.has(ref)) continue;
      const since = open.get(ref) ?? clock.now();
      if (!open.delete(ref)) log.append({ kind: 'reading', ref: `${BLIND}${ref}`, data: { ok: false, value: { since } } });
      if (later(since, BLIND_MS) <= clock.now()) await this.ringOnce(`push:blind:${ref}:${since}`, `Tiller: cannot tell ${a.code}`, `not known: ${e.text}. ${w.from} cannot say whether it is so.`, undefined, ALERT_AGAIN_MS);
    }
    for (const ref of open.keys()) log.append({ kind: 'reading', ref: `${BLIND}${ref}`, data: { ok: true, value: {} } });
  }

  /** One push for this `id`; one that did not get through is sent again later. */
  private async ringOnce(id: string, title: string, text: string, card?: string, again = PUSH_AGAIN_MS): Promise<void> {
    const { log, clock, effects } = this.env;
    const mine = this.unstored.get(id);
    if (mine && (mine.done || later(mine.at, again) > clock.now())) return;
    const sent = log.all(`SELECT at, data ->> 'phase' AS phase FROM event WHERE kind = 'effect' AND ref LIKE ? || ':%' AND data ->> 'phase' <> 'asked' ORDER BY pos`, id);
    const last = sent.at(-1);
    if (last && (last.phase !== 'failed' || later(String(last.at), again) > clock.now())) return;
    const r = await effects.ask('phone.push', `${id}:${sent.length}`, { title, text }, card);
    if (r.unstored) this.unstored.set(id, { at: clock.now(), done: r.phase !== 'failed' });
  }

  private question(l: Lit): string {
    // asked anew when somebody who took it ran over his time
    return `alert:${l.ref}:${l.lit_at}${l.phase === 'given' && l.until ? `:${l.until}` : ''}`;
  }
  private clear(l: Lit): void {
    this.heard.delete(l.ref);
    this.env.log.append({ kind: 'alert', ref: l.ref, data: { code: l.code as Alarm['code'], on: l.on, phase: 'cleared' } });
    this.env.questions.answer(this.question(l), { by: 'tiller', outcome: 'withdrawn', text: '' });
  }
  /**
   * Nobody took it in time, or the one who did ran over his: the person is asked and their phone rings, once for each time it
   * was lit. An alert that rang the phone when it was lit does not ring again.
   */
  private async handOn(): Promise<void> {
    const now = this.env.clock.now();
    for (const l of this.lit()) await this.apart(`alert ${l.code}`, async () => {
      const alarm = this.all.find((a) => a.code === l.code);
      const push = `push:nobody:${l.ref}:${l.lit_at}`;
      const from = l.phase === 'given' && l.until ? l.until : l.lit_at;
      const due = now >= later(from, TURN_MS);
      // a push that was tried and did not get through is still owed, also when somebody has taken the alert since
      const tried = !!this.env.log.one(`SELECT 1 AS x FROM event WHERE kind = 'effect' AND ref LIKE ? || ':%'`, push);
      const id = this.question(l);
      // the person's list is for what nobody took for hours; half an hour is the coordinator's ordinary turn (user, 2026-12-28)
      if (now >= later(from, PHONE_MS) && !this.env.log.one(`SELECT 1 AS x FROM event WHERE kind = 'question' AND ref = ?`, id)) {
        this.env.questions.ask({ kind: 'only_you', by: 'tiller', text: alarm?.fix ?? '', options: [], about: { subject: `alert:${l.ref}`, title: l.text } }, id);
      }
      if (!alarm?.phone && (due || tried)) await this.ringOnce(push, `Tiller: nobody took ${l.code}`, l.text);
    });
  }

  /** `{ id, note, eta }`: the one who answers it says what he does, and by when it is over (`30m`, `2h`, or a time). */
  ack(b: Record<string, unknown>, who: Caller): Answer {
    const { log, clock } = this.env;
    const no = (status: number, error: string): Answer => ({ status, body: { error } });
    if (typeof b.id !== 'string' || typeof b.note !== 'string' || !b.note.trim()) return no(422, 'id and note are required');
    const eta = /^(\d{1,4})\s*([mh])$/.exec(String(b.eta ?? '30m'));
    const until = eta ? later(clock.now(), Number(eta[1]) * (eta[2] === 'h' ? 3_600_000 : 60_000)) : /^\d{4}-.*Z$/.test(String(b.eta)) ? new Date(String(b.eta)).toISOString() : undefined;
    if (!until || until <= clock.now()) return no(422, 'eta is a time that is still to come, like 30m or 2h');
    const l = this.lit().find((x) => x.ref === b.id);
    if (!l) return no(404, 'no such open alert');
    log.append({ kind: 'alert', ref: l.ref, data: { code: l.code as Alarm['code'], on: l.on, phase: 'given', text: b.note.trim().slice(0, 2000), to: who.by, until } });
    // somebody has it now: it is no longer the person's (user, 2026-12-28)
    for (const id of new Set([`alert:${l.ref}:${l.lit_at}`, this.question(l)])) this.env.questions.answer(id, { by: 'tiller', outcome: 'withdrawn', text: '' });
    return { status: 200, body: { ok: true, id: l.ref, eta: until } };
  }

  /** `keep`: only the alerts about what it says yes to. */
  view(keep: (on: { kind: string; ref: string }) => boolean = () => true): AlertsView {
    const now = this.env.clock.now();
    const asked = new Set(this.env.log.all(`SELECT ref FROM open_question WHERE ref LIKE 'alert:%'`).map((r) => String(r.ref)));
    const fix = new Map(this.all.map((a) => [a.code as string, a.fix]));
    const rows: Row[] = this.lit().filter((l) => keep(split(l.on))).map((l) => {
      const person = asked.has(this.question(l));
      const over = l.phase === 'given' && !!l.until && now > l.until;
      const state = person ? 'asked' : over ? 'overdue' : l.phase === 'given' ? 'acked' : 'assigned';
      const due = l.until ?? later(l.lit_at, TURN_MS);
      return {
        id: l.ref, code: l.code, sev: 'err', on: split(l.on), since: l.since, raised_at: l.lit_at, text: l.text, ...(fix.get(l.code) ? { fix: fix.get(l.code) as string } : {}), state, escalations: 0,
        ...(person ? { decision: this.question(l), owner: 'user' } : { owner: l.to ?? 'coordinator' }), due, ...(l.note ? { ack: { note: l.note, eta: due, at: l.at, ...(l.to ? { by: l.to } : {}) } } : {}), ...(over ? { unacked_since: due } : {}),
      } satisfies Row;
    });
    const open = new Set(rows.map((r) => r.id));
    // nobody else could say so: the page tells it, and it rings nowhere
    for (const [id, { e, w }] of this.heard) {
      if (w.says !== 'unknown' || open.has(id) || !keep(split(e.on))) continue;
      const code = id.slice(0, id.indexOf('@'));
      rows.push({ id, code, sev: 'info', on: split(e.on), since: e.since, raised_at: w.at, text: `not known: ${e.text}`, state: 'lit', escalations: 0, owner: 'tiller', due: later(w.at, ASK_AGAIN_MS) });
    }
    rows.sort((a, b) => Number(a.sev === 'info') - Number(b.sev === 'info') || (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1));
    const lamps: AlertsView['lamps'] = {};
    for (const r of rows) {
      const key = `${r.on.kind}:${r.on.ref}`;
      const color = r.sev === 'info' ? 'yellow' : r.state === 'acked' ? 'blue' : 'red';
      lamps[key] = { color: lamps[key]?.color === 'red' ? 'red' : color, n: (lamps[key]?.n ?? 0) + 1 };
    }
    const first = (state: Row['state'], by: (r: Row) => string): Row | undefined => rows.filter((r) => r.state === state && r.sev !== 'info').sort((a, b) => (by(a) < by(b) ? -1 : 1))[0];
    const [old, next] = [first('overdue', (r) => r.due), first('assigned', (r) => r.due)];
    const short = (r: Row) => ({ id: r.id, code: r.code, ref: r.on.ref, owner: r.owner, due: r.due });
    const count = (state: Row['state']): number => rows.filter((r) => r.state === state && r.sev !== 'info').length;
    const age = this.last ? Date.parse(now) - Date.parse(this.last) : undefined;
    return {
      alerts: rows, unacked: count('overdue'), ...(old ? { oldest_unacked: { ...short(old), min: Math.floor((Date.parse(now) - Date.parse(old.due)) / 60_000) } } : {}), acked: count('acked'), assigned: count('assigned'),
      ...(next ? { next_assigned: short(next) } : {}), asked: count('asked'), lamps, patrol: { ...(age === undefined ? {} : { last_tick: this.last, age_min: Math.floor(age / 60_000) }), stopped: age !== undefined && age > STOPPED_MS },
    };
  }
}
