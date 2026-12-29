import { describe, expect, test } from 'vitest';
import { checksOf, Github, reviewsOf, STUCK_MS, whatRuns, type Pull } from './github.ts';
import type { EventIn } from '../contract/events.ts';
import { type Answer, type Ask, Source } from './net.ts';

const sha = (c: string): string => c.repeat(40);
const NOW = Date.UTC(2026, 0, 2);
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
type C = Parameters<typeof checksOf>[0][number];
const check = (name: string, conclusion: string | null, more: Partial<C> = {}): C => ({ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt: ago(20), completedAt: conclusion ? ago(10) : null, steps: { totalCount: 5 }, ...more });

describe('checks', () => {
  const of = (...c: C[]) => checksOf(c, 'CI').checks;
  test('red only when a job really ran and failed', () => {
    expect(of(check('CI', 'FAILURE'))).toBe('red');
    expect(of(check('CI', 'FAILURE', { steps: { totalCount: 0 } }))).toBe('no_machine');
    expect(of(check('CI', 'FAILURE', { steps: { totalCount: 0 } }), check('Lint', 'FAILURE'))).toBe('red');
    expect(of(check('CI', 'CANCELLED', { steps: { totalCount: 0 } }), check('Lint', null))).toBe('running');
  });
  test('the last run of a check counts, in any order of the answer', () => {
    const [first, second] = [check('CI', 'FAILURE', { startedAt: ago(60) }), check('CI', 'SUCCESS')];
    expect(of(first, second)).toBe('green');
    expect(of(second, first)).toBe('green');
  });
  test('green needs the required check; nothing and cancelled are no result', () => {
    expect(of(check('CI', 'SUCCESS'), check('Docs', 'SKIPPED'))).toBe('green');
    expect(of(check('Docs', 'SUCCESS'))).toBe('none');
    expect(of(check('CI', 'SUCCESS'), check('Docs', 'CANCELLED'))).toBe('none');
    expect(of()).toBe('none');
    expect(of(check('CI', 'SUCCESS'), { __typename: 'StatusContext', context: 'x', state: 'PENDING', createdAt: ago(1) })).toBe('running');
  });
});

test('a review counts from its first line, by the logins that may, and refuses unless it is a clean OK', () => {
  const c = (id: number, body: string, login = 'rev') => ({ databaseId: id, body, createdAt: ago(10 - id), author: { login } });
  const got = reviewsOf([c(3, `write-time review: OK ${sha('a')}`), c(1, `write-time review: NOT OK ${sha('a')}\nbecause`), c(2, `write-time review: OK ${sha('a')}`, 'other'), c(4, `see: write-time review: OK ${sha('a')}`), c(5, `Write-time review: OK ${sha('b')} but fix the name`)], ['rev']);
  expect(got.map((r) => [r.id, r.ok, r.sha[0]])).toEqual([[1, false, 'a'], [3, true, 'a'], [5, false, 'b']]);
});

test('kinds of workflows', () => {
  expect(['CI', 'Deploy test site', 'E2E nightly', 'Phone line', 'Typecheck'].map(whatRuns)).toEqual(['check', 'deploy', 'e2e', 'other', 'check']);
});

