import { describe, expect, test } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../contract/events.ts';
import type { Settings } from '../contract/ports.ts';
import { EffectPort } from '../effects/port.ts';
import type { UnitSpec } from '../effects/units.ts';
import { inboxRows } from '../front/rows.ts';
import { EventLog } from '../state/log.ts';
import { Reviews } from './review.ts';
import { JobSettings } from './settings.ts';

const sha = (c: string): string => c.repeat(40);
const settings = { repos: [{ id: 'me/web', aliases: ['web'], path: '/repo', node_bin: '', env: {} }] } as unknown as Settings;

function stand(o: { mode?: 'live' | 'withheld'; review?: boolean; home?: string; env?: Record<string, string> } = {}) {
  let tick = Date.UTC(2026, 11, 20);
  const clock = { now: () => new Date((tick += 1000)).toISOString() };
  const home = o.home ?? makeTemp('tiller-review-');
  const log = new EventLog(join(home, `log-${o.mode ?? 'live'}.db`), clock);
  const jobs = JobSettings.parse({ github: { automerge: { repo: 'me/web', base: 'dev', merge: true, ...(o.review === false ? {} : { review: { command: 'codex' } }) } } });
  const effects = new EffectPort(log, o.mode ?? 'live');
  const hub = { git: [] as string[], units: [] as UnitSpec[], comments: [] as string[], alive: 'yes' as 'yes' | 'no', fetchFails: false, commentFails: false };
  const run = async (_: string, args: string[]) => {
    hub.git.push(args.slice(2).join(' '));
    if (args[3] === 'add') mkdirSync(args[5] as string, { recursive: true });
    return hub.fetchFails && args[2] === 'fetch' ? { exit: 1, out: '', err: 'no such ref' } : { exit: 0, out: '', err: '' };
  };
  const units = { start: async (s: UnitSpec) => void hub.units.push(s), alive: async () => hub.alive, stop: async () => void (hub.alive = 'no') };
  const github = {
    comment: async (_: string, n: number, body: string) => {
      if (hub.commentFails) throw new Error('GitHub answered 403');
      hub.comments.push(`#${n} ${body}`);
    },
    commented: async (_: string, n: number, body: string) => hub.comments.includes(`#${n} ${body}`),
  };
  const reviews = new Reviews({ log, effects, clock, home, settings: o.env ? ({ repos: [{ ...settings.repos[0], env: o.env }] } as unknown as Settings) : settings, jobs: () => jobs, run, units, github, fault: (_, e) => { throw e; } });
  effects.register(reviews.doers, reviews.observers);
  const put = (...e: EventIn[]): void => void log.append(...e);
  const pull = (n: number, more: object = {}): EventIn => ({ kind: 'pull', ref: `me/web#${n}`, data: { repo: 'me/web', state: 'open', head: sha(String(n)), base: 'dev', branch: `a-${n}`, cards: [`A-${n}`], checks: 'green', held: ['review_missing'], needs: ['review'], ...more } });
  /** Codex ends, with this as its answer. */
  const answers = (first: string, code = 0, unit = hub.units.at(-1) as UnitSpec): void => {
    hub.alive = 'no';
    writeFileSync(unit.argv[unit.argv.indexOf('-o') + 1] as string, `${first}\n\nwhat was run`);
    writeFileSync(unit.exit, `exited ${code}\n`);
  };
  const rows = (): string[] => inboxRows(log).map((r) => r.text);
  return { log, home, hub, effects, reviews, put, pull, answers, rows, later: (min: number) => void (tick += min * 60_000) };
}

