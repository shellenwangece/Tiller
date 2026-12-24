// A builder goes on where somebody left commits of the card, also when no pull request and no lease of this Tiller says so.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { makeTemp } from '../../../../tools/test-setup/temp-root.ts';
import { SPAWN_TIMEOUT } from '../../../../tools/test-setup/timeouts.ts';
import type { EventIn } from '../contract/events.ts';
import { BUILD, PUSH, standIn, type Stand } from './testing/factory.ts';

const slow = { timeout: SPAWN_TIMEOUT };
let s: Stand;
afterEach(() => s?.close());

test('commits that a cancelled builder of before left on a branch, after a merge of it: the next one starts on them', slow, async () => {
  s = await standIn(makeTemp('factory-left-'));
  const web = (...args: string[]): string => execFileSync('git', ['-C', s.at('web'), ...args], { encoding: 'utf8' }).trim();
  const commit = (name: string): string => {
    writeFileSync(s.at('web', name), 'x\n');
    web('add', '-A');
    web('commit', '-qm', `A-1: ${name}`);
    return web('rev-parse', 'HEAD');
  };
  web('checkout', '-q', '-b', 'a-1-113-73');
  const first = commit('first.txt');
  const left = commit('left.txt');
  web('push', '-q', 'origin', 'HEAD');
  web('checkout', '-q', 'main');
  web('branch', '-qD', 'a-1-113-73');
  const seen = (branch: string, head: string, unmerged = true): EventIn => ({ kind: 'branch', ref: `acme/web:${branch}`, data: { repo: 'acme/web', head, unmerged, cards: ['A-1'] } });
  // the old Tiller's leases name no unit and no branch; its first part was merged, and the verdict on that failed
  s.log.append(
    { kind: 'card', card: 'A-1', data: { by: 'person' } }, { kind: 'pull', ref: 'acme/web#7', data: { repo: 'acme/web', state: 'merged', head: first, base: 'main', branch: 'a-1-113-73', cards: ['A-1'], merge: '7'.repeat(40) } },
    { kind: 'verdict', card: 'A-1', ref: 'v', data: { merges: ['7'.repeat(40)], verify: '', pass: false, runner: 'agent', clauses: [] } },
    { kind: 'lease', card: 'A-1', ref: 'A-1#2.a1', data: { role: 'build', by: 'tiller' } }, { kind: 'lease_end', card: 'A-1', ref: 'A-1#2.a1', data: { how: 'interrupted' } },
    seen('a-1-done', first, false), seen('a-1-113-73', left),
    // one whose pull request was closed, and one that somebody took from the card
    seen('a-1-closed', 'c'.repeat(40)), { kind: 'pull', ref: 'acme/web#8', data: { repo: 'acme/web', state: 'closed', head: 'c'.repeat(40), base: 'main', branch: 'a-1-closed', cards: ['A-1'] } },
    seen('a-1-other', 'd'.repeat(40)), { kind: 'link', card: 'A-1', ref: 'acme/web:a-1-other', data: { on: false, by: 'person', what: 'branch' } });
  s.plan('build', `git log --format=%s > "$PLAN/log.$TILLER_ATTEMPT"; [ -e "$PLAN/go" ] || exit 0; ${BUILD}${PUSH}`);
  s.card('A-1', 'web');
  await s.until('the first one ended', () => s.leases('A-1')[1] !== undefined && s.leases('A-1')[1] !== 'A-1.1 build open');
  expect(readFileSync(s.at('plan', 'log.A-1.1'), 'utf8')).toBe('A-1: left.txt\nA-1: first.txt\nfirst\n');
  expect(s.briefOf('A-1.1')).toMatch(/Branch: a-1-113-73 [\s\S]*Run 2 of this round/);
  // the merge of before is not its hand-over
  expect(s.leases('A-1')[1]).toBe('A-1.1 build nothing');
  expect(s.log.events('lease_end')[1]?.data.why).toMatch(/^no pull request/);
  s.plan('go', '');
  await s.until('handed over', () => s.state('A-1') === 'to_merge');
  expect(s.briefOf('A-1.2')).toContain('Branch: a-1-113-73 ');
});
