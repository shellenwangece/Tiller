// @vitest-environment happy-dom
// The overhead panel on made-up data (REQ-669): the numbers, the reasons, and the turns behind each.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import { makeT } from '../i18n.ts';
import { Overhead } from './Overhead.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('tokens, share, reasons and the turns behind a reason', () => {
  const read = <T,>(v: T) => ({ state: 'ok' as const, v, at: '2026-01-02T12:00:00Z' });
  const turn = (session: string, id: string, tokens: number) => ({ session, turn: id, at: '2026-01-02T11:00:00Z', tokens, calls: 2, ids: [`${id}-call`] });
  const o = {
    usd_today: read(1), tokens_today: read(400_000), days7: [], pct7: read(36.4),
    reasons: [
      { why: 'inbox', tokens: 300_000, pct: 27.3, n: 2, turns: [turn('claude-code:aaaaaaaa-1', 'turn-one', 200_000), turn('claude-code:aaaaaaaa-1/agent77', 'turn-two', 100_000)] },
      { why: 'hook', tokens: 100_000, pct: 9.1, n: 1, turns: [turn('codex:bbbbbbbb-2', 'turn-six', 100_000)] },
    ],
  };
  const box = document.body.appendChild(document.createElement('div'));
  act(() => createRoot(box).render(<Overhead t={makeT('zh')} o={o} />));
  expect(box.querySelector('header')?.textContent).toMatch(/400(\.0)?k.*36\.4%/);
  const why = (name: string): HTMLElement => box.querySelector(`[data-testid="why-${name}"]`) as HTMLElement;
  expect(why('inbox').textContent).toMatch(/收件箱 300(\.0)?k · 27\.3%/);
  expect(why('hook').textContent).toMatch(/钩子 100(\.0)?k · 9\.1%/);
  act(() => why('inbox').click());
  const turns = [...box.querySelectorAll('[data-testid="overhead-turn"]')];
  expect(turns.map((x) => x.getAttribute('title'))).toEqual(['claude-code:aaaaaaaa-1\nturn-one\nturn-one-call', 'claude-code:aaaaaaaa-1/agent77\nturn-two\nturn-two-call']);
  expect(turns[1]?.textContent).toContain('aaaaaaaa/agent7 · turn-two · ×2');
});
