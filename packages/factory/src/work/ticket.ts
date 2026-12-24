// One card, as its page shows it: who is at work, what happened, what it cost and what can be done now.
import type { AcceptanceRow, TicketEvent, TicketView } from '@tiller/protocol/views';
import { CARD_WORD } from '@tiller/protocol';
import { STATES, STEP_NAMES, type State } from '../contract/states.ts';
import { rulingsOf } from '../state/rulings.ts';
import { straysOf } from '../state/strays.ts';
import { clausesOf } from './brief.ts';
import { modeOf } from '../state/decide.ts';
import { whyOf } from './ticket-why.ts';
import { agentsView, attemptsOf, chosenFor, costOf, labelOf, type ViewDeps } from './views.ts';

export function ticketView(d: ViewDeps, key: string): TicketView | undefined {
  const { log } = d;
  const card = log.one('SELECT * FROM card WHERE card = ?', key);
  if (!card) return undefined;
  const state = card.state as State;
  const all = attemptsOf(log, { card: key });
  const open = all.find((a) => !a.end_at);
  const built = all.filter((a) => a.role === 'build');
  const field = (name: string): string => String(log.one('SELECT value FROM field WHERE card = ? AND name = ?', key, name)?.value ?? '');
  const list = (name: string): string[] => {
    const v = field(name);
    return v.startsWith('[') ? (JSON.parse(v) as unknown[]).map(String) : v ? [v] : [];
  };
  const drive = modeOf(log, d.settings) === 'drive';
  const off = { enabled: false, why: 'observe' as const };
  const pattern = chosenFor(log, key);
  const by_tool = costOf(d, key);
  const verdicts = log.events('verdict', { card: key });
  const verdict = verdicts.filter((v) => v.data.runner !== 'person').at(-1);
  // a person's pass has no clauses: the page shows who gave it and when (the answer to the question says who, an old one names them in ref)
  const nod = verdicts.filter((v) => v.data.runner === 'person' && v.data.pass).at(-1);
  const approved = nod && { at: nod.at, by: String(log.latest('answer', { ref: nod.ref })?.data.by ?? nod.ref) };
  const rows = (verdict?.data.clauses ?? []).map((c): AcceptanceRow => ({
    ok: c.pass, kind: c.run !== undefined ? 'command' : 'agent', text: c.run === undefined ? (c.look ?? c.clause) : c.clause,
    ...(c.run === undefined ? {} : { cmd: c.run }), ...(c.exit === undefined ? {} : { exit: c.exit }), ...(c.file ? { file: c.file } : {}),
  }));
  const why = whyOf({ log, settings: d.settings, now: d.clock.now(), board: d.dispatcher }, key);
  const w = log.one(`SELECT * FROM wait WHERE card = ? AND kind = 'wait'`, key);
  const cards = w?.cards ? (JSON.parse(String(w.cards)) as string[]) : [];
  // what it waits on, when that is no time, person or card: the command puts it in front of the note
  const [, kind, ref, rest] = /^\[(\w+):([^\]]*)\] ?([\s\S]*)$/.exec(String(w?.note ?? '')) ?? [];
  const note = kind ? rest : w?.note;
  const on = w && (kind ? { kind, ref: String(ref) } : w.person ? { kind: 'person', ref: String(w.person) } : cards.length ? { kind: 'item', ref: cards.join(', ') } : { kind: 'time', ...(w.until ? { at: String(w.until) } : {}) });
  const others = d.settings.tools.filter((t) => t.id !== built.at(-1)?.tool).length;
  const stray = straysOf(log, d.clock.now(), key).find((l) => l.state !== 'recent');
  const agent = agentsView(d).rows.find((r) => r.item === key) ?? null;
  const decided = rulingsOf(log).filter((r) => r.cards.includes(key));
  return {
    ...(decided.length ? { decisions: decided } : {}),
    key, title: field('title'), now: agent, stage: why.code === 'dropped' ? STEP_NAMES.dropped : CARD_WORD[why.code as keyof typeof CARD_WORD].zh, ...(field('goal') ? { goal: field('goal') } : {}), events: eventsOf(d, key),
    cost: { usd: Math.round(by_tool.reduce((n, x) => n + x.usd, 0) * 1e6) / 1e6, by_tool },
    actions: {
      ask: !drive ? off : !built.length ? { enabled: false, why: 'no_session' } : { enabled: true },
      cancel: !drive ? off : open ? { enabled: true } : { enabled: false, why: 'not_running' },
      ...(agent?.state === 'lost' && agent.attempt ? { confirm_stopped: { attempt: agent.attempt } } : stray ? { confirm_stopped: { attempt: stray.attempt } } : {}),
      ...(agent?.state === 'stalled' ? { redo: !drive ? off : others ? { enabled: true } : { enabled: false, why: 'no_other_tool' as const } } : {}),
    },
    mode: drive ? 'drive' : 'observe',
    ...(pattern ? { pattern: { pattern: pattern.pattern, trial: pattern.trial, reason: pattern.reason, by: pattern.by } } : {}),
    ...(verdict || approved ? { acceptance: { ...(verdict ? { record: { at: verdict.at, by: verdict.ref, ...(verdict.pos <= String(card.start) ? { stale: true as const } : {}), rows } } : {}), ...(approved ? { approved } : {}) } } : {}),
    fields: { ...(field('priority') ? { priority: field('priority') } : {}), ...(field('goal') ? { goal: field('goal') } : {}), labels: list('labels'), depends_on: list('depends_on'), ...(field('verify') ? { acceptance: clausesOf(field('verify')).join('; ') } : {}) },
    track: { steps: STATES.map((s) => STEP_NAMES[s]), at: Math.max(0, STATES.indexOf(state as (typeof STATES)[number])), done: state === 'done' || state === 'to_release' },
    ...(w && on ? { wait: { on, check_at: String(w.check_at ?? w.until ?? ''), status: 'open', unmet: 1, ...(note ? { note: String(note) } : {}) } } : {}),
    why: why.code === 'machine' && kind ? { ...why, on: kind } : why,
  };
}

