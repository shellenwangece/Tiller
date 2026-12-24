// REQ-709: the log is on the disk and nowhere else, so a long history costs no memory. This holds the log itself and its
// states; what the whole service takes is in docs/baseline.md.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { writeDataset } from '../../../../tools/measure/src/data.ts';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';

test('a million events: the log opens and judges every card with under 200 MiB', { timeout: SPAWN_TIMEOUT }, () => {
  const dir = makeTemp('log-memory');
  const file = join(dir, 'log.db');
  writeDataset(file, { name: 'events-1m', cards: 1000, events: 1_000_000 });
  const script = join(dir, 'open.mts');
  writeFileSync(script, `
    import { EventLog } from ${JSON.stringify(new URL('./log.ts', import.meta.url).href)};
    const log = await EventLog.open(${JSON.stringify(file)}, { now: () => '2026-12-01T12:00:00.000Z' });
    const cards = log.all('SELECT card, state FROM card').length;
    log.append({ kind: 'field', card: 'A-1', ref: 'title', data: { value: 'changed', by: 'person' } });
    log.all('SELECT * FROM queue');
    let events = 0;
    for (const _ of log.each('SELECT seq, data FROM event')) events++;
    console.log(JSON.stringify({ cards, events, mib: process.resourceUsage().maxRSS / 1024 }));
  `);
  const out = execFileSync(process.execPath, ['--max-semi-space-size=8', '--disable-warning=ExperimentalWarning', '--import', new URL('../../../../tools/ts.mjs', import.meta.url).href, script], { encoding: 'utf8' });
  const said = JSON.parse(out) as { cards: number; events: number; mib: number };
  expect([said.cards, said.events]).toEqual([1000, 1_000_001]);
  expect(said.mib).toBeLessThanOrEqual(200);
});
