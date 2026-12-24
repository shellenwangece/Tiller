import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { cmdReleasePassphrase, Passphrase } from './passphrase.ts';

test('five wrong ones lock it, also for the right one and after a restart; the time and a right one lift the lock', async () => {
  const dir = makeTemp('tiller-pass-');
  let now = 1_000_000;
  const p = (): Passphrase => new Passphrase(dir, () => now);
  expect(await p().check('x')).toEqual({ ok: false, reason: 'not_set' });
  await p().set('correct horse');
  expect(readFileSync(join(dir, 'release-passphrase.json'), 'utf8')).not.toContain('correct');
  // sent all at once they still count one by one
  expect((await Promise.all([1, 2, 3, 4].map(() => p().check('wrong')))).every((r) => !r.ok)).toBe(true);
  expect(await p().check('wrong')).toMatchObject({ reason: 'locked' });
  expect(await p().check('correct horse')).toMatchObject({ reason: 'locked', until: new Date(now + 15 * 60_000).toISOString() });
  now += 15 * 60_000;
  expect(await p().check('wrong')).toEqual({ ok: false, reason: 'wrong', left: 4 });
  expect(await p().check('correct horse')).toEqual({ ok: true });
  expect(await p().check('wrong')).toMatchObject({ left: 4 });
});

test('it is set with two equal lines of eight characters or more', async () => {
  const dir = makeTemp('tiller-pass-');
  const said: string[] = [];
  const set = (text: string): Promise<number> => cmdReleasePassphrase(dir, { stdin: Readable.from([text]), log: (s) => said.push(s), err: (s) => said.push(s) });
  expect([await set('one passphrase\nanother one\n'), await set('short\nshort\n'), await set('one passphrase\n')]).toEqual([2, 2, 2]);
  expect(new Passphrase(dir).isSet()).toBe(false);
  expect(await set('one passphrase\none passphrase\n')).toBe(0);
  expect(await new Passphrase(dir).check('one passphrase')).toEqual({ ok: true });
  expect(said.join()).not.toContain('one passphrase');
});
