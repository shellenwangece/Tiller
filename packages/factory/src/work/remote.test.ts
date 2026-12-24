// A builder on another computer. That computer is a folder with its own clone; `ssh`, `systemd-run` and `systemctl` are
// stand-ins, so nothing leaves this machine.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { RepoSettings } from '../contract/ports.ts';
import { run, type Run } from '../effects/run.ts';
import { BUILD, PUSH, standIn, type Stand } from './testing/factory.ts';

const SYSTEMD_RUN = `#!/bin/bash
for a; do case $a in --unit=*) unit=\${a#*=};; --working-directory=*) cwd=\${a#*=};; EnvironmentFile=*) env=\${a#*=};; StandardInput=file:*) in=\${a#*:};; StandardOutput=append:*) out=\${a#*:};; StandardError=append:*) err=\${a#*:};; ExecStopPost=*) end=\${a##* };; esac; done
while [ "$1" != -- ]; do shift; done; shift
cd "$cwd" || exit 1
(set -a; . "$env"; set +a; "$@" < "$in" >> "$out" 2>> "$err"; echo "exited $?" > "$end"; rm "$UNITS/$unit") > /dev/null 2>&1 &
echo $! > "$UNITS/$unit"
`;
const SYSTEMCTL = `#!/bin/bash
if [ "$2" = show ]; then u=\${@: -1}; [ -e "$UNITS/\${u%.service}" ] && echo active || echo inactive; fi
`;

let stand: Stand | undefined;
afterEach(() => {
  stand?.close();
  vi.unstubAllEnvs();
});

async function farm(off: () => boolean, extra: Record<string, unknown> = {}, lines: string[] = []):Promise<{ s: Stand; far: string }> {
  const root = makeTemp('remote');
  const far = makeTemp('far');
  for (const d of ['bin', 'units', 'dir']) mkdirSync(`${far}/${d}`);
  for (const [name, text] of [['systemd-run', SYSTEMD_RUN], ['systemctl', SYSTEMCTL]] as const) {
    writeFileSync(`${far}/bin/${name}`, text);
    chmodSync(`${far}/bin/${name}`, 0o755);
  }
  // the last word of ssh is what the other side's shell runs
  const through: Run = (command, args, o) => {
    if (command !== 'ssh') return run(command, args, o);
    if (off()) return Promise.resolve({ exit: 255, out: '', err: 'ssh: connect timed out' });
    lines.push(args.at(-1) as string);
    return run('bash', ['-c', args.at(-1) as string], { ...o, env: { ...(process.env as Record<string, string>), PATH: `${far}/bin:${process.env.PATH}`, UNITS: `${far}/units` } });
  };
  stand = await standIn(root, { run: through, uptime: () => performance.now() + (stand?.clock.up ?? 0) });
  const s = stand;
  execFileSync('git', ['clone', '-q', s.at('origin.git'), `${far}/web`]);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com']] as const) execFileSync('git', ['-C', `${far}/web`, 'config', k, v]);
  s.settings.work.machines = [{ id: 'other', host: 'other.example', user: 'me', dir: `${far}/dir`, claude: '/bin/false', at_once: 1, repos: { 'acme/web': { path: `${far}/web`, node_bin: s.at('node'), env: { PLAN: s.at('plan') } } }, ...extra }];
  return { s, far };
}
const machineOf = (s: Stand, attempt: string): unknown => s.log.events('lease', {}).find((e) => e.ref === attempt)?.data.machine;

describe('a builder on another computer', { timeout: SPAWN_TIMEOUT }, () => {
  test('writes, pushes and opens the pull request there, and the card says where it ran', async () => {
    const { s, far } = await farm(() => false);
    s.plan('build', `pwd > "$TMPDIR/where"; ${BUILD}${PUSH}say done\n`);
    s.card('REQ-1', 'acme/web');
    await s.until('handed over', () => s.leases('REQ-1')[0] === 'REQ-1.1 build handed_over');
    expect(machineOf(s, 'REQ-1.1')).toBe('other');
    expect(s.log.events('lease', {})[0]?.data.worktree).toContain(`${far}/dir/worktrees/`);
    const views = s.work().part.views as Record<string, () => { done: { machine: string }[] }>;
    expect(views.agents?.().done.map((r) => r.machine)).toEqual(['other']);
    await s.until('cleaned', () => !existsSync(`${far}/dir/attempts/REQ-1.1/env.1`));
  });

  test('keeps the card while it cannot be reached, and starts nobody else on it', async () => {
    let off = false;
    const { s, far } = await farm(() => off);
    s.plan('build', `while [ ! -e "$PLAN/go" ]; do sleep 0.1; done; ${BUILD}${PUSH}say done\n`);
    s.card('REQ-1', 'acme/web');
    await s.until('started', () => existsSync(`${far}/units`) && s.leases('REQ-1').length === 1);
    off = true;
    s.plan('go', '');
    for (let i = 0; i < 8; i++) {
      s.clock.up += 60_000;
      await s.work().dispatcher.round();
    }
    expect(s.leases('REQ-1')).toEqual(['REQ-1.1 build open']);
    expect(s.work().attempts.lost('REQ-1.1')).toBe(true);
    off = false;
    s.clock.up += 60_000;
    await s.until('handed over', () => s.leases('REQ-1')[0] === 'REQ-1.1 build handed_over');
    expect(s.leases('REQ-1')).toHaveLength(1);
  });

  test.each([
    ['nothing of pass_env and repo.env', {}, '', ''],
    ['what its entry names, and only that', { send_env: ['FAR_PASSED', 'FAR_REPO'] }, 'passed', 'repo'],
  ])('gets %s', async (_, extra, passed, repo) => {
    vi.stubEnv('FAR_PASSED', 'passed');
    vi.stubEnv('FAR_OTHER', 'other');
    const sent: string[] = [];
    const { s, far } = await farm(() => false, extra, sent);
    s.settings.work.pass_env = ['FAR_PASSED', 'FAR_OTHER'];
    const web = s.settings.repos.find((r) => r.id === 'acme/web') as RepoSettings;
    web.env = { ...web.env, FAR_REPO: 'repo' };
    web.prepare = `echo "prepare:$FAR_REPO" > "${far}/prepared"`;
    // the stand-in for ssh hands this computer's environment on, so the unit's file is looked at, not the process
    s.plan('build', `grep '^FAR_' "$TMPDIR/../env.1" | sort > "${far}/got"; ${BUILD}${PUSH}say done\n`);
    s.card('REQ-1', 'acme/web');
    await s.until('handed over', () => s.leases('REQ-1')[0] === 'REQ-1.1 build handed_over');
    expect(readFileSync(`${far}/got`, 'utf8')).toBe([passed && `FAR_PASSED="${passed}"\n`, repo && `FAR_REPO="${repo}"\n`].join(''));
    expect(readFileSync(`${far}/prepared`, 'utf8')).toBe(`prepare:${repo}\n`);
    expect(sent.join('\n')).not.toMatch(/FAR_\w+=/);
  });

  test.each([['is down', true, {}],['is switched off', false, { off: true }]])('that %s holds up no other card: it is built here', async (_, down, extra) => {
    const { s } = await farm(() => down, extra);
    s.plan('build', `${BUILD}${PUSH}say done\n`);
    s.card('REQ-1', 'acme/web');
    await s.until('handed over', () => s.leases('REQ-1')[0] === 'REQ-1.1 build handed_over');
    expect(machineOf(s, 'REQ-1.1')).toBeUndefined();
  });
});
