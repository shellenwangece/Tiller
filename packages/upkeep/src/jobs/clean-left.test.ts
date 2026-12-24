// Forgotten background work, with real processes. Only what a test planted is ever offered to the cleaning.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT, WAIT_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';
import { EffectPort } from '../../../factory/src/effects/port.ts';
import type { Run } from '../../../factory/src/effects/run.ts';
import { loop } from '../../../factory/src/outside/loop.ts';
import { every } from '../../../factory/src/rounds.ts';
import { EventLog } from '../../../factory/src/state/log.ts';
import { Leftovers, ownPids, procStart } from './clean-left.ts';
import { heldNow, PROC } from './clean-read.ts';
import { containerVerdict, isPreview, procVerdicts, roleOf, shortCommand, type Container, type Proc } from './left-rules.ts';
import type { CleanSettings } from './settings.ts';

const planted: number[] = [];
afterEach(() => {
  for (const p of planted.splice(0)) {
    try {
      // its whole group, which `setsid` gave it: what it started would outlive it
      process.kill(-p, 'SIGKILL');
    } catch {
      // ended by the test
    }
  }
});

type Files = typeof PROC;
function world(o: { keep?: string[]; docker?: Run; files?: Partial<Files> } = {}) {
  const root = makeTemp('tiller-left-');
  const mine: number[] = [];
  let now = Date.now();
  const clock = { now: () => new Date(now).toISOString() };
  const log = new EventLog(join(root, 'log.db'), clock);
  // the command line of a stranger's process can take seconds while its disk stands still
  const pids = async (): Promise<number[]> => {
    const out: number[] = [];
    for (const p of await ownPids()) if (p === process.pid || mine.includes(p) || mine.includes((await procStart(p))?.ppid ?? -1)) out.push(p);
    return out;
  };
  const called: string[][] = [];
  const run: Run = async (c, a) => (called.push([c, ...a]), o.docker ? o.docker(c, a) : { exit: 1, out: '', err: '' });
  const settings = { repos: [], leftovers: { keep: o.keep ?? [], max_per_run: 20 }, ...(o.docker ? { docker: { cap_gb: 20 } } : {}) } as unknown as CleanSettings;
  const make = (): Leftovers => new Leftovers({ log, clock, effects: new EffectPort(log, 'live'), run, home: root, settings: () => settings, repos: () => [], fault: () => undefined, pids, grace_ms: 300, ...(o.files ? { files: o.files } : {}) });
  const w = { root, log, called, left: make(), again: () => void (w.left = make()), later: (min: number) => void (now += min * 60_000) };
  return {
    ...w,
    get left() {
      return w.left;
    },
    again: w.again,
    find: () => w.left.find(settings),
    end: async () => {
      const out: string[] = [];
      for (const f of (await w.left.find(settings)).filter((x) => x.go)) out.push(await w.left.end(settings, f.what, f.args).then((r) => `${f.what} ${String(r.n)}`, (e: Error) => e.message));
      return out;
    },
    settings,
    /** Starts a script as an orphan, as a killed parent leaves it. */
    plant: async (name: string, script: string, more: { env?: Record<string, string>; dir?: string } = {}): Promise<{ pid: number; dir: string }> => {
      const dir = more.dir ?? join(root, name);
      mkdirSync(dir, { recursive: true });
      const file = join(root, `${name}.pid`);
      execFileSync('sh', ['-c', `setsid sh -c 'echo $$ > "${file}.tmp"; mv "${file}.tmp" "${file}"; ${script}' >/dev/null 2>&1 &`], { cwd: dir, env: { PATH: process.env.PATH, ...more.env }, stdio: 'ignore' });
      await waitFor(() => existsSync(file), name);
      const pid = Number(readFileSync(file, 'utf8'));
      planted.push(pid);
      mine.push(pid);
      return { pid, dir };
    },
  };
}
const lives = async (p: { pid: number }): Promise<boolean> => (await procStart(p.pid)) !== undefined;
const LOOP = 'exec sleep 600';

