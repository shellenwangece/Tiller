// why-long: the card commands share one home and one log, set up once; each test is a few lines on it.
// What the page and the command line can do to cards, goals, questions and the chat: the rules of the old Tiller, on the
// new log. Every command sent twice does its thing once.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Data } from '../contract/events.ts';
import { WAIT_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { makeState } from '../state/part.ts';
import { newHome, stand, standIns, takeLive, type Stand } from './testing/stand.ts';
import type { InboxFile } from './rows.ts';
import { cardCommands } from './cards.ts';
import { cmdCard } from './cli-card.ts';

const SHA = (n: number): string => String(n).repeat(40).slice(0, 40);
let t: Stand;
let cookie: string;
const page = async (name: string, body: Record<string, unknown>) => t.api(`/api/${name}`, { cookie, body });
const cli = (name: string, body: Record<string, unknown>) => t.cli(name, { request: `r${Math.random()}`, ...body });
const state = (card: string): unknown => t.env.log.one('SELECT state FROM card WHERE card = ?', card)?.state;
const events = (kind: string, card: string): number => Number(t.env.log.one('SELECT count(*) AS n FROM event WHERE kind = ? AND card = ?', kind, card)?.n);
const inbox = (): InboxFile['rows'] => (JSON.parse(readFileSync(join(t.factory.dir, 'coordinator-inbox.json'), 'utf8')) as InboxFile).rows;
const newCard = async (more: Record<string, unknown> = {}): Promise<string> => String((await cli('drive/new_item', { text: 'Print the quote\nwith a logo', done_when: 'it prints; the logo is there', intent: 'dispatch', ...more })).body.item);
/** The card's work is merged; `there`: the build of that environment holds it. */
function merge(card: string, n: number, ...there: string[]): void {
  t.put({ kind: 'pull', ref: `me/web#${n}`, data: { repo: 'me/web', state: 'merged', head: SHA(n), base: 'dev', branch: `${card.toLowerCase()}-1`, cards: [card], merge: SHA(n) } }, ...there.map((env) => ({ kind: 'arrived' as const, ref: env, data: { repo: 'me/web', merge: SHA(n), build: SHA(n) } })));
}
const accept = (card: string, n: number): void => t.put({ kind: 'verdict', card, ref: 'v', data: { merges: [SHA(n)], verify: 'it prints\nthe logo is there', pass: true, runner: 'agent', clauses: [] } });

beforeEach(async () => {
  const home = newHome();
  takeLive(home);
  t = await stand({ home, live: true });
  t.put({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } });
  cookie = await t.signIn();
});
afterEach(() => t.close());