const pull = (more: Partial<Pull> & { checks?: C[] } = {}): Pull => {
  const { checks = [check('CI', 'SUCCESS')], ...rest } = more;
  return { number: 1, title: 'A-1: x', isDraft: false, state: 'OPEN', headRefName: 'a-1-1', headRefOid: sha('a'), baseRefName: 'dev', createdAt: ago(100), updatedAt: ago(10), mergedAt: null, closedAt: null, mergeCommit: null, mergeable: 'MERGEABLE', labels: { nodes: [] }, comments: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] }, ...rest };
};
/** GitHub in memory: what it is asked, and the answers by address. */
function fake(open: () => Pull[], rest: Record<string, unknown> = {}, done: Pull[][] = [[]], automerge = 'acme/web') {
  const asked: string[] = [];
  let page = 0;
  const send = async (a: Ask): Promise<Answer> => {
    asked.push(a.body ? (JSON.parse(a.body) as { query: string }).query : a.url.replace('https://api.github.com/repos/acme/web', ''));
    if (a.body?.includes('{one:pullRequest(')) return { status: 200, headers: {}, body: JSON.stringify({ data: { repository: { one: open()[0] } } }) };
    if (a.body) {
      const nodes = done[a.body.includes('after:') ? ++page : (page = 0)] ?? [];
      return { status: 200, headers: {}, body: JSON.stringify({ data: { repository: { open: { nodes: open() }, done: { nodes, pageInfo: { hasNextPage: page < done.length - 1, endCursor: 'c' } } } } }) };
    }
    if ((asked.at(-1) as string).startsWith('/pulls?')) return { status: 200, headers: {}, body: '[]' };
    const hit = Object.entries(rest).find(([k]) => (asked.at(-1) as string).startsWith(k));
    return hit ? { status: 200, headers: {}, body: JSON.stringify(hit[1]) } : { status: 404, headers: {}, body: '' };
  };
  const source = new Source({ send, now: () => NOW });
  const github = new Github('acme/web', { api: source, graph: source, since: ago(60), now: () => NOW, automerge: { repo: automerge, base: 'dev', check: 'CI', review_logins: ['rev'], hold_labels: ['hold'] } });
  return { github, asked };
}
const said = (body: string, login = 'rev') => ({ comments: { nodes: [{ databaseId: 7, body, createdAt: ago(5), author: { login } }] } });
/** The files of the pull request. */
const files = (...filename: string[]) => ({ '/pulls/1/files': filename.map((f) => ({ filename: f, changes: 0, patch: '' })) });

test('a merge of tests and documents only says that the test site need not have it; a cut list does not', async () => {
  const merged = (paths: string[], totalCount = paths.length): Pull => pull({ state: 'MERGED', mergedAt: ago(5), mergeCommit: { oid: sha('b') }, files: { totalCount, nodes: paths.map((path) => ({ path })) } });
  const off = async (p: Pull): Promise<unknown> => ((await fake(() => [p]).github.pulls())[0] as { data: { off_site?: boolean } }).data.off_site;
  expect(await off(merged(['e2e/specs/a.spec.ts', 'docs/a.md', '.github/workflows/ci.yml', 'README.md']))).toBe(true);
  expect(await off(merged(['e2e/specs/a.spec.ts', 'src/a.ts']))).toBeUndefined();
  expect(await off(merged(['src/prompts/a.md']))).toBeUndefined();
  expect(await off(merged(['docs/a.md'], 101))).toBeUndefined();
});

