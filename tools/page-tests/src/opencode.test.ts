// A run of OpenCode, read from its database, is a worker on its card while it works and is gone when it ends (REQ-717).
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { EventIn } from '../../../packages/factory/src/contract/events.ts';
import { opencodeRuns } from '../../../packages/factory/src/outside/opencode.ts';
import { factory, settings, T0 } from '../../../packages/factory/src/testing/words-factory.ts';
import { agentsView, sessionsView, type ViewDeps } from '../../../packages/factory/src/work/views.ts';
import { makeTemp } from '../../test-setup/temp-root.ts';

/** The tables as OpenCode 2.5 makes them, with the columns that are read. */
function opencodeDb(file: string) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE session_v2 (id text PRIMARY KEY, parent_id text, directory text, title text, model text, time_created integer, time_updated integer, time_busy integer, time_idle integer);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text, type text, seq integer, time_updated integer, data text)`);
  return db;
}

for (const far of [false, true]) {
  test(`a running OpenCode record is a worker on its card, and goes when it ends${far ? ' (read from a copy)' : ''}`, async () => {
    const dir = makeTemp('opencode');
    const file = join(dir, 'opencode.db');
    const db = opencodeDb(file);
    const start = T0 - 120_000;
    db.prepare(`INSERT INTO session_v2 VALUES ('ses_1', NULL, ?, NULL, '{"id":"deepseek"}', ?, ?, ?, NULL)`).run('//wsl.localhost/Ubuntu/w/a', start, start, start);
    db.prepare(`INSERT INTO session_message VALUES ('m1', 'ses_1', 'user', 1, ?, '{"text":"Do card A-1."}')`).run(start);
    db.prepare(`INSERT INTO session_v2 VALUES ('ses_2', NULL, '/elsewhere', 'A-2', NULL, ?, ?, ?, NULL)`).run(start, start, start);

    const read = opencodeRuns({ copies: join(dir, 'copies'), prefixes: ['/w'], dbs: async () => [file, join(dir, 'none.db')], far: () => far, now: () => T0 });
    const f = factory([], settings);
    const look = async (): Promise<EventIn[]> => {
      const events = await read();
      f.log.append(...events);
      return events;
    };
    const work = { log: f.log, clock: f.clock, settings, machine: 'm', workers: { output: () => ({ heard: 0, read: () => ({}) }), lost: () => false }, dispatcher: { room: () => ({ free: 1 }), next: () => [] } } as unknown as ViewDeps;

    await look();
    expect(agentsView(work).rows).toMatchObject([{ session: 'opencode:ses_1', tool: 'opencode', tool_label: 'OpenCode', model: 'deepseek', item: 'A-1', role: 'worker', state: 'running' }]);
    expect(sessionsView(work).sessions).toMatchObject([{ id: 'opencode:ses_1', item: 'A-1', state: 'running' }]);
    // no number of use was made up
    expect(f.log.events('usage').filter((e) => e.ref.startsWith('opencode:'))).toEqual([]);

    db.prepare(`UPDATE session_v2 SET time_idle = ?, time_updated = ? WHERE id = 'ses_1'`).run(T0 - 1000, T0 - 1000);
    await look();
    expect(agentsView(work).rows).toEqual([]);
    expect(agentsView(work).done).toMatchObject([{ session: 'opencode:ses_1', item: 'A-1', how: 'done' }]);
    db.close();
  });
}