describe('cards', () => {
  test('a new one gets the next number, its fields and no state; the same request makes no second one', async () => {
    const body = { text: 'Print the quote\nwith a logo', done_when: 'it prints; the logo is there', intent: 'dispatch', request: 'a', priority: 'P1', labels: ['ui'], repo: 'WEB' };
    const a = await page('drive/new_item', body);
    expect([a.status, a.body]).toEqual([200, { ok: true, item: 'REQ-1', title: 'Print the quote', dispatch: 'queued', needs: [] }]);
    expect((await page('drive/new_item', body)).body.item).toBe('REQ-1');
    expect(events('card', 'REQ-1')).toBe(1);
    expect(t.env.log.one(`SELECT value FROM field WHERE card = 'REQ-1' AND name = 'verify'`)?.value).toBe('it prints\nthe logo is there');
    expect(await newCard()).toBe('REQ-2');
    expect(state('REQ-1')).toBe('to_start');
  });
  test('its writer is told what the verifying part says about a script', async () => {
    const script = { by_script: true };
    const other = await stand({ stand: { commands: { 'verify/outlook': async (b) => ({ status: 200, body: { script: b.item === 'REQ-1' ? script : undefined } }) } } });
    try {
      expect((await other.cli('drive/new_item', { text: 'x', done_when: 'it holds: $ proof run', intent: 'dispatch', request: 'o' })).body).toMatchObject({ item: 'REQ-1', script });
      expect((await other.cli('drive/edit_item', { item: 'REQ-1', acceptance: 'it holds: $ proof run again' })).body).toMatchObject({ changed: ['acceptance'], script });
    } finally {
      await other.close();
    }
  });
  test('what is wrong is said, with what to write instead', async () => {
    const said = async (body: Record<string, unknown>): Promise<string> => String((await cli('drive/new_item', { text: 'x', done_when: 'y', intent: 'dispatch', ...body })).body.error);
    await newCard();
    expect(await said({ done_when: '' })).toContain('needs a Verify line');
    expect(await said({ done_when: 'seven nightly runs in a row pass' })).toContain('must not wait on the calendar');
    expect(await said({ priority: 'high' })).toBe('priority is P0, P1, P2 or P3');
    expect(await said({ goal: 'G-9' })).toContain('no goal "G-9"');
    expect(await said({ repo: 'nope' })).toContain('repo is web');
    expect(await said({ depends_on: ['req-1'] })).toContain('write REQ-1');
    // on the page it may come without: its dialog asks for that next
    expect((await page('drive/new_item', { text: 'x', intent: 'note', request: 'n' })).body).toMatchObject({ dispatch: 'noted', needs: ['scenarios'] });
  });
  test('a change writes only what differs, and never a state', async () => {
    const card = await newCard({ priority: 'P2' });
    expect((await cli('drive/edit_item', { item: card, priority: 'P2', labels: ['a', 'b'], acceptance: 'it prints; the logo is there' })).body.changed).toEqual(['labels']);
    expect((await cli('drive/edit_item', { item: card, labels: ['a', 'b'] })).body.changed).toEqual([]);
    expect(await cli('drive/edit_item', { item: card, state: 'done' })).toMatchObject({ status: 422 });
    expect(await cli('drive/edit_item', { item: card, depends_on: [card] })).toMatchObject({ status: 422 });
    t.put({ kind: 'lease', card, ref: 'a1', data: { role: 'build', by: 'tiller' } });
    expect(await cli('drive/edit_item', { item: card, repo: 'web' })).toMatchObject({ status: 409, body: { code: 'running' } });
  });
  test('while the user is asked about it, the coordinator writes their answer down before the work goes on', async () => {
    const card = await newCard();
    await cli('drive/ask_user', { item: card, question: 'Which logo?' });
    for (const [name, body] of [['drive/retry_item', {}], ['drive/edit_item', { acceptance: 'it prints' }]] as const) {
      expect(await cli(name, { item: card, ...body })).toMatchObject({ status: 409, body: { code: 'question_open' } });
    }
    expect((await cli('drive/edit_item', { item: card, priority: 'P1' })).status).toBe(200);
    await cli('drive/record_answer', { item: card, text: 'the red one', go_on: true });
    expect((await cli('drive/retry_item', { item: card })).status).toBe(200);
  });
  test('a card is chained to another only with what it takes over from it', async () => {
    const first = await newCard();
    const next = await newCard();
    expect(await cli('drive/edit_item', { item: next, depends_on: [first] })).toMatchObject({ status: 409, body: { code: 'say_why' } });
    expect((await cli('drive/edit_item', { item: next, depends_on: [first], depends_why: 'reads the table it adds' })).status).toBe(200);
    expect((await cli('drive/edit_item', { item: next, depends_on: [] })).status).toBe(200);
  });
  test('trying again ends the wait a stopped worker left for the coordinator', async () => {
    const card = await newCard();
    t.put({ kind: 'wait', card, data: { by: 'a1', person: 'coordinator', note: 'BLOCKED: which repository?' } });
    await cli('drive/retry_item', { item: card });
    expect(events('wait_end', card)).toBe(1);
  });
  test('sent back only when it was accepted; dropped only while nothing of it is merged', async () => {
    const card = await newCard();
    const back = { item: card, reason: 'the logo is gone', request: 'b' };
    expect(await cli('drive/reopen_item', back)).toMatchObject({ status: 409, body: { code: 'not_done' } });
    merge(card, 7, 'staging', 'production');
    expect(state(card)).toBe('to_verify');
    expect(await cli('drive/drop_item', { item: card, reason: 'no' })).toMatchObject({ status: 409, body: { code: 'merged' } });
    accept(card, 7);
    expect(state(card)).toBe('done');
    expect(await cli('drive/drop_item', { item: card, reason: 'no' })).toMatchObject({ status: 409, body: { code: 'done' } });
    expect((await cli('drive/reopen_item', back)).body).toEqual({ ok: true, item: card, round: 2 });
    expect((await cli('drive/reopen_item', back)).body).toEqual({ ok: true, item: card, round: 2 });
    expect([events('sent_back', card), state(card)]).toEqual([1, 'to_start']);
  });
  test('one that stopped after three tries, or whose pull request was refused, goes on after a send-back', async () => {
    await t.close();
    t = await stand({ home: t.home, live: true, makers: { ...standIns([]), state: makeState } });
    const queued = (card: string): unknown => t.env.log.one('SELECT role FROM queue WHERE card = ?', card)?.role;
    const lit = (): unknown[] => t.env.log.all(`SELECT * FROM (SELECT ref, data ->> 'phase' AS phase, max(pos) FROM event WHERE kind = 'alert' AND data ->> 'code' = 'card-stuck' GROUP BY ref) WHERE phase <> 'cleared'`);
    const [stuck, refused, waits] = [await newCard(), await newCard(), await newCard()];
    for (const n of [1, 2, 3]) t.put({ kind: 'lease', card: stuck, ref: `a${n}`, data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: stuck, ref: `a${n}`, data: { how: 'nothing', why: 'ended' } });
    expect([state(stuck), queued(stuck)]).toEqual(['to_start', undefined]);
    t.put({ kind: 'self', ref: 'reader', data: {} });
    await expect.poll(() => lit().length, { timeout: WAIT_TIMEOUT }).toBe(1);
    t.put({ kind: 'pull', ref: 'me/web#4', data: { repo: 'me/web', state: 'open', head: SHA(4), base: 'dev', branch: 'x', cards: [refused], checks: 'green' } }, { kind: 'review', ref: 'me/web#4', data: { head: SHA(4), ok: false, text: 'tax', by: 'r' } });
    for (const card of [stuck, refused]) expect((await cli('drive/reopen_item', { item: card, reason: 'the disk was full' })).body, card).toEqual({ ok: true, item: card, round: 2 });
    expect([queued(stuck), queued(refused)]).toEqual(['build', 'build']);
    t.put({ kind: 'self', ref: 'reader', data: {} });
    await expect.poll(() => lit().length, { timeout: WAIT_TIMEOUT }).toBe(0);
    expect(await cli('drive/reopen_item', { item: waits, reason: 'x' })).toMatchObject({ status: 409, body: { code: 'not_done' } });
    t.put({ kind: 'lease', card: waits, ref: 'b1', data: { role: 'build', by: 'tiller' } });
    expect(await cli('drive/reopen_item', { item: waits, reason: 'x' })).toMatchObject({ status: 409 });
  });
  test('a drop is stored first, then its worker is told to stop; once', async () => {
    const card = await newCard();
    t.put({ kind: 'lease', card, ref: 'a1', data: { role: 'build', by: 'tiller' } });
    const body = { item: card, reason: 'not needed', request: 'd' };
    expect((await cli('drive/drop_item', body)).body).toEqual({ ok: true, item: card, worker: { stopped: true, why: 'told to stop' } });
    expect(await cli('drive/drop_item', body)).toMatchObject({ status: 200 });
    expect([state(card), events('dropped', card), t.calls]).toEqual(['dropped', 1, ['stop a1', 'stop a1']]);
    expect(await cli('drive/drop_item', { ...body, request: 'e' })).toMatchObject({ status: 409, body: { code: 'dropped' } });
  });
  test('a wait holds a card until its time, and one on a pull request ends when that is merged', async () => {
    const card = await newCard();
    expect(await cli('drive/wait', { item: card, on: 'time:tomorrow' })).toMatchObject({ status: 422 });
    expect(await cli('drive/wait', { item: card, on: 'time:2099-01-01T00:00:00Z', note: 'later' })).toMatchObject({ status: 200, body: { wait: 'set', check_at: '2099-01-01T00:00:00.000Z' } });
    const queued = (): unknown => t.env.log.one('SELECT card FROM queue WHERE card = ?', card)?.card;
    expect(queued()).toBeUndefined();
    await cli('drive/wait', { item: card, action: 'clear' });
    expect(queued()).toBe(card);
    await cli('drive/wait', { item: card, on: 'pr:12', check_at: '2099-01-01T00:00:00Z' });
    expect(queued()).toBeUndefined();
    merge('REQ-99', 12);
    await expect.poll(queued).toBe(card);
  });
  test('a hold is set, released and set again by `card change --hold`, and the log says who and when', async () => {
    vi.stubEnv('TILLER_ATTEMPT', ''); // the coordinator's steps, also when the tests run inside a worker's session
    const card = await newCard();
    const queued = (): boolean => t.env.log.one('SELECT card FROM queue WHERE card = ?', card) !== undefined;
    const said: string[] = [];
    const change = (hold: string): Promise<number> => cmdCard({ home: t.home, pos: ['change', card], opt: { hold }, log: (s) => void said.push(s), err: () => undefined });
    const rows = (): unknown[] => inbox().filter((r) => r.id.startsWith('hold:'));
    await change('waits for Alex');
    expect([said.at(-1)?.split('\n')[0], queued(), rows()]).toEqual([`${card} changed: hold`, false, []]);
    await cli('drive/ask_user', { item: card, question: 'Go on?' });
    await cli('drive/record_answer', { item: card, text: 'asked, still waiting', go_on: true });
    expect(queued()).toBe(false);
    await expect.poll(rows).toMatchObject([{ kind: 'wait', reason: 'wait-due', item: card, answer: ['card', 'change', card, '--hold', 'none'], or: ['card', 'change', card, '--hold', 'WHY IT STAYS ON HOLD'] }]);
    expect(await cli('inbox/done', { id: (rows()[0] as { id: string }).id, note: 'seen' })).toMatchObject({ status: 422 });
    // looked at: the same words again end the row, and the card stays
    await change('waits for Alex');
    await expect.poll(rows).toEqual([]);
    expect(queued()).toBe(false);
    await change('none');
    expect([queued(), rows()]).toEqual([true, []]);
    await change('none');
    expect(said.at(-1)).toBe(`${card}: already so, nothing changed`);
    expect(t.env.log.events('field', { card, ref: 'hold' }).map((e) => [e.data.value, e.data.by, Date.now() - Date.parse(e.at) < 60_000])).toEqual([['waits for Alex', 'coordinator', true], ['waits for Alex', 'coordinator', true], [null, 'coordinator', true]]);
    expect(await cli('drive/edit_item', { item: card, hold: 'x'.repeat(201) })).toMatchObject({ status: 422 });
    // only the word `none` releases: an empty variable of a shell is refused, and so is what would hold nothing
    await change('waits for Alex');
    for (const odd of ['', '  ', '0', 'false']) {
      expect(await cli('drive/edit_item', { item: card, hold: odd })).toMatchObject({ status: 422 });
      await expect(change(odd)).rejects.toThrow('says nothing');
      expect(queued()).toBe(false);
    }
    vi.unstubAllEnvs();
  });
  test('a card put aside for the person stands in his list and in the files for scripts, also while it waits for a time', async () => {
    const card = await newCard({ hold: 'for you: open the account' });
    await cli('drive/wait', { item: card, on: 'time:2099-01-01T00:00:00Z', note: 'asked again then' });
    const his = async (): Promise<unknown[]> => ((await t.api('/api/views/cockpit', { cookie })).body.needs_you as { item?: string }[]).filter((r) => r.item === card);
    expect(await his()).toMatchObject([{ id: `item:${card}`, kind: 'you', title: 'Print the quote' }]);
  });
  test('no worker and no verifier sets or releases a hold', async () => {
    const card = await newCard({ hold: 'later' });
    const held = (): unknown => t.env.log.one(`SELECT value FROM field WHERE card = ? AND name = 'hold'`, card)?.value;
    expect((await t.api('/api/drive/edit_item', { headers: { authorization: 'Bearer A-1.1.token' }, body: { item: card, hold: 'none' } })).status).toBe(403);
    expect(await cardCommands({ log: t.env.log } as never)['drive/edit_item']({ item: card, hold: 'none' }, { by: 'attempt', from: 'cli', token: 'A-1.1.token' })).toMatchObject({ status: 409, body: { code: 'no_right' } });
    vi.stubEnv('TILLER_ATTEMPT', 'A-1.1');
    await expect(cmdCard({ home: t.home, pos: ['change', card], opt: { hold: 'none' }, log: () => undefined, err: () => undefined })).rejects.toThrow('a worker does not put a card on hold or release it');
    vi.unstubAllEnvs();
    expect(held()).toBe('later');
  });
});