// REQ-701: the round `idle` with its real task, under rounds.ts
test('a look that never returns is told, and the next round looks again', async () => {
  const root = makeTemp('tiller-left-');
  const log = new EventLog(join(root, 'log.db'), { now: () => new Date().toISOString() });
  let n = 0;
  let wake: ((pids: number[]) => void) | undefined;
  const pids = (): Promise<number[]> => (++n === 1 ? new Promise((r) => (wake = r)) : Promise.resolve([]));
  const left = new Leftovers({ log, clock: { now: () => new Date().toISOString() }, effects: new EffectPort(log, 'live'), run: async () => ({ exit: 1, out: '', err: '' }), home: root, settings: () => undefined, repos: () => [], fault: () => undefined, pids, look_ms: 100 });
  // the limits run out only when the test says so: on a busy machine a look that does return can take longer than them
  const limits = new Map<number, () => void>();
  const limit = vi.spyOn(loop, 'limit').mockImplementation((ms, end) => {
    limits.set(ms, end);
    return () => void (limits.get(ms) === end && limits.delete(ms));
  });
  const stuck: string[] = [];
  const stop = every('outside/idle', 50, { limit_ms: 200, run: () => left.sample() }, (key) => stuck.push(key));
  try {
    await vi.waitFor(() => expect(n).toBe(1), { timeout: WAIT_TIMEOUT });
    // the look's limit, then the round's: the one that never returns is let go
    for (const ms of [100, 200]) limits.get(ms)?.();
    await vi.waitFor(() => expect(n).toBeGreaterThan(1), { timeout: WAIT_TIMEOUT });
    expect(stuck).toEqual(['outside/idle']);
    // the one that was let go wakes after all: it ends, and the next ones go on
    wake?.([]);
    const had = n;
    await vi.waitFor(() => expect(n).toBeGreaterThan(had + 1), { timeout: WAIT_TIMEOUT });
  } finally {
    stop();
    limit.mockRestore();
    log.close();
  }
});

