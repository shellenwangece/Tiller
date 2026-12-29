// Which copy of states.sql is made again after which events (log.ts makes them).
import type { Kind } from '../contract/events.ts';

/**
 * The tables of states.sql that are copies of a view, in the order in which they build on each other. `on`: the kinds of events the
 * view reads by itself; `from`: the copies it reads. One is made again only after one of these changed. `moves`: the rule of a card reads
 * it, so the cards whose rows changed are noted in `moved`. copies.test.ts holds all this against making everything anew.
 */
type Copy = { table: string; view: string; on: readonly Kind[]; from?: readonly string[]; moves?: true };
export const COPIES: readonly Copy[] = [
  { table: 'now_pr', view: 'any_pull', on: ['pull', 'review'] },
  { table: 'now_link', view: 'any_link', on: ['link'] },
  { table: 'now_card_pull', view: 'any_card_pull', on: [], from: ['now_pr', 'now_link'] },
  { table: 'now_pull', view: 'own_pull', on: ['setting'], from: ['now_card_pull'], moves: true },
  { table: 'now_arrived', view: 'any_arrived', on: ['arrived'] },
  { table: 'now_runs', view: 'any_runs', on: ['arrived', 'build'] },
  { table: 'now_merge', view: 'any_merge', on: ['card', 'sent_back', 'verdict', 'field', 'setting'], from: ['now_pr', 'now_pull', 'now_arrived', 'now_runs'], moves: true },
  { table: 'now_verdict', view: 'last_verdict', on: ['verdict'], moves: true },
  { table: 'now_lease', view: 'any_lease', on: ['lease', 'lease_end'], moves: true },
  { table: 'now_hold', view: 'hold', on: ['field', 'pull', 'branch'], from: ['now_lease', 'now_merge'], moves: true },
  { table: 'now_unmerged', view: 'unmerged', on: ['branch', 'pull'], moves: true },
];
export const WAS = COPIES.map(({ table }) => `CREATE TEMP TABLE was_${table} AS SELECT * FROM ${table} WHERE 0;`).join('\n');
export const again = ({ table, view }: Copy): string => `DELETE FROM was_${table}; INSERT INTO was_${table} SELECT * FROM ${table}; DELETE FROM temp.${table}; INSERT INTO temp.${table} SELECT * FROM ${view};`;
export const differs = ({ table }: Copy, what: string): string => `SELECT ${what} FROM (SELECT * FROM ${table} EXCEPT SELECT * FROM was_${table}) UNION SELECT ${what} FROM (SELECT * FROM was_${table} EXCEPT SELECT * FROM ${table})`;
/**
 * What a state rests on: events of the card itself, and the copies. The rule for a card reads nothing else, so judging the cards of
 * these events and those in `moved` is enough. copies.test.ts holds it against judging all of them.
 */
export const OF_CARD: ReadonlySet<Kind> = new Set<Kind>(['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict']);
export const OF_COPY: ReadonlySet<Kind> = new Set<Kind>(COPIES.flatMap((c) => c.on));
/** What a label rests on beside the states and the copies. */
export const OF_LABEL: ReadonlySet<Kind> = new Set<Kind>(['question', 'answer', 'message', 'wait', 'wait_end']);
/** Every view of states.sql that reads a copy, and those that read `now_label`. */
export const COPIED = /\b(FROM|JOIN)\s+(card|field|pull|link|card_pull|own_pull|arrived|runs_now|hot|merged|hold|lease|judged|card_rule|label|still_held|for_you|queue|card_agent|taken|(now|any)_\w+)\b/i;
export const LABELLED = /\b(FROM|JOIN)\s+(label|now_label|still_held|for_you|queue)\b/i;