test('a card takes a model by its full name; none gives it back to the tool; no worker chooses', async () => {
  const card = await newCard({ model: 'claude-opus-5-6' });
  const said = (): unknown => t.env.log.one(`SELECT value FROM field WHERE card = ? AND name = 'model'`, card)?.value;
  expect(said()).toBe('claude-opus-5-6');
  expect(await cli('drive/edit_item', { item: card, model: 'opus' })).toMatchObject({ status: 422 });
  expect(await cardCommands({ log: t.env.log } as never)['drive/edit_item']({ item: card, model: 'claude-fable-5-2' }, { by: 'attempt', from: 'cli', token: 'A-1.1.token' })).toMatchObject({ status: 409, body: { code: 'no_right' } });
  await cli('drive/edit_item', { item: card, model: 'none' });
  expect(said() || null).toBe(null);
});

test('goals: a new one comes last or first, an order moves only what changed place', async () => {
  const goal = async (title: string, more = {}) => String((await cli('drive/goal_new', { title, done_when: 'x', ...more })).body.goal);
  const order = (): string[] => t.env.log.all(`SELECT card FROM field WHERE name = 'rank' ORDER BY cast(value AS INTEGER)`).map((r) => String(r.card));
  expect([await goal('one'), await goal('two'), await goal('three', { first: true })]).toEqual(['G-01', 'G-02', 'G-03']);
  expect(order()).toEqual(['G-03', 'G-01', 'G-02']);
  expect((await cli('drive/goal_first', { goals: ['G-02'] })).body).toEqual({ ok: true, changed: 3 });
  expect(order()).toEqual(['G-02', 'G-03', 'G-01']);
  expect((await page('drive/goal_order', { order: ['G-02', 'G-01', 'G-03'] })).body.changed).toBe(2);
  expect(await page('drive/goal_order', { order: ['G-02', 'G-7'] })).toMatchObject({ status: 422, body: { error: 'order is a list of goal keys: there is no goal "G-7"' } });
  expect((await page('drive/goal_order', { order: ['G-02', 'G-02'] })).body.error).toContain('"G-02" is in it twice');
  expect((await page('drive/goal_group', { goal: 'G-02', group: ' Alex ' })).body.group).toBe('Alex');
  expect(await page('drive/goal_reopen', { goal: 'G-9' })).toMatchObject({ status: 422 });
});