describe('processes', { timeout: SPAWN_TIMEOUT }, () => {
  test('one whose folder was removed ends after a while, also when it ignores TERM and Tiller started again meanwhile', async () => {
    const w = world();
    const [loop, deaf, fine] = [await w.plant('loop', LOOP), await w.plant('deaf', `trap "" TERM; ${LOOP}`), await w.plant('fine', LOOP)];
    const run = await w.plant('run', LOOP, { dir: join(w.root, 'tiller-test-run-2147483646-abc') });
    for (const x of [loop, deaf]) rmSync(x.dir, { recursive: true });
    await w.left.sample();
    expect(await w.end()).toEqual([]);
    w.later(21);
    w.again();
    expect(await w.end()).toEqual(['process 1', 'process 1', 'process 1']);
    expect(await Promise.all([loop, deaf, run, fine].map(lives))).toEqual([false, false, false, true]);
  });

  test('never ended: a session, a worker with a lease, a CI job, a database, docker, what is kept by name, a folder made again', async () => {
    const w = world({ keep: ['/mine'] });
    const live = join(w.root, 'live');
    const named = (n: string): string => `exec bash -c "exec -a ${n} sleep 600"`;
    const all = [
      await w.plant('worker', LOOP, { dir: live }), await w.plant('ci', LOOP, { env: { GITHUB_ACTIONS: 'true' } }), await w.plant('mine', LOOP), await w.plant('again', LOOP),
      ...(await Promise.all(['claude', 'postgres', 'docker', 'Runner.Worker'].map((n) => w.plant(n, named(n))))),
    ];
    w.log.append({ kind: 'lease', card: 'REQ-1', ref: 'REQ-1.1', data: { role: 'build', by: 'tiller', worktree: live } });
    // on a busy machine a shell takes its time to become the program it stands in for
    for (const x of all.slice(4)) await waitFor(() => !/^(ba)?sh\0/.test(readFileSync(`/proc/${x.pid}/cmdline`, 'utf8')), 'the stand-in has its name');
    for (const x of all) rmSync(x.dir, { recursive: true });
    mkdirSync(join(w.root, 'again'));
    await w.left.sample();
    w.later(60);
    const found = await w.find();
    expect(found.filter((f) => f.go)).toEqual([]);
    expect(found.map((f) => f.why).sort()).toEqual(['an agent or terminal session, its folder was removed', 'its folder was removed and made again']);
    expect((await Promise.all(all.map(lives))).every(Boolean)).toBe(true);
  });

  test('a shell in a removed folder that becomes a database between the two looks: the second one keeps it', async () => {
    const w = world();
    const p = await w.plant('late', 'while [ ! -e "$GO" ]; do sleep 0.05; done; exec bash -c "exec -a postgres sleep 600"', { env: { GO: join(w.root, 'go') } });
    rmSync(p.dir, { recursive: true });
    await w.left.sample();
    w.later(60);
    const [found] = (await w.find()).filter((f) => f.go);
    expect(found?.args.pid).toBe(p.pid);
    writeFileSync(join(w.root, 'go'), '');
    await waitFor(() => readFileSync(`/proc/${p.pid}/cmdline`, 'utf8').startsWith('postgres'), 'the database');
    await expect(w.left.end(w.settings, 'process', found?.args ?? {})).rejects.toThrow('database, never ended');
    expect(await lives(p)).toBe(true);
  });

  // what a machine under load does: too many open files, or a process that is just becoming another program
  const FAILS: [string, RegExp][] = [['its times', /\/\d+\/stat$/], ['its command', /\/cmdline$/], ['its name', /\/comm$/], ['its environment', /\/environ$/], ['its service', /\/\d+\/cgroup$/], ['its folder', /\/cwd$/], ['its view', /\/\d+\/ns\/mnt$/], ['our view', /self\/ns\/mnt$/], ['the connections', /net\/tcp$/], ['the connections of IPv6', /net\/tcp6$/]];
  test.each([...FAILS.map(([what, at]) => [`${what} cannot be read`, at, 'fail'] as const), ['its command is empty', /\/cmdline$/, 'empty'] as const])('it stays when %s, at the first look and at the second', async (_what, at, how) => {
    let bad = false;
    const wrap = (read: (p: string) => Promise<string>) => async (p: string): Promise<string> => {
      if (!bad || !at.test(p)) return read(p);
      if (how === 'empty') return '';
      throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
    };
    const w = world({ files: { text: wrap(PROC.text), link: wrap(PROC.link) } });
    const p = await w.plant('loop', LOOP);
    rmSync(p.dir, { recursive: true });
    await w.left.sample();
    w.later(60);
    const [found] = (await w.find()).filter((f) => f.go);
    expect(found?.args.pid).toBe(p.pid);
    bad = true;
    expect((await w.find()).filter((f) => f.go)).toEqual([]);
    await w.left.end(w.settings, 'process', found?.args ?? {}).catch(() => undefined);
    expect(await lives(p)).toBe(true);
  });

  test('a folder is held or not only when all of ours could be read', async () => {
    const w = world();
    const p = await w.plant('loop', LOOP);
    const free = join(w.root, 'nobody');
    expect([(await heldNow())(p.dir), (await heldNow())(free)]).toEqual([true, false]);
    const link = async (at: string): Promise<string> => {
      if (at.startsWith(`/proc/${p.pid}/`)) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
      return PROC.link(at);
    };
    expect((await heldNow({ ...PROC, link }))(free)).toBe('unknown');
    // on a busy machine one of ours ends in nearly every look: it says "not allowed", and there is nothing left of it to hold a folder
    const status = await PROC.text(`/proc/${p.pid}/status`);
    const ending = (text: string) => ({
      ...PROC,
      list: (at: string): string[] => {
        if (at.startsWith(`/proc/${p.pid}/`)) throw Object.assign(new Error('not allowed'), { code: 'EACCES' });
        return PROC.list(at);
      },
      text: async (at: string): Promise<string> => (at === `/proc/${p.pid}/status` ? text : PROC.text(at)),
    });
    expect((await heldNow(ending(status.replace(/^Vm.*\n/gm, ''))))(free)).toBe(false);
    // one that starts cannot be read for a moment: it is read again, and then it does hold its folder
    let tries = 0;
    const starting = { ...PROC, list: (at: string): string[] => (at.startsWith(`/proc/${p.pid}/`) && tries++ < 2 ? ending(status).list(at) : PROC.list(at)), link: async (at: string): Promise<string> => (at.startsWith(`/proc/${p.pid}/`) && tries < 2 ? Promise.reject(Object.assign(new Error('not allowed'), { code: 'EACCES' })) : PROC.link(at)) };
    const held = await heldNow(starting);
    expect([held(p.dir), held(free), tries]).toEqual([true, false, 3]);
    // it lives and cannot be read, or its status cannot be read either
    expect((await heldNow(ending(status)))(free)).toBe('unknown');
    expect((await heldNow(ending('')))(free)).toBe('unknown');
  });

  test('the one that ends looks again: another process with the same number, and one that is no leftover, stay', async () => {
    const w = world();
    const p = await w.plant('fine', LOOP);
    const start = (await procStart(p.pid))?.start;
    await expect(w.left.end(w.settings, 'process', { pid: p.pid, start, rule: 'gone' })).rejects.toThrow(/stays/);
    expect(await w.left.end(w.settings, 'process', { pid: p.pid, start: '1', rule: 'gone' })).toEqual({ n: 0 });
    await expect(w.left.end(w.settings, 'process', { pid: 1, start, rule: 'gone' })).rejects.toThrow(/not a process/);
    expect(await lives(p)).toBe(true);
  });

  test('previews of an agent: one nobody opened for a day ends, a used one, one of a person and an unknown server stay', async () => {
    // what an earlier client leaves for a minute when a new server then gets the port it had: it is no visitor
    let left = '';
    const w = world({ files: { text: async (p: string) => (await PROC.text(p)) + (p === '/proc/net/tcp' ? left : '') } });
    const AI = { CLAUDECODE: '1' };
    const server = (file: string): string => `echo "require(\\"http\\").createServer((q,r)=>r.end()).listen(0,function(){require(\\"fs\\").writeFileSync(\\"port\\",String(this.address().port))})" > ${file}; exec node ${file}`;
    const [idle, used, person, other] = [await w.plant('idle', server('preview.cjs'), { env: AI }), await w.plant('used', server('preview.cjs'), { env: AI }), await w.plant('person', server('preview.cjs')), await w.plant('other', server('thing.cjs'), { env: AI })];
    for (const x of [idle, used, person, other]) await waitFor(() => existsSync(join(x.dir, 'port')) && readFileSync(join(x.dir, 'port'), 'utf8') !== '', 'a port');
    const hex = Number(readFileSync(join(idle.dir, 'port'), 'utf8')).toString(16).toUpperCase().padStart(4, '0');
    left = `   0: 0100007F:0050 0100007F:${hex} 06 00000000:00000000 03:00000000 00000000     0        0 0\n`;
    await w.left.sample();
    // a look now and then, else the hole may have hidden a visitor
    for (let i = 0; i < 149; i++) {
      w.later(9.9);
      await w.left.sample();
    }
    await new Promise<void>((done) => get({ port: Number(readFileSync(join(used.dir, 'port'), 'utf8')), agent: false }, (r) => r.resume().on('end', done)));
    await w.left.sample();
    const found = await w.find();
    expect(found.map((f) => [f.go, f.why])).toEqual(expect.arrayContaining([[true, 'preview server, nobody connected for 24 h'], [false, 'nobody connected for 24 h, not a known preview server']]));
    expect(found).toHaveLength(2);
    expect(await w.end()).toEqual(['process 1']);
    expect(await Promise.all([idle, used, person, other].map(lives))).toEqual([false, true, true, true]);
    // hours without a look: nothing is known to be idle
    w.later(3000);
    expect(await w.find()).toEqual([]);
  });
});

