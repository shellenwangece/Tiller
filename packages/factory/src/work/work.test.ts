// why-long: one stand-in factory, and every way a build run starts and ends is told against it
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { onlyReads } from '../effects/clause.ts';
import { ACCEPT, BUILD, PUSH, standIn, type Stand } from './testing/factory.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => {
  vi.unstubAllEnvs();
  s?.close();
});
const open = async (more?: Parameters<typeof standIn>[1]): Promise<Stand> => (s = await standIn(makeTemp('factory-work-'), more));

describe('how a clause was seen', () => {
  test('TMPDIR of an attempt is under 40 characters, a link to its own folder, gone when the attempt ends', slow, async () => {
    await open();
    s.plan('build', `printf %s "$TMPDIR" > "$PLAN/tmpdir"; readlink "$TMPDIR" > "$PLAN/target"; ${BUILD}`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    const short = readFileSync(s.at('plan', 'tmpdir'), 'utf8');
    // the tests' own TMPDIR is a long run folder: the length must not hang on it
    expect(short.length).toBeLessThan(40);
    expect(short).toMatch(/^\/tmp\/tla-[0-9a-f]{10}$/);
    expect(readFileSync(s.at('plan', 'target'), 'utf8')).toMatch(/\/A-1\.1\/tmp\n$/);
    expect(existsSync(short)).toBe(false);
  });

  test('a verifier is told what it may run, and which build the test site has: it cannot ask', slow, async () => {
    await open({ settings: { outside: { probes: [{ env: 'staging', url: 'https://test.example.com/api/health' }] } } });
    for (const r of s.settings.repos) Object.assign(r, { test_site: 'staging', allow: { ...r.allow, verify: ['Read', 'Bash(scripts/accept.sh *)', 'Bash(npm run *)'] } });
    s.log.append({ kind: 'setting', ref: 'repo:local/tool', data: { by: 'tiller', value: { local: true, production: null, test_site: 'staging' } } });
    s.plan('build', `echo x > "$TMPDIR/before.png"; ${BUILD}`);
    s.plan('verify', 'tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --env staging --text "grep -q . work.txt"\n');
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    const merge = s.merge('tool', 'a-1-1');
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toHaveLength(1);
    s.log.append({ kind: 'build', ref: 'staging', data: { repo: 'local/tool', sha: merge } }, { kind: 'arrived', ref: 'staging', data: { repo: 'local/tool', merge, build: merge } });
    await s.until('judged', () => s.state('A-1') === 'done');
    expect(s.briefOf('A-1.2')).toContain(`staging (https://test.example.com) runs build ${merge.slice(0, 12)}, which holds the merge`);
    const brief = s.briefOf('A-1.2');
    expect(brief).toContain('You may run any command you need. Refused: push, commit');
    expect(brief).not.toMatch(/You may run only|One bare command/);
    // the way to record a verdict, with an example of two clauses; the files that are there
    expect(brief).toMatch(/Example with two clauses: `tiller verify pass A-1 --sha [0-9a-f]{12} --env staging --run 'npm run check' --look 'PASS: [^']+' \/\S+\.png`/);
    expect(brief).toMatch(/Files that earlier runs left for this card \(open them with Read\): \S+\/A-1\.1\/tmp\/before\.png\n/);
    expect(brief).toMatch(/You may not run what a clause needs\? Then no verdict/);
    expect(s.log.events('verdict')[0]?.data).toMatchObject({ env: 'staging', build: merge });
  });

  test.each([
    ['grep -nxF "exports.sum = (a, b) => a + b;" sum.js', true], ['cat a | grep b && test -f c', true], ['git show HEAD:sum.js | grep add', true], ['! grep -q x y', true],
    ['npm run check', false], ['npx vitest run a.test.ts | grep passed', false], ['test "$(node -p 1+1)" = 2', false], ['FOO=1 npm test', false], ['curl -s localhost | grep ok', false],
  ])('%s only reads: %s', (cmd, yes) => expect(onlyReads(cmd)).toBe(yes));

  test('a verifier that may not run what a clause needs gives no verdict: the coordinator gets its reason, and nobody else starts', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', `tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --run 'grep -q . work.txt' > "$PLAN/said"; echo $? >> "$PLAN/said"; say 'BLOCKED: could not check clause 1, because node -e was refused' '{"tool_name":"Bash","tool_input":{"command":"node -e 1"}}'\n`);
    s.card('A-1', 'tool', { verify: 'sum(2, 3) gives 5' });
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.merge('tool', 'a-1-1');
    await s.until('it says that it cannot', () => s.leases('A-1').at(-1) === 'A-1.2 verify nothing');
    await s.work().dispatcher.round();
    expect(readFileSync(s.at('plan', 'said'), 'utf8')).toMatch(/refused, nothing is recorded: `grep -q . work.txt` reads files[\s\S]*\n2\n$/);
    expect(s.log.events('verdict')).toEqual([]);
    expect([s.state('A-1'), s.leases('A-1').length]).toEqual(['to_verify', 2]);
    // the coordinator reads which command was missing
    expect(s.log.events('message').map((m) => m.data.text)).toEqual(['BLOCKED: could not check clause 1, because node -e was refused\nRefused to it: node -e 1']);
    expect(s.log.all('SELECT about FROM label WHERE label = ?', 'waits_for_person')).toEqual([{ about: 'coordinator' }]);
  });
});

