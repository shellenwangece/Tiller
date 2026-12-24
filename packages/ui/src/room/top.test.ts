import { describe, expect, test } from 'vitest';
import { p0Target } from './Top.tsx';

describe('open P0 tile', () => {
  test('one card opens that card, several open the list', () => {
    expect(p0Target([{ key: 'REQ-7' }])).toEqual({ ticket: 'REQ-7' });
    expect(p0Target([{ key: 'REQ-2' }, { key: 'REQ-5' }])).toEqual({ list: 'p0' });
    expect(p0Target([])).toEqual({ list: 'p0' });
  });
});