test('a waiting loop ends after its session did; one of a running session, one that does more than wait and one without a list of sessions stay', { timeout: SPAWN_TIMEOUT }, async () => {
  const w = world();
  const sessions = join(w.root, 'sessions');
  mkdirSync(sessions);
  writeFileSync(join(sessions, '1.json'), JSON.stringify({ sessionId: 'runs' }));
  const by = (id: string) => ({ env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: id } });
  // the second command keeps the shell from becoming the sleep
  const loop = 'while :; do sleep 600; done';
  const [done, live, unknown, works] = [await w.plant('done', loop, by('ended')), await w.plant('live', loop, by('runs')), await w.plant('unknown', loop), await w.plant('works', 'node -e "setTimeout(()=>{},600000)"; true', by('ended'))];
  // any other process of ours may end between the list and the read
  const statOf = (pid: number): string => {
    try {
      return readFileSync(`/proc/${pid}/stat`, 'utf8');
    } catch {
      return '';
    }
  };
  const child = async (p: { pid: number }, name: string): Promise<void> => waitFor(async () => (await ownPids()).some((x) => statOf(x).includes(`(${name}) S ${p.pid} `)), name);
  await child(done, 'sleep');
  expect(await w.end()).toEqual([]);
  w.settings.scratch = { root: join(w.root, 'scratch'), sessions };
  expect(await w.find()).toEqual([]);
  w.later(21);
  const found = await w.find();
  expect(found.map((f) => [f.args.pid, f.go, f.why])).toEqual(expect.arrayContaining([[done.pid, true, 'a waiting loop, its session ended'], [works.pid, false, 'its session ended, it does more than wait']]));
  expect(found).toHaveLength(2);
  expect(await w.end()).toEqual(['process 1']);
  expect(await Promise.all([done, live, unknown, works].map(lives))).toEqual([false, true, true, true]);
});

