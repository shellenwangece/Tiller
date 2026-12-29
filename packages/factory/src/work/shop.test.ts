// REQ-836: a verifier gets a shop of its own, and it is deleted however the verifier ends.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import { ACCEPT, BUILD, standIn, type Stand } from './testing/factory.ts';

/** `npm run temp-shop` of the repository: it keeps a login file per open shop and notes each call. */
const NPM = `#!/bin/bash
shift 4
echo "$*" >> "$PLAN/shop.calls"
[ -e "$PLAN/shop.$1.fails" ] && { echo "the test site does not answer" >&2; exit 1; }
case $1 in
  open) id=shop$(grep -c ^open "$PLAN/shop.calls")
    printf "AI_ACCEPT_EMAIL_OWNER='%s@temp'\\nAI_ACCEPT_PASSWORD='temp'\\n" "$id" > "$TEMP_SHOP_DIR/$id.env"
    echo "$TEMP_SHOP_DIR/$id.env" ;;
  close) rm "$TEMP_SHOP_DIR/$2.env" ;;
esac
`;
const SEEN = 'echo "$AI_ACCEPT_EMAIL_OWNER $AI_ACCEPT_PASSWORD ${AI_ACCEPT_EMAIL_ADVISOR:-none}" >> "$PLAN/seen"\n';

let s: Stand;
let dir: string;
const git = (...args: string[]): void => void execFileSync('git', ['-C', s.at('tool'), ...args]);
const calls = (): string[] => (existsSync(s.at('plan', 'shop.calls')) ? readFileSync(s.at('plan', 'shop.calls'), 'utf8').trim().split('\n') : []);
const shops = (): boolean => s.work().attempts.shops.pending();
const slow = { timeout: SPAWN_TIMEOUT };

beforeEach(async () => {
  dir = makeTemp('tiller-shop-');
  process.env.AI_ACCEPT_EMAIL_OWNER = 'fixed@example.com';
  process.env.AI_ACCEPT_EMAIL_ADVISOR = 'fixed-advisor@example.com';
  process.env.AI_ACCEPT_PASSWORD = 'fixed';
  s = await standIn(dir, { settings: { work: { pass_env: ['AI_ACCEPT_EMAIL_OWNER', 'AI_ACCEPT_EMAIL_ADVISOR', 'AI_ACCEPT_PASSWORD'] } } });
  writeFileSync(s.at('tool', 'package.json'), '{"scripts":{"temp-shop":"x"}}');
  git('add', '-A');
  git('commit', '-qm', 'temp shop');
  writeFileSync(s.at('node', 'npm'), NPM);
  chmodSync(s.at('node', 'npm'), 0o755);
  s.plan('build', BUILD);
});
afterEach(() => {
  s.close();
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['AI_ACCEPT_EMAIL_OWNER', 'AI_ACCEPT_EMAIL_ADVISOR', 'AI_ACCEPT_PASSWORD']) delete process.env[k];
});

/** A card built and merged, so that a verifier is next. */
async function merged(card: string): Promise<void> {
  s.card(card, 'tool');
  await s.until(`${card} is built`, () => s.state(card) === 'to_merge');
  const branch = String(s.log.one(`SELECT e.data ->> 'branch' AS b FROM lease l JOIN event e ON e.pos = l.pos WHERE l.card = ?`, card)?.b);
  s.merge('tool', branch);
}

test('each verifier gets its own shop instead of the fixed accounts, and it is deleted after', slow, async () => {
  s.plan('verify', `${SEEN}${ACCEPT}`);
  await merged('A-1');
  await s.until('A-1 is accepted and its shop is gone', () => s.state('A-1') === 'done' && !shops());
  await merged('A-2');
  await s.until('A-2 is accepted and its shop is gone', () => s.state('A-2') === 'done' && !shops());
  expect(readFileSync(s.at('plan', 'seen'), 'utf8')).toBe('shop1@temp temp none\nshop2@temp temp none\n');
  expect(calls()).toEqual(['open --data blank', 'close shop1', 'open --data blank', 'close shop2']);
  expect(s.briefOf('A-1.2')).toContain('temp-shop -- open --data history');
  expect(s.faults).toEqual([]);
});

test('a verifier that is killed loses its shops too, also the ones it opened itself', slow, async () => {
  s.plan('verify', 'npm run --silent temp-shop -- open --data history > /dev/null; kill -9 $$\n');
  await merged('A-1');
  await s.until('its shops are gone', () => calls().filter((c) => c.startsWith('close')).length >= 2 && !shops());
  expect(calls().slice(0, 4).sort()).toEqual(['close shop1', 'close shop2', 'open --data blank', 'open --data history']);
});

test('without a shop no verifier starts: the fixed accounts are no substitute', slow, async () => {
  s.plan('verify', `${SEEN}${ACCEPT}`);
  s.plan('shop.open.fails', '');
  await merged('A-1');
  await s.until('refused', () => s.work().attempts.refusals.get('A-1')?.code === 'not_ready');
  expect(s.work().attempts.refusals.get('A-1')?.step).toContain('it got no temporary shop');
  expect(existsSync(s.at('plan', 'seen'))).toBe(false);
});

test('a shop that could not be deleted is tried again', slow, async () => {
  s.plan('verify', ACCEPT);
  s.plan('shop.close.fails', '');
  await merged('A-1');
  await s.until('the close failed', () => s.faults.some((f) => f.startsWith('shop:A-1')));
  expect(shops()).toBe(true);
  rmSync(s.at('plan', 'shop.close.fails'));
  s.clock.up += 11 * 60_000;
  await s.until('closed', () => !shops());
});