function eventsOf(d: ViewDeps, key: string): TicketEvent[] {
  const { log } = d;
  const starts = log.all(`SELECT pos FROM event WHERE card = ? AND (kind = 'sent_back' OR kind = 'verdict' AND data ->> 'pass' = 0) ORDER BY pos`, key).map((r) => String(r.pos));
  const out: { pos: string; at: string; kind: TicketEvent['kind']; p: Record<string, unknown> }[] = [];
  const add = (e: { pos: string; at: string }, kind: TicketEvent['kind'], p: Record<string, unknown> = {}): void => void out.push({ pos: e.pos, at: e.at, kind, p });
  const created = log.events('card', { card: key })[0];
  if (created) add(created, 'created');
  const seen = new Set<string>();
  const ours = new Set<string>();
  for (const l of log.events('lease', { card: key })) {
    if (!l.data.unit) continue;
    ours.add(l.ref);
    add(l, 'dispatched', { tool: labelOf(String(l.data.tool)), machine: l.data.machine ?? d.machine, mode: 'new' });
    if (l.data.branch && !seen.has(l.data.branch)) add(l, 'branch', { branch: l.data.branch });
    seen.add(String(l.data.branch));
  }
  for (const e of log.events('told', { card: key })) if (e.data.text) add(e, 'asked', { message: e.data.text });
  for (const e of log.events('lease_end', { card: key })) {
    if (!ours.has(e.ref)) continue;
    const last = e.data.why ?? d.workers.output(e.ref).read().last;
    add(e, 'turn', last ? { excerpt: last.slice(0, 500) } : {});
    add(e, 'ended', { how: e.data.how === 'interrupted' ? 'cancelled_and_exit_observed' : 'exit_observed', ...(e.data.exit === undefined ? {} : { exit_code: e.data.exit }) });
  }
  for (const e of log.events('effect', { card: key })) if (e.data.kind === 'agent.stop' && e.data.phase === 'asked') add(e, 'cancel', { by: e.data.args.by });
  for (const q of log.events('question', { card: key })) {
    add(q, 'question', { text: q.data.text });
    for (const a of log.events('answer', { ref: q.ref })) if (a.data.text) add(a, 'answered', { text: a.data.text });
  }
  // sorting keeps the order in which they were added when the place in the log is the same
  return out.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : 0)).map(({ pos, ...e }) => ({ ...e, round: 1 + starts.filter((s) => s < pos).length }));
}
