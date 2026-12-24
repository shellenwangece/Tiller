import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';

const HOOK = join(import.meta.dirname, '../../../../scripts/agent-hook.sh');

describe('the agent hook', { timeout: SPAWN_TIMEOUT }, () => {
  test('only an agent named after an existing card starts', () => {
    const dir = makeTemp('hook');
    spawnSync('python3', ['-I', '-c', `import sqlite3, sys; db = sqlite3.connect(sys.argv[1]); db.execute("CREATE TABLE event (kind TEXT, card TEXT)"); db.execute("INSERT INTO event VALUES ('card', 'REQ-12')"); db.commit()`, join(dir, 'log.db')]);
    const start = (description: string): number | null => spawnSync(HOOK, [join(dir, 'agent-hook')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description, prompt: 'card REQ-12' } }) }).status;
    expect(['REQ-12 fix', 'Audit the lists', 'REQ-99 fix', 'fix REQ-12'].map(start)).toEqual([0, 2, 2, 2]);
  });
});
