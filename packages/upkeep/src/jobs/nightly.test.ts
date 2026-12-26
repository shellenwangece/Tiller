// The nightly tests: read from the reports of made-up runs, and turned into cards.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../../../factory/src/contract/events.ts';
import type { Effects, Settings } from '../../../factory/src/contract/ports.ts';
import { Refused } from '../../../factory/src/outside/net.ts';
import { EventLog } from '../../../factory/src/state/log.ts';
import { Nightly } from './nightly.ts';
import { isFull, playwright, readNightly, runsToRead, vitest } from './nightly-read.ts';
import { JobSettings } from './settings.ts';

const NOW = Date.UTC(2026, 11, 23, 12);
const run = (id: number, more: object = {}) => ({ id, event: 'schedule', status: 'completed', conclusion: 'failure', created_at: new Date(NOW - (100 - id) * 3_600_000).toISOString(), head_sha: 'a'.repeat(40), html_url: `https://ci.example/${id}`, ...more });
const spec = (title: string, status: string, message?: string) => ({ title, file: 'specs/a.spec.ts', tests: [{ status, results: message ? [{ status: 'failed', error: { message } }] : [] }] });
const REPORT = {
  suites: [{ title: 'a.spec.ts', file: 'specs/a.spec.ts', specs: [spec('passes', 'expected'), spec('breaks', 'unexpected', '\u001b[31mexpected 1\u001b[0m\n at x')], suites: [{ title: 'group', specs: [spec('inner', 'flaky'), spec('off', 'skipped')] }] }],
  stats: { expected: 2, unexpected: 1, flaky: 1, skipped: 1 },
};
const T = (name: string): string => `specs/a.spec.ts :: ${name}`;

