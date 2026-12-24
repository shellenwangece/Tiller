// The gate of a landing (REQ-616): the whole of it in seconds, all at once. It guards the card states, the verify gate,
// permissions, what leaves the machine, the landing tool and that the CLI loads. Everything else: `pnpm check:all`, which
// also runs once a day after a landing (tools/land/src/daily.ts). Node built-ins only.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../..');
const bin = (name: string): string => join(root, 'node_modules/.bin', name);

/** Single tests of a file that is too slow as a whole, as `file:line`. A name that is gone fails the gate. */
const only = (file: string, ...names: string[]): string[] => {
  const lines = readFileSync(join(root, file), 'utf8').split('\n');
  return names.map((name) => {
    const at = lines.findIndex((l) => /^\s*test\b/.test(l) && l.includes(name));
    if (at < 0) throw new Error(`gate: no test "${name}" in ${file}`);
    return `${file}:${at + 1}`;
  });
};
const F = 'packages/factory/src';
// One vitest for all of them, its workers kept from file to file: most of the time goes into loading the code.
const TESTS = [
  // states, what a session may do, what leaves the machine, the CLI loads
  ...['state/states', 'work/claude', 'front/phone', 'effects/port', 'launcher'].map((f) => `${F}/${f}.test.ts`),
  // the verify gate, who may hold a card, what the copy for the phone lets out, the landing tool
  ...only(`${F}/work/verify.test.ts`, 'forged token', 'outside the list'),
  ...only(`${F}/front/commands.test.ts`, 'no worker and no verifier', 'rights: a known'),
  ...only(`${F}/front/web.test.ts`, 'read-only copy'),
  ...only('tools/land/src/land.test.ts', 'green: main is exactly', 'red: exit 1', 'a gate that changes'),
];
const STEPS: Record<string, string[]> = {
  typecheck: [bin('tsc'), '-p', 'tsconfig.json', '--noEmit'],
  oxlint: [bin('oxlint'), '.'],
  boundaries: [process.execPath, 'tools/lint-boundaries/src/cli.ts'],
  tests: [bin('vitest'), 'run', '--root', '.', '--config', 'tools/test-setup/vitest.base.ts', '--no-isolate', ...TESTS],
};

const started = Date.now();
const failed = await Promise.all(
  Object.entries(STEPS).map(
    ([name, [cmd, ...args]]) =>
      new Promise<boolean>((done) => {
        let out = '';
        const c = spawn(cmd as string, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        for (const s of [c.stdout, c.stderr]) s.on('data', (d: Buffer) => (out += d.toString()));
        c.on('error', (e) => (out += e.message));
        c.on('close', (code) => {
          const took = `${((Date.now() - started) / 1000).toFixed(1)} s`;
          console.log(code === 0 ? `gate: ${name} ok, ${took}` : `gate: ${name} is red, ${took}\n${out}`);
          done(code !== 0);
        });
      }),
  ),
);
process.exit(failed.includes(true) ? 1 : 0);
