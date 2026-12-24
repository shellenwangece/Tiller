import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';

const STARTERS = 8;
const HOMES = 300;

test('of processes that claim a home at once, over the file of a dead one, one gets it', { timeout: SPAWN_TIMEOUT }, async () => {
  const dir = makeTemp('home-race');
  for (let i = 0; i < HOMES; i++) {
    mkdirSync(join(dir, String(i)));
    writeFileSync(join(dir, String(i), 'daemon.json'), JSON.stringify({ pid: 2 ** 22 + 5, port: 1 }));
  }
  const script = join(dir, 'claim.mts');
  // each says it is up, gets the common start, then takes home after home at the same moments as the others, and stays alive
  writeFileSync(script, `
    import { claimHome } from ${JSON.stringify(new URL('./home.ts', import.meta.url).href)};
    process.stdout.write('up\\n');
    process.stdin.once('data', (d) => {
      const from = Number(d);
      const won = [];
      for (let i = 0; i < ${HOMES}; i++) {
        while (Date.now() < from + i * 3);
        if (claimHome(${JSON.stringify(dir)} + '/' + i, { pid: process.pid, port: 1, started_at: '', control_secret: '', version: '' })) won.push(i);
      }
      process.stdout.write(JSON.stringify(won) + '\\n');
    });`);
  const starters = Array.from({ length: STARTERS }, () => {
    const child = spawn(process.execPath, ['--no-warnings', '--import', new URL('../../../../tools/ts.mjs', import.meta.url).href, script], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    let up = (): void => undefined;
    let said: ((won: number[]) => void) | undefined;
    const ready = new Promise<void>((r) => void (up = r));
    const won = new Promise<number[]>((r) => void (said = r));
    child.stdout.on('data', (d: Buffer) => {
      out += String(d);
      const lines = out.split('\n');
      if (lines.length > 1) up();
      if (lines.length > 2) said?.(JSON.parse(lines[1] as string) as number[]);
    });
    return { child, ready, won };
  });
  await Promise.all(starters.map((s) => s.ready));
  const from = Date.now() + 100;
  for (const s of starters) s.child.stdin.write(String(from));
  // they end only now: a winner that had ended would be a dead one, and its home free again
  const all = (await Promise.all(starters.map((s) => s.won))).flat();
  for (const s of starters) s.child.kill();
  const winners = Array.from({ length: HOMES }, (_, i) => all.filter((w) => w === i).length);
  expect(winners.filter((n) => n !== 1)).toEqual([]);
});