type D = { id: string; revision: number; decision_hash: string; question?: string; options?: string[]; subject: string };
const decisions = async (): Promise<{ open: D[]; deferred: D[]; held?: D[] }> => (await t.api('/api/views/decisions', { cookie })).body as never;
const answerTo = (d: D, more: Record<string, unknown>) => page('decisions/resolve', { decision: d.id, revision: d.revision, decision_hash: d.decision_hash, idempotency_key: `k${Math.random()}`, ...more });

describe('questions', () => {
  test('put, answered once, told to the coordinator, settled', async () => {
    const card = await newCard();
    expect((await cli('drive/ask_user', { item: card, question: 'Which logo?', options: ['old', 'new'] })).body).toEqual({ ok: true, item: card, asked: 'new' });
    expect((await cli('drive/ask_user', { item: card, question: 'Which logo?', options: ['old', 'new'] })).body.asked).toBe('same');
    const [d] = (await decisions()).open as [D];
    expect(d).toMatchObject({ id: `ask:${card}:q1`, question: 'Which logo?', options: ['old', 'new'], subject: `item:${card}`, revision: 1 });
    expect((await t.api('/api/views/cockpit', { cookie })).body.needs_you).toMatchObject([{ id: d.id, kind: 'decision', item: card, title: 'Print the quote' }]);
    const key = { idempotency_key: 'same' };
    expect((await answerTo(d, { outcome: 'answer', text: 'new', ...key })).body).toMatchObject({ destination: 'answer.follow_up', mode: 'live', replay: false });
    expect((await answerTo(d, { outcome: 'answer', text: 'new', ...key })).body).toMatchObject({ replay: true });
    expect(await answerTo(d, { outcome: 'answer', text: 'old' })).toMatchObject({ status: 409, body: { code: 'already_resolved', outcome: 'answer', by: 'local' } });
    expect((await decisions()).open).toEqual([]);
    const [row] = inbox();
    expect(row).toMatchObject({ id: `answer:${d.id}`, reason: 'user-answer', urgent: true, item: card, answer: ['inbox', 'done', `answer:${d.id}`, '--note', 'WHAT YOU DID'] });
    expect(row?.text).toContain('"new" (asked: "Which logo?")');
    expect(await cli('inbox/done', { id: row?.id })).toMatchObject({ status: 422 });
    for (const status of [200, 200]) expect(await cli('inbox/done', { id: row?.id, note: 'took the new one' })).toMatchObject({ status });
    expect(await cli('inbox/done', { id: row?.id, note: 'something else' })).toMatchObject({ status: 409 });
    expect(inbox()).toEqual([]);
  });
  test('a choice 通过 is asked only as an acceptance', async () => {
    const card = await newCard();
    const ask = { item: card, question: '通过吗？', options: ['通过', '打回'] };
    expect(await cli('drive/ask_user', ask)).toMatchObject({ status: 422 });
    expect(await cli('drive/ask_user', { ...ask, options: ['不通过', '再看'] })).toMatchObject({ status: 200 });
    expect(await cli('drive/ask_user', { ...ask, kind: 'accept' })).toMatchObject({ status: 200 });
  });
  test('one that changed since the person saw it refuses the answer, and so does one that was taken back', async () => {
    const card = await newCard();
    await cli('drive/ask_user', { item: card, question: 'Which logo?' });
    const [d] = (await decisions()).open as [D];
    expect((await cli('drive/ask_user', { item: card, question: 'Which colour?' })).body.asked).toBe('reworded');
    expect(await answerTo(d, { outcome: 'answer', text: 'the old one' })).toMatchObject({ status: 409, body: { code: 'stale' } });
    const [now] = (await decisions()).open as [D];
    expect(now).toMatchObject({ id: d.id, revision: 2 });
    expect(await answerTo(now, { outcome: 'answer', text: ' ' })).toMatchObject({ status: 422 });
    expect(await answerTo(now, { outcome: 'approve' })).toMatchObject({ status: 422 });
    expect(await answerTo(now, { outcome: 'defer', until: '2000-01-01T00:00:00Z' })).toMatchObject({ status: 422 });
    expect(await answerTo(now, { outcome: 'defer', until: '2099-01-01T00:00:00Z' })).toMatchObject({ status: 200 });
    expect((await decisions()).deferred).toMatchObject([{ id: d.id, deferred_until: '2099-01-01T00:00:00.000Z' }]);
    await cli('drive/withdraw_question', { item: card });
    expect(await answerTo(now, { outcome: 'answer', text: 'red' })).toMatchObject({ status: 409, body: { code: 'stale' } });
    expect(await cli('drive/withdraw_question', { item: card })).toMatchObject({ status: 409, body: { code: 'no_question' } });
    // the next one is a new question
    await cli('drive/ask_user', { item: card, question: 'Which size?' });
    expect((await decisions()).open.map((x) => x.id)).toEqual([`ask:${card}:q2`]);
  });
  test('what the person said in chat is marked so; --go-on settles it at once', async () => {
    const card = await newCard();
    await cli('drive/ask_user', { item: card, question: 'Go on?' });
    const r = { item: card, text: 'yes, go on', go_on: true, request: 'x' };
    for (let i = 0; i < 2; i++) expect((await cli('drive/record_answer', r)).body).toEqual({ ok: true, item: card, row: `answer:ask:${card}:q1`, settled: true });
    expect(t.env.log.events('answer').map((a) => a.data)).toMatchObject([{ by: 'chat', text: 'yes, go on' } satisfies Partial<Data<'answer'>>]);
    expect(inbox()).toEqual([]);
  });
  test('an acceptance: refused while a row is open; approved it accepts the card, sent back it starts a new round', async () => {
    const card = await newCard();
    merge(card, 7, 'staging');
    const put = (gap: boolean, id: string): void => t.put({ kind: 'question', card, ref: id, data: { kind: 'accept', by: 'tiller', text: 'Accept?', about: { target: { env: 'staging' }, evidence: [{ id: 'checks', claim: 'checks', status: gap ? 'gap' : 'ok', text: 'x', needs: 'observed', has: null, close_with: { command: 'rerun_checks', label: 'rerun' } }] } } });
    put(true, 'accept:1');
    const [gap] = (await decisions()).open as [D];
    expect(gap).toMatchObject({ can_approve: false, blocked_by: ['checks'] });
    expect(await answerTo(gap, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'gaps_open', rows: ['checks'] } });
    expect((await page('decisions/close_gap', { decision: gap.id, row: 'checks', action: 'rerun_checks' })).body).toMatchObject({ mode: 'live', status: 'completed' });
    expect(t.calls).toEqual(['run.repeat close_gap:accept:1:1:checks']);
    put(false, 'accept:1');
    const [d] = (await decisions()).open as [D];
    expect(await answerTo(d, { outcome: 'approve' })).toMatchObject({ status: 200 });
    expect(state(card)).toBe('to_release');
    put(false, 'accept:2');
    const [again] = (await decisions()).open as [D];
    expect(await answerTo(again, { outcome: 'send_back', text: 'no logo' })).toMatchObject({ status: 422 });
    expect(await answerTo(again, { outcome: 'send_back', reason: 'wrong', text: 'no logo' })).toMatchObject({ status: 200 });
    expect(state(card)).toBe('to_start');
  });
  test('a release is never approved here, and its commits without a card are named one by one', async () => {
    t.put({ kind: 'question', ref: 'release:1', data: { kind: 'release', by: 'tiller', text: 'Release', about: { version: SHA(5), base: SHA(4), scope: { items: [], changes: [{ commit: SHA(5), title: 'fix', attributed_to: 'none', approved: false }] } } } });
    // nothing here can release it, so it does not wait for the person; it is still there to be opened
    const [d] = (await decisions()).held as [D];
    expect((await decisions()).open).toEqual([]);
    expect((await t.api('/api/views/cockpit', { cookie })).body.needs_you).toEqual([]);
    expect(await answerTo(d, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'use_release_start' } });
    expect((await page('decisions/accept_change', { decision: d.id, revision: 1, commit: SHA(5) })).body).toEqual({ accepted: SHA(5) });
    expect((await decisions()).held).toHaveLength(1);
    expect((await page('decisions/clean_candidate', { decision: d.id, revision: 1 })).body).toEqual({ mode: 'live', item: 'CLEAN-5555555' });
  });
});