test('test databases: one without a session for two days is stopped by its id and never removed; a used one is not', async () => {
  const id = (c: string): string => c.repeat(64);
  const sessions: Record<string, number> = { [id('a')]: 5, [id('b')]: 5 };
  const box = (c: string, Name: string, more = {}) => ({ Id: id(c), Name, State: { Running: true, StartedAt: 't' }, Config: { Image: 'postgres:17', Env: ['POSTGRES_USER=u'] }, HostConfig: { RestartPolicy: { Name: 'no' } }, Mounts: [], ...more });
  const boxes = [box('a', '/test-pg'), box('b', '/req-9-pg'), box('c', '/standing-pg', { HostConfig: { RestartPolicy: { Name: 'always' } } }), box('d', '/test-mem', { HostConfig: { AutoRemove: true, RestartPolicy: { Name: 'no' } } })];
  const w = world({
    docker: async (_, a) => {
      const ok = (out: string) => ({ exit: 0, out, err: '' });
      if (a[0] === 'ps') return ok(boxes.map((b) => b.Id).join('\n'));
      if (a[0] === 'inspect') return ok(JSON.stringify(boxes.filter((b) => a.includes(b.Id))));
      return a[0] === 'exec' ? ok(`${(sessions[a[1] as string] = (sessions[a[1] as string] ?? 0) + 1)} 0\n`) : ok('');
    },
  });
  expect(await w.find()).toEqual([]);
  w.later(2900);
  sessions[id('b')] = 40; // somebody else was there
  expect((await w.find()).map((f) => [f.name, f.go])).toEqual([['test-pg', true], ['test-mem', false]]);
  expect(await w.end()).toEqual(['container 1']);
  expect(w.called.filter((c) => c[1] === 'stop' || c[1] === 'rm')).toEqual([['docker', 'stop', '--time', '30', id('a')]]);
  expect(w.called.some((c) => c[1] === 'exec' && c[2] === id('c'))).toBe(false);
});

