import { describe, expect, test } from 'vitest';
import { checkFile } from './rules.ts';

const rules = (rel: string, text: string) => checkFile(rel, text).map((v) => v.rule);

describe('boundaries', () => {
  test('a refusal names the rule and says why', () => {
    const v = checkFile('packages/factory/src/state/x.ts', 'export const a = () => fetch("http://x");');
    expect(v[0]?.rule).toBe('network-outside-only');
    expect(v[0]?.message).toContain('make outbound calls');
  });
  test('packages import only downwards', () => {
    expect(rules('packages/protocol/src/x.ts', "import { a } from '@tiller/ui';")).toContain('package-direction');
    expect(rules('packages/factory/src/jobs/x.ts', "import { a } from '../../../upkeep/src/index.ts';")).toContain('package-direction');
    expect(rules('packages/factory/src/makers.ts', "import { a } from '../../upkeep/src/index.ts';")).toEqual([]);
    expect(rules('packages/world/src/x.ts', "import { a } from '@tiller/protocol';")).toContain('package-direction');
    expect(rules('packages/ui/src/x.ts', "import { a } from '@tiller/protocol';")).toEqual([]);
  });
  test('protocol has no clock', () => {
    expect(rules('packages/protocol/src/x.ts', 'const t = Date.now();')).toContain('protocol-no-clock');
    expect(rules('packages/protocol/src/x.ts', '// Date.now() in a comment')).toEqual([]);
  });
  test('no package imports a model client', () => {
    expect(rules('packages/factory/src/work/x.ts', "import A from '@anthropic-ai/sdk';")).toContain('no-model-client');
  });
  test('ui never computes a number from a readout', () => {
    expect(rules('packages/ui/src/x.tsx', 'const pct = r.v * 100;')).toContain('ui-no-arithmetic');
    expect(rules('packages/ui/src/x.tsx', 'const left = cap.v - cost.v;')).toContain('ui-no-arithmetic');
    expect(rules('packages/ui/src/x.tsx', 'const n = 1 + r.v;')).toContain('ui-no-arithmetic');
    expect(rules('packages/ui/src/x.tsx', 'const s = fmt(r.v); const k = i++;')).toEqual([]);
    expect(rules('packages/ui/src/x.test.tsx', 'const pct = r.v * 100;')).toEqual([]);
  });
  test('only the ui stream module may open the event stream', () => {
    expect(rules('packages/ui/src/stream.ts', "new EventSource('/api/stream')")).toEqual([]);
    expect(rules('packages/ui/src/readonly/phone-client.js', 'fetch(location.href)')).toEqual([]);
    expect(rules('packages/ui/src/other.ts', "new EventSource('/api/stream')")).toContain('network-outside-only');
  });
  test('long file needs a reason', () => {
    const big = Array.from({ length: 401 }, () => 'export {};').join('\n');
    expect(rules('packages/factory/src/x.ts', big)).toContain('file-length');
    expect(rules('packages/factory/src/x.ts', '// why-long: generated table\n' + big)).toEqual([]);
  });
  test('effects port only: a spawn or a write call outside the port fails', () => {
    const file = 'packages/factory/src/work/x.ts';
    expect(rules(file, "import { spawn } from 'node:child_process';")).toContain('effects-port-only');
    expect(rules(file, "import { execFile } from 'child_process';")).toContain('effects-port-only');
    expect(rules(file, "runGit(cwd, ['push', 'origin', 'x'])")).toContain('effects-port-only');
    expect(rules(file, "runGit(cwd, ['worktree', 'add', p])")).toContain('effects-port-only');
    expect(rules(file, "gh(['pr', 'merge', '7'])")).toContain('effects-port-only');
    expect(rules(file, "t({ url, method: 'DELETE' })")).toContain('effects-port-only');
  });
  test('effects port only: reads, tests and the port itself are fine', () => {
    expect(rules('packages/factory/src/outside/read.ts', "import { execFile } from 'node:child_process';")).toEqual([]);
    expect(rules('packages/factory/src/work/x.ts', "runGit(cwd, ['worktree', 'list', '--porcelain'])")).toEqual([]);
    expect(rules('packages/factory/src/effects/run.ts', "import { spawn } from 'node:child_process';\ngh(['pr', 'create'])")).toEqual([]);
    expect(rules('packages/factory/src/work/x.test.ts', "import { spawn } from 'node:child_process';")).toEqual([]);
  });
});

describe('the folders of the server have the limits', () => {
  test('only the log and the reader of the old one open a database', () => {
    const text = "import { DatabaseSync } from 'node:sqlite';";
    expect(rules('packages/factory/src/state/log.ts', text)).toEqual([]);
    expect(rules('packages/factory/src/alerts/x.ts', text)).toContain('log-only-database');
  });
  test('the network, the server and processes have one place each', () => {
    expect(rules('packages/factory/src/outside/x.ts', 'fetch("x")')).toEqual([]);
    expect(rules('packages/factory/src/state/x.ts', 'fetch("x")')).toContain('network-outside-only');
    expect(rules('packages/factory/src/work/x.ts', 'http.get("x")')).toContain('network-outside-only');
    expect(rules('packages/factory/src/front/x.ts', "import http from 'node:http';")).toEqual([]);
    expect(rules('packages/factory/src/front/x.ts', "import https from 'node:https';")).toContain('network-outside-only');
    expect(rules('packages/factory/src/work/x.ts', "import http from 'node:http';")).toContain('network-outside-only');
    expect(rules('packages/factory/src/work/testing/x.ts', "import http from 'node:http';")).toEqual([]);
    expect(rules('packages/factory/src/effects/x.ts', "import { spawn } from 'node:child_process';")).toEqual([]);
    expect(rules('packages/factory/src/work/x.ts', "import { spawn } from 'node:child_process';")).toContain('effects-port-only');
  });
  test('the server imports nothing of the pages: no type, not in a test, not by a path', () => {
    expect(rules('packages/factory/src/contract/x.ts', "import type * as V from '@tiller/ui/views';")).toContain('package-direction');
    expect(rules('packages/factory/src/front/x.test.ts', "import { phone } from '@tiller/ui/testing';")).toContain('package-direction');
    expect(rules('packages/factory/src/front/x.ts', "import type { V } from '../../../ui/src/views.ts';")).toContain('package-direction');
    expect(rules('packages/factory/src/front/x.ts', "import type * as V from '@tiller/protocol/views';")).toEqual([]);
  });
});