test('a verifier that ends with no verdict and no reason: its refused commands say why', slow, async () => {
  await open();
  s.plan('build', BUILD);
  s.plan('verify', `say '' '{"tool_name":"Bash","tool_input":{"command":"node --test a.js"}}'\n`);
  s.card('A-1', 'tool');
  await s.until('handed over', () => s.state('A-1') === 'to_merge');
  s.merge('tool', 'a-1-1');
  await s.until('it ended', () => s.leases('A-1')[1] === 'A-1.2 verify nothing');
  expect(s.why('A-1')).toBe('no verdict. Refused to it: node --test a.js');
  await s.work().dispatcher.round();
  expect([s.leases('A-1').length, s.log.events('message')[0]?.data.text]).toEqual([2, 'Refused to it: node --test a.js']);
});

describe('one card from start to verdict, without a hand', () => {
  test('in a repository without a remote', slow, async () => {
    await open();
    s.plan('build', BUILD);
    s.plan('verify', ACCEPT);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(s.briefOf('A-1.1')).toMatch(/Done when:\n- work.txt holds a line\nBranch: a-1-1/);
    s.merge('tool', 'a-1-1');
    await s.until('judged', () => s.state('A-1') === 'done');
    await s.until('all ended', () => !s.leases('A-1').some((l) => l.endsWith('open')));
    expect(s.leases('A-1')).toEqual(['A-1.1 build handed_over', 'A-1.2 verify handed_over']);
    expect(s.log.events('verdict')[0]?.data.clauses).toMatchObject([{ clause: 'work.txt holds a line', seen: 'text', pass: true }]);
    expect(s.briefOf('A-1.2')).toMatch(/The source is no proof of behaviour/);
    expect(s.faults).toEqual([]);
  });

  test('with a remote: the worker writes its own pull request, and a failed clause goes to the next worker', slow, async () => {
    await open();
    s.plan('build', BUILD + PUSH);
    s.plan('verify', `tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --text 'echo it is wrong; grep -q A-1.3 work.txt'\n`);
    s.card('A-1', 'web');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(readFileSync(s.at('pulls', 'a-1-1.body'), 'utf8')).toBe('proof\n');
    s.merge('web', 'a-1-1');
    await s.until('sent back, built again', () => s.state('A-1') === 'to_merge' && s.leases('A-1').length === 3);
    // a new round has a branch of its own, and its brief names what failed
    expect(s.briefOf('A-1.3')).toMatch(/It was sent back[\s\S]*FAIL work.txt holds a line: `echo it is wrong; grep -q A-1.3 work.txt` ended with 1. it is wrong/);
    expect(s.briefOf('A-1.3')).toContain('Merged already for this card:');
    s.merge('web', 'a-1-3');
    await s.until('judged', () => s.state('A-1') === 'done');
    expect(s.faults).toEqual([]);
    expect(existsSync(s.at('home', 'worktrees', '.verify', 'a-1-2'))).toBe(false);
    expect(execFileSync('git', ['-C', s.at('web'), 'branch', '--list', 'a-1-*'], { encoding: 'utf8' })).toMatch(/a-1-1[\s\S]*a-1-3/);
  });
});