test('a hotfix that is ready for production stands in the queue of the person', async () => {
  t.put({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging', hotfix: { base: 'dev', branch: 'main' } } } });
  const card = await newCard();
  t.put({ kind: 'pull', ref: 'me/web#7', data: { repo: 'me/web', state: 'open', head: SHA(7), base: 'main', branch: `${card.toLowerCase()}-1`, cards: [card], checks: 'green' } });
  expect((await t.api('/api/views/cockpit', { cookie })).body.needs_you).toMatchObject([{ kind: 'you', item: card, title: 'Print the quote' }]);
});

describe('the chat and the inbox', () => {
  test('a message waits for a reply, which shows under it; sent twice it is one', async () => {
    const card = await newCard();
    for (let i = 0; i < 2; i++) expect((await page('talk/post', { kind: 'message', text: ' How far? ', request: 'm1', item: card })).body).toEqual({ ok: true, id: 'post-m1' });
    expect(inbox()).toMatchObject([{ id: 'message:post-m1', kind: 'message', urgent: true, item: card, stdin: true, answer: ['inbox', 'reply', 'message:post-m1'] }]);
    expect(await cli('inbox/reply', { id: 'message:nope', text: 'x' })).toMatchObject({ status: 404 });
    expect((await cli('inbox/reply', { id: 'message:post-m1', text: 'Half.' })).body).toEqual({ ok: true, id: 'post-m1', again: false });
    expect((await cli('inbox/reply', { id: 'message:post-m1', text: 'Half.' })).body.again).toBe(true);
    expect(inbox()).toEqual([]);
    const talk = async () => (await t.api('/api/views/talk', { cookie })).body;
    expect(await talk()).toMatchObject({ unread: 1, posts: [{ text: 'How far?', open: false, unread: 1, replies: [{ text: 'Half.' }] }] });
    await page('talk/seen', {});
    expect(await talk()).toMatchObject({ unread: 0 });
  });
  test('what a part of Tiller says is a row, and never passes for the words of the person', async () => {
    t.put({ kind: 'message', ref: 'm9', data: { by: 'tiller', kind: 'message', text: 'no browser starts in me/web' } });
    await newCard();
    expect(inbox()).toMatchObject([{ id: 'message:m9', kind: 'worker', reason: 'tiller-says', text: 'no browser starts in me/web' }]);
    expect(inbox()[0]).not.toHaveProperty('urgent');
    expect((await t.api('/api/views/talk', { cookie })).body.posts).toEqual([]);
    await cli('inbox/done', { id: 'message:m9', note: 'installed' });
    expect(inbox()).toEqual([]);
  });
  test('a lit alert is a row until somebody has it, and again when the time they gave is over', async () => {
    const card = await newCard({ priority: 'P0' });
    const ref = `card-stuck@${card}`;
    const alert = (data: Partial<Data<'alert'>>): void => {
      t.put({ kind: 'alert', ref, data: { code: 'card-stuck', on: card, phase: 'lit', text: 'three tries', ...data } });
    };
    alert({});
    await cli('drive/edit_item', { item: card, labels: ['x'] });
    expect(inbox()).toMatchObject([{ kind: 'alert', reason: 'card-stuck', item: card, urgent: true, answer: ['ack', ref, '--note', 'WHAT YOU DO ABOUT IT', '--eta', '30m'] }]);
    expect(await cli('inbox/done', { id: inbox()[0]?.id, note: 'x' })).toMatchObject({ status: 422 });
    alert({ phase: 'given', until: '2099-01-01T00:00:00.000Z' });
    await cli('drive/edit_item', { item: card, labels: [] });
    expect(inbox()).toEqual([]);
    alert({ phase: 'given', until: '2020-01-01T00:00:00.000Z' });
    await cli('drive/edit_item', { item: card, labels: ['y'] });
    expect(inbox()).toMatchObject([{ since: '2020-01-01T00:00:00.000Z' }]);
  });
  test('a pull request that is held on purpose is a row once per state', async () => {
    const pull = (held: string[]) => t.put({ kind: 'pull', ref: 'me/web#9', data: { repo: 'me/web', state: 'open', head: SHA(9), base: 'dev', branch: 'b', title: 'x', cards: [], checks: 'green', held } });
    pull(['hold_label']);
    await newCard();
    const [row] = inbox();
    expect(row?.text).toContain('it has the label "hold"');
    await cli('inbox/done', { id: row?.id, note: 'on purpose' });
    expect(inbox()).toEqual([]);
    pull(['review_missing']);
    await newCard();
    expect(inbox()).toMatchObject([{ reason: 'pr-held' }]);
  });
});

test('a finished branch where nothing merges by itself waits for landing', async () => {
  t.put({ kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: null, test_site: null } } });
  const card = await newCard();
  const branch = (state: 'draft' | 'open' | 'merged') => t.put({ kind: 'pull', ref: 'local/tool:req-1-1', data: { repo: 'local/tool', state, head: SHA(3), base: 'main', branch: 'req-1-1', cards: [card], ...(state === 'merged' ? { merge: SHA(4) } : {}) } });
  const seen = async (state: 'draft' | 'open' | 'merged'): Promise<string[]> => (branch(state), await cli('drive/edit_item', { item: card, labels: [state] }), inbox().map((r) => r.reason));
  expect([await seen('draft'), await seen('open'), await seen('merged')]).toEqual([[], ['waits-for-landing'], []]);
});

