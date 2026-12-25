// Sites, machines, services and the tools' own files: what is made of their answers.
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import { heavySlots, inodes, mountOf, parseLinux,parseReport, parseWindows, realMounts } from './machines.ts';
import { askCodexQuota } from './read.ts';
import { type Ask, NoAnswer, Source } from './net.ts';
import { serviceJobs } from './services.ts';
import { OutsideSettings } from './settings.ts';
import { easEvents, parseHealth, readSite, UptimeRobot } from './sites.ts';
import { claudeQuota, codexQuota, Usage } from './usage.ts';

const sha = (c: string): string => c.repeat(40);

describe('sites', () => {
  test('a health answer: what it does not name stays out', () => {
    expect(parseHealth(200, JSON.stringify({ version: sha('a'), db: 'ok', services: { mail: { ok: false } }, ai: 7 }))).toEqual({ ok: true, status: 200, sha: sha('a'), extra: { db: true, mail: false } });
    expect(parseHealth(200, '{"status":"down"}').ok).toBe(false);
    expect(parseHealth(503, '<html>')).toEqual({ ok: false, status: 503, extra: {} });
  });
  const probe = { env: 'production', url: 'https://x.test/health', role: 'production' as const, monitor: 'prod' };
  const robot = (status: number | undefined): UptimeRobot =>
    new UptimeRobot(new Source({ send: async () => (status === undefined ? Promise.reject(new NoAnswer('x')) : { status: 200, headers: {}, body: JSON.stringify({ stat: 'ok', monitors: [{ id: 1, friendly_name: 'prod', status }] }) }) }), () => 'k');
  const dead = (): Promise<never> => Promise.reject(new NoAnswer('ETIMEDOUT'));
  test('no answer is not "down", unless UptimeRobot says so too', async () => {
    for (const r of [undefined, robot(2), robot(1), robot(undefined)]) await expect(readSite(probe, 'acme/web', r, dead)).rejects.toBeInstanceOf(NoAnswer);
    expect(await readSite(probe, 'acme/web', robot(9), dead)).toMatchObject([{ ref: 'site:production', data: { ok: false, value: { witness: 'uptimerobot' } } }]);
  });
  test('an answer that says bad is bad, and names no build', async () => {
    const say = (status: number) => async () => ({ status, headers: {}, body: JSON.stringify({ version: sha('a') }) });
    expect(await readSite(probe, 'acme/web', undefined, say(503))).toMatchObject([{ data: { ok: false } }]);
    expect(await readSite(probe, 'acme/web', undefined, say(200))).toMatchObject([{ data: { ok: true } }, { kind: 'build', ref: 'production', data: { repo: 'acme/web', sha: sha('a') } }]);
  });
  test('the newest finished build of each road to a phone', () => {
    const b = (id: string, at: string, more = {}) => ({ id, status: 'FINISHED', platform: 'IOS', gitCommitHash: sha(id), completedAt: at, ...more });
    const got = easEvents([b('c', '3', { status: 'ERRORED' }), b('a', '1'), b('b', '2'), b('d', '0', { platform: 'ANDROID', distribution: 'INTERNAL' })], 'acme/phone');
    expect(got).toMatchObject([{ ref: 'phone-cloud', data: { sha: sha('b') } }, { ref: 'phone-internal', data: { sha: sha('d') } }, { ref: 'eas:latest', data: { value: { status: 'ERRORED', platform: 'ios' } } }]);
  });
});

