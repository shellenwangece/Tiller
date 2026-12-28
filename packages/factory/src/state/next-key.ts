import type { Log, Settings } from '../contract/ports.ts';

/** The key of the next card: the factory's prefix and the number after the highest one in use. */
export function nextKey(log: Log, settings: Settings): string {
  const own = settings.front.key_prefix;
  const prefix = (typeof own === 'string' ? own : (settings.factory.split(/[^A-Za-z0-9]/).find(Boolean) ?? 'T')).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'T';
  const n = Number(log.one(`SELECT max(cast(substr(card, ?) AS INTEGER)) AS n FROM event WHERE kind = 'card' AND card GLOB ?`, prefix.length + 2, `${prefix}-[0-9]*`)?.n ?? 0);
  return `${prefix}-${n + 1}`;
}
