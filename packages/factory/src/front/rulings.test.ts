// What the user decided is written down with their words and the chat around them, found again by a search, shown on
// its cards, and read before they are asked anything new.
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { findRulings, type Ruling } from '@tiller/protocol';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { RepoSettings } from '../contract/ports.ts';
import { scrub } from '../effects/scrub.ts';
import { brief } from '../work/brief.ts';
import { standIn } from '../work/testing/factory.ts';
import { userSaid } from './chats.ts';
import { cmdDecision } from './cli-decision.ts';
import { newHome, stand, takeLive, type Stand } from './testing/stand.ts';

let t: Stand;
const cli = (name: string, body: Record<string, unknown>) => t.cli(name, { request: `r${Math.random()}`, ...body });
const add = (body: Record<string, unknown>) => cli('drive/ruling_add', body);
const rows = async (): Promise<Ruling[]> => ((await t.cli('views/rulings')).body as { rows: Ruling[] }).rows;
const newCard = async (): Promise<string> => String((await cli('drive/new_item', { text: 'Front desk reports', done_when: 'it shows', intent: 'dispatch' })).body.item);
const QUOTE = '前台不能看报表，只有经理能看';

beforeEach(async () => {
  const home = newHome();
  takeLive(home);
  t = await stand({ home, live: true });
});
afterEach(() => t.close());

