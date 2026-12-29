// The line of a card's page that says why it stands where it stands: the word and the wait of the list it stands in.
import type { TicketView } from '@tiller/protocol/views';
import type { Log, Settings } from '../contract/ports.ts';
import { bucketOf } from '../state/buckets.ts';
import { refusedBy, type Board } from '../state/decide.ts';
import { placesOf } from '../state/places.ts';

type Why = NonNullable<TicketView['why']>;

export function whyOf(d: { log: Log; settings: Settings; now: string; board: Board }, key: string): Why {
  const round = Number(d.log.one('SELECT round FROM card WHERE card = ?', key)?.round ?? 1);
  const p = placesOf(d.log, d.settings).get(key);
  if (!p || p.state === 'dropped') return { code: 'dropped', round };
  const { list, waits } = bucketOf(p, d.now, refusedBy(d.board), d.board.room().places);
  const person = list === 'outside' ? d.log.one(`SELECT person FROM wait WHERE card = ? AND kind = 'wait'`, key)?.person : undefined;
  return { code: list, round, ...(waits && !p.done_at ? { waits } : {}), ...(person ? { person: String(person) } : {}) };
}