describe('machines', () => {
  const linux = (idle: number, total: number): string => ['1.50 1 1 1/9 9\n3600.5 1', `cpu ${total - idle} 0 0 ${idle} 0 0 0 0`, 'MemTotal: 1048576 kB\nMemAvailable: 524288 kB', '8', 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 1048576 600000 400000 60% /'].join('@@');
  test('linux: the processor needs two looks', () => {
    const first = parseLinux(linux(50, 100));
    expect(first.numbers).toEqual({ load1: 1.5, uptime_s: 3600, mem_total_gb: 1, mem_avail_gb: 0.5, mem_used_pct: 50, cores: 8, 'disk:/:used_pct': 60, 'disk:/:size_gb': 1 });
    expect(parseLinux(linux(75, 200), first.ticks).numbers.cpu_pct).toBe(75);
    expect(() => parseLinux('bash: not found')).toThrow('bad_output');
  });
  test('windows: noise is skipped, no memory is no reading', () => {
    expect(parseWindows('#< CLIXML\r\ncpu 12\r\ncores 8\r\nmem 1048576 262144\r\nup 60\r\ndisk C: 1073741824 536870912\r\n')).toEqual({ cpu_pct: 12, cores: 8, mem_total_gb: 1, mem_avail_gb: 0.25, mem_used_pct: 75, uptime_s: 60, 'disk:C::used_pct': 50, 'disk:C::size_gb': 1 });
    expect(() => parseWindows('cpu 12')).toThrow('bad_output');
  });
  test('a report of its own, with the containers that are not up by name', () => {
    const got = parseReport(JSON.stringify({ mem_used_pct: 40, disks: [{ mount: '/', used_pct: 75, free_gb: 10 }, { mount: '$(x)', used_pct: 1, free_gb: 1 }], containers: [{ group: 'prod', name: 'app', status: 'up' }, { group: 'prod', name: 'db', status: 'up', health: 'unhealthy' }, { group: 'test', up: 2, total: 3 }] }));
    expect(got).toEqual({ mem_used_pct: 40, 'disk:/:used_pct': 75, 'disk:/:size_gb': 40, 'containers:prod:up': 1, 'containers:prod:total': 2, 'containers:prod:down:db': 1, 'containers:test:up': 2, 'containers:test:total': 3 });
    // the rows of `machine-containers.sh`: `ok` decides, so a job that ended well is up
    const rows = [{ name: 'app', state: 'running', health: 'healthy', ok: true }, { name: 'job', state: 'exited', health: 'none', ok: true }, { name: 'db', state: 'running', health: 'unhealthy', ok: false }];
    expect(parseReport(JSON.stringify({ mem_used_pct: 40, containers: rows }))).toEqual({ mem_used_pct: 40, 'containers:docker:up': 2, 'containers:docker:total': 3, 'containers:docker:down:db': 1 });
    expect([parseReport('ok'), parseReport('{}'), parseReport('null')]).toEqual([undefined, undefined, undefined]);
  });
  test('mounts worth a bar', () => {
    expect(realMounts(['/dev/a / ext4 rw', '/dev/a /again ext4 rw', '/dev/b /img ext4 ro', 'C: /mnt/c 9p rw', 'none /mnt/wsl ext4 rw', 'proc /proc proc rw', '/dev/c /my\\040disk xfs rw'].join('\n'))).toEqual(['/', '/mnt/c', '/my disk']);
  });
  test('the disk a folder of ours lies on is found also where no bar was made for it, with its file numbers', () => {
    const mounts = ['/dev/a / ext4 rw', 'none /mnt/wsl tmpfs rw', '/dev/b /mnt/wsl/fast ext4 rw'].join('\n');
    expect([mountOf(mounts, '/mnt/wsl/fast/trees'), mountOf(mounts, '/mnt/wsl/faster'), mountOf(mounts, '/home/a')]).toEqual(['/mnt/wsl/fast', '/mnt/wsl', '/']);
    expect([inodes('/x', 1000, 200), inodes('/x', 0, 0)]).toEqual([{ 'disk:/x:inodes_pct': 80 }, {}]);
  });
  test('the slots on other computers are read from the list of them and their slot files', () => {
    const state = makeTemp('heavy-far');
    const [dir, away, config] = [join(state, 'slots'), join(state, 'remote'), join(state, 'machines')];
    mkdirSync(dir);
    mkdirSync(away);
    writeFileSync(join(dir, 'slot.1.lock'), '');
    writeFileSync(config, '# name ssh slots\nci-2 box 2\nw0 box 0\n');
    writeFileSync(join(away, 'ci-2.2.meta'), `pid=${process.pid}\nstart=5\n`);
    writeFileSync(join(away, 'ci-2.1.meta'), 'pid=999999999\n');
    expect(heavySlots(dir, join(state, 'none'), config)).toEqual({ heavy_used: 0, heavy_total: 1, 'heavy_far:ci-2:total': 2, 'heavy_far_job:ci-2:2:unknown:-': 5 });
  });
  test('a slot of a dead process is free; without a process list the queue is unknown', () => {
    const dir = makeTemp('heavy');
    const put = (name: string, text = ''): void => writeFileSync(join(dir, name), text);
    for (const [n, t] of [['slot.1.lock', ''], ['slot.2.lock', ''], ['slot.1.meta', `pid=${process.pid}\n`], ['slot.2.meta', 'pid=999999999\n']] as const) put(n, t);
    // a slot whose job cannot be read is in use all the same
    expect(heavySlots(dir, join(dir, 'none'))).toEqual({ heavy_used: 1, heavy_total: 2, 'heavy_job:1:unknown:-': 0 });
    expect(heavySlots(join(dir, 'none'))).toEqual({});
  });
});

describe('services', () => {
  const read = async (kind: string, answer: (a: Ask) => unknown, more = {}): Promise<{ metrics: { key: string; value: unknown; state?: string }[] }> => {
    process.env.TEST_KEY = 'secret-value';
    const vars = Object.fromEntries(['key', 'key_id', 'sid', 'secret', 'account'].map((r) => [r, 'TEST_KEY']));
    const o = OutsideSettings.parse({ services: [{ id: 's', kind, vars, ...more }] });
    const [job] = serviceJobs(o, undefined, async (a) => ({ status: 200, headers: {}, body: JSON.stringify(answer(a)) }));
    const events = await (job as { read: () => Promise<EventIn[]> }).read();
    expect(JSON.stringify(events)).not.toContain('secret-value');
    return ((events[0] as EventIn).data as { value: never }).value;
  };
  test('an empty wallet beside a full one is no shortage', async () => {
    const infos = [{ currency: 'USD', total_balance: '5.5' }, { currency: 'CNY', total_balance: '0' }];
    expect((await read('deepseek', () => ({ is_available: true, balance_infos: infos }))).metrics).toMatchObject([{ key: 'balance:USD', value: 5.5 }]);
    expect((await read('deepseek', () => ({ is_available: false, balance_infos: [infos[1]] }))).metrics).toMatchObject([{ value: 0, state: 'error' }]);
  });
  test('mails of this month over pages, until an older one comes', async () => {
    const now = new Date().toISOString();
    let page = 0;
    const got = await read('resend', () => (page++ ? { has_more: true, data: [{ id: 'b', created_at: now }, { id: 'c', created_at: '2020-01-01 00:00:00+00' }] } : { has_more: true, data: [{ id: 'a', created_at: now }] }), { quota_limit: 100 });
    expect(got.metrics).toMatchObject([{ key: 'sent_month', value: 2, limit: 100 }, { key: 'sent_today', value: 2 }]);
    expect(page).toBe(2);
  });
  test('the bucket of the key, and its newest file', async () => {
    const got = await read('b2', (a) => (a.url.includes('authorize') ? { authorizationToken: 't', apiInfo: { storageApi: { apiUrl: 'https://b2.test', bucketId: 'b' } } } : a.url.includes('startFileName') ? { files: [{ action: 'upload', contentLength: 5, uploadTimestamp: 9 }] } : { files: [{ action: 'upload', contentLength: 3, uploadTimestamp: 7 }, { action: 'hide' }], nextFileName: 'n' }));
    expect(got.metrics.map((m) => m.value)).toEqual([8, 2, 9]);
  });
  test('an answer of another shape is an error, not a zero', async () => {
    await expect(read('twilio', () => ({ balance: 'n/a' }))).rejects.toThrow('bad_answer');
    await expect(read('healthchecks', () => ({}))).rejects.toThrow('bad_answer');
  });
});

describe('what the AI tools used', () => {
  const row = (id: string, at: string, output: number, more = {}): string =>
    `${JSON.stringify({ type: 'assistant', sessionId: 's', cwd: '/w/a', version: '2.1.0', timestamp: at, message: { id, model: 'claude-opus-x', usage: { input_tokens: 1000, output_tokens: output, cache_read_input_tokens: 10_000 } }, ...more })}\n`;
  function setup() {
    const dir = makeTemp('usage');
    mkdirSync(join(dir, 'p', '0'.repeat(8) + '-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'subagents'), { recursive: true });
    let now = Date.parse('2026-05-20T12:05:00.000Z');
    const make = (since = ''): Usage => new Usage({ home: dir, since, prefixes: ['/w'], tools: ['claude-code'], roots: { 'claude-code': dir, codex: '' }, now: () => now });
    return { dir, make, at: (t: string) => (now = Date.parse(t)), file: join(dir, 'p', 'main.jsonl') };
  }
  const used = (events: EventIn[], src: boolean) => events.flatMap((e) => (e.kind === 'usage' && !!e.src === src ? [{ ref: e.ref, at: e.at?.slice(11, 16), calls: e.data.calls, output: e.data.output, usd: e.data.usd }] : []));

  test('rows of one call count once with the largest numbers; ten minutes go to the log when they are over', async () => {
    const s = setup();
    const u = s.make();
    writeFileSync(s.file, row('m1', '2026-05-20T12:03:10.000Z', 10) + row('m1', '2026-05-20T12:03:12.000Z', 100) + 'not json "assistant" "sessionId"\n' + row('m2', '2026-05-20T12:04:00.000Z', 100, { cwd: '/elsewhere' }) + row('m3', '2026-05-20T12:04:00.000Z', 7).slice(0, 40));
    // 1000 in, 10,000 from the cache, 100 out
    expect(used(await u.read(), false)).toEqual([{ ref: 'claude-code:main', at: '12:03', calls: 1, output: 100, usd: 0.0125 }]);
    appendFileSync(s.file, row('m3', '2026-05-20T12:04:00.000Z', 7).slice(40));
    s.at('2026-05-20T12:13:00.000Z');
    expect(used(await u.read(), true)).toEqual([{ ref: 'claude-code:main', at: '12:00', calls: 2, output: 107, usd: 0.022675 }]);
    expect(used(await u.read(), true)).toEqual([]);
    // a row that comes late is not lost, and not counted twice
    appendFileSync(s.file, row('m4', '2026-05-20T12:09:00.000Z', 1));
    const late = await u.read();
    expect(used(late, true)).toMatchObject([{ at: '12:00', calls: 1, output: 1 }]);
    expect(late.find((e) => e.src)?.src).toMatch(/:1$/);
  });
  test('it goes on where it was after a restart; without its file the same rows give the same `src`', async () => {
    const s = setup();
    writeFileSync(s.file, row('m1', '2026-05-20T11:43:10.000Z', 10));
    const first = s.make();
    const src = (await first.read()).find((e) => e.src)?.src;
    await first.read();
    s.at('2026-05-20T12:07:00.000Z');
    await first.read();
    expect(used(await s.make().read(), true)).toEqual([]);
    writeFileSync(join(s.dir, 'usage-read.json'), '');
    expect((await s.make('2026-05-20T11:40:00.000Z').read()).find((e) => e.src)?.src).toBe(src);
  });
  test('each session is told once with the folder it was first seen in, also after a restart', async () => {
    const s = setup();
    const told = (events: EventIn[]) => events.flatMap((e) => (e.kind === 'session' ? [{ ref: e.ref, at: e.at, ...e.data }] : []));
    writeFileSync(s.file, row('m0', '2026-05-20T12:02:00.000Z', 1, { cwd: '/elsewhere' }) + row('m1', '2026-05-20T12:03:10.000Z', 10) + row('m2', '2026-05-20T12:04:00.000Z', 10, { cwd: '/w/b' }));
    writeFileSync(join(s.dir, 'p', '0'.repeat(8) + '-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'subagents', 'agent-x1.jsonl'), row('m3', '2026-05-20T12:04:00.000Z', 1));
    const u = s.make();
    const got = told(await u.read()).sort((a, b) => String(b.ref).localeCompare(String(a.ref)));
    expect(got).toEqual([
      { ref: 'claude-code:main', at: '2026-05-20T12:03:10.000Z', tool: 'claude-code', cwd: '/w/a' },
      { ref: 'claude-code:00000000-aaaa-aaaa-aaaa-aaaaaaaaaaaa/x1', at: '2026-05-20T12:04:00.000Z', tool: 'claude-code', cwd: '/w/a' },
    ]);
    s.at('2026-05-20T12:07:00.000Z');
    await u.read();
    s.at('2026-05-20T12:09:00.000Z');
    await u.read();
    appendFileSync(s.file, row('m4', '2026-05-20T12:08:00.000Z', 1));
    expect(told(await u.read())).toEqual([]);
    expect(told(await s.make().read())).toEqual([]);
  });
  test('small looks tell what one look tells, also over a restart half way (REQ-722)', async () => {
    const s = setup();
    for (const [n, min] of [['1', '01'], ['2', '02'], ['3', '03']] as const) {
      const file = join(s.dir, 'p', `f${n}.jsonl`);
      writeFileSync(file, row(`m${n}`, `2026-05-20T11:${min}:00.000Z`, 10));
      const changed = Date.parse(`2026-05-20T11:${min}:00.000Z`) / 1000;
      utimesSync(file, changed, changed);
    }
    const small = (since: string): Usage => new Usage({ home: s.dir, since, atOnce: 1, prefixes: ['/w'], tools: ['claude-code'], roots: { 'claude-code': s.dir, codex: '' }, now: () => Date.parse('2026-05-20T12:05:00.000Z') });
    const first = small('');
    const before = await first.read();
    expect(used(before, true).map((e) => e.ref)).toEqual(['claude-code:f3']);
    expect(first.behind).toBe(true);
    // the log has rows of 11:00 now, and the two older files are still to be read
    const again = small('2026-05-20T11:50:00.000Z');
    const got: EventIn[] = [];
    do got.push(...(await again.read()));
    while (again.behind);
    expect(used(got, true).map((e) => e.ref).sort()).toEqual(['claude-code:f1', 'claude-code:f2', 'claude-code:f3']);
    // the newest is read again, since its place was not saved yet, and told under the same name, which the log takes once
    const srcs = (events: EventIn[]) => events.flatMap((e) => (e.src && e.ref === 'claude-code:f3' ? [e.src] : []));
    expect(srcs(got)).toEqual(srcs(before));
  });
  test('an agent that says in its own file that it has finished is told once, and again when it goes on', async () => {
    const s = setup();
    const sub = join(s.dir, 'p', '0'.repeat(8) + '-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'subagents');
    writeFileSync(join(sub, 'agent-x1.jsonl'), row('m1', '2026-05-20T12:04:00.000Z', 1));
    const meta = (finished: boolean, sec: number): void => {
      writeFileSync(join(sub, 'agent-x1.meta.json'), JSON.stringify(finished ? { finished } : {}));
      utimesSync(join(sub, 'agent-x1.meta.json'), sec, sec);
    };
    // the files are as old as the test's clock says
    utimesSync(join(sub, 'agent-x1.jsonl'), Date.parse('2026-05-20T12:04:00.000Z') / 1000, Date.parse('2026-05-20T12:04:00.000Z') / 1000);
    const u = s.make();
    const told = async () => (await u.read()).flatMap((e) => (e.kind === 'reading' && e.ref?.startsWith('finished:') ? [[e.ref, e.data.value.finished]] : []));
    const ref = 'finished:claude-code:00000000-aaaa-aaaa-aaaa-aaaaaaaaaaaa/x1';
    meta(false, 1);
    expect(await told()).toEqual([]);
    meta(true, 2);
    expect(await told()).toEqual([[ref, true]]);
    expect(await told()).toEqual([]);
    meta(false, 3);
    expect(await told()).toEqual([[ref, false]]);
  });
  test('Codex: input without what came from the cache, only our folders, and the plan from any session', async () => {
    const dir = makeTemp('codex');
    mkdirSync(join(dir, '2026/05/20'), { recursive: true });
    const file = (id: string, cwd: string, used: number, min: string): void => {
      const rows: [string, object][] = [
        ['session_meta', { id, cwd }], ['turn_context', { model: 'big' }],
        ['token_usage_record', { response_id: 'r1', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 10 } }],
        ['event_msg', { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: 1_780_000_000 }, secondary: null } }],
      ];
      writeFileSync(join(dir, `2026/05/20/rollout-${id}.jsonl`), rows.map(([type, payload]) => `${JSON.stringify({ timestamp: `2026-05-20T12:${min}:00.000Z`, type, payload })}\n`).join(''));
    };
    file('a', '/w/a', 20, '01');
    file('b', '/elsewhere', 30, '02');
    const got = await new Usage({ home: dir, since: '', prefixes: ['/w'], tools: ['codex'], roots: { 'claude-code': '', codex: dir }, now: () => Date.parse('2026-05-20T12:05:00.000Z') }).read();
    expect(got.filter((e) => e.kind === 'usage')).toMatchObject([{ ref: 'codex:a', data: { tool: 'codex', model: 'big', input: 600, cache_read: 400, output: 10, usd: 0.0009 } }]);
    expect(got.filter((e) => e.kind === 'session')).toMatchObject([{ ref: 'codex:a', data: { tool: 'codex', cwd: '/w/a' } }]);
    expect(got.filter((e) => e.ref?.startsWith('quota:'))).toMatchObject([{ ref: 'quota:codex:5h', data: { value: { remaining_pct: 70 } } }]);
  });
  test('an agent belongs to the card its task name begins with', async () => {
    const s = setup();
    const of = join(s.dir, 'p', '0'.repeat(8) + '-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'subagents', 'agent-a1');
    writeFileSync(`${of}.meta.json`, JSON.stringify({ description: 'REQ-7 look at it' }));
    writeFileSync(`${of}.jsonl`, row('m1', '2026-05-20T12:03:10.000Z', 10));
    expect((await s.make().read()).filter((e) => e.kind === 'link')).toMatchObject([{ card: 'REQ-7' }]);
  });
  test('a format it does not know is not guessed', async () => {
    const s = setup();
    writeFileSync(s.file, row('m1', '2026-05-20T12:03:10.000Z', 10, { version: '3.0.0' }));
    expect(await s.make().read()).toEqual([{ kind: 'reading', ref: 'agents:claude-code', data: { ok: false, value: {}, error: 'parser_failed' } }]);
  });
  test('the quota file: a window the plan does not have is left out', () => {
    const got = claudeQuota(JSON.stringify({ at: 1_800_000_000_000, week: 23.4, week_resets_at: '2027-01-20T00:00:00Z', models: [{ name: 'Fable', week: 97 }] }));
    expect(got.events.map((e) => [e.ref, (e.data as { value: { remaining_pct: number } }).value.remaining_pct])).toEqual([['quota:claude-code:week', 76.6], ['quota:claude-code:week:Fable', 3]]);
    expect(() => claudeQuota('{"at":1}')).toThrow('bad_answer');
  });
});

test('the limits codex tells of itself are read by their windows', () => {
  const got = codexQuota({ limitId: 'codex', primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 21, windowDurationMins: 10_080 }, planType: 'plus' }, 1_800_000_000_000);
  expect(got.map((e) => (e.data as { value: { window: string; remaining_pct: number } }).value)).toMatchObject([{ window: '5h', remaining_pct: 100 }, { window: 'week', remaining_pct: 79 }]);
});

test('a codex that ends without an answer is one refusal, at once', { timeout: SPAWN_TIMEOUT }, async () => {
  await expect(askCodexQuota('/bin/false')).rejects.toThrow('no answer');
});