describe('decisions', () => {
  test('kept with words, day, conclusion and writer; found by words, role and module; shown to the pages', async () => {
    expect((await add({ quote: QUOTE, conclusion: '报表只给经理', role: '前台', module: '报表', said_at: '2026-12-06T10:00:00.000Z' })).body).toMatchObject({ id: 'D-1' });
    const all = await rows();
    expect(all[0]).toMatchObject({ id: 'D-1', quote: QUOTE, conclusion: '报表只给经理', said_at: '2026-12-06T10:00:00.000Z', by: 'coordinator' });
    expect(findRulings(all, '前台能不能看报表').map((r) => r.id)).toEqual(['D-1']);
    expect(findRulings(all, '经理', { role: '前台', module: '报表' })).toHaveLength(1);
    expect(findRulings(all, '经理', { module: '排班' })).toHaveLength(0);
    expect(findRulings(all, '发票怎么开')).toHaveLength(0);
  });

  test('one that speaks of an older one is stored only with a word on it; the old one stays, marked', async () => {
    await add({ quote: QUOTE, conclusion: '前台看不到报表' });
    const later = { quote: '前台可以看当天的报表', conclusion: '前台看当天报表' };
    const refused = await add(later);
    expect(refused).toMatchObject({ status: 409, body: { code: 'related' } });
    expect(refused.body.error).toContain('D-1');
    expect(await rows()).toHaveLength(1);
    expect((await add({ ...later, replaces: ['D-1'] })).body.id).toBe('D-2');
    expect((await rows()).map((r) => [r.id, r.replaced_by])).toEqual(expect.arrayContaining([['D-1', 'D-2'], ['D-2', undefined]]));
  });

  test('passwords and tokens never reach the log', async () => {
    await add({ quote: '后台密码是 Hunter2abc，别忘了', conclusion: 'token: ghp_abcdefghijklmnopqrstuvwxyz0123', chat: [{ who: 'user', text: '口令：open-sesame-1' }] });
    await cli('talk/post', { kind: 'message', text: '密码改成 Zebra9911' });
    const log = JSON.stringify(t.env.log.all('SELECT data FROM event'));
    for (const secret of ['Hunter2abc', 'ghp_abcdefghij', 'open-sesame-1', 'Zebra9911']) expect(log).not.toContain(secret);
  });

  test('a password is hidden however it is said', () => {
    const said = ['密码改为 X', '登录密码就是 X', '我的密码，X', '密码设成 X', '密码换成了 X', 'the password is X', 'The password is X.', 'set the token to X please', '密码是:X'];
    for (const value of ['Xk9mPq2w', 'sunflower']) {
      for (const sentence of said.filter((s) => value !== 'sunflower' || !s.endsWith('please'))) expect(scrub(sentence.replace('X', value), {}).text, sentence).not.toContain(value);
    }
  });

  test('words about a password stay', () => {
    for (const s of ['改密码的 commit 在哪', 'the password is required', 'the token is used by the page', 'the password is hashed with bcrypt', '密码是 $ADMIN_PASSWORD', 'bcrypt 是密码哈希算法', '密码用 Argon2id(m=64MB)', '密码用 crypto.scrypt 哈希', '令牌用 refresh-token 轮换', '密码用 SHA-256 加盐', '密码用 SHA-512', '改密码见 REQ-525', '密码框的提交 1925f10a']) expect(scrub(s, {}).text).toBe(s);
  });

  test('a password is hidden when it is handed over, said first, or has a space', () => {
    const value = 'Zq9xZq9xKd';
    for (const s of ['密码给你：X', '密码还是原来的 X', '密码我改成了 X', 'pw: X', 'pw is X', 'X 是新密码', 'X就是登录密码', '密码已经更新为 X', '密码告诉你 X', 'API key 是 X', '密码刚刚换成了新的 X']) expect(scrub(s.replace('X', value), {}).text, s).not.toContain(value);
    for (const s of ['密码是 Zq9x w0rdKd', 'the password is Zq9x w0rdKd']) expect(scrub(s, {}).text, s).not.toContain('w0rdKd');
  });

  test('card text and a question to the user are masked too', async () => {
    const card = String((await cli('drive/new_item', { text: '登录密码就是 Xk9mPq2w', done_when: '密码改为 Zz8kLm3n', intent: 'dispatch' })).body.item);
    await cli('drive/ask_user', { item: card, question: '密码设成 Qw7rTy5u 吗？', options: ['the password is Mn4bVc6x', '不'] });
    await cli('drive/done_when', { item: card, done_when: '密码改为 Lp2oKi9j' });
    const log = JSON.stringify(t.env.log.all('SELECT data FROM event'));
    for (const secret of ['Xk9mPq2w', 'Zz8kLm3n', 'Qw7rTy5u', 'Mn4bVc6x', 'Lp2oKi9j']) expect(log).not.toContain(secret);
  });

  test('a technical note is kept as written; the secret beside it is not', async () => {
    const notes = ['密码用 bcrypt 存', '令牌用 httpOnly cookie，密钥用 AES-256-GCM', '密码是 8-20 位', 'password: argon2id', '令牌：HS256。', '密码用 PBKDF2-SHA256', '密码用 Argon2id(m=19456,t=2,p=1)', '密码用 bcrypt(cost=12) 存', '密码用 bcrypt:12', '密码改用 argon2id，m=19456', 'the password is PBKDF2WithHmacSHA256'];
    await add({ quote: notes.join('\n'), conclusion: '密码用 bcrypt', chat: notes.map((text) => ({ who: 'user', text })) });
    expect((await rows())[0]).toMatchObject({ quote: notes.join('\n'), conclusion: '密码用 bcrypt', chat: notes.map((text) => ({ text })) });
    await cli('talk/post', { kind: 'message', text: '密码用 Hunter2abc' });
    expect(JSON.stringify(t.env.log.all('SELECT data FROM event'))).not.toContain('Hunter2abc');
  });

  test('a card to be judged is asked whatever was decided', async () => {
    const card = await newCard();
    await add({ quote: '能用默认值的就别问我', conclusion: '有默认值就按默认值', principle: true });
    expect((await cli('drive/ask_user', { item: card, question: '请验收', kind: 'accept' })).body).toMatchObject({ asked: 'new' });
  });

  test('a message of the page is its own source, with what was written around it', async () => {
    const cookie = await t.signIn();
    const posted = await t.api('/api/talk/post', { cookie, body: { kind: 'message', text: QUOTE, request: 'm1' } });
    await cli('inbox/reply', { id: posted.body.id, text: '好的' });
    await add({ message: posted.body.id, conclusion: '前台看不到报表' });
    expect((await rows())[0]).toMatchObject({ quote: QUOTE, chat: [{ who: 'user', text: QUOTE }, { who: 'coordinator', text: '好的' }] });
  });

  test('a card shows its decisions, and the user is not asked before they were read', async () => {
    const card = await newCard();
    await add({ quote: '能用默认值的就别问我', conclusion: '有默认值就按默认值', principle: true });
    await add({ quote: QUOTE, conclusion: '前台看不到报表', cards: [card] });
    const ask = { item: card, question: '前台能看报表吗？' };
    const refused = await cli('drive/ask_user', ask);
    expect(refused).toMatchObject({ status: 409, body: { code: 'decided' } });
    expect(refused.body.error).toContain('D-1');
    expect(refused.body.error).toContain('D-2');
    expect((await cli('drive/ask_user', { ...ask, not_decided: '问的是导出' })).body).toMatchObject({ asked: 'new' });
  });

  test('one command writes down what was said in chat, and the search finds it', async () => {
    const root = makeTemp('tiller-chats-');
    mkdirSync(join(root, 'p'));
    writeFileSync(join(root, 'p', 's1.jsonl'), JSON.stringify({ type: 'user', timestamp: '2026-12-06T10:00:00.000Z', message: { content: QUOTE } }));
    const said: string[] = [];
    const run = (pos: string[], opt: Record<string, string> = {}) => cmdDecision({ home: t.home, pos, opt: { ...opt, ...(pos[0] === 'add' ? { chats: root } : {}) }, log: (x) => said.push(x), err: (x) => said.push(x) });
    await run(['add'], { quote: QUOTE, conclusion: '前台看不到报表' });
    await run(['search', '前台能不能看报表']);
    expect(said.join('\n')).toContain(`D-1 2026-12-06 前台看不到报表 — user: "${QUOTE}"`);
    expect((await rows())[0]?.source).toBe('chat:s1');
  });

  test('a card and the brief of its worker show what it rests on', { timeout: SPAWN_TIMEOUT }, async () => {
    const s = await standIn(makeTemp('tiller-rulings-'));
    try {
      s.card('A-1', 'tool');
      s.log.append({ kind: 'ruling', ref: 'D-1', data: { by: 'coordinator', said_at: '2026-12-06T10:00:00.000Z', quote: QUOTE, conclusion: '前台看不到报表', cards: ['A-1'], chat: [{ who: 'user', text: QUOTE }] } });
      const a = await s.work().part.commands?.ticket?.({ item: 'A-1' }, { by: 'person', from: 'browser' });
      expect(a?.body).toMatchObject({ decisions: [{ id: 'D-1', chat: [{ text: QUOTE }] }] });
      expect(brief(s.log, { card: 'A-1', role: 'build', repo: s.settings.repos[0] as RepoSettings, worktree: '', temp: '', merges: [] })).toContain(QUOTE);
    } finally {
      await s.close();
    }
  });

  // Sparse: 600 MB, more than one text of Node holds, of which a few pages are on disk.
  test('the words are found in a chat too large to read at once', { timeout: SPAWN_TIMEOUT }, () => {
    const root = makeTemp('tiller-chats-');
    mkdirSync(join(root, 'p'));
    const fd = openSync(join(root, 'p', 's1.jsonl'), 'w');
    for (let mb = 1; mb <= 600; mb++) writeSync(fd, '\n', mb << 20);
    const line = (type: string, content: string) => `${JSON.stringify({ type, timestamp: '2026-12-06T10:00:00.000Z', message: { content } })}\n`;
    writeSync(fd, [line('assistant', '前台要看报表吗'), line('user', QUOTE), line('assistant', '记下了')].join(''), (600 << 20) + 1);
    closeSync(fd);
    expect(userSaid(['报表', '经理'], '', root).map((s) => s.around.map((l) => l.text))).toEqual([['前台要看报表吗', QUOTE, '记下了']]);
  });

  test('the words are found in the chats of this machine, not in those a program started', () => {
    const root = makeTemp('tiller-chats-');
    mkdirSync(join(root, 'p'));
    const line = (type: string, at: string, content: unknown, more = {}) => JSON.stringify({ type, timestamp: at, message: { content }, ...more });
    writeFileSync(join(root, 'p', 's1.jsonl'), [line('assistant', '2026-12-06T09:59:00.000Z', [{ type: 'text', text: '前台要看报表吗' }]), line('user', '2026-12-06T10:00:00.000Z', QUOTE), line('assistant', '2026-12-06T10:01:00.000Z', [{ type: 'text', text: '记下了' }])].join('\n'));
    writeFileSync(join(root, 'p', 's2.jsonl'), line('user', '2026-12-07T10:00:00.000Z', QUOTE, { entrypoint: 'sdk-cli' }));
    const found = userSaid(['前台', '报表'], '2026-12-01', root);
    expect(found.map((s) => [s.at, s.session])).toEqual([['2026-12-06T10:00:00.000Z', 's1']]);
    expect(found[0]?.around.map((l) => l.who)).toEqual(['coordinator', 'user', 'coordinator']);
  });

  test('a transcript is read in pieces: lines and letters that cross them stay whole', () => {
    const root = makeTemp('tiller-chats-');
    mkdirSync(join(root, 'p'));
    const line = (type: string, minute: number, content: string) => JSON.stringify({ type, timestamp: `2026-12-06T10:0${minute}:00.000Z`, message: { content } });
    const long = '前'.repeat(1_100_000); // over 3 MiB in one line
    writeFileSync(join(root, 'p', 's1.jsonl'), [line('assistant', 0, long), ...[1, 2, 3, 4].map((m) => line('user', m, `第${m}句`)), line('user', 5, QUOTE), ...[6, 7, 8, 9].map((m) => line('assistant', m, `答${m}`))].join('\n'));
    const [found, ...more] = userSaid(['前台', '报表'], '', root);
    expect(more).toEqual([]);
    expect(found?.around.map((l) => l.text)).toEqual(['第2句', '第3句', '第4句', QUOTE, '答6', '答7', '答8']);
    expect(userSaid(['前前'], '', root)).toEqual([]); // only the assistant said it
  });
});
