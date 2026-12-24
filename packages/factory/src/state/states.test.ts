import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import { EventLog } from './log.ts';

const sha = (c: string): string => c.repeat(40);
const REPO = 'acme/web';
const start: EventIn[] = [
  { kind: 'setting', ref: `repo:${REPO}`, data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } },
  { kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: null, test_site: null } } },
  { kind: 'card', card: 'A-1', data: { by: 'person' } },
  { kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'it works', by: 'person' } },
];
const pull = (state: 'open' | 'draft' | 'merged' | 'closed', more: Record<string, unknown> = {}, ref = `${REPO}#1`): EventIn =>
  ({ kind: 'pull', ref, data: { repo: ref.split(/[#:]/)[0] as string, state, head: sha('a'), base: 'main', branch: 'a-1-1', cards: ['A-1'], ...(state === 'merged' ? { merge: sha('b') } : {}), ...more } }) as EventIn;
const lease = (role: 'build' | 'verify', n: string): EventIn => ({ kind: 'lease', card: 'A-1', ref: n, data: { role, by: 'tiller' } });
const end = (n: string, how: 'handed_over' | 'nothing' | 'interrupted'): EventIn => ({ kind: 'lease_end', card: 'A-1', ref: n, data: { how } });
const verdict = (pass: boolean, merges = [sha('b')], verify = 'it works'): EventIn => ({ kind: 'verdict', card: 'A-1', ref: 'v', data: { merges, verify, pass, runner: 'agent', clauses: [] } });
const arrived = (ref: string, merge = sha('b')): EventIn => ({ kind: 'arrived', ref, data: { repo: REPO, merge, build: sha('c') } });

let n = 0;
function open(): EventLog {
  return new EventLog(join(makeTemp('factory-log'), `${n++}.db`), { now: () => '2026-01-02T00:00:00.000Z' });
}
/** Stored one second apart. */
const timed = (events: EventIn[]): EventIn[] => events.map((e, i) => ({ ...e, at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
function after(...events: EventIn[]): { state: unknown; labels: unknown[]; queue: unknown[] } {
  const log = open();
  log.append(...timed([...start, ...events]));
  return { state: log.one('SELECT state FROM card')?.state, labels: log.all('SELECT label FROM label ORDER BY label').map((r) => r.label), queue: log.all('SELECT role FROM queue').map((r) => r.role) };
}

describe('the six states', () => {
  const DONE = [lease('build', 'b1'), pull('open'), end('b1', 'handed_over'), pull('merged'), arrived('staging'), lease('verify', 'v'), verdict(true), end('v', 'handed_over'), arrived('production')];
  test('the straight way', () => {
    const states = [0, 1, 3, 4, 5, 7, 9].map((i) => after(...DONE.slice(0, i)).state);
    expect(states).toEqual(['to_start', 'working', 'to_merge', 'to_verify', 'to_verify', 'to_release', 'done']);
  });
  test('the queue takes a merge only when the test site holds it', () => {
    expect(after().queue).toEqual(['build']);
    expect(after(...DONE.slice(0, 4))).toMatchObject({ queue: [], labels: ['needs_test_site'] });
    expect(after(...DONE.slice(0, 5)).queue).toEqual(['verify']);
  });
  test('a merge that changes nothing the test site runs does not wait for it', () => {
    const merged = pull('merged');
    const off = { ...merged, data: { ...(merged.data as object), off_site: true } } as EventIn;
    expect(after(...DONE.slice(0, 3), off).queue).toEqual(['verify']);
  });
  test('the test site counts by the version it runs now, not by one it ran before', () => {
    const version = (c: string): EventIn => ({ kind: 'build', ref: 'staging', data: { repo: REPO, sha: sha(c) } });
    const holds = (c: string): EventIn => ({ kind: 'arrived', ref: 'staging', data: { repo: REPO, merge: sha('b'), build: sha(c) } });
    const merged = [...DONE.slice(0, 4), version('d'), holds('d')];
    const gone = { state: 'to_verify', labels: ['needs_test_site'], queue: [] };
    expect(after(...merged).queue).toEqual(['verify']);
    // another version, and nothing says that it holds the merge
    expect(after(...merged, version('e'))).toEqual(gone);
    // deployed again with the merge
    expect(after(...merged, version('e'), version('f'), holds('f')).queue).toEqual(['verify']);
    // rolled back to a version that held it, then to one that never did
    expect(after(...merged, version('e'), version('d')).queue).toEqual(['verify']);
    expect(after(...merged, version('e'), version('d'), version('e'))).toEqual(gone);
  });
  test('a failed clause sends the card back, and the old pull request does not count again', () => {
    expect(after(...DONE.slice(0, 6), verdict(false), end('v', 'handed_over'))).toMatchObject({ state: 'to_start', queue: ['build'] });
  });
  test('two failed verdicts in a row hold the card for the coordinator; a pass or a word of his starts the count again', () => {
    const once = [...DONE.slice(0, 6), verdict(false), end('v', 'handed_over')];
    const twice = [...once, verdict(false)];
    const retry = (by: string): EventIn => ({ kind: 'field', card: 'A-1', ref: 'retry', data: { value: 1, by } });
    expect(after(...once)).toMatchObject({ labels: [], queue: ['build'] });
    expect(after(...twice)).toMatchObject({ state: 'to_start', labels: ['failed_often'], queue: [] });
    expect(after(...twice, retry('tiller')).queue).toEqual([]);
    expect(after(...twice, retry('coordinator')).queue).toEqual(['build']);
    expect(after(...twice, { kind: 'field', card: 'A-1', ref: 'text', data: { value: 'mind the total', by: 'coordinator' } }).queue).toEqual(['build']);
    expect(after(...once, verdict(true), verdict(false)).labels).toEqual([]);
  });
  test('a close on the old board holds until it is taken back, and then neither it nor a verdict before it counts', () => {
    const close = (closed: boolean): EventIn => ({ kind: 'carried', card: 'A-1', data: { closed } });
    expect(after(...DONE.slice(0, 5), close(true)).state).toBe('done');
    expect(after(...DONE.slice(0, 5), close(true), close(false)).state).toBe('to_verify');
    expect(after(...DONE, close(false)).state).toBe('to_verify');
    expect(after(...DONE, close(false), verdict(true)).state).toBe('done');
  });
  test('of several open parts one that nothing refuses can be merged; with all of them refused the card starts again', () => {
    const [bad, other] = [pull('open', { conflict: true }), (more = {}): EventIn => pull('open', more, 'local/tool:a-1-2')];
    expect(after(bad, other()).state).toBe('to_merge');
    expect(after(bad, other({ checks: 'red' })).state).toBe('to_start');
    // the good one is in: the refused one is left
    expect(after(bad, pull('merged', { merge: sha('e') }, 'local/tool:a-1-2')).state).toBe('to_start');
  });
  test('sent back while its builder is at work: what he pushed before counts when he ends; without a builder it does not', () => {
    const back: EventIn = { kind: 'sent_back', card: 'A-1', data: { by: 'person', reason: 'no' } };
    expect(after(lease('build', 'b1'), pull('open'), back, end('b1', 'handed_over')).state).toBe('to_merge');
    expect(after(lease('build', 'b1'), pull('open'), end('b1', 'handed_over'), back).state).toBe('to_start');
  });
  test('a builder of the same moment as the merge, stored before it, does not go on; one stored after it does', () => {
    const at = '2026-01-01T01:00:00.000Z';
    const shown = (...two: EventIn[]): unknown => {
      const log = open();
      log.append(...timed([...start, lease('build', 'b1'), pull('open')]), ...two.map((e) => ({ ...e, at })));
      return log.one('SELECT state FROM card')?.state;
    };
    expect(shown(lease('build', 'b2'), pull('merged'))).toBe('to_verify');
    expect(shown(pull('merged'), lease('build', 'b2'))).toBe('working');
  });
  test('a verdict on another merge or another Verify text is none', () => {
    expect(after(...DONE.slice(0, 5), verdict(true, [sha('d')])).state).toBe('to_verify');
    expect(after(...DONE.slice(0, 7), { kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'more', by: 'person' } }).state).toBe('to_verify');
  });
  test('merged in two repositories: both have to be judged, and an open part holds the card', () => {
    const other = pull('merged', { merge: sha('e') }, 'local/tool:a-1-2');
    expect(after(...DONE, other).state).toBe('to_verify');
    expect(after(...DONE.slice(0, 5), other, verdict(true, [sha('b'), sha('e')])).state).toBe('to_release');
    expect(after(...DONE.slice(0, 5), pull('open', {}, 'local/tool:a-1-2')).state).toBe('to_merge');
  });
  test('a verdict on a merge of an earlier round counts, and waits for the production of that merge', () => {
    expect(after(...DONE.slice(0, 5), verdict(false), verdict(true)).state).toBe('to_release');
    expect(after(...DONE.slice(0, 5), verdict(false), verdict(true), arrived('production')).state).toBe('done');
  });
  const unlink = (on = false): EventIn => ({ kind: 'link', card: 'A-1', ref: `${REPO}#1`, data: { on, by: 'person' } });
  test('a card whose only pull request is unlinked is not done: the old verdict counts only while a merge it judged is the card\'s', () => {
    const log = open();
    const row = (): unknown => log.one('SELECT state, merges, accepted, in_production FROM card');
    log.append(...timed([...start, ...DONE.slice(0, 7)]));
    expect(row()).toEqual({ state: 'to_release', merges: 1, accepted: 1, in_production: 0 });
    log.append({ ...unlink(), at: '2026-01-01T01:00:00.000Z' });
    expect(row()).toEqual({ state: 'to_start', merges: 0, accepted: 0, in_production: null });
    log.append({ ...unlink(true), at: '2026-01-01T02:00:00.000Z' });
    expect(row()).toEqual({ state: 'to_release', merges: 1, accepted: 1, in_production: 0 });
    log.close();
    // one shipped and then unlinked proves nothing either, nor does a merge of an earlier round
    expect(after(...DONE, unlink()).state).toBe('to_start');
    expect(after(...DONE.slice(0, 5), verdict(false), verdict(true), unlink()).state).toBe('to_start');
    // another merge that nobody judged does not stand in for the unlinked one
    expect(after(...DONE.slice(0, 7), unlink(), pull('merged', { merge: sha('e') }, 'local/tool:a-1-2')).state).toBe('to_verify');
  });
  test('a verdict on work without code stands without a merge, and says nothing of production', () => {
    const log = open();
    log.append(...timed([...start, lease('build', 'b1'), { kind: 'lease_end', card: 'A-1', ref: 'b1', data: { how: 'handed_over', no_code: true } }, verdict(true, [])]));
    expect(log.one('SELECT state, merges, in_production FROM card')).toEqual({ state: 'done', merges: 0, in_production: null });
    log.close();
  });
  test('a merge that is only read again does not count for the next round, nor one older than the card', () => {
    expect(after(...DONE.slice(0, 5), verdict(false), pull('merged', { title: 'new title' })).state).toBe('to_start');
    const log = open();
    log.append(...start.map((e) => ({ ...e, at: '2026-01-01T00:00:00.000Z' })), { ...pull('merged'), at: '2025-12-01T00:00:00.000Z' });
    expect(log.one('SELECT state FROM card')?.state).toBe('to_start');
  });
  test('a worker that ends late does not hold a merged card, one that starts after the merge does', () => {
    expect(after(lease('build', 'b1'), pull('open'), pull('merged')).state).toBe('to_verify');
    expect(after(lease('build', 'b1'), pull('open'), end('b1', 'handed_over'), pull('merged'), lease('build', 'b2')).state).toBe('working');
  });
  test('an open pull request whose worker is busy is work', () => {
    expect(after(lease('build', 'b1'), pull('open')).state).toBe('working');
  });
  test.each([['red checks', pull('open', { checks: 'red' })], ['a conflict', pull('open', { conflict: true })]])('%s send an open pull request back to the queue, without a new round', (_name, refused) => {
    expect(after(pull('open'), refused)).toMatchObject({ state: 'to_start', labels: ['refused'], queue: ['build'] });
    expect(after(pull('open'), refused, pull('open', { head: sha('f') })).state).toBe('to_merge');
  });
  test('review NOT OK does the same until there is a newer commit', () => {
    const review: EventIn = { kind: 'review', ref: `${REPO}#1`, data: { head: sha('a'), ok: false, text: 'money check missing', by: 'coordinator' } };
    expect(after(pull('open'), review)).toMatchObject({ state: 'to_start', labels: ['refused'], queue: ['build'] });
    expect(after(pull('open'), review, pull('open', { head: sha('f') })).state).toBe('to_merge');
  });
  test('three tries without a result stop the card', () => {
    const tries = ['b1', 'b2', 'b3'].flatMap((b) => [lease('build', b), end(b, 'nothing')]);
    expect(after(...tries)).toMatchObject({ state: 'to_start', labels: ['stuck'], queue: [] });
    expect(after(...tries.slice(0, 5), end('b3', 'interrupted')).queue).toEqual(['build']);
  });
  test('an answer keeps the card out of the queue until the coordinator has settled it: it may be a no', () => {
    const q: EventIn = { kind: 'question', card: 'A-1', ref: 'ask:A-1:q1', data: { kind: 'answer', by: 'coordinator', text: 'blue or red?' } };
    const a: EventIn = { kind: 'answer', ref: 'ask:A-1:q1', data: { by: 'person', outcome: 'answer', text: 'neither' } };
    expect(after(q)).toMatchObject({ labels: ['asked_you'], queue: [] });
    expect(after(q, a)).toMatchObject({ labels: ['answered'], queue: [] });
    expect(after(q, a, { kind: 'message', ref: 'm', data: { by: 'coordinator', kind: 'done', text: '', answers: 'answer:ask:A-1:q1' } })).toMatchObject({ labels: [], queue: ['build'] });
  });
  test('work without code goes to a verdict when its worker says so; a pull request that turns up afterwards wins', () => {
    const done: EventIn[] = [lease('build', 'b1'), { kind: 'lease_end', card: 'A-1', ref: 'b1', data: { how: 'handed_over', no_code: true } }];
    expect(after(...done)).toEqual({ state: 'to_verify', labels: [], queue: ['verify'] });
    expect(after(...done, verdict(true, [])).state).toBe('done');
    expect(after(lease('build', 'b1'), end('b1', 'handed_over')).state).toBe('to_start');
    for (const [state, next] of [['open', 'to_merge'], ['draft', 'to_start'], ['closed', 'to_verify']] as const) expect(after(...done, pull(state)).state).toBe(next);
    expect(after(...done, pull('merged'))).toMatchObject({ state: 'to_verify', labels: ['needs_test_site'] });
    expect(after(...done, lease('build', 'b2')).state).toBe('working');
    expect(after(...done, lease('build', 'b2'), end('b2', 'nothing')).state).toBe('to_start');
    expect(after(...done, { kind: 'sent_back', card: 'A-1', data: { by: 'person', reason: 'no' } }).state).toBe('to_start');
  });
  const branch = (unmerged: boolean, head = sha('9')): EventIn => ({ kind: 'branch', ref: `${REPO}:a-1-2`, data: { repo: REPO, head, unmerged, cards: ['A-1'] } });
  test('merged, and git holds commits in no merge yet: still in work, also between two turns, and no verifier starts', () => {
    const merged: EventIn[] = [lease('build', 'b1'), pull('open'), pull('merged'), arrived('staging')];
    // a commit after the merge (REQ-411, 473, 522), in another repository (REQ-530) or stacked before it (REQ-427)
    expect(after(...merged, branch(true)).state).toBe('working');
    expect(after(branch(true), ...merged).state).toBe('working');
    expect(after(...merged, end('b1', 'handed_over'), branch(true))).toEqual({ state: 'working', labels: ['more_to_merge'], queue: [] });
    // its pull request, then its merge
    expect(after(...merged, end('b1', 'handed_over'), branch(true), pull('open', { head: sha('9') }, `${REPO}#2`)).state).toBe('to_merge');
    expect(after(...merged, end('b1', 'handed_over'), branch(true), branch(false))).toMatchObject({ state: 'to_verify', queue: ['verify'] });
    // commits of a round that was sent back hold nothing in the next one
    expect(after(branch(true), verdict(false), pull('merged')).state).toBe('to_verify');
  });
  test('a squash merge: a look that still calls the merged head unmerged counts for nothing, a commit after it does', () => {
    const merged: EventIn[] = [lease('build', 'b1'), pull('open'), end('b1', 'handed_over')];
    const head = sha('a');
    for (const events of [[...merged, branch(true, head), pull('merged'), arrived('staging')], [...merged, pull('merged'), arrived('staging'), branch(true, head)]])
      expect(after(...events)).toMatchObject({ state: 'to_verify', labels: [] });
    expect(after(...merged, branch(true, head), pull('merged'), arrived('staging'), branch(true))).toMatchObject({ state: 'working', labels: ['more_to_merge'] });
  });
  test('a hold wins over unmerged work and an open pull request; an open lease wins over the hold', () => {
    const hold: EventIn = { kind: 'field', card: 'A-1', ref: 'hold', data: { value: 'waits for the plan', by: 'person' } };
    expect(after(pull('open'), hold)).toMatchObject({ state: 'to_start', labels: ['on_hold'], queue: [] });
    expect(after(pull('merged'), branch(true), hold)).toMatchObject({ state: 'to_start', labels: ['on_hold'], queue: [] });
    expect(after(pull('open'), hold, lease('build', 'b')).state).toBe('working');
    expect(after(hold, lease('build', 'b'), pull('open'), end('b', 'handed_over')).state).toBe('to_merge');
    expect(after(pull('merged'), arrived('staging'), hold)).toMatchObject({ state: 'to_verify', queue: [] });
    expect(after(pull('open'), hold, { ...hold, data: { value: null, by: 'person' } } as EventIn).state).toBe('to_merge');
  });
  describe('a hold', () => {
    const hold = (value: string | null = 'for you: not released for work'): EventIn => ({ kind: 'field', card: 'A-1', ref: 'hold', data: { value, by: 'person' } });
    const q = (n = '1'): EventIn => ({ kind: 'question', card: 'A-1', ref: `ask:A-1:q${n}`, data: { kind: 'answer', by: 'coordinator', text: 'shall we?' } });
    const a = (outcome: 'answer' | 'defer' | 'withdrawn' = 'answer', n = '1'): EventIn => ({ kind: 'answer', ref: `ask:A-1:q${n}`, data: { by: 'person', outcome } });
    const settled = (n = '1'): EventIn => ({ kind: 'message', ref: `m${n}`, data: { by: 'coordinator', kind: 'done', text: '', answers: `answer:ask:A-1:q${n}` } });
    const byHand: EventIn = { kind: 'lease', card: 'A-1', ref: 'p', data: { role: 'person', by: 'person' } };
    const HELD = { state: 'to_start', labels: ['on_hold'], queue: [] };
    const HELD_MERGED = { state: 'to_verify', labels: ['on_hold'], queue: [] };
    const VERIFY = { state: 'to_verify', labels: [], queue: ['verify'] };
    const merged = [pull('merged'), arrived('staging')];
    /** Is there a row for the coordinator? */
    const row = (...events: EventIn[]): boolean => {
      const log = open();
      log.append(...timed([...start, ...events]));
      return log.one('SELECT card FROM still_held') !== undefined;
    };

    test('ends when a builder began after it, or somebody takes it back', () => {
      expect(after(hold(), lease('build', 'b'), pull('open'), end('b', 'handed_over'), ...merged)).toEqual(VERIFY);
      expect(after(hold(), lease('build', 'b'), end('b', 'nothing'))).toEqual({ state: 'to_start', labels: [], queue: ['build'] });
      expect(after(hold(), hold(null))).toEqual({ state: 'to_start', labels: [], queue: ['build'] });
      expect(after(...merged, hold(), hold(null))).toEqual(VERIFY);
    });
    test('no answer ends it, on whatever question; once that is settled the coordinator has a row until he says it again', () => {
      expect(after(hold(), q(), a())).toEqual({ state: 'to_start', labels: ['answered', 'on_hold'], queue: [] });
      expect(row(hold(), q(), a())).toBe(false);
      for (const events of [[hold(), q(), a(), settled()], [q(), hold(), a(), settled()], [hold(), q(), a(), settled(), lease('verify', 'v'), end('v', 'interrupted')]]) {
        expect(after(...events)).toEqual(HELD);
        expect(row(...events)).toBe(true);
        expect(row(...events, hold('it waits for Alex'))).toBe(false);
        expect(after(...events, hold('it waits for Alex'))).toEqual(HELD);
        expect(row(...events, hold(null))).toBe(false);
      }
      for (const x of ['defer', 'withdrawn'] as const) expect(row(hold(), q(), a(x))).toBe(false);
      expect(row(q(), a(), settled(), hold())).toBe(false);
      // another question is open: the person has the word
      expect(row(hold(), q(), a(), settled(), q('2'))).toBe(false);
    });
    test('the merge of work that began before it does not end it, also after a failed verdict', () => {
      const olds: EventIn[][] = [
        // open before, a builder at work before, a branch seen before, and one first seen when it was merged
        [pull('open'), hold()], [lease('build', 'b'), hold(), end('b', 'handed_over'), pull('open')], [{ kind: 'branch', ref: `${REPO}:a-1-1`, data: { repo: REPO, head: sha('a'), unmerged: false, cards: ['A-1'] } }, hold(), pull('open')], [hold()],
      ];
      for (const old of olds) {
        expect(after(...old, ...merged)).toEqual(HELD_MERGED);
        expect(row(...old, ...merged)).toBe(true);
        expect(row(...old, ...merged, hold('again'))).toBe(false);
        expect(after(...old, ...merged, verdict(false))).toEqual(HELD);
      }
      expect(after(...merged, hold())).toEqual(HELD_MERGED);
      expect(row(...merged, hold())).toBe(false);
    });
    test('the merge of work that began after it ends it, whoever did it; having the card for a while does not', () => {
      expect(after(hold(), pull('open'), ...merged)).toEqual(VERIFY);
      const hand = [hold(), byHand, end('p', 'handed_over')] as const;
      expect(after(hold(), byHand)).toMatchObject({ state: 'working', queue: [] });
      expect(after(...hand)).toEqual(HELD);
      expect(after(hold(), byHand, pull('open'), end('p', 'handed_over'), ...merged)).toEqual(VERIFY);
    });
    test('set while a builder is at work it stops nobody who runs; what he leaves is held', () => {
      expect(after(lease('build', 'b'), hold())).toMatchObject({ state: 'working', queue: [] });
      expect(after(lease('build', 'b'), hold(), pull('open'), end('b', 'handed_over'))).toEqual(HELD);
      expect(row(lease('build', 'b'), hold())).toBe(false);
    });
  });
  test('three verifiers without a verdict stop the card, unless one is at work', () => {
    const tries = ['v1', 'v2', 'v3'].flatMap((v) => [lease('verify', v), end(v, 'nothing')]);
    const merged: EventIn[] = [pull('merged'), arrived('staging')];
    expect(after(...merged, ...tries)).toMatchObject({ state: 'to_verify', labels: ['stuck'], queue: [] });
    expect(after(...merged, ...tries, lease('verify', 'v4')).labels).toEqual(['verifying']);
    expect(after(...merged, ...tries.slice(0, 5), end('v3', 'interrupted')).queue).toEqual(['verify']);
  });
  test('an agent that keeps its name for all its turns: every turn has its own end', () => {
    const turns = [lease('build', 'b'), end('b', 'interrupted'), lease('build', 'b')];
    expect(after(...turns).state).toBe('working');
    expect(after(...turns, end('b', 'interrupted')).state).toBe('to_start');
  });
  test('a draft hands nothing over', () => {
    expect(after(pull('draft')).state).toBe('to_start');
  });
});

describe('facts of the same moment', () => {
  const AT = '2026-01-01T01:00:00.000Z';
  /** What is shown when `two`, stamped alike by their source, arrive as given and the other way round. */
  function both(before: EventIn[], two: [EventIn, EventIn]): unknown[] {
    return [two, [two[1], two[0]]].map((order) => {
      const log = open();
      log.append(...timed([...start, ...before]), ...order.map((e) => ({ ...e, at: AT })));
      const shown = { state: log.one('SELECT state FROM card')?.state, labels: log.all('SELECT label FROM label ORDER BY label').map((r) => r.label), queue: log.all('SELECT role FROM queue').map((r) => r.role) };
      log.close();
      return shown;
    });
  }
  const hold = (value: string | null): EventIn => ({ kind: 'field', card: 'A-1', ref: 'hold', data: { value, by: 'person' } });
  test('a hold and its release: nothing says which came last, so it is a conflict and nobody starts', () => {
    const [a, b] = both([], [hold('later'), hold(null)]);
    expect(a).toEqual({ state: 'to_start', labels: ['facts_conflict', 'on_hold'], queue: [] });
    expect(b).toEqual(a);
  });
  test('a pull request seen merged and open: a merge is never taken back, so it is merged', () => {
    const [a, b] = both([arrived('staging')], [pull('merged'), pull('open')]);
    expect(a).toEqual({ state: 'to_verify', labels: [], queue: ['verify'] });
    expect(b).toEqual(a);
    // and it was open before it was merged: a hold set earlier ends with that work
    const [c, d] = both([hold('later'), arrived('staging')], [pull('merged'), pull('open')]);
    expect(d).toEqual(c);
  });
  test('two looks at a pull request that nothing puts in order are a conflict', () => {
    const [a, b] = both([], [pull('open'), pull('closed')]);
    expect(a).toMatchObject({ labels: ['facts_conflict'], queue: [] });
    expect(b).toEqual(a);
  });
  test('what Tiller itself stores one after the other stays in that order, also within one millisecond', () => {
    for (const [first, last, labels] of [['later', null, []], [null, 'later', ['on_hold']]] as const) {
      const log = open();
      log.append(...start);
      log.append(hold(first));
      log.append(hold(last));
      expect(log.all('SELECT label FROM label').map((r) => r.label)).toEqual(labels);
      log.close();
    }
  });
});

describe('the log', () => {
  test('the same events in any order of arrival give the same states', async () => {
    const events = timed([...start, lease('build', 'b1'), pull('open'), end('b1', 'handed_over'), pull('merged'), arrived('staging'), verdict(false), pull('open', { head: sha('f') }, `${REPO}#2`), pull('merged', { head: sha('f'), merge: sha('9') }, `${REPO}#2`), arrived('staging', sha('9')), verdict(true, [sha('9')])]);
    await fc.assert(
      fc.property(fc.shuffledSubarray(events, { minLength: events.length }), (mixed) => {
        const log = open();
        log.append(...mixed);
        expect(log.one('SELECT state, round FROM card')).toMatchObject({ state: 'to_release', round: 2 });
        log.close();
      }),
      { numRuns: 25 },
    );
  });
  test('an unlinked pull request takes its acceptance with it in any order of arrival', async () => {
    const events = timed([...start, pull('merged'), arrived('staging'), verdict(true), { kind: 'link', card: 'A-1', ref: `${REPO}#1`, data: { on: false, by: 'person' } }]);
    await fc.assert(
      fc.property(fc.shuffledSubarray(events, { minLength: events.length }), (mixed) => {
        const log = open();
        log.append(...mixed);
        expect(log.one('SELECT state, accepted FROM card')).toEqual({ state: 'to_start', accepted: 0 });
        log.close();
      }),
      { numRuns: 25 },
    );
  });
  test('failed verdicts in a row are counted the same in any order of arrival', async () => {
    const events = timed([...start, verdict(false), verdict(true), verdict(false), verdict(false)]);
    await fc.assert(
      fc.property(fc.shuffledSubarray(events, { minLength: events.length }), (mixed) => {
        const log = open();
        log.append(...mixed);
        expect(log.one('SELECT fails FROM card')).toMatchObject({ fails: 2 });
        log.close();
      }),
      { numRuns: 25 },
    );
  });
  test('nothing is changed or removed, and what does not fit is refused as a whole', () => {
    const log = open();
    log.append(...start);
    expect(() => log.all('DELETE FROM event')).toThrow('append-only');
    expect(() => log.all("UPDATE event SET card = 'B-1'")).toThrow('append-only');
    expect(() => log.append({ kind: 'dropped', card: 'A-1', data: { by: 'person', reason: 'x' } }, { kind: 'field', card: 'A-1', ref: 'state', data: { value: 'done', by: 'person' } })).toThrow('no such field: state');
    expect(log.one('SELECT state FROM card')?.state).toBe('to_start');
    log.alone(() => expect(() => log.append({ kind: 'dropped', card: 'A-1', data: { by: 'person', reason: 'x' } }, { kind: 'card', card: 'nonsense', data: { by: 'person' } })).toThrow('needs a card'));
    expect(log.one('SELECT state FROM card')?.state).toBe('to_start');
  });
  test('a delivery that is repeated is stored once, and a reading only when it changed', () => {
    const log = open();
    expect(log.append({ kind: 'card', card: 'A-2', data: { by: 'person' }, src: 'x' }, { kind: 'card', card: 'A-2', data: { by: 'person' }, src: 'x' })).toBe(1);
    expect([pull('open'), pull('open'), pull('merged')].map((e) => log.appendIfNew(e))).toEqual([true, false, true]);
  });
});