test('every role has the node of the repository: preparing, builder, verifier, the check of a clause, the script', slow, async () => {
  await open();
  rmSync(s.at('node', 'node'));
  const node = (name: string, text: string): void => writeFileSync(s.at('node', name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  node('node', 'echo v22.0.1-of-the-repository');
  node('app', 'node -v | grep repository');
  // a PATH in the repository's own settings does not get in front of it
  for (const r of s.settings.repos) Object.assign(r, { prepare: 'echo "prepare $(node -v)" >> "$PLAN/versions"', env: { ...r.env, PATH: '/usr/bin' }, allow: { ...r.allow, script: ['app test *'] } });
  s.plan('build', `echo "$1 $(node -v)" >> "$PLAN/versions"; ${BUILD}`);
  s.plan('verify', `echo "$1 $(node -v)" >> "$PLAN/versions"; tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --run 'app test it'\n`);
  for (const [card, verify] of [['A-1', 'it runs'], ['A-2', 'it runs: $ app test it']] as const) {
    s.card(card, 'tool', { verify });
    await s.until('handed over', () => s.state(card) === 'to_merge');
    s.merge('tool', `${card.toLowerCase()}-1`);
    await s.until('judged', () => s.state(card) === 'done');
  }
  const seen = readFileSync(s.at('plan', 'versions'), 'utf8').trim().split('\n');
  expect([...new Set(seen)].sort()).toEqual(['build', 'prepare', 'verify'].map((r) => `${r} v22.0.1-of-the-repository`));
  expect(s.log.events('verdict').map((v) => [v.data.runner, v.data.clauses[0]?.tail]).sort()).toEqual([['agent', 'v22.0.1-of-the-repository'], ['script', 'v22.0.1-of-the-repository']]);
});

test('a browser that does not start: no worker in that repository, no failed try, the coordinator is told once; it heals by itself', slow, async () => {
  await open({ settings: { work: { browser: ['local/tool'] } } });
  // the repository's own Playwright: it fails as long as the file is there, for the reason that is written in it
  const lib = 'node_modules/playwright';
  for (const r of s.settings.repos) r.prepare = `mkdir -p ${lib} && cp "$PLAN/pw.js" ${lib}/index.js`;
  s.plan('pw.js', `exports.chromium={launch:async()=>{const f=process.env.PLAN+'/why';if(require('fs').existsSync(f))throw new Error(require('fs').readFileSync(f,'utf8'));return{close:async()=>{}}}}`);
  s.plan('why', '[pid=7][err] chrome: error while loading shared libraries: libnss3.so');
  s.plan('build', BUILD.replace('git add -A', 'git add work.txt') + PUSH);
  s.card('A-1', 'tool');
  s.card('A-2', 'web');
  await s.until('the other repository works', () => s.state('A-2') === 'to_merge');
  await s.work().dispatcher.round();
  expect(s.leases('A-1')).toEqual(['A-1.1 build interrupted']);
  expect(s.work().dispatcher.next().find((n) => n.card === 'A-1')?.why).toMatchObject({ code: 'no_browser', step: expect.stringContaining('libnss3.so') });
  s.plan('why', '[pid=8][err] chrome: error while loading shared libraries: libnss3.so');
  s.clock.up += 6 * 60_000;
  await s.work().dispatcher.round();
  expect(s.leases('A-1')).toHaveLength(1);
  expect(s.log.events('message').map((m) => m.data.text)).toEqual([expect.stringContaining('libnss3.so')]);
  // an answer that does not say "it cannot start here" holds nobody back
  s.plan('why', 'timed out');
  s.clock.up += 6 * 60_000;
  s.plan('build', BUILD.replace('git add -A', 'git add work.txt'));
  await s.until('handed over', () => s.state('A-1') === 'to_merge');
});

test('a worktree that cannot be made ready: no failed try, the coordinator reads why once; it heals by itself', slow, async () => {
  await open();
  for (const r of s.settings.repos) r.prepare = 'if [ -e "$PLAN/broken" ]; then cat "$PLAN/broken" >&2; exit 3; fi';
  s.plan('broken', 'the registry does not answer');
  s.plan('build', BUILD);
  s.card('A-1', 'tool');
  await s.work().dispatcher.round();
  expect(s.leases('A-1')).toEqual(['A-1.1 build interrupted']);
  expect(s.work().dispatcher.next().find((n) => n.card === 'A-1')?.why).toMatchObject({ code: 'not_ready', step: expect.stringContaining('the registry does not answer') });
  s.clock.up += 11 * 60_000;
  await s.work().dispatcher.round();
  expect(s.leases('A-1')).toHaveLength(2);
  expect(s.log.events('message').map((m) => m.data.text)).toEqual([expect.stringMatching(/A-1 did not start[\s\S]*ended with 3: the registry does not answer/)]);
  rmSync(s.at('plan', 'broken'));
  s.clock.up += 11 * 60_000;
  await s.until('handed over', () => s.state('A-1') === 'to_merge');
});

describe('an open pull request that somebody refuses', () => {
  const opened = async (): Promise<void> => {
    await open();
    s.plan('build', BUILD + PUSH);
    s.card('A-1', 'web');
    await s.until('handed over', () => s.state('A-1') === 'to_merge' && s.leases('A-1')[0] === 'A-1.1 build handed_over');
  };
  const head = (): string => String(s.log.one('SELECT head FROM pull')?.head);
  const ref = 'acme/web#a-1-1';

  test('a review that says NOT OK: a worker on the same branch, with that comment in its brief', slow, async () => {
    await opened();
    const old = head();
    s.log.append({ kind: 'review', ref, data: { head: old, ok: false, text: 'write-time review: NOT OK\nthe total is rounded twice', by: 'reviewer' } });
    expect(s.state('A-1')).toBe('to_start');
    await s.until('repaired', () => s.state('A-1') === 'to_merge' && s.leases('A-1').at(-1) === 'A-1.2 build handed_over');
    expect(s.briefOf('A-1.2')).toMatch(/said NOT OK:\nwrite-time review: NOT OK\nthe total is rounded twice/);
    expect(s.briefOf('A-1.2')).toMatch(/Branch: a-1-1 [\s\S]*is open: the push is enough/);
    expect(head()).not.toBe(old);
    expect(s.hub.asked).toContain(`pull:${ref}`);
    // the worker who wrote it goes on: its session, not a new one
    expect(s.log.events('effect', { ref: 'A-1.2:start' }).find((e) => e.data.phase === 'asked')?.data.args).toMatchObject({ session: 's-A-1.1' });
  });

  test('red checks: the same, and the brief names the run', slow, async () => {
    await opened();
    s.log.append({ kind: 'run', ref: 'acme/web:77', data: { repo: 'acme/web', workflow: 'Check and test', branch: 'a-1-1', sha: head(), state: 'red', what: 'check' } });
    s.hub.checks = 'red';
    s.look();
    await s.until('somebody is at work', () => s.leases('A-1').length === 2);
    s.hub.checks = 'none';
    await s.until('repaired', () => s.state('A-1') === 'to_merge' && s.leases('A-1').at(-1) === 'A-1.2 build handed_over');
    expect(s.briefOf('A-1.2')).toContain('Check and test (`gh run view 77 --log-failed`)');
  });

  test('repaired by somebody else meanwhile: it is looked at again and nobody starts; no answer, nobody starts either', slow, async () => {
    await opened();
    s.hub.checks = 'red';
    s.look();
    s.hub.checks = 'green';
    expect(s.state('A-1')).toBe('to_start');
    s.hub.answers = false;
    await s.work().dispatcher.round();
    expect([s.leases('A-1').length, s.work().attempts.refusals.get('A-1')?.code]).toEqual([1, 'not_known']);
    s.hub.answers = true;
    await s.work().dispatcher.round();
    expect([s.state('A-1'), s.leases('A-1').length]).toEqual(['to_merge', 1]);
  });

  test('red only because no machine was free: the run goes again, three times at most, and no worker starts', slow, async () => {
    await opened();
    const asked: unknown[] = [];
    s.work().effects.register({ 'run.repeat': async (a) => (asked.push(a), {}) });
    s.hub.checks = 'no_machine';
    s.look();
    for (let n = 0; n < 5; n++) {
      s.log.append({ kind: 'run', ref: 'acme/web:77', data: { repo: 'acme/web', workflow: 'Check and test', branch: 'a-1-1', sha: head(), state: 'red', no_machine: true, what: 'check' } });
      await s.work().dispatcher.round();
      await s.work().dispatcher.round();
    }
    expect(asked).toEqual([1, 2, 3].map(() => ({ run: 'acme/web:77' })));
    expect(s.leases('A-1')).toHaveLength(1);
    expect(s.faults[0]).toMatch(/acme\/web:77 got no machine/);
  });
});

describe('what goes wrong with a worker', () => {
  const HANG = 'echo x > "$PLAN/here"; sleep 100 & wait\n';

  test('killed three times: the card stops', slow, async () => {
    await open();
    s.plan('build', 'kill -9 $$\n');
    s.card('A-1', 'tool');
    await s.until('three tries', () => s.log.one(`SELECT 1 AS yes FROM label WHERE label = 'stuck'`) !== undefined);
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual(['A-1.1 build nothing', 'A-1.2 build nothing', 'A-1.3 build nothing']);
    expect(s.why('A-1')).toMatch(/^killed 9/);
  });

  test('Tiller restarts in the middle: the worker goes on, and its end is seen by the new one', slow, async () => {
    await open();
    s.plan('build', `while [ ! -e "$PLAN/go" ]; do sleep 0.1; done; ${BUILD}`);
    s.card('A-1', 'tool');
    await s.until('it runs', () => s.leases('A-1')[0] === 'A-1.1 build open');
    s.restart();
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toEqual(['A-1.1 build open']);
    s.plan('go', '');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(s.leases('A-1')).toEqual(['A-1.1 build handed_over']);
  });

  test('the next run goes on where the last one stopped: same branch, same folder, work that was not committed', slow, async () => {
    await open();
    s.plan('build', `if [ -e half.txt ]; then git add -A; git commit -qm "$TILLER_CARD: whole"; else echo half > half.txt; exit 3; fi\n`);
    s.card('A-1', 'tool');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(s.leases('A-1')).toEqual(['A-1.1 build nothing', 'A-1.2 build handed_over']);
    expect(s.briefOf('A-1.2')).toMatch(/Branch: a-1-1 [\s\S]*Run 2 of this round/);
  });

  test('its branch was read before it ended: it is handed over all the same, and one that crashed is not', slow, async () => {
    await open();
    s.plan('build.A-1', `${BUILD}touch "$PLAN/one"; while [ ! -e "$PLAN/go" ]; do sleep 0.1; done\n`);
    s.plan('build.A-2', `${BUILD}exit 4\n`);
    s.card('A-1', 'tool');
    await s.until('it committed', () => existsSync(s.at('plan', 'one')));
    s.look();
    expect(s.log.one('SELECT state FROM pull')?.state).toBe('open');
    s.plan('go', '');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    s.card('A-2', 'tool');
    await s.until('it crashed', () => s.leases('A-2')[0] === 'A-2.1 build nothing');
    await waitFor(() => s.log.one(`SELECT state FROM pull WHERE ref LIKE '%a-2-1'`)?.state === 'draft');
    expect(s.state('A-2')).not.toBe('to_merge');
    // the next one finds everything done: the commits of the first are enough
    s.plan('build.A-2', `say 'it was done already'\n`);
    await s.until('handed over', () => s.state('A-2') === 'to_merge');
  });

  test('stopped by a person: no failed try; silent: stopped, and it is one', slow, async () => {
    await open({ settings: { work: { silent_min: 30 } } });
    s.plan('build', HANG);
    s.card('A-1', 'tool');
    await s.until('it runs', () => existsSync(s.at('plan', 'here')));
    await s.work().attempts.stop('A-1.1', 'person');
    s.settings.drive.ceiling = 0;
    await s.until('ended', () => s.leases('A-1')[0] === 'A-1.1 build interrupted');
    rmSync(s.at('plan', 'here'));
    s.settings.drive.ceiling = 3;
    // it has said its only words: words that came after the jump would be a new sign of life
    await s.until('a new one hangs', () => existsSync(s.at('plan', 'here')));
    // an hour ahead, and back again: the clock says nothing about the worker
    for (const ahead of [60 * 60_000, 0]) {
      s.clock.ahead = ahead;
      await s.work().dispatcher.round();
      expect(s.leases('A-1')[1]).toBe('A-1.2 build open');
    }
    s.clock.up += 31 * 60_000;
    s.settings.drive.ceiling = 0;
    await s.until('ended', () => s.leases('A-1')[1] === 'A-1.2 build nothing');
    expect(s.why('A-1')).toMatch(/silent/);
  });

  test('the clock was set back after an end: the card does not wait until that time comes again', slow, async () => {
    await open({ rest_ms: 60_000 });
    s.plan('build', 'exit 3\n');
    s.card('A-1', 'tool');
    s.clock.ahead = 60 * 60_000;
    await s.until('failed', () => s.leases('A-1')[0] === 'A-1.1 build nothing');
    s.plan('build', BUILD);
    s.clock.ahead = 0;
    await s.until('built', () => s.state('A-1') === 'to_merge');
  });

  test('on another model than wanted: stopped at once, and told', slow, async () => {
    await open();
    s.settings.tools[0] = { ...(s.settings.tools[0] as (typeof s.settings.tools)[0]), model: 'claude-opus-5-5' };
    s.plan('build', HANG);
    s.card('A-1', 'tool');
    await s.until('stopped', () => s.leases('A-1')[0] === 'A-1.1 build nothing');
    expect(s.faults[0]).toMatch(/A-1.1 runs on claude-opus-5-6, not on claude-opus-5-5/);
  });

  test('a card that names its model: its worker is started on that one, not on the model of the tool', slow, async () => {
    await open();
    s.settings.tools[0] = { ...(s.settings.tools[0] as (typeof s.settings.tools)[0]), model: 'claude-opus-5-5' };
    s.plan('build', BUILD);
    s.card('A-1', 'tool');
    s.log.append({ kind: 'field', card: 'A-1', ref: 'model', data: { value: 'claude-opus-5-6', by: 'coordinator' } });
    await s.until('built', () => s.state('A-1') === 'to_merge');
    expect(s.log.events('lease')[0]?.data.model).toBe('claude-opus-5-6');
    expect(s.faults).toEqual([]);
  });

  test('BLOCKED or no commit: its words go to the coordinator; his answer starts the next one, who gets it', slow, async () => {
    await open();
    s.plan('build', `case $brief in *"use the other table"*) ${BUILD.trim()};; *) say 'BLOCKED: which table?';; esac\n`);
    s.card('A-1', 'tool');
    await s.until('it asks', () => s.log.events('message').length === 1);
    await s.work().dispatcher.round();
    expect(s.leases('A-1')).toHaveLength(1);
    s.work().attempts.tell('A-1', 'use the other table', 'coordinator');
    await s.until('handed over', () => s.state('A-1') === 'to_merge');
    expect(s.leases('A-1')).toHaveLength(2);
  });

  test('NO CODE is a hand-over in words', slow, async () => {
    await open();
    s.plan('build', `say 'NO CODE: the setting was changed on the server'\n`);
    s.card('A-1', 'tool');
    await s.until('ended', () => s.leases('A-1')[0] === 'A-1.1 build handed_over');
    expect(s.log.events('lease_end')[0]?.data.no_code).toBe(true);
  });

  test('a branch that somebody works on is left alone', slow, async () => {
    await open();
    execFileSync('git', ['-C', s.at('web'), 'worktree', 'add', '-q', '-b', 'a-1-by-hand', s.at('theirs')]);
    execFileSync('git', ['-C', s.at('theirs'), 'push', '-q', 'origin', 'HEAD']);
    s.card('A-1', 'web');
    s.plan('../pulls/a-1-by-hand.title', 'A-1');
    s.plan('../pulls/a-1-by-hand.state', 'open');
    s.hub.checks = 'red';
    s.look();
    execFileSync('sh', ['-c', `echo mine > ${s.at('theirs', 'new.txt')}`]);
    await s.work().dispatcher.round();
    expect(s.work().attempts.refusals.get('A-1')).toMatchObject({ code: 'branch_taken' });
    expect(s.leases('A-1')).toEqual([]);
    // clean, and nobody in it: the worker goes on right there
    execFileSync('rm', [s.at('theirs', 'new.txt')]);
    s.plan('build', BUILD + PUSH);
    await s.until('a worker', () => s.leases('A-1').length === 1);
    expect(s.log.one('SELECT worktree FROM lease')?.worktree).toBe(s.at('theirs'));
  });
});