describe('why a pull request is not merged', () => {
  const data = async (p: Pull, rest = {}): Promise<{ held: string[]; ready?: boolean }> => ((await fake(() => [p], { ...files('README.md'), ...rest }).github.pulls())[0] as { data: { held: string[]; ready?: boolean } }).data;
  const held = async (p: Pull, rest = {}): Promise<unknown> => (await data(p, rest)).held;
  const old = STUCK_MS / 60_000 + 1;
  test.each<[string, Pull, string[]]>([
    ['free', pull(), []],
    ['draft', pull({ isDraft: true }), ['draft']],
    ['a label', pull({ labels: { nodes: [{ name: 'Hold' }] } }), ['hold_label']],
    ['conflicts', pull({ mergeable: 'CONFLICTING' }), ['not_clean']],
    ['red', pull({ checks: [check('CI', 'FAILURE')] }), ['checks_not_green']],
    ['no machine for a while', pull({ checks: [check('CI', 'FAILURE', { steps: { totalCount: 0 } })] }), []],
    ['no check for long', pull({ checks: [check('Docs', 'SUCCESS', { startedAt: ago(old) })] }), []],
    ['checks run', pull({ checks: [check('CI', null)] }), []],
    ['a refusal', pull(said(`write-time review: NOT OK ${sha('a')}`)), ['review_missing']],
    ['reviewed', pull(said(`write-time review: OK ${sha('a')}`)), []],
    ['nothing holds it, and nobody merged it', pull({ updatedAt: ago(old), checks: [check('CI', 'SUCCESS', { startedAt: ago(old + 9), completedAt: ago(old) })] }), ['not_merged']],
  ])('%s', async (_name, p, want) => expect(await held(p)).toEqual(want));

  test('in another repository a green pull request is ready for its rule; a label, a conflict or a draft is not', async () => {
    const there = async (p: Pull) => ((await fake(() => [p], {}, [[]], 'acme/other').github.pulls())[0] as { data: { held: string[]; ready?: boolean; fork?: boolean } }).data;
    expect(await there(pull({ baseRefName: 'main' }))).toMatchObject({ held: [], ready: true });
    expect(await there(pull({ isCrossRepository: true }))).toMatchObject({ ready: true, fork: true });
    expect(await there(pull({ labels: { nodes: [{ name: 'Hold' }] } }))).toMatchObject({ held: ['hold_label'] });
    for (const not of [pull({ labels: { nodes: [{ name: 'hold' }] } }), pull({ isDraft: true }), pull({ mergeable: 'CONFLICTING' }), pull({ checks: [check('CI', 'FAILURE')] })]) expect((await there(not)).ready).toBeUndefined();
  });

  test.each(['prisma/migrations/1/m.sql','src/lib/money.ts', 'src/features/x/deleteThing.ts'])('%s waits for a review', async (file) => {
    const tried = { body: 'blank-shop: PASS' };
    expect(await data({ ...pull(), ...tried }, files(file))).toMatchObject({ held: ['review_missing'] });
    expect(await data({ ...pull(said(`write-time review: OK ${sha('a')}`)), ...tried }, files(file))).toMatchObject({ held: [], ready: true });
  });

  test('a change of money also needs the line of the empty shop', async () => {
    const reviewed = said(`write-time review: OK ${sha('a')}`);
    expect(await held(pull(reviewed), files('src/lib/money.ts'))).toEqual(['blank_shop_pass_missing']);
    expect(await data({ ...pull(reviewed), body: 'x\nblank-shop: PASS\n' }, files('src/lib/money.ts'))).toMatchObject({ held: [], ready: true });
  });

  test('what a head needs is told while its checks run; not for a draft, nor once it is answered', async () => {
    const needs = async (p: Pull, file = 'src/lib/money.ts'): Promise<unknown> => ((await fake(() => [p], files(file)).github.pulls())[0] as { data: { needs?: string[] } }).data.needs;
    const running = { checks: [check('CI', null)] };
    expect(await needs(pull(running))).toEqual(['blank_shop', 'review']);
    expect(await needs(pull(running), 'README.md')).toBeUndefined();
    expect(await needs(pull({ ...running, isDraft: true }))).toBeUndefined();
    expect(await needs(pull({ ...running, ...said(`blank-shop: PASS ${sha('a')}`) }))).toEqual(['review']);
    expect(await needs(pull({ ...running, ...said(`blank-shop: NOT OK ${sha('a')}`) }))).toEqual(['review']);
    expect(await needs(pull({ ...running, ...said(`write-time review: NOT OK ${sha('a')}`), body: 'blank-shop: PASS' }))).toBeUndefined();
  });

  test('a refusal of the empty shop stands against a later OK of the review, with its own words', async () => {
    const comment = (databaseId: number, body: string, min: number) => ({ databaseId, body, createdAt: ago(min), author: { login: 'rev' } });
    const reviews = async (...nodes: ReturnType<typeof comment>[]) => (await fake(() => [pull({ comments: { nodes } })], files('src/lib/money.ts')).github.pulls()).filter((e) => e.kind === 'review').map((e) => e.data as { ok: boolean; text: string });
    const no = comment(1, `blank-shop: NOT OK ${sha('a')}\ntax is wrong`, 9);
    const ok = comment(2, `write-time review: OK ${sha('a')}`, 5);
    expect((await reviews(no, ok)).map((r) => [r.ok, r.text])).toEqual([[false, no.body], [false, no.body]]);
    expect((await reviews(no, ok, comment(3, `blank-shop: PASS ${sha('a')}`, 2))).at(-1)?.ok).toBe(true);
    expect(await reviews(comment(1, `blank-shop: PASS ${sha('a')}`, 9))).toEqual([]);
    expect(await held(pull({ comments: { nodes: [comment(1, `blank-shop: PASS ${sha('a')}`, 9), ok] } }), files('src/lib/money.ts'))).toEqual([]);
  });

  test('a line that says who may is seen in any file; a test is not; files GitHub does not list leave it unready', async () => {
    const line = (filename: string) => ({ '/pulls/1/files': [{ filename, changes: 1, patch: '@@ -1 +1 @@\n+  if (isAdmin(user)) return' }] });
    expect(await held(pull(), line('src/app/page.tsx'))).toEqual(['review_missing']);
    expect(await data(pull(), line('src/app/page.test.tsx'))).toMatchObject({ held: [], ready: true });
    const unknown = await data(pull(), { '/pulls/1/files': undefined });
    expect([unknown.held, unknown.ready]).toEqual([[], undefined]);
  });

  test('a review does not hold when the merge of the base changed other lines', async () => {
    const p = pull(said(`write-time review: OK ${sha('b')}`));
    const of = (patch: string) => ({ status: 'behind', files: [{ filename: 'a.ts', status: 'modified', sha: patch, patch }] });
    expect(await held(p, { [`/compare/dev...${sha('b')}`]: of('+one'), [`/compare/dev...${sha('a')}`]: of('+two'), '/compare/': { status: 'behind' }, '/git/commits/': { parents: [{ sha: sha('b') }, { sha: sha('d') }] } })).toEqual(['review_missing']);
  });

  test('a review holds over merges of the base, not over other commits', async () => {
    const p = pull(said(`write-time review: OK ${sha('b')}`));
    const base = { '/compare/': { status: 'behind' } };
    expect(await held(p, { ...base, '/git/commits/': { parents: [{ sha: sha('b') }, { sha: sha('d') }] } })).toEqual([]);
    expect(await held(p, { ...base, '/git/commits/': { parents: [{ sha: sha('b') }] } })).toEqual(['review_missing']);
    expect(await held(p, { '/compare/': { status: 'diverged' }, '/git/commits/': { parents: [{ sha: sha('b') }, { sha: sha('d') }] } })).toEqual(['review_missing']);
  });
});