describe('the review Tiller starts itself', () => {
  test('killed between asked and the result: a unit that runs and a comment that stands are done, neither is made again', async () => {
    const s = stand();
    const [ref, head] = ['me/web#1', sha('1')];
    const p = { ref, head, branch: 'a-1', base: 'dev', cards: ['A-1'] };
    const asked = (kind: 'pr.review' | 'pr.comment', args: object): void => s.put({ kind: 'effect', ref: `${kind}:${ref}:${head}`, data: { kind, phase: 'asked', args: args as Record<string, unknown>, result: {} } });
    s.put(s.pull(1));
    asked('pr.review', p);
    expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done']);
    s.hub.comments.push('#1 write-time review: OK');
    asked('pr.comment', { ref, body: 'write-time review: OK' });
    expect((await s.effects.settle()).map((r) => r.phase)).toEqual(['done']);
    expect([s.hub.units.length, s.hub.comments.length, s.hub.alive]).toEqual([0, 1, 'yes']);
  });

  test('one that needs a review gets one while its checks run, once, and nobody is called', async () => {
    const s = stand();
    s.put(s.pull(1, { checks: 'running', held: [] }), s.pull(2, { held: ['hold_label'], needs: [] }));
    await s.reviews.round();
    await s.reviews.round();
    // codex, with Claude behind it in one shell
    expect(s.hub.units.map((u) => [u.argv[0], u.argv.slice(6, 8)])).toEqual([['bash', ['codex', 'exec']]]);
    expect(s.hub.git.slice(0, 2)).toEqual([`fetch --quiet origin dev refs/heads/a-1`, expect.stringContaining(`worktree add --detach`)]);
    expect(s.rows().filter((t) => t.startsWith('me/web#1'))).toEqual([]);
  });

  test('a run can take a slot of heavy, and Claude behind Codex keeps to one turn', async () => {
    const slots = makeTemp('tiller-heavy-');
    const s = stand({ env: { HEAVY_STATE_DIR: slots } });
    s.put(s.pull(1));
    await s.reviews.round();
    const u = s.hub.units[0] as UnitSpec;
    expect(u.argv).toContain(`sandbox_workspace_write.writable_roots=${JSON.stringify([slots])}`);
    expect(u.env).toMatchObject({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', BASH_MAX_TIMEOUT_MS: '1200000' });
  });

  test('a review does not wait behind empty shops', async () => {
    const s = stand();
    s.put(...[1, 2, 3].map((n) => s.pull(n, { needs: ['blank_shop'] })));
    await s.reviews.round();
    const shops = s.hub.units.length;
    s.put(s.pull(4));
    await s.reviews.round();
    expect([shops, s.hub.units.length]).toEqual([2, 3]);
  });

  test('a pass is written on the pull request and the worktree goes; a record that does not count is told later', async () => {
    const s = stand();
    s.put(s.pull(1));
    await s.reviews.round();
    s.answers(`write-time review: OK ${sha('1')}`);
    await s.reviews.round();
    await s.reviews.round();
    expect(s.hub.comments).toEqual([`#1 write-time review: OK ${sha('1')}\n\nwhat was run\n`.trimEnd()]);
    expect(s.hub.git.at(-1)).toContain('worktree remove --force');
    expect([s.hub.units.length, s.rows()]).toEqual([1, []]);
    s.later(11);
    expect(s.rows()).toEqual([expect.stringContaining('does not count')]);
  });

  test.each([
    ['an answer about another commit', `write-time review: OK ${sha('2')}`, 0, 'failed'],
    ['a Codex that failed', `write-time review: OK ${sha('1')}`, 1, 'failed'],
  ])('%s is the coordinator\'s, and nothing is written on the pull request', async (_, first, code, told) => {
    const s = stand();
    s.put(s.pull(1));
    await s.reviews.round();
    s.answers(first, code);
    await s.reviews.round();
    await s.reviews.round();
    expect([s.hub.comments, s.hub.units.length, s.rows()]).toEqual([[], 1, [expect.stringContaining(told)]]);
    expect(s.log.events('review')).toEqual([]);
  });

  test('a refusal is written on the pull request too, so that a builder takes it up, and the coordinator is told', async () => {
    const s = stand();
    s.put(s.pull(1));
    await s.reviews.round();
    s.answers(`write-time review: NOT OK ${sha('1')}`);
    await s.reviews.round();
    await s.reviews.round();
    expect(s.hub.comments).toEqual([`#1 write-time review: NOT OK ${sha('1')}\n\nwhat was run`]);
    expect([s.hub.units.length, s.rows()]).toEqual([1, [expect.stringContaining('says NOT OK')]]);
  });

  test('a worker still on the card is told what a refusal found', async () => {
    const s = stand();
    s.put({ kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller' } }, s.pull(1));
    await s.reviews.round();
    s.answers(`write-time review: NOT OK ${sha('1')}`);
    await s.reviews.round();
    await s.reviews.round();
    expect(s.log.events('told', { card: 'A-1' }).map((t) => t.data.text)).toEqual([expect.stringMatching(/me\/web#1 was refused[\s\S]*NOT OK[\s\S]*what was run/)]);
  });

  test('what cannot start, run to an end or be written down is the coordinator\'s', async () => {
    const no = stand();
    no.hub.fetchFails = true;
    no.put(no.pull(1));
    await no.reviews.round();
    expect(no.rows()).toEqual([expect.stringContaining('no such ref')]);

    const slow = stand();
    slow.put(slow.pull(1));
    await slow.reviews.round();
    slow.later(46);
    await slow.reviews.round();
    expect(slow.rows()).toEqual([expect.stringContaining('did not end within 45 minutes')]);

    const mute = stand();
    mute.hub.commentFails = true;
    mute.put(mute.pull(1));
    await mute.reviews.round();
    mute.answers(`write-time review: OK ${sha('1')}`);
    await mute.reviews.round();
    expect(mute.rows()).toEqual([expect.stringContaining('GitHub answered 403')]);
  });

  test('money gets the review and the empty shop side by side; each is written on the pull request', async () => {
    const s = stand();
    s.put(s.pull(1, { checks: 'running', held: [], needs: ['blank_shop', 'review'] }));
    await s.reviews.round();
    expect(s.hub.units.map((u) => u.unit.endsWith('-shop'))).toEqual([false, true]);
    const [review, shop] = s.hub.units as [UnitSpec, UnitSpec];
    // the merge waits for the shop, so it is told how long it has and not to repeat the checks
    expect(readFileSync(shop.stdin as string, 'utf8')).toMatch(/within 20 minutes[\s\S]*do not run its tests, type check, lint/);
    s.answers(`write-time review: OK ${sha('1')}`, 0, review);
    s.answers(`blank-shop: NOT OK ${sha('1')}`, 0, shop);
    await s.reviews.round();
    await s.reviews.round();
    expect(s.hub.comments.map((c) => c.split('\n')[0]).sort()).toEqual([`#1 blank-shop: NOT OK ${sha('1')}`, `#1 write-time review: OK ${sha('1')}`]);
    expect(s.hub.units.length).toBe(2);
  });

  test('an empty shop that could not be run is the coordinator\'s', async () => {
    const s = stand();
    s.put(s.pull(1, { held: ['blank_shop_pass_missing'], needs: ['blank_shop'] }));
    await s.reviews.round();
    expect(s.rows()).toEqual([]);
    s.answers('blank-shop: COULD NOT RUN');
    await s.reviews.round();
    expect([s.hub.comments, s.rows()]).toEqual([[], [expect.stringContaining('empty shop by Codex')]]);
  });

  test('a new head stops the run of the old one and gets its own', async () => {
    const s = stand();
    s.put(s.pull(1));
    await s.reviews.round();
    s.put(s.pull(1, { head: sha('2') }));
    await s.reviews.round();
    expect([s.hub.units.length, s.hub.git.filter((g) => g.startsWith('worktree remove')).length]).toEqual([2, 1]);
  });

  test('two run at once; a worker on the card is not waited for; a closed one is stopped', async () => {
    const s = stand();
    s.put({ kind: 'lease', card: 'A-1', ref: 'A-1.1', data: { role: 'build', by: 'tiller' } }, s.pull(1), s.pull(2), s.pull(3));
    await s.reviews.round();
    expect(s.hub.units.length).toBe(2);
    s.put(s.pull(1, { state: 'closed', held: [] }), s.pull(2, { state: 'closed', held: [] }), s.pull(3, { state: 'closed', held: [] }));
    await s.reviews.round();
    await s.reviews.round();
    expect(s.hub.units.length).toBe(2);
    expect(s.hub.git.filter((g) => g.startsWith('worktree remove'))).toHaveLength(2);
    expect(existsSync(join(s.home, 'reviews'))).toBe(true);
  });

  test('switched off, or beside the old one, nothing runs and the row is as before', async () => {
    for (const s of [stand({ review: false }), stand({ mode: 'withheld' })]) {
      s.put(s.pull(1));
      await s.reviews.round();
      expect([s.hub.units, s.hub.git]).toEqual([[], []]);
      expect(s.rows()).toEqual([expect.stringContaining('no write-time review')]);
    }
  });
});
