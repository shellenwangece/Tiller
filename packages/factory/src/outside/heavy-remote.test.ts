// `scripts/heavy` sending work to another computer (REQ-687). `ssh` and `docker` are fakes: the "other computer" is a
// folder, its container runs the command right there. `rsync`, `git` and `flock` are real.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { waitFor } from '../../../../tools/test-setup/wait.ts';

const REPO = join(import.meta.dirname, '../../../..');
const HEAVY = join(REPO, 'scripts/heavy');

const put = (file: string, text: string, mode = 0o644): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
};
const read = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');

const holders: ChildProcess[] = [];
afterEach(() => {
  for (const c of holders.splice(0)) process.kill(-(c.pid as number), 'SIGKILL');
});

async function world(files: Record<string, string> = {}, config = 'w1 me@w1 1\n') {
  const root = makeTemp('remote-');
  const tree = join(root, 'tree');
  const away = join(root, 'away');
  const bin = join(root, 'bin');
  mkdirSync(away);
  const all = { 'package.json': '{}', 'package-lock.json': '{}', '.gitignore': '.env\nnode_modules\n', 'src/a.ts': 'code', ...files };
  for (const [name, text] of Object.entries(all)) put(join(tree, name), text);
  spawnSync('git', ['init', '-q', tree]);
  // ssh: notes the call and runs it in the folder that stands for the other computer
  put(join(bin, 'ssh'), `#!/bin/bash
while [ "$1" = -o ]; do shift 2; done
if [ "$1" = -l ]; then shift 2; fi
echo "$*" >> '${root}/ssh.log'
[ -e '${root}/down' ] && exit 255
shift
cd '${away}' && HOME='${away}' PATH='${bin}':"$PATH" exec bash -c "$*"
`, 0o755);
  // docker: has the image unless told not to; `run` executes the container's command in the mounted folder
  put(join(bin, 'docker'), `#!/bin/bash
echo "$*" >> '${root}/docker.log'
case "$1" in
  image) [ ! -e '${root}/no-image' ]; exit ;;
  rm) exit 0 ;;
esac
shift
while [[ "$1" == -* ]]; do
  case "$1" in
    --rm|-i) shift ;;
    -v) [[ "$2" == *:/work ]] && work=\${2%:/work}; shift 2 ;;
    -w) sub=\${2#/work}; shift 2 ;;
    *) shift 2 ;;
  esac
done
shift
cd "$work$sub" || exit 125
if [ "$1 $2" = 'bash -s' ]; then cat >/dev/null; [ ! -e '${root}/no-install' ]; exit; fi
[ -e '${root}/oom' ] && exit 137
shift 4
[ -e '${root}/hang' ] && { echo started; exec sleep 600; }
echo "there: $*"
echo "oops there" >&2
find . -type f | sort
[ -e '${root}/red' ] && exit 3
exit 0
`, 0o755);
  // what stands for the work: says where it ran
  for (const name of ['vitest', 'tsc', 'npm', 'pnpm', 'npx', 'playwright']) put(join(bin, name), `#!/bin/sh\necho "here: ${name} $*"\n`, 0o755);
  put(join(root, 'meminfo'), 'MemAvailable: 99999999 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  put(join(root, 'machines'), config);
  const env: NodeJS.ProcessEnv = {
    ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: root, HEAVY_HELD: '', HEAVY_STATE_DIR: join(root, 'state'),
    HEAVY_REMOTE_CONFIG: join(root, 'machines'), HEAVY_SLOTS: '1', HEAVY_MIN_GB: '0', HEAVY_PROC_MEMINFO: join(root, 'meminfo'),
    HEAVY_TEST_CPU_PCT: '0', HEAVY_LOAD_WAIT: '0', HEAVY_REMOTE_LOAD_MAX: '100000', HEAVY_REMOTE_MIN_GB: '0',
  };
  delete env.HEAVY_REMOTE;
  delete env.VITEST_MAX_WORKERS;
  /** Takes the only local slot until the test ends or it is stopped. */
  const fill = async (): Promise<() => void> => {
    const c = spawn('bash', [HEAVY, 'sleep', '600'], { env: { ...env, HEAVY_REMOTE: '0' }, detached: true, stdio: 'ignore' });
    holders.push(c);
    await waitFor(() => existsSync(join(root, 'state/slots/slot.1.meta')));
    return () => {
      holders.splice(holders.indexOf(c), 1);
      process.kill(-(c.pid as number), 'SIGKILL');
    };
  };
  const heavy = (args: string[], more: NodeJS.ProcessEnv = {}) => {
    const c = spawn('bash', [HEAVY, ...args], { cwd: tree, env: { ...env, ...more }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    holders.push(c);
    const got = { out: '', err: '' };
    c.stdout.on('data', (d: Buffer) => (got.out += d.toString()));
    c.stderr.on('data', (d: Buffer) => (got.err += d.toString()));
    const done = new Promise<number | null>((ok) => c.on('close', (code) => {
      holders.splice(holders.indexOf(c), 1);
      ok(code);
    }));
    return { got, done };
  };
  /** A call with the local slot taken that must end up here: it waits, then runs when the slot is free. */
  const staysHere = async (args: string[], more: NodeJS.ProcessEnv = {}): Promise<{ out: string; err: string }> => {
    const free = await fill();
    const call = heavy(args, more);
    await waitFor(() => call.got.err.includes('waiting for another heavy task'));
    free();
    expect(await call.done).toBe(0);
    expect(call.got.out).toContain(`here: ${args.join(' ')}`);
    return call.got;
  };
  return { root, tree, away, fill, heavy, staysHere };
}

describe('heavy on another computer', () => {
  test('with the local slots full, the call runs there and brings output and exit status back', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world({}, '# comment\noff nobody 0\nw1 me@w1 1\n');
    await w.fill();
    const ok = w.heavy(['npx', 'vitest', 'run', 'a b']);
    expect(await ok.done).toBe(0);
    expect(ok.got.out).toContain('there: npx vitest run a b');
    expect(ok.got.out).toContain('./src/a.ts');
    expect(ok.got.err).toContain('oops there');
    expect(ok.got.err).toContain('running on w1');
    expect(read(join(w.root, 'ssh.log'))).not.toContain('nobody');
    put(join(w.root, 'red'), '');
    expect(await w.heavy(['npx', 'tsc', '--noEmit']).done).toBe(3);
    expect(readdirSync(join(w.root, 'state/remote')).filter((n) => n.endsWith('.meta'))).toEqual([]);
  });

  test.each([['busy', { HEAVY_TEST_CPU_PCT: '100' }], ['short of memory', { HEAVY_MIN_GB: '999999' }]])('with a free slot and this computer %s, the call runs there', { timeout: SPAWN_TIMEOUT }, async (_, more) => {
    const w = await world();
    const call = w.heavy(['npx', 'vitest', 'run'], { HEAVY_LOAD_WAIT: '600', ...more });
    expect(await call.done).toBe(0);
    expect(call.got.out).toContain('there: npx vitest run');
    expect(call.got.err).toContain('running on w1');
  });

  test('a call that is stopped here removes its container there', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world();
    put(join(w.root, 'hang'), '');
    await w.fill();
    const call = w.heavy(['npx', 'vitest', 'run']);
    await waitFor(() => call.got.out.includes('started'));
    holders.at(-1)?.kill('SIGTERM');
    await waitFor(() => /^rm -f heavy-/m.test(read(join(w.root, 'docker.log'))));
  });

  test('with a free local slot nothing is sent', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world();
    const call = w.heavy(['vitest', 'run']);
    expect(await call.done).toBe(0);
    expect(call.got.out).toContain('here: vitest run');
    expect(read(join(w.root, 'ssh.log'))).toBe('');
  });

  test.each([['down'], ['no-image'], ['no-install'], ['oom']])('a machine that is %s: the call runs here', { timeout: SPAWN_TIMEOUT }, async (fault) => {
    const w = await world();
    put(join(w.root, fault), '');
    const got = await w.staysHere(['npx', 'vitest', 'run']);
    expect(got.err).toContain('w1');
  });

  test('a busy machine: the call runs here', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world();
    const got = await w.staysHere(['npx', 'vitest', 'run'], { HEAVY_REMOTE_LOAD_MAX: '0' });
    expect(got.err).toContain('w1 not used: busy');
  });

  test.each([
    ['npm run test:db'], ['npm run test:e2e'], ['playwright test'], ['npx vitest run --config vitest.db.config.ts'], ['npx vitest run tests/database'], ['npx vitest run --config vitest.database.config.ts'], ['npx vitest run --project=dbtests'],
    ['pnpm test'], ['npx vitest -u'], ['pnpm run lint --fix'], ['vitest run /abs/a.test.ts'],
  ])('%s is never sent', { timeout: SPAWN_TIMEOUT }, async (command) => {
    const w = await world();
    await w.staysHere(command.split(' '));
    expect(read(join(w.root, 'ssh.log'))).toBe('');
  });

  test('a build of a tree with .env files stays here', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world({ '.env': 'A=1' });
    await w.staysHere(['pnpm', 'build']);
    expect(read(join(w.root, 'ssh.log'))).toBe('');
  });

  test('.env files and keys are not in what is sent, tracked or not', { timeout: SPAWN_TIMEOUT }, async () => {
    const secrets = ['.env', '.env.local', 'app/prod.env', 'certs/server.pem', 'server.key', 'id_ed25519', '.ssh/config', 'credentials.json', 'my-service-account.json', '.npmrc', 'env.local', 'prod.env.local', '.dev.vars', '.git-credentials', 'terraform.tfstate', 'terraform.tfvars', 'service_account.json'];
    const w = await world(Object.fromEntries(secrets.map((f) => [f, f === '.npmrc' ? '//r/:_authToken=SECRET' : 'SECRET'])));
    spawnSync('git', ['-C', w.tree, 'add', '-f', '.env', 'server.key']);
    await w.fill();
    expect(await w.heavy(['npx', 'vitest', 'run']).done).toBe(0);
    const trees = join(w.away, '.cache/heavy-remote');
    const sent = readdirSync(join(trees, readdirSync(trees)[0] as string, 'tree'), { recursive: true }) as string[];
    expect(sent).toContain('src/a.ts');
    for (const f of secrets) expect(sent).not.toContain(f);
  });

  test('a private key inside another file keeps the whole call here', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world({ 'notes.txt': `key: |\n    -----BEGIN ${'PRIVATE'} KEY-----\nabc\n` });
    const got = await w.staysHere(['npx', 'vitest', 'run']);
    expect(got.err).toContain('cannot be sent');
    expect(read(join(w.root, 'docker.log'))).not.toContain('run ');
  });

  test('a file that is gone here is gone there, and what a run made there stays', { timeout: SPAWN_TIMEOUT }, async () => {
    const w = await world({ 'src/b.ts': 'more' });
    await w.fill();
    expect((await w.heavy(['npx', 'vitest', 'run']).done)).toBe(0);
    const trees = join(w.away, '.cache/heavy-remote');
    const there = join(trees, readdirSync(trees)[0] as string, 'tree');
    put(join(there, 'node_modules/x/index.js'), 'x');
    put(join(there, 'src/generated/client.ts'), 'made there');
    spawnSync('rm', [join(w.tree, 'src/b.ts')]);
    expect((await w.heavy(['npx', 'vitest', 'run']).done)).toBe(0);
    expect(existsSync(join(there, 'src/b.ts'))).toBe(false);
    expect(existsSync(join(there, 'node_modules/x/index.js'))).toBe(true);
    expect(existsSync(join(there, 'src/generated/client.ts'))).toBe(true);
  });
});

test('without HEAVY_SLOTS there are 8 slots, as the script and its document say', { timeout: SPAWN_TIMEOUT }, () => {
  const root = makeTemp('slots-');
  const env: NodeJS.ProcessEnv = { ...process.env, HEAVY_HELD: '', HEAVY_STATE_DIR: root, HEAVY_MIN_GB: '0', HEAVY_TEST_CPU_PCT: '0', HEAVY_LOAD_WAIT: '0' };
  delete env.HEAVY_SLOTS;
  put(join(root, 'meminfo'), 'MemAvailable: 99999999 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  expect(spawnSync('bash', [HEAVY, 'true'], { env: { ...env, HEAVY_PROC_MEMINFO: join(root, 'meminfo') } }).status).toBe(0);
  expect(readdirSync(join(root, 'slots')).filter((n) => /^slot\.\d+\.lock$/.test(n))).toHaveLength(8);
  expect(read(HEAVY)).toContain('HEAVY_SLOTS (default 8)');
  expect(read(join(REPO, 'docs/heavy.md'))).toContain('(default 8)');
});
