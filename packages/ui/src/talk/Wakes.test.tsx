// The talk panel shows each turn of the coordinator and what it used (REQ-801).
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { TalkView } from '../views.ts';
import { Talk } from './Talk.tsx';

test('each turn is on the page with what it was for and the tokens it read and wrote', () => {
  const v: TalkView = {
    posts: [], unread: 0, listener: { state: 'never' }, banner: true, next_changes: [],
    wakes: {
      state: 'on', model: 'claude-sonnet-5-6', models: ['claude-sonnet-5-6'], running: [], waiting: { n: 0 },
      today: { n: 1, cap: 40, urgent: 1, reasons: [{ reason: 'user-message', n: 1 }], tokens: { read: 61_000, cached: 500, written: 45, missing: 0 }, turns: [{ id: 'turn-1', at: '2026-12-28T12:00:00.000Z', model: 'claude-sonnet-5-6', why: 'urgent', about: [{ reason: 'user-message' }], end: 'ended', read: 61_000, written: 45 }] },
    },
  };
  const page = renderToStaticMarkup(<Talk t={(zh) => zh} v={v} factory="demo" close={() => {}} />);
  expect(page).toContain('data-testid="wakes-turns"');
  for (const x of ['你的留言', 'sonnet 5.6', '读 61.0k · 写 45']) expect(page).toContain(x);
});
