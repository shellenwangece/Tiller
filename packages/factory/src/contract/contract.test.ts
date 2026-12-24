import { VIEWS } from '@tiller/protocol/views';
import { expect, test } from 'vitest';
import { cardsIn, COMMANDS, EFFECT_OWNER, EFFECTS, FILLED_BY, PARTS } from './index.ts';

test('every view of the pages has a part that fills it, and every effect one that does it', () => {
  const names = new Set(Object.keys(FILLED_BY).map((k) => k.split('.')[0]));
  expect(VIEWS.filter((v) => !names.has(v))).toEqual([]);
  expect(EFFECTS.filter((e) => !(e in EFFECT_OWNER))).toEqual([]);
  for (const { part } of [...Object.values(FILLED_BY), ...Object.values(COMMANDS)]) expect(PARTS).toContain(part);
});

test('a branch or a title belongs to the cards it names', () => {
  const has = (c: string) => ['REQ-1', 'REQ-12'].includes(c);
  expect(cardsIn('req-12-3', has)).toEqual(['REQ-12']);
  expect(cardsIn('REQ-12, REQ-1: both', has)).toEqual(['REQ-1', 'REQ-12']);
  expect(cardsIn('req-123 prereq-1 utf-8', has)).toEqual([]);
});
