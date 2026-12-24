// The commands of the page and the command line that are about agents. Each stores one event or asks one effect.
import { randomUUID } from 'node:crypto';
import type { Answer, Caller, Command } from '../contract/ports.ts';
import { straysOf, type Stray } from '../state/strays.ts';
import { modeOf } from '../state/decide.ts';
import { ticketView } from './ticket.ts';
import { chosenFor, driveView, PATTERNS, patternsView, type ViewDeps } from './views.ts';

type Body = Record<string, unknown>;
const no = (status: number, code: string, message = code): Answer => ({ status, body: { error: message, code } });
const ok = (body: Body): Answer => ({ status: 200, body: { ok: true, ...body } });
const word = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');

export function driveCommands(d: ViewDeps & { live: boolean }): Record<string, Command> {
  const { log, workers, settings } = d;
  const set = (ref: string, value: unknown, by: string): void => void log.append({ kind: 'setting', ref, data: { value, by } });
  const known = (card: string): boolean => log.one('SELECT 1 AS yes FROM card WHERE card = ?', card) !== undefined;
  const drives = (): boolean => modeOf(log, settings) === 'drive';
  const openOf = (card: string) => workers.open().find((l) => l.card === card);
  const effects = d.live ? 'live' : 'shadow';
  /** An agent Tiller did not start: it cannot be stopped from here. Somebody's word that it has ended ends its lease. */
  const letGo = (find: (l: Stray) => boolean, who: Caller): Answer | undefined => {
    const l = straysOf(log, d.clock.now()).find(find);
    if (l?.state === 'recent') return no(409, 'still_running', `${l.attempt} began or wrote something at ${l.since}, and this Tiller did not start it: stop it where it runs, or wait until nothing came for two hours`);
    if (l) log.append({ kind: 'lease_end', card: l.card, ref: l.attempt, data: { how: 'interrupted', why: `${who.by} said that it has ended; ${l.state === 'quiet' ? `its session wrote nothing since ${l.since}` : 'Tiller could not tell'}` } });
    return l && ok({ attempt: l.attempt, status: `its lease is ended on your word, no process was stopped${l.state === 'quiet' ? '' : '; Tiller could not tell whether it still works'}` });
  };
  const stop = async (card: string, who: Caller): Promise<Answer> => {
    const l = openOf(card);
    const gone = l ? undefined : letGo((x) => x.card === card, who);
    if (gone) return gone;
    if (!l) return no(409, 'not_running', `no running attempt for ${card}`);
    await workers.stop(l.attempt, who.by);
    return ok({ attempt: l.attempt, status: 'completed' });
  };
  const commands: Record<string, Command> = {
    'drive/mode': ({ mode }, who) => {
      if (mode !== 'observe' && mode !== 'drive') return no(422, 'invalid', 'mode is observe or drive');
      set('mode', mode, who.by);
      return ok({ mode, effects });
    },
    'drive/ceiling': ({ workers: n }, who) => {
      if (!Number.isInteger(n) || Number(n) < 0 || Number(n) > 100) return no(422, 'invalid', 'workers is a whole number 0..100');
      set('ceiling', n, who.by);
      return ok({ workers: n });
    },
    'drive/login': ({ tool, subscription }, who) => {
      if (!settings.tools.some((t) => t.id === tool) || typeof subscription !== 'boolean') return no(422, 'invalid', 'tool is one of the tools, subscription is true or false');
      set(`login:${String(tool)}`, subscription, who.by);
      return ok({ tool, subscription });
    },
    'drive/follow_up': ({ item, message }, who) => {
      if (!word(item) || !word(message)) return no(422, 'invalid', 'item and message are required');
      if (!known(word(item))) return no(422, 'no_such_item', `no item ${word(item)}`);
      workers.tell(word(item), word(message), who.by);
      return ok({ item, mode: effects });
    },
    'drive/cancel': ({ item }, who) => (word(item) ? stop(word(item), who) : no(422, 'invalid', 'item is required')),
    // a stopped worker is no failed try, so the card starts again; with another tool when there is one
    'drive/redo': async ({ item }, who) => {
      const card = word(item);
      if (!drives()) return no(409, 'observe', 'observe mode: Tiller does not start sessions');
      const l = openOf(card);
      const other = settings.tools.find((t) => t.id !== l?.tool);
      if (!l) return no(409, 'not_running', `no running attempt for ${card}`);
      if (!other) return no(409, 'no_other_tool');
      set(`tool:${card}`, other.id, who.by);
      await workers.stop(l.attempt, who.by);
      return ok({ item: card, pending: other.id, mode: effects });
    },
    'drive/confirm_stopped': async ({ attempt }, who) => {
      const l = workers.open().find((x) => x.attempt === attempt);
      if (!l) return letGo((x) => x.attempt === attempt, who) ?? no(409, 'not_open');
      if ((await workers.alive(l.attempt)) === 'yes') return no(409, 'still_running', 'systemd says that it still runs');
      workers.end(l, { how: 'interrupted', why: 'a person said that it stopped' });
      return ok({ attempt });
    },
    'drive/pattern': ({ item, pattern, reason, trial }, who) => {
      const card = word(item);
      if (!known(card) || !PATTERNS.includes(word(pattern)) || !word(reason)) return no(422, 'invalid', 'item, a known pattern and a reason are required');
      const about = log.all(`SELECT value FROM field WHERE card = ? AND name IN ('priority', 'labels')`, card).map((f) => String(f.value)).join();
      if (trial === true && /P0|money|permission|migration/.test(about)) return no(409, 'risky', 'no trial on a P0 or a risky card');
      set(`pattern:${card}`, { pattern: word(pattern), reason: word(reason), trial: trial === true }, who.by);
      return ok({ item: card, pattern: chosenFor(log, card)?.pattern });
    },
    'drive/playbook_edit': ({ edit, text, reason }, who) => {
      if (!word(text) || !word(reason)) return no(422, 'invalid', 'text and reason are required');
      const id = `playbook:${/^[\w-]{1,40}$/.test(word(edit)) ? word(edit) : randomUUID().slice(0, 8)}`;
      const row = (rowId: string, claim: string, more: object): object => ({ id: rowId, claim, status: 'ok', facts: [], needs: 'reported', has: 'reported', ...more });
      // the numbers of today stand on the card, by which the person decides
      const evidence = [
        row('reason', 'reason', { text: word(reason).slice(0, 500), source: `AI 自报 · ${who.by}` }),
        ...patternsView(d).rows.map(({ pattern, cards, done, usd, first_pass, rework_rounds }) => row(`pattern:${pattern}`, `pattern:${pattern}`, { text: 'pattern_numbers', note: JSON.stringify({ cards, done, usd, first_pass, rework_rounds }) })),
      ];
      log.append({ kind: 'question', ref: id, data: { kind: 'only_you', by: who.by, text: word(text).slice(0, 2000), about: { kind: 'playbook', subject: id, title: word(text).slice(0, 2000), evidence } } });
      return ok({ decision: id });
    },
    // the person takes the card himself: no limit, no alert, nobody else starts
    'drive/take': ({ item }, who) => {
      const card = word(item);
      if (!known(card)) return no(422, 'no_such_item', `no item ${card}`);
      return log.alone(() => {
        const open = log.one('SELECT attempt, role FROM lease WHERE card = ? AND end_pos IS NULL', card);
        if (open?.role === 'person') {
          log.append({ kind: 'lease_end', card, ref: String(open.attempt), data: { how: 'interrupted', why: `given back by ${who.by}` } });
          return ok({ item: card, taken: false });
        }
        if (open) return no(409, 'running', `${String(open.attempt)} works on it: stop it first`);
        const n = Number(log.one(`SELECT count(*) AS n FROM event WHERE kind = 'lease' AND card = ?`, card)?.n) + 1;
        log.append({ kind: 'lease', card, ref: `${card}.person-${n}`, data: { role: 'person', by: who.by } });
        return ok({ item: card, taken: true });
      });
    },
    ticket: ({ item }) => {
      const v = ticketView(d, word(item));
      return v ? { status: 200, body: v } : no(404, 'not_found', 'no such item');
    },
    drive: () => ({ status: 200, body: { drive: driveView(d, d.live) } }),
  };
  return commands;
}
