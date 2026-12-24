import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import { linkCommand, linksView, namedIn, shortHash } from './links-page.ts';
import { EventLog } from './log.ts';

const at = (min: number): string => new Date(Date.UTC(2026, 0, 2, 17, min)).toISOString();
const me = { by: 'person', from: 'browser' } as const;
let n = 0;
function factory(...events: EventIn[]) {
  const log = new EventLog(join(makeTemp('links-page'), `${n++}.db`), { now: () => at(30) });
  const card = (id: string): EventIn[] => [{ kind: 'card', card: id, at: at(0), data: { by: 'person' } }, { kind: 'field', card: id, ref: 'title', at: at(0), data: { value: `t ${id}`, by: 'person' } }];
  log.append(...['MY-1', 'MY-2', 'MY-12'].flatMap(card), ...events);
  return { log, view: () => linksView(log, at(30), 'UTC'), say: (b: Record<string, unknown>) => linkCommand(log, b, me).status, pulls: (c: string) => log.all('SELECT ref FROM card_pull WHERE card = ? ORDER BY ref', c).map((r) => r.ref) };
}
const session = (id: string, cwd: string): EventIn => ({ kind: 'session', ref: `claude-code:${id}`, at: at(1), data: { tool: 'claude-code', cwd } });
const usage = (id: string, usd: number, min = 1): EventIn => ({ kind: 'usage', ref: `claude-code:${id}`, at: at(min), data: { tool: 'claude-code', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd } });
const branch = (name: string, cards: string[] = []): EventIn => ({ kind: 'branch', ref: `me/shop:${name}`, at: at(2), data: { repo: 'me/shop', head: 'a'.repeat(40), unmerged: true, cards } });
const pull = (no: number, name: string, title: string, cards: string[] = []): EventIn => ({ kind: 'pull', ref: `me/shop#${no}`, at: at(3), data: { repo: 'me/shop', state: 'open', head: 'b'.repeat(40), base: 'dev', branch: name, title, cards } });

test('a card is named loosely, but never as the start of a longer number', () => {
  const nearly = namedIn(['MY-1', 'MY-12', 'MY-2', 'E2E-7']);
  expect(['try-my2', 'My_12-x', 'my123', 'my-1 and my-12', 'notes', 'fix e2e_7 now', 'e2e-71'].map(nearly)).toEqual(['MY-2', 'MY-12', undefined, 'MY-12', undefined, 'E2E-7', undefined]);
  expect(shortHash('a')).toBe('e40c292c');
});

test('what belongs to no card is listed with its money and the card it nearly names', () => {
  const f = factory(session('s1', '/work/trees/my1-print'), usage('s1', 1.25), usage('s1', 0.75, 11), session('s2', '/home/me/notes'), usage('s2', 5), session('s3', '/work/me/shop-rounding'), branch('wip/try-my2'), branch('my-2-shop-rounding', ['MY-2']), pull(1, 'x', 'Fix my12 totals'), pull(2, 'my-1', 'MY-1: y', ['MY-1']));
  const v = f.view();
  expect(v.sessions.map((s) => [s.ref, s.usd, s.suggestion?.item, s.suggestion?.why])).toEqual([['claude-code:s2', 5, undefined, undefined], ['claude-code:s1', 2, 'MY-1', 'key_nearly_in_cwd'], ['claude-code:s3', 0, 'MY-2', 'worktree_of_linked_branch']]);
  expect(v.branches.map((b) => [b.ref, b.suggestion?.item])).toEqual([['me/shop:wip/try-my2', 'MY-2']]);
  expect(v.prs.map((p) => [p.ref, p.label, p.suggestion?.item])).toEqual([['me/shop#1', 'Fix my12 totals', 'MY-12']]);
  expect(v.items).toEqual(['MY-1', 'MY-12', 'MY-2'].map((key) => ({ key, title: `t ${key}` })));
  expect(v.audit.map((a) => `${a.ref} ${a.item}`).sort()).toEqual(['me/shop#2 MY-1', 'me/shop:my-2-shop-rounding MY-2']);
});