describe('reading', () => {
  test('the first time from the newest scheduled run on, later every one after the last read; a running one holds back the next', () => {
    const ids = (...a: Parameters<typeof runsToRead>): number[] => runsToRead(...a).map((r) => r.id);
    const runs = [run(93), run(92, { event: 'workflow_dispatch' }), run(91), run(90)];
    expect(ids(runs, [], NOW)).toEqual([93]);
    expect(ids(runs, ['90'], NOW)).toEqual([91, 92, 93]);
    expect(ids([run(91), run(92, { status: 'in_progress', conclusion: null }), run(93), run(94, { conclusion: 'cancelled' })], ['90'], NOW)).toEqual([91]);
    // one that never ends is not waited for
    expect(ids([run(60, { status: 'queued', conclusion: null }), run(93)], ['50'], NOW)).toEqual([93]);
  });
  test('reports: the worst result of a test, nested titles, the first line of an error; what counts as the whole suite', () => {
    expect([...playwright(REPORT)]).toEqual([[T('passes'), { status: 'passed', error: '' }], [T('breaks'), expect.objectContaining({ status: 'failed' })], [T('group > inner'), { status: 'flaky', error: '' }], [T('group > off'), { status: 'skipped', error: '' }]]);
    expect([...vitest({ testResults: [{ name: '/r/_work/shop/shop/src/x.db.test.ts', assertionResults: [{ status: 'failed', fullName: 'race', failureMessages: ['boom'] }] }] })]).toEqual([['src/x.db.test.ts :: race', { status: 'failed', error: 'boom' }]]);
    expect([isFull({ branch: 'dev' }, 'schedule'), isFull({ branch: 'dev' }, 'workflow_dispatch'), isFull({ branch: 'dev', grep: '' }, 'workflow_dispatch'), isFull({ branch: 'dev', grep: 'x' }, 'schedule'), isFull({ branch: 'mine' }, 'schedule')]).toEqual([true, false, true, false, false]);
  });

  /** A GitHub with these runs; `files`: the reports of each. */
  const reports = join(makeTemp('nightly'), 'reports');
  const github = (runs: ReturnType<typeof run>[], files: Record<number, Record<string, object>>, jobs: Record<number, Record<string, string>> = {}) => ({
    now: () => NOW,
    dir: reports,
    json: async <R>(url: string): Promise<R> => {
      const id = Number(/runs\/(\d+)\//.exec(url)?.[1]);
      if (url.includes('/workflows/')) return { workflow_runs: runs } as R;
      return (url.includes('/artifacts') ? { artifacts: [...new Set(Object.keys(files[id] ?? {}).map((f) => f.split('/')[0]))].map((name) => ({ name })) } : { jobs: Object.entries(jobs[id] ?? {}).map(([name, conclusion]) => ({ name, conclusion })) }) as R;
    },
    download: async (_: string, id: string, name: string, dir: string) => {
      const mine = Object.entries(files[Number(id)] ?? {}).filter(([f]) => f.startsWith(`${name}/`));
      if (mine.some(([, v]) => 'gone' in v)) throw new Refused('gone');
      for (const [f, v] of mine) writeFileSync(join(dir, f.slice(name.length + 1)), JSON.stringify(v));
    },
  });
  const ask = { repo: 'me/web', workflow: 'e2e-nightly.yml', branch: 'dev', tests: [T('passes')], runs: ['90'] };
  const meta = { branch: 'dev', sha: 'abcdef123456', finishedAt: '2026-12-23T04:00:00.000Z' };

  test('one event per suite; of the tests that passed only those with a card; no folder is left', async () => {
    const got = await readNightly(ask, github([run(91)], { 91: { 'e2e-report/report.json': REPORT, 'e2e-report/meta.json': meta, 'testdb-report/report.json': { testResults: [] } } }, { 91: { 'DB tests': 'failure' } }));
    expect(got).toMatchObject([
      { ref: 'e2e:91', at: '2026-12-23T04:00:00.000Z', src: 'nightly:e2e:91', data: { sha: 'abcdef123456', full: true, crashed: false, passed: 2, skipped: 1, passed_tests: [T('passes')], failed: [{ test: T('breaks'), note: 'expected 1' }], flaky: [{ test: T('group > inner'), note: '' }] } },
      { ref: 'db:91', data: { crashed: true, full: true, sha: meta.sha } },
    ]);
    expect(existsSync(reports)).toBe(false);
  });
  test('a suite that went down without a report is a result; a part of the suite on another branch is none, but the run is read', async () => {
    const got = await readNightly(ask, github([run(91), run(92, { event: 'workflow_dispatch' })], { 92: { 'e2e-report/report.json': REPORT, 'e2e-report/meta.json': { ...meta, branch: 'mine' } } }, { 91: { 'E2E suite': 'timed_out' } }));
    expect(got).toMatchObject([{ ref: 'e2e:91', data: { crashed: true, full: true, failed: [{ test: '(suite)' }] } }, { ref: 'none:92' }]);
  });
  test('a report that cannot be fetched is tried again: those before it are given, those after it wait', async () => {
    const good = { 'e2e-report/report.json': REPORT, 'e2e-report/meta.json': meta };
    const g = github([run(91), run(92), run(93)], { 91: good, 92: { 'e2e-report/report.json': { gone: true } }, 93: good });
    expect((await readNightly(ask, g)).map((e) => e.ref)).toEqual(['e2e:91']);
    await expect(readNightly({ ...ask, runs: ['91'] }, g)).rejects.toThrow('gone');
    // a read that failed leaves no folder either
    expect(existsSync(reports)).toBe(false);
  });
});

describe('cards', () => {
  function stand(mode: Effects['mode'] = 'live') {
    let now = Date.UTC(2026, 11, 1, 4);
    const clock = { now: () => new Date((now += 1000)).toISOString() };
    const log = new EventLog(join(makeTemp('nightly'), 'log.db'), clock);
    const stopped: string[] = [];
    const asked: { tests?: string[]; runs?: string[] }[] = [];
    const faults: string[] = [];
    let next: EventIn[] = [];
    const reader = { ask: async (source: string, _: number, more?: object) => (asked.push({ ...more }), log.append(...next.splice(0)), { source, asked_at: '', late_ms: 0, ok: true, events: [] }) };
    const nightly = new Nightly({ log, clock, reader, effects: { mode } as Effects, attempts: { stop: async (a: string) => void stopped.push(a) }, settings: { timezone: 'UTC', drive: { mode: 'drive', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 }, tools: [] } as unknown as Settings, jobs: () => JobSettings.parse({ github: { nightly: { repo: 'me/web', workflow: 'n.yml' } } }), fault: (w: string, e: unknown) => void faults.push(`${w} ${String(e)}`) } as unknown as ConstructorParameters<typeof Nightly>[0]);
    let id = 100;
    return {
      log, nightly, stopped, asked, faults,
      /** A day later: this night. */
      night: async (o: { failed?: string[]; flaky?: string[]; passed?: string[]; suite?: string; crashed?: boolean; full?: boolean }) => {
        now += 86_400_000;
        const list = (x: string[] = []) => x.map((t) => ({ test: T(t), note: 'why' }));
        next = [{ kind: 'nightly', ref: `${o.suite ?? 'e2e'}:${++id}`, src: `nightly:${id}`, data: { suite: o.suite ?? 'e2e', repo: 'me/web', sha: 'abcdef1', full: o.full ?? true, crashed: o.crashed ?? false, passed: 9, skipped: 1, passed_tests: (o.passed ?? []).map(T), failed: list(o.failed), flaky: list(o.flaky) } }];
        await nightly.round();
      },
      cards: () => log.all(`SELECT c.card, c.state, f.value AS title FROM card c LEFT JOIN field f ON f.card = c.card AND f.name = 'title' ORDER BY c.created, c.card`).map((c) => `${c.card} ${c.state} ${String(c.title).replace('specs/a.spec.ts :: ', '')}`),
      field: (card: string, name: string) => log.one('SELECT value FROM field WHERE card = ? AND name = ?', card, name)?.value,
    };
  }

  test('a failing test gets one card, kept while it fails, and loses it when it passes; it can be started at once', async () => {
    const s = stand();
    await s.night({ failed: ['breaks', 'other'] });
    expect(s.cards()).toEqual(['E2E-1 to_start Nightly E2E fails: breaks', 'E2E-2 to_start Nightly E2E fails: other']);
    expect([s.field('E2E-1', 'priority'), s.field('E2E-1', 'repo'), s.field('E2E-1', 'verify')]).toEqual(['P1', 'me/web', 'Run the test by hand 5 times without retries on the branch with the fix: it passes each time']);
    // no goal holds them, and still their fixes are taken first
    const put = (card: string, ref: string, value: string): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'person' } });
    s.log.append({ kind: 'card', card: 'G-1', data: { by: 'person', kind: 'goal' } }, put('G-1', 'rank', '1'), { kind: 'card', card: 'A-1', data: { by: 'person' } }, put('A-1', 'verify', 'x'), put('A-1', 'priority', 'P0'), { kind: 'card', card: 'A-2', data: { by: 'person' } }, put('A-2', 'verify', 'x'), put('A-2', 'priority', 'P1'), put('A-2', 'goal', 'G-1'));
    // P0 heads the queue, also before a card of the first goal
    expect(s.log.all('SELECT card FROM queue').map((q) => q.card)).toEqual(['A-1', 'A-2', 'E2E-1', 'E2E-2']);
    s.log.append(...['A-1', 'A-2'].map((card): EventIn => ({ kind: 'dropped', card, data: { by: 'person', reason: 'x' } })));
    s.log.append({ kind: 'lease', card: 'E2E-2', ref: 'E2E-2.1', data: { role: 'build', by: 'tiller' } });
    await s.night({ failed: ['breaks'], passed: ['other'] });
    expect(s.asked.at(-1)).toEqual({ tests: [T('breaks'), T('other')], runs: ['101'] });
    expect(s.cards().filter((c) => c.startsWith('E2E'))).toEqual(['E2E-1 to_start Nightly E2E fails: breaks', 'E2E-2 dropped Nightly E2E fails: other']);
    expect(s.stopped).toEqual(['E2E-2.1']);
    expect(s.nightly.view()).toMatchObject({ last: [{ suite: 'e2e', run_id: '102', failed: 1, counts: { passed: 9, skipped: 1 } }], items: [{ item: 'E2E-1', nights: 2, note: expect.stringMatching(/^Last failed 2026-12-03, 2 nights in a row. Error: why$/), fix: 'queued' }] });
    expect(s.nightly.view()?.morning).toBeUndefined();
    // a skipped test proves nothing
    await s.night({});
    expect(s.cards()[0]).toContain('to_start');
    // the same night again: nothing new
    const n = s.log.one('SELECT count(*) AS n FROM event')?.n;
    s.nightly.cards();
    expect(s.log.one('SELECT count(*) AS n FROM event')?.n).toBe(n);
  });

  test('a card whose fix is merged is not closed past its verdict; accepted, the same failure is a new card', async () => {
    const s = stand();
    await s.night({ failed: ['breaks'] });
    s.log.append({ kind: 'pull', ref: 'me/web#1', data: { repo: 'me/web', state: 'merged', head: 'a'.repeat(40), base: 'dev', branch: 'e2e-1-1', cards: ['E2E-1'], merge: 'b'.repeat(40) } });
    await s.night({ passed: ['breaks'] });
    expect(s.cards()[0]).toContain('E2E-1 to_verify');
    expect(s.nightly.view()?.items[0]?.fix).toBe('in_review');
    s.log.append({ kind: 'verdict', card: 'E2E-1', ref: 'v', data: { merges: ['b'.repeat(40)], verify: 'Run the test by hand 5 times without retries on the branch with the fix: it passes each time', pass: true, runner: 'agent', clauses: [] } });
    await s.night({ failed: ['breaks'] });
    expect(s.cards()).toEqual(['E2E-1 done Nightly E2E fails: breaks', 'E2E-2 to_start Nightly E2E fails: breaks']);
  });

  test('the cards the old board made go on, by their titles; numbers go on after them', async () => {
    const s = stand();
    s.log.append({ kind: 'card', card: 'E2E-159', data: { by: 'old' } }, { kind: 'field', card: 'E2E-159', ref: 'title', data: { value: `夜间 E2E 失败：/r/_work/w/w/${T('breaks')}`, by: 'old' } });
    await s.night({ failed: ['breaks', 'other'] });
    expect(s.cards().map((c) => c.split(' ')[0])).toEqual(['E2E-159', 'E2E-160']);
    await s.night({ passed: ['breaks'] });
    expect(s.cards()[0]).toContain('E2E-159 dropped');
  });

  test('flaky: the third night opens a card, seven clean ones close it', async () => {
    const s = stand();
    for (let i = 0; i < 2; i++) await s.night({ flaky: ['inner'] });
    expect(s.cards()).toEqual([]);
    await s.night({ flaky: ['inner'] });
    expect([s.cards(), s.field('E2E-1', 'priority'), s.nightly.view()?.items[0]?.nights]).toEqual([['E2E-1 to_start Nightly E2E flaky: inner'], 'P3', 3]);
    for (let i = 0; i < 6; i++) await s.night({ passed: ['inner'] });
    expect(s.cards()[0]).toContain('to_start');
    await s.night({ passed: ['inner'] });
    expect(s.cards()[0]).toContain('dropped');
  });

  test('a suite that went down gets a card until it runs again; a red db job without a name too', async () => {
    const s = stand();
    await s.night({ crashed: true });
    await s.night({ suite: 'db', crashed: true });
    expect(s.cards()).toEqual(['E2E-1 to_start Nightly E2E suite crashed', 'E2E-2 to_start Nightly test:db job failed']);
    expect(s.nightly.view()?.last).toMatchObject([{ crashed: true, failed: 0 }, { suite: 'db', crashed: true }]);
    await s.night({ failed: ['breaks'] });
    // named failures say that the job is still red
    await s.night({ suite: 'db', failed: ['race'] });
    expect(s.cards().map((c) => c.split(' ').slice(0, 2).join(' '))).toEqual(['E2E-1 dropped', 'E2E-2 to_start', 'E2E-3 to_start', 'E2E-4 to_start']);
  });

  test('a part of the suite speaks for its own tests only', async () => {
    const s = stand();
    await s.night({ failed: ['breaks'] });
    await s.night({ full: false, passed: ['breaks'], failed: ['other'], flaky: ['inner'] });
    expect(s.cards()).toEqual(['E2E-1 dropped Nightly E2E fails: breaks', 'E2E-2 to_start Nightly E2E fails: other']);
  });

  test('beside the old Tiller no card is made, and none for those nights after the switch', async () => {
    const s = stand('withheld');
    await s.night({ failed: ['breaks'] });
    expect(s.cards()).toEqual([]);
    s.nightly.cards();
    expect(s.cards()).toEqual([]);
    expect(s.faults).toEqual([]);
  });
});