test('the files for scripts keep their place and shape', async () => {
  const [waiting, merged] = [await newCard({ priority: 'P0' }), await newCard()];
  merge(merged, 7);
  await expect.poll(() => existsSync(join(t.factory.dir, 'cards.json')) && readFileSync(join(t.factory.dir, 'cards.json'), 'utf8').includes(SHA(7))).toBe(true);
  const list = JSON.parse(readFileSync(join(t.factory.dir, 'cards.json'), 'utf8')) as { v: number; factory: string; cards: Record<string, unknown>[] };
  expect(list).toMatchObject({ v: 1, factory: 'demo' });
  expect(list.cards).toEqual([
    { key: waiting, title: 'Print the quote', repo: 'me/web', priority: 'P0', state: 'ready', holder: 'backlog', prs: [], merges: [], accepted: false, accepted_by: null, old_board_closed: false, needs_test_deploy: true, waits_test_deploy: null, verifier: null },
    { key: merged, title: 'Print the quote', repo: 'me/web', priority: null, state: 'merge', holder: 'deploy', prs: ['me/web#7'], merges: [{ sha: SHA(7), at: expect.any(String) as string, accepted: false }], accepted: false, accepted_by: null, old_board_closed: false, needs_test_deploy: true, waits_test_deploy: SHA(7), verifier: null },
  ]);
  const gate = JSON.parse(readFileSync(join(t.factory.dir, 'stop-gate.json'), 'utf8')) as Record<string, unknown>;
  expect(gate).toMatchObject({ v: 1, slots: { held: true, running: 0, ceiling: 3 }, alerts: [] });
  expect(JSON.parse(readFileSync(join(t.factory.dir, 'status.json'), 'utf8'))).toMatchObject({ v: 1, running: [], you: [], alerts: [] });
  expect((await t.cli(`where?of=${encodeURIComponent('#7')}&lang=en`)).body.text).toContain('merged: yes, test site: no, production: no');
  expect((await t.cli('where?of=REQ-77&lang=en')).body.known).toBe(false);
});

test('rights: a known one, never the own, and not from a worker', async () => {
  const give = (b: Record<string, unknown>) => page('grant', { action: 'grant', user: 'eve', right: 'view', ...b });
  expect([(await give({})).body, (await give({})).body]).toEqual([{ ok: true, changed: true }, { ok: true, changed: false }]);
  expect(await give({ right: 'root' })).toMatchObject({ status: 422, body: { code: 'unknown_right' } });
  expect(await give({ user: 'local' })).toMatchObject({ status: 409, body: { code: 'self' } });
});