test('a lease gives a session its card, by its agent or its folder, until a person says otherwise', () => {
  const lease = (card: string, ref: string, worktree?: string): EventIn => ({ kind: 'lease', card, ref, at: at(1), data: { role: 'build', by: 'coordinator', ...(worktree ? { worktree } : {}) } });
  const f = factory(session('a/x1', '/repo'), session('b', '/trees/one/packages'), session('c', '/trees/one-more'), lease('MY-1', 'agent:x1'), lease('MY-2', 'MY-2#1', '/trees/one'), { kind: 'lease', card: 'MY-12', ref: 'MY-12#1', at: at(9), data: { role: 'build', by: 'tiller', worktree: '/trees/two' } }, session('early', '/trees/two'));
  expect(f.view().sessions.map((s) => s.ref)).toEqual(['claude-code:c']);
  expect(f.say({ action: 'unlink', kind: 'session', ref: 'claude-code:a/x1', item: 'MY-1' })).toBe(200);
  expect(f.view().sessions.map((s) => s.ref)).toEqual(['claude-code:a/x1', 'claude-code:c']);
  expect(f.say({ action: 'link', kind: 'session', ref: 'claude-code:a/x1', item: 'MY-12' })).toBe(200);
  expect(f.view().sessions.map((s) => s.ref)).toEqual(['claude-code:c']);
});

test('linking a branch by hand takes its pull requests along, and taking it away gives them back', () => {
  const f = factory(branch('wip'), pull(1, 'wip', 'x'), pull(2, 'other', 'y'));
  expect(f.say({ action: 'link', kind: 'branch', ref: 'me/shop:wip', item: 'MY-1' })).toBe(200);
  expect([f.pulls('MY-1'), f.view().branches, f.view().prs.map((p) => p.ref)]).toEqual([['me/shop#1'], [], ['me/shop#2']]);
  expect(f.say({ action: 'unlink', kind: 'branch', ref: 'me/shop:wip', item: 'MY-1' })).toBe(200);
  expect([f.pulls('MY-1'), f.view().branches.length]).toEqual([[], 1]);
});

test('"not this factory" takes a thing out of the lists, and can be taken back', () => {
  const f = factory(session('s1', '/x'), branch('b'));
  f.say({ action: 'exclude', kind: 'session', ref: 'claude-code:s1', excluded: true });
  expect([f.view().sessions, f.view().excluded]).toEqual([[], { sessions: 1, branches: 0, prs: 0 }]);
  f.say({ action: 'exclude', kind: 'session', ref: 'claude-code:s1', excluded: false });
  expect([f.view().sessions.length, f.view().excluded.sessions]).toEqual([1, 0]);
});

test('an answer to the sample stays beside its row; "wrong" moves the thing to the card that was named', () => {
  const f = factory(pull(1, 'my-1', 'x', ['MY-1']), branch('my-2', ['MY-2']));
  expect(f.say({ action: 'audit', kind: 'branch', ref: 'me/shop:my-2', item: 'MY-2', verdict: 'right' })).toBe(200);
  expect(f.say({ action: 'audit', kind: 'pr', ref: 'me/shop#1', item: 'MY-1', verdict: 'wrong', correct_item: 'MY-12' })).toBe(200);
  expect(f.view().audit.map((a) => [a.ref, a.item, a.answer?.verdict, a.answer?.correct_item]).sort()).toEqual([['me/shop#1', 'MY-1', 'wrong', 'MY-12'], ['me/shop:my-2', 'MY-2', 'right', undefined]]);
  expect([f.pulls('MY-1'), f.pulls('MY-12')]).toEqual([[], ['me/shop#1']]);
});

test('what is not there is refused, and nothing is stored', () => {
  const f = factory(pull(1, 'x', 'x'));
  const before = f.log.one('SELECT count(*) AS n FROM event')?.n;
  expect([{ ref: 'me/shop#9', item: 'MY-1' }, { ref: 'me/shop#1', item: 'MY-9' }, { kind: 'session', ref: 'no', item: 'MY-1' }, { kind: 'car', ref: 'me/shop#1', item: 'MY-1' }, { action: 'audit', ref: 'me/shop#1', item: 'MY-1', verdict: 'wrong', correct_item: 'MY-9' }, { action: 'audit', ref: 'me/shop#1', item: 'MY-1' }].map(f.say)).toEqual([404, 404, 404, 422, 404, 422]);
  expect(f.log.one('SELECT count(*) AS n FROM event')?.n).toBe(before);
});
