import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { sleep } from '../../../../tools/test-setup/wait.ts';
import { EventLog } from '../state/log.ts';
import { onlyPrints, runClause, showsText } from '../effects/clause.ts';
import { placesOf } from '../state/places.ts';
import { listProblem, riskyFile, scriptClauses } from './script.ts';
import { BUILD, PUSH, standIn, type Stand } from './testing/factory.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => s?.close());
const open = async (more?: Parameters<typeof standIn>[1]): Promise<Stand> => (s = await standIn(makeTemp('factory-verify-'), more));

describe('who may judge', () => {
  test('a builder, a verifier of another card, a forged token: refused', slow, async () => {
    await open();
    s.plan('build', 'sleep 100 & wait\n');
    s.plan('verify', 'sleep 100 & wait\n');
    s.card('A-1', 'tool');
    s.card('A-2', 'tool');
    await s.until('they run', () => s.leases('A-1').length + s.leases('A-2').length === 2);
    const ask = async (item: string, token?: string): Promise<unknown> => (await s.work().part.commands?.['verify/check']?.({ item }, { by: 'cli', from: 'cli', ...(token ? { token } : {}) }))?.body;
    const token = s.work().attempts.token('A-1.1');
    expect(await ask('A-1', token)).toEqual({ refused: 'A-1.1 builds, it does not judge' });
    expect(await ask('A-1', `${token.slice(0, -1)}${token.endsWith('0') ? 1 : 0}`)).toEqual({ refused: 'only an agent that Tiller started to verify this card can give its verdict' });
    expect(await ask('A-1')).toMatchObject({ refused: 'only an agent that Tiller started to verify this card can give its verdict' });
    for (const a of ['A-1.1', 'A-2.1']) await s.work().attempts.stop(a, 'person');
  });

  test('the same effect twice is done once, also after a restart; one that nobody saw the end of is not done again', slow, async () => {
    await open();
    let n = 0;
    const doer = { clean: async () => ({ n: ++n }) };
    s.work().effects.register(doer);
    expect(await Promise.all([1, 2].map(() => s.work().effects.ask('clean', 'c1', {})))).toEqual([1, 2].map(() => ({ id: 'c1', phase: 'done', result: { n: 1 } })));
    s.restart();
    s.work().effects.register(doer);
    expect((await s.work().effects.ask('clean', 'c1', {})).result).toEqual({ n: 1 });
    s.log.append({ kind: 'effect', ref: 'c2', data: { kind: 'clean', phase: 'asked' } });
    expect((await s.work().effects.ask('clean', 'c2', {})).phase).toBe('unsure');
    expect(n).toBe(1);
  });

  test('a start whose end nobody saw: done when the agent left its end, not done when it never ran; no second one', slow, async () => {
    await open();
    const { effects, attempts } = s.work();
    const asked = (kind: 'agent.start' | 'agent.tell' | 'worktree.make', id: string, args: Record<string, unknown>): void => void s.log.append({ kind: 'effect', ref: id, data: { kind, phase: 'asked', args, result: {} } });
    const exit = attempts.files('A-9.1', 1).exit;
    mkdirSync(dirname(exit), { recursive: true });
    writeFileSync(exit, 'exited 0\n');
    asked('agent.start', 'A-9.1:start', { attempt: 'A-9.1' });
    asked('agent.tell', 'A-9.2:tell:2', { attempt: 'A-9.2', n: 2 });
    asked('worktree.make', 'A-9.1:tree', {});
    // the folder of a run that is over goes; one that a later run works in stays
    s.log.append({ kind: 'lease', card: 'A-8', ref: 'A-8.1', data: { role: 'build', by: 'tiller', worktree: s.at('plan'), unit: 'tiller-a-8-1' } });
    for (const [id, path] of [['free', s.at('nowhere')], ['taken', s.at('plan')]]) s.log.append({ kind: 'effect', ref: id as string, data: { kind: 'worktree.remove', phase: 'asked', args: { repo: s.at('nowhere'), path }, result: {} } });
    expect((await effects.settle()).map((r) => r.phase)).toEqual(['done', 'not_done', 'not_done', 'done', 'not_done']);
  });

  test('sent again because the answer was lost: the verdict stands, once; a disk that is behind makes it "in doubt"', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', `sleep 100 & wait\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    const sha = s.merge('tool', 'a-1-1');
    await s.until('a verifier', () => s.leases('A-1').length === 2);
    await sleep(20);
    const body = { item: 'A-1', sha, started: new Date().toISOString(), clauses: [{ pass: true, seen: 'text', run: 'grep -q . work.txt', exit: 0 }] };
    const pass = async (): Promise<unknown> => (await s.work().part.commands?.['verify/pass']?.(body, { by: 'attempt', from: 'cli', token: s.work().attempts.token('A-1.2') }))?.body;
    expect(await pass()).toEqual({ accepted: true, failed: 0 });
    // sent again: the same answer, and nothing is stored twice
    expect(await pass()).toEqual({ accepted: true, failed: 0 });
    expect(s.log.events('verdict')).toHaveLength(1);
    await s.work().attempts.stop('A-1.2', 'person');
  });

  test.each([['bash -c "exit 0"', 'accepted', 0], ['true && git push origin HEAD', 'refused', 2]] as const)('outside the list, `%s` is %s', slow, async (command, _word, exit) => {
    await open();
    for (const r of s.settings.repos) r.allow.verify = ['Read', 'Bash(git log *)'];
    s.plan('build', BUILD);
    s.plan('verify', `tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --run '${command}' > "$PLAN/said"; echo "exit $?" >> "$PLAN/said"\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('it ended', () => s.leases('A-1')[1]?.endsWith(exit ? 'nothing' : 'handed_over') === true);
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(new RegExp(`${exit ? 'refused, nothing is recorded: `git push origin HEAD` is refused to a verifier[^]*' : 'accepted'}\nexit ${exit}\n$`));
  });

  test('a clause about what is printed: exit 0 with the wrong text fails, and the next worker reads what the verifier found', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', `tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --run 'bash -c "echo total $(grep -c . work.txt).00"' --shows 2.00; say "the total counts one line only\\\\n${'and more. '.repeat(400)}\\\\nthe last line"\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('built again', () => s.state('A-1') === 'to_merge' && s.leases('A-1').length === 3);
    expect(s.log.events('verdict')[0]?.data.clauses).toMatchObject([{ pass: false, exit: 0, look: 'does not show "2.00"', tail: 'total 1.00' }]);
    expect(s.briefOf('A-1.3')).toMatch(/ended with 0. does not show "2.00". total 1.00\n- The verifier said:\nthe total counts one line only\n(and more. ){400}\nthe last line\n/);
    s.merge('tool', 'a-1-3');
    await s.until('judged', () => s.state('A-1') === 'done');
    expect(s.log.events('verdict')[1]?.data.clauses).toMatchObject([{ pass: true, look: 'shows "2.00"' }]);
  });

  test.each([
    ['the fix is taken out', 'echo gone > work.txt', 'git restore --source=HEAD --staged --worktree .', 'not clean: .*work.txt'],
    ['a tracked file is deleted and staged', 'git rm -q read.me', 'git restore --source=HEAD --staged --worktree .', 'not clean: .*read.me'],
    ['a file is left behind', 'echo x > extra.txt', 'git clean -qfd', 'not clean: .*extra.txt'],
    ['it stands before the merge', 'git checkout -q --detach HEAD~1', 'git checkout -q --detach $sha', 'not on the merge'],
  ])('%s: no pass until the copy is put back', slow, async (_name, change, back, said) => {
    await open();
    s.plan('build', BUILD);
    const pass = `tiller verify pass $TILLER_CARD --sha $sha --text 'git show ${'$'}sha:work.txt' --shows A-1.1 >> "$PLAN/said"; echo "exit $?" >> "$PLAN/said"`;
    s.plan('verify', `sha=$(git rev-parse HEAD)\n${change}\n${pass}\n${back}\n${pass}\nsay done\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    // the verifier has ended: what it wrote down is whole
    await s.until('it ended', () => s.leases('A-1')[1]?.endsWith('handed_over') === true);
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(new RegExp(`^refused, nothing is recorded: your copy [^\n]*${said}[^\n]*\nexit 2\n[^]*accepted\nexit 0\n$`));
    expect(s.log.events('verdict')).toHaveLength(1);
  });

  test('a command of the verdict that changes the copy: nothing is recorded', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', `tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --run 'bash -c "echo x >> work.txt"' > "$PLAN/said"; say done\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('it ended', () => s.leases('A-1')[1]?.endsWith('nothing') === true);
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(/refused, nothing is recorded: your copy is not clean/);
    expect(s.log.events('verdict')).toEqual([]);
  });

  test.each([['226.00', true], ['26.00', false], ['226', false], ['13 200', false]])('the output shows %s: %s', (text, yes) => {
    expect(showsText('\n> till\n> node total.js --tax 13 200\n\n226.00\n', text)).toBe(yes);
  });

  // REQ-661: the matching line was lost once more than 64 KB followed it
  const lines = (n: number) => `seq -f 'line %g of a long output' ${n}`;
  test.each([
    ['at the start', `echo total 226.00; ${lines(20000)}`, '226.00', true],
    ['in the middle', `${lines(10000)}; echo total 226.00; ${lines(10000)}`, '226.00', true],
    ['at the end', `${lines(20000)}; echo total 226.00`, '226.00', true],
    ['on two lines, far from the end', `${lines(3000)}; echo 共计; echo 226.00; ${lines(20000)}`, '共计\n226.00', true],
    ['in one very long line', `head -c 6000000 /dev/zero | tr '\\0' x; echo -n ' 226.00 '; head -c 6000000 /dev/zero | tr '\\0' x`, '226.00', true],
    ['in one very long line after a short one', `echo start; head -c 2000000 /dev/zero | tr '\\0' x; echo -n ' 226.00 '; head -c 6000000 /dev/zero | tr '\\0' x`, '226.00', true],
    ['in one very long line after an early space', `echo -n 'start '; head -c 2000000 /dev/zero | tr '\\0' x; echo -n ,; echo -n ' 226.00,'; head -c 6000000 /dev/zero | tr '\\0' x`, '226.00', true],
    ['in a very long line with spaces after a short one', `echo start; head -c 2000000 /dev/zero | tr '\\0' ' '; echo -n ' 226.00 '; head -c 6000000 /dev/zero | tr '\\0' ' '`, '226.00', true],
    ['nowhere: a longer number is not it',`for i in $(seq 3000); do echo "total 1226.00 and 226.005, line $i"; done`, '226.00', false],
  ])('a long output, the text %s', slow, async (_name, cmd, text, yes) => {
    const done = await runClause(cmd, makeTemp('factory-clause-'), 30_000, undefined, text);
    expect(done).toMatchObject({ exit: 0, shown: yes, pass: yes });
    expect(done.tail.length).toBeLessThanOrEqual(600);
  });

  test.each([['git show abc1234:read.me', true], ['cat read.me', true], ['git show abc1234:read.me | grep -q hours', false], ['grep -q hours read.me', false], ['git diff --quiet HEAD', false]])('%s only prints: %s', (cmd, yes) => {
    expect(onlyPrints(cmd)).toBe(yes);
  });

  test.each([['page.tsx', /refused, nothing is recorded: this change shows on screen[^]*A-1: accepted\n/], ['page.test.tsx', /^((?!refused)[^])*A-1: accepted\n/]] as const)('a change of %s: a page is accepted only with a screenshot', slow, async (file, said) => {
    await open();
    s.plan('build', `echo x > ${file}\n${BUILD}`);
    const pass = 'tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD)';
    s.plan('verify', `${pass} --text 'git show HEAD:work.txt' --shows A-1.1 > "$PLAN/said"\necho shot > "$TMPDIR/shot.png"\n${pass} --look 'PASS: the page shows it' "$TMPDIR/shot.png" >> "$PLAN/said"\nsay done\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('judged', () => s.state('A-1') === 'done');
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(said);
  });

  test('a clause about a file: printing it is no check, what it must show is', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', `for x in "" "--shows A-1.1"; do tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --text 'git show HEAD:work.txt' $x; done > "$PLAN/said"\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('judged', () => s.state('A-1') === 'done');
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(/^refused, nothing is recorded: `git show HEAD:work.txt` ends with 0 whatever the file says[^]*accepted\n$/);
  });

  test.each([['tool', BUILD], ['tool', ''], ['web', BUILD]] as const)('a builder in %s ends with a question, commits "%s": not merged, the question goes over word for word, the next one goes on there', slow, async (repo, commits) => {
    await open();
    const question = `BLOCKED: two decimals or none?\\n\\n- two: ${'like the receipt '.repeat(120)}\\n- none: like the sign`;
    s.plan('build', `${commits}say '${question}'\n`);
    s.card('A-1', repo);
    await s.until('it asks', () => s.log.events('message').length === 1);
    expect(s.log.events('message')[0]?.data.text).toBe(question.replaceAll('\\n', '\n'));
    expect([s.leases('A-1'), s.state('A-1'), s.log.all('SELECT * FROM merged')]).toEqual([['A-1.1 build nothing'], 'to_start', []]);
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toHaveLength(1);
    s.plan('build', `cat work.txt > "$PLAN/found"; ${BUILD}${repo === 'web' ? PUSH : ''}`);
    s.work().attempts.tell('A-1', 'two', 'coordinator');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(readFileSync(s.at('plan', 'found'), 'utf8')).toBe(commits ? 'A-1.1\n' : '');
    expect(s.briefOf('A-1.2')).toMatch(/Said to you since:\n- two\n[^]*Run 2 of this round/);
  });

  test('while the disk takes nothing nobody starts; a lease that cannot be stored is none, and no try', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.card('A-1', 'tool');
    const { append, trouble } = s.log;
    s.log.trouble = () => 'the disk is full';
    await s.work().dispatcher.round();
    expect([s.leases('A-1'), s.work().attempts.refusals.get('A-1')?.code]).toEqual([[], 'log_behind']);
    s.log.trouble = trouble;
    s.log.append = (...e) => {
      if (e[0]?.kind === 'lease') throw new Error('not stored: no space left');
      return append.apply(s.log, e);
    };
    await s.work().dispatcher.round();
    expect([s.leases('A-1'), s.work().attempts.refusals.get('A-1')?.code, s.log.events('effect').length]).toEqual([[], 'log_behind', 0]);
    s.log.append = append;
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
  });
});

describe('a card whose clauses are all commands', () => {
  const ALLOW = ['npm run check *', 'npx vitest run *'];
  test.each([
    ['it adds: $ npx vitest run a.test.ts', ''], ['it adds: $ npx vitest run a.test.ts | cat', 'for a shell'], ['it adds: $ npx vitest run ../b.test.ts', 'outside'], ['it adds: $ npx vitest run -t x', 'without a check'],
    ['it adds: $ npm run other', 'not on the list'], ['it adds', 'not written'], ['the price is right: $ npx vitest run a.test.ts', 'about "price"'],
  ])('%s', async (verify, why) => {
    const log = new EventLog(':memory:', { now: () => '2026-01-01T00:00:00.000Z' });
    log.append({ kind: 'card', card: 'A-1', data: { by: 'person' } }, { kind: 'field', card: 'A-1', ref: 'verify', data: { value: verify, by: 'person' } });
    const r = scriptClauses(log, 'A-1', { id: 'x', allow: { build: [], verify: [], script: ALLOW } } as unknown as Parameters<typeof scriptClauses>[2]);
    if (why) expect(r).toContain(why);
    else expect(r).toEqual([{ cmd: 'npx vitest run a.test.ts', argv: ['npx', 'vitest', 'run', 'a.test.ts'] }]);
  });
  test.each(['npx *', 'npm run *', 'bash x', 'heavy npx', 'pnpm exec *', 'npm run node'])('"%s" is no entry of a list', (e) => expect(listProblem([e])).not.toBe(''));
  test('the list of this factory is one', () => expect(listProblem(['npx vitest run *', 'heavy npx vitest run *', 'npm run typecheck', 'pnpm --fail-if-no-match --filter * exec vitest run *', 'heavy pnpm --fail-if-no-match --filter * exec vitest run *'])).toBe(''));

  test('it is accepted with no agent, alone and without its token; one that fails goes to a verifier and is no failed try', slow, async () => {
    await open();
    writeFileSync(s.at('node', 'proof'), '#!/bin/sh\necho "token:$TILLER_ATTEMPT_TOKEN home:$(ls -A "$HOME")"; ls /sys/class/net > /dev/null; [ "$(tail -n +3 /proc/net/dev | wc -l)" = 1 ] && [ "$2" = good ]\n', { mode: 0o755 });
    for (const r of s.settings.repos) r.allow.script = ['proof run *'];
    s.plan('build', BUILD);
    s.plan('verify', 'sleep 100 & wait\n');
    const tool = s.settings.tools[0] as { at_once: number };
    const merged: string[] = [];
    for (const [card, word] of [['A-1', 'good'], ['A-2', 'bad']] as const) {
      tool.at_once = 5;
      s.card(card, 'tool', { verify: `it holds: $ proof run ${word}` });
      await s.until('handed over', () => s.state(card) === 'to_merge');
      // no place for an agent: the script takes none, and the verifier it asks for has to wait
      tool.at_once = 0;
      merged.push(s.merge('tool', `${card.toLowerCase()}-1`));
      await s.until('the script ran', () => s.state(card) === 'done' || s.leases(card).includes(`${card}.2 verify interrupted`));
    }
    expect(s.log.events('verdict')).toHaveLength(1);
    expect(s.log.events('verdict')[0]?.data).toMatchObject({ runner: 'script', merges: [merged[0]], clauses: [{ run: 'proof run good', exit: 0, seen: 'ran', tail: 'token: home:' }] });
    expect([s.state('A-2'), s.why('A-2')]).toEqual(['to_verify', expect.stringMatching(/^script: .*ended with 1/s)]);
    expect(placesOf(s.log, s.settings).get('A-2')?.waits).toMatchObject({ for: 'verify', script_failed: true });
    tool.at_once = 5;
    await s.until('a verifier', () => s.leases('A-2').length === 3);
    expect(s.leases('A-2')).toEqual(['A-2.1 build handed_over', 'A-2.2 verify interrupted', 'A-2.3 verify open']);
    expect(placesOf(s.log, s.settings).get('A-2')?.waits?.script_failed).toBeUndefined();
    await s.work().attempts.stop('A-2.3', 'person');
  });

  test('whoever writes the card is told, with no token, whether a script will accept it', slow, async () => {
    await open();
    for (const r of s.settings.repos) r.allow.script = ['proof run *'];
    s.log.append(...Object.entries({ 'A-1': 'it holds: $ proof run good', 'A-2': 'it holds' }).flatMap(([card, value]) => [{ kind: 'card' as const, card, data: { by: 'person' as const } }, { kind: 'field' as const, card, ref: 'verify', data: { value, by: 'person' as const } }]));
    const outlook = async (item: string): Promise<unknown> => (await s.work().part.commands?.['verify/outlook']?.({ item }, { by: 'tiller', from: 'cli' }))?.body;
    expect(await outlook('A-1')).toEqual({ script: { by_script: true } });
    expect(await outlook('A-2')).toMatchObject({ script: { by_script: false, why: expect.stringContaining('not written') as string } });
  });

  test.each([['', ['easy']], [' and back', ['easy', 'hard']]])('a clause changed after work began%s goes to a verifier, not to the script', slow, async (_name, words) => {
    await open();
    for (const r of s.settings.repos) r.allow.script = ['proof run *'];
    s.plan('build', BUILD);
    s.plan('verify', 'sleep 100 & wait\n');
    s.card('A-1', 'tool', { verify: 'it holds: $ proof run hard' });
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    for (const word of words) s.log.append({ kind: 'field', card: 'A-1', ref: 'verify', data: { value: `it holds: $ proof run ${word}`, by: 'person' } });
    s.merge('tool', 'a-1-1');
    await s.until('a verifier', () => s.leases('A-1').length === 2);
    expect(s.log.events('lease', { ref: 'A-1.2' })[0]?.data.tool).toBe('stand-in');
    await s.work().attempts.stop('A-1.2', 'person');
  });

  test('work done with no build lease: nobody saw what the clauses were before it, so a verifier', slow, async () => {
    await open();
    for (const r of s.settings.repos) r.allow.script = ['proof run *'];
    s.plan('verify', 'sleep 100 & wait\n');
    const tool = s.settings.tools[0] as { at_once: number };
    tool.at_once = 0;
    s.card('A-1', 'tool', { verify: 'it holds: $ proof run bad' });
    const git = (...args: string[]): string => execFileSync('git', ['-C', s.at('tool'), ...args], { encoding: 'utf8' });
    git('checkout', '-q', '-b', 'a-1-hand');
    writeFileSync(s.at('tool', 'work.txt'), 'by hand\n');
    git('add', 'work.txt');
    git('commit', '-qm', 'A-1: by hand');
    git('checkout', '-q', 'main');
    s.merge('tool', 'a-1-hand');
    s.log.append({ kind: 'field', card: 'A-1', ref: 'verify', data: { value: 'it holds: $ proof run good', by: 'person' } });
    tool.at_once = 5;
    await s.until('a verifier', () => s.leases('A-1').length === 1);
    expect(s.log.events('lease', { ref: 'A-1.1' })[0]?.data).toMatchObject({ role: 'verify', tool: 'stand-in' });
    await s.work().attempts.stop('A-1.1', 'person');
  });

  test.each(['折扣后总价正确', '押金按单退还', '提成按人计算', '报销单合计', '应收对得上', '工时费按小时算', 'the discount is applied once', 'commission is split per person', 'only a manager can delete an order', '技师只能查看自己的工单', '结算金额按分取整','工资单算对加班费', '余额扣减不能为负', '店员不能删除别人的工单（仅管理员可删）', '只有老板能看到利润', '数据库加一列并回填旧数据', 'payroll totals are right', 'checkout charges the card once'])('money, rights and data are for a verifier: %s', (title) => {
    const log = new EventLog(':memory:', { now: () => '2026-01-01T00:00:00.000Z' });
    log.append({ kind: 'card', card: 'A-1', data: { by: 'person' } }, ...Object.entries({ title, verify: 'it holds: $ npx vitest run a.test.ts' }).map(([ref, value]) => ({ kind: 'field' as const, card: 'A-1', ref, data: { value, by: 'person' } })));
    expect(scriptClauses(log, 'A-1', { id: 'x', allow: { build: [], verify: [], script: ALLOW } } as unknown as Parameters<typeof scriptClauses>[2])).toContain('it is about');
  });

  test.each(['src/lib/discount.ts', 'src/lib/total.ts', 'src/lib/orderTotals.ts', 'src/lib/commission.ts', 'src/lib/payout.ts', 'src/lib/fees.ts', 'src/lib/settlement.ts','src/lib/payroll.ts', 'src/lib/checkout.ts', 'src/server/access-control.ts', 'prisma/seed.ts', 'scripts/backfill-balances.ts', 'src/lib/policy/canDelete.ts'])('its file makes it one for a verifier: %s', (file) => expect(riskyFile(file)).toBe(true));
  test.each(['src/lib/parse.ts', 'src/cancel.ts', 'src/authors.ts'])('%s does not', (file) => expect(riskyFile(file)).toBe(false));
});