describe('the rules alone', () => {
  const proc = (pid: number, ppid: number, more: Partial<Proc> = {}): Proc => ({ pid, start: '1', ppid, command: 'x', preview: false, cwd: '/tmp/x', gone: true, gone_min: 60, path_back: false, tty: false, ci: false, ai: false, listens: [], ...more });
  const say = (...ps: Proc[]) => procVerdicts(ps, { self: 999, live: [] }).map((r) => [r.proc.pid, r.v.go, r.v.why]);
  test('a removed folder ends the whole task from the top, or none of it', () => {
    expect(say(proc(5, 4), proc(4, 1), proc(1, 0, { gone: false, role: 'init' })).map((r) => r.slice(0, 2))).toEqual([[4, true], [5, true]]);
    expect(say(proc(5, 4), proc(4, 1), proc(6, 4, { gone: false }), proc(1, 0, { gone: false, role: 'init' })).every((r) => r[1] === false)).toBe(true);
    expect(say(proc(5, 4), proc(6, 5, { gone: false, role: 'database' }))[0]?.[1]).toBe(false);
    expect(say(proc(5, 999), proc(999, 1, { gone: false }))).toEqual([[5, false, 'belongs to Tiller']]);
    expect(say(proc(5, 1, { unit: 'other.service' }))).toEqual([[5, false, 'a service']]);
    expect(say(proc(5, 1, { listens: [{ port: 1, idle_min: 'unknown' }] }))).toEqual([[5, false, 'somebody is connected']]);
    // somebody uses a part of it, or a part of it or what it runs under could not be read
    expect(say(proc(5, 4, { listens: [{ port: 1, idle_min: 1 }] }), proc(4, 1)).some((r) => r[1])).toBe(false);
    expect(say(proc(5, 4, { unread: 'fd of 5' }), proc(4, 1))).toEqual([[4, false, 'could not be read below it: fd of 5'], [5, false, 'could not be read: fd of 5']]);
    expect(say(proc(5, 4), proc(4, 1, { gone: false, unread: 'environ of 4' }))).toEqual([[5, false, 'could not be read: environ of 4']]);
    expect(say(proc(5, 1), proc(1, 0, { gone: false, role: 'init', unread: 'environ of 1' }))[0]?.[1]).toBe(true);
  });
  test('programs are known by name, also behind an interpreter; a command is written down without what could be a key', () => {
    expect([roleOf(['node', '/x/bin/claude']), roleOf(['postgres: writer']), roleOf(['/usr/lib/systemd/systemd']), roleOf(['node', 'server.js'])]).toEqual(['session', 'database', 'init', undefined]);
    expect([isPreview(['python3', '-m', 'http.server']), isPreview(['node', '/x/node_modules/.bin/vite']), isPreview(['node', 'vite', 'build']), isPreview(['node', 'api.js'])]).toEqual([true, true, false, false]);
    // what the shims of a package manager really start
    for (const file of ['/x/node_modules/.bin/../vite/bin/vite.js', '/x/node_modules/.pnpm/vite@8/node_modules/vite/bin/vite.js', '/x/node_modules/serve/build/main.js', '/x/node_modules/sirv-cli/bin.js', '/x/node_modules/live-server/live-server.js', '/x/node_modules/browser-sync/dist/bin.js']) expect(isPreview(['node', file]), file).toBe(true);
    expect([isPreview(['node', '/x/node_modules/vite/bin/vite.js', 'build']), isPreview(['node', '/x/api/build/main.js']), isPreview(['node', '/x/tool/bin.js'])]).toEqual([false, false, false]);
    expect(shortCommand(['/usr/bin/node','--token', 'abc', 'A=1', '/a/b/server.js', '-p', '80', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'])).toBe('node server.js -p 80');
    expect(shortCommand(['bash', '-c', 'echo secret'])).toBe('bash');
  });
  test('a database is stopped only when it is idle, made for a test and keeps its data', () => {
    const c: Container = { id: 'x', name: 'req206-pg', restart: 'no', managed: false, volatile: false, named_volume: false, idle_min: 3000 };
    expect(containerVerdict(c).go).toBe(true);
    for (const x of [{ restart: 'always' }, { managed: true }, { volatile: true }, { named_volume: true }, { idle_min: 100 }, { idle_min: 'unknown' as const }, { name: 'shop-db' }]) expect(containerVerdict({ ...c, ...x }).go, JSON.stringify(x)).toBe(false);
  });
});