test('conflicts that GitHub works out anew stay as they were, until the head changes', async () => {
  let now = pull({ mergeable: 'CONFLICTING' });
  const { github } = fake(() => [now]);
  const conflict = async () => ((await github.pulls())[0] as { data: { conflict: boolean } }).data.conflict;
  expect(await conflict()).toBe(true);
  now = pull({ mergeable: 'UNKNOWN' });
  expect(await conflict()).toBe(true);
  now = pull({ mergeable: 'UNKNOWN', headRefOid: sha('b') });
  expect(await conflict()).toBe(false);
});

test('after a time away it reads back as far as it was gone, and then one page', async () => {
  const merged = (n: number, min: number): Pull => pull({ number: n, state: 'MERGED', updatedAt: ago(min), mergedAt: ago(min), mergeCommit: { oid: sha('c') } });
  const { github, asked } = fake(() => [], {}, [[merged(3, 10)], [merged(2, 50)], [merged(1, 90)], [merged(0, 200)]]);
  const got = await github.pulls();
  expect(got.map((e) => e.ref)).toEqual(['acme/web#1', 'acme/web#2', 'acme/web#3']);
  expect(got[2]).toMatchObject({ at: ago(10), data: { state: 'merged', merge: sha('c'), cards: [] } });
  asked.length = 0;
  await github.pulls();
  expect(asked.map((a) => a.split(/[?(]/)[0])).toEqual(['/pulls', 'query']);
  // the fields of the query are words of their own: one glued to the next and GitHub refuses the whole reading
  expect(asked[1]).toContain(' isCrossRepository ');
});

test('steps are asked for failed checks only, once each', async () => {
  const asked: string[] = [];
  const failed = (id: string): C => ({ ...check(id, 'FAILURE'), id, steps: null });
  const p = pull({ checks: [{ ...check('CI', 'SUCCESS'), id: 'ok' }, failed('x')] });
  const send = async (a: Ask): Promise<Answer> => {
    if (!a.body) return { status: 200, headers: {}, body: '[]' };
    const { query } = JSON.parse(a.body) as { query: string };
    asked.push(query);
    return { status: 200, headers: {}, body: JSON.stringify({ data: { repository: { open: { nodes: [structuredClone(p)] }, done: { nodes: [], pageInfo: {} } }, nodes: [{ id: 'x', steps: { totalCount: 0 } }], rateLimit: { cost: 2 } } }) };
  };
  const source = new Source({ send });
  const github = new Github('acme/web', { api: source, graph: source, since: ago(0) });
  for (let i = 0; i < 2; i++) expect(await github.pulls()).toMatchObject([{ data: { checks: 'no_machine' } }]);
  expect(asked.map((q) => [q.includes('steps('), q.includes('["x"]')])).toEqual([[false, false], [true, true], [false, false]]);
  // three questions of two points, two lists
  expect(source.used().n).toBe(8);
});

test('the whole question is asked when the list or the runs changed, while conflicts are being worked out, and every five minutes', async () => {
  let now = NOW;
  let tag = 'v1';
  let runs = 'r1';
  let mergeable: Pull['mergeable'] = 'MERGEABLE';
  let whole = 0;
  const send = async (a: Ask): Promise<Answer> => {
    const mine = a.url.includes('/runs') ? runs : tag;
    if (!a.body) return a.headers?.['if-none-match'] === mine ? { status: 304, headers: {}, body: '' } : { status: 200, headers: { etag: mine }, body: a.url.includes('/runs') ? '{"workflow_runs":[]}' : '[]' };
    whole++;
    return { status: 200, headers: {}, body: JSON.stringify({ data: { repository: { open: { nodes: [pull({ mergeable })] }, done: { nodes: [], pageInfo: {} } } } }) };
  };
  const source = new Source({ send, now: () => now });
  const github = new Github('acme/web', { api: source, graph: source, since: ago(0), now: () => now });
  const asks = async (): Promise<number> => {
    const before = whole;
    await github.runs();
    await github.pulls();
    return whole - before;
  };
  expect([await asks(), await asks()]).toEqual([1, 0]);
  tag = 'v2';
  mergeable = 'UNKNOWN';
  expect([await asks(), await asks()]).toEqual([1, 1]);
  mergeable = 'MERGEABLE';
  expect([await asks(), await asks()]).toEqual([1, 0]);
  runs = 'r2';
  expect([await asks(), await asks()]).toEqual([1, 0]);
  now += 300_000;
  expect(await asks()).toBe(1);
});

test('a busy runner whose job cannot be asked: the whole read failed, no "busy with nobody knows what"', async () => {
  const runners = { '/actions/runners?': { runners: [{ name: 'box', status: 'online', busy: true }] } };
  // no answer for the runs in progress: 404
  await expect(fake(() => [], runners).github.runners()).rejects.toThrow('http_404');
  const { github } = fake(() => [], { ...runners, '/actions/runs?': { workflow_runs: [] } });
  expect((await github.runners()).slice(1).map((e) => e.data)).toEqual([{ ok: true, value: { online: true, busy: true } }]);
});

test('a job that runs in a run GitHub calls queued is named', async () => {
  const { github } = fake(() => [], {
    '/actions/runners?': { runners: [{ name: 'box', status: 'online', busy: true }] },
    '/actions/runs?status=in_progress': { workflow_runs: [] },
    '/actions/runs?status=queued': { workflow_runs: [{ id: 7, name: 'CI', head_branch: 'req-7-1' }] },
    '/actions/runs/7/': { jobs: [{ name: 'Typecheck', status: 'in_progress', runner_name: 'box' }] },
  });
  expect((await github.runners()).slice(1).map((e) => e.data)).toEqual([{ ok: true, value: { online: true, busy: true, what: 'typecheck', card: 'REQ-7' } }]);
});

test('one pull request, asked now', async () => {
  const { github } = fake(() => [pull()]);
  expect(await github.pull('#1')).toMatchObject([{ ref: 'acme/web#1', data: { state: 'open', checks: 'green' } }]);
});

test('a failed run says whether any machine took it, and is asked once', async () => {
  const run = (id: number, conclusion: string | null) => ({ id, name: 'CI', head_sha: sha('a'), head_branch: 'dev', status: conclusion ? 'completed' : 'queued', conclusion, created_at: ago(30), updated_at: ago(20) });
  const { github, asked } = fake(() => [], {
    '/actions/runs?': { workflow_runs: [run(3, null), run(2, 'failure'), run(1, 'failure')] },
    '/actions/runs/1/': { jobs: [{ conclusion: 'success', runner_name: 'a' }, { conclusion: 'failure', runner_name: '' }] },
    '/actions/runs/2/': { jobs: [{ conclusion: 'failure', runner_name: 'a' }, { conclusion: 'failure', runner_name: '' }] },
  });
  expect((await github.runs()).map((e) => e.data)).toMatchObject([{ state: 'red', no_machine: true, seconds: 600 }, { state: 'red' }, { state: 'running' }]);
  await github.runs();
  expect(asked.filter((a) => a.includes('/jobs'))).toHaveLength(2);
});

test('commits in no merge yet: squash merge, one more after it, an empty branch, one never pushed, and a merge that comes later', async () => {
  const [base, squashed, more, empty, unpushed, waiting] = ['0', '1', '2', '3', '4', '5'].map(sha) as [string, string, string, string, string, string];
  let merged = [squashed];
  let ended: Pull[] = [];
  const asked: string[] = [];
  const there: Record<string, string> = { dev: base, 'a-1-1': squashed, 'a-2-1': more, 'a-3-1': empty, 'a-5-1': waiting, docs: more };
  const send = async (a: Ask): Promise<Answer> => {
    if (!a.body) return { status: 200, headers: {}, body: '[]' };
    const { query } = JSON.parse(a.body) as { query: string };
    asked.push(query);
    const repository: Record<string, unknown> = { open: { nodes: [] }, done: { nodes: ended, pageInfo: { hasNextPage: false } } };
    for (const [, k, oid] of query.matchAll(/(a\d+):object\(oid:"(\w+)"/g)) repository[k as string] = [unpushed, picked].includes(oid as string) ? null : { associatedPullRequests: { nodes: [{ state: 'CLOSED' }, ...(merged.includes(oid as string) ? [{ state: 'MERGED' }] : [])] } };
    return { status: 200, headers: {}, body: JSON.stringify({ data: { repository } }) };
  };
  const source = new Source({ send });
  const github = new Github('acme/web', { api: source, graph: source, since: ago(0) });
  // a-1-1 has one more commit here than on GitHub
  const made = '2026-01-01T00:00:00.000Z';
  const picked = sha('6');
  const own = new Map([['a-1-1', { head: unpushed, ahead: true }], ['a-6-1', { head: base, ahead: false }], ['a-2-1', { head: squashed, ahead: true }], ['a-7-1', { head: picked, ahead: true }]]);
  let events: EventIn[] = [];
  const read = async (o = own): Promise<Record<string, unknown>> => Object.fromEntries((events = await github.branches('dev', o, new Map(Object.entries(there)), { inBase: async (h) => [picked, empty].includes(h), work: async (heads) => new Map([...heads.keys()].map((b) => [b, made])) })).map((e) => [e.ref?.slice(9), (e.data as { unmerged: boolean }).unmerged]));
  expect(await read(new Map())).toEqual({ 'a-1-1': false, 'a-2-1': true, 'a-3-1': false, 'a-5-1': true });
  expect(await read()).toEqual({ 'a-1-1': true, 'a-2-1': true, 'a-3-1': false, 'a-5-1': true, 'a-6-1': false, 'a-7-1': false });
  expect(events.map((e) => [e.ref?.slice(9), e.at]).filter(([, at]) => at)).toEqual(['a-1-1', 'a-2-1', 'a-5-1'].map((b) => [b, made]));
  asked.length = 0;
  await read();
  expect(asked).toEqual([]);
  merged = [squashed, waiting];
  ended = [pull({ state: 'MERGED', headRefOid: sha('9') })];
  await github.pulls();
  expect((await read())['a-5-1']).toBe(false);
  // a name that can be no card's: said only when it is known without a question; the branches others are merged into are left out
  asked.length = 0;
  const loose = new Map([['wip', { head: sha('b'), ahead: true }], ['old', { head: sha('c'), ahead: false }], ['taken', { head: sha('9'), ahead: true }], ['same', { head: picked, ahead: true }], ['main', { head: sha('d'), ahead: true }]]);
  const got = await read(loose);
  expect(Object.entries(got).filter(([n]) => !n.startsWith('a-'))).toEqual([['wip', undefined], ['old', false], ['taken', false], ['same', false], ['docs', undefined]]);
  expect(asked).toEqual([]);
  // the same commit under a card's name is asked about
  expect((await read(new Map([['wip', { head: sha('b'), ahead: true }], ['a-9-1', { head: sha('b'), ahead: true }]])))['a-9-1']).toBe(true);
  expect(asked).toHaveLength(1);
});
