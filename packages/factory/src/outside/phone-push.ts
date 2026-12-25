// Does the phone page still get pushed (REQ-723)? The push is a oneshot user unit that a timer starts
// every 30 s, so systemd knows how and when its last run ended. A script that fails, a run that hangs and a timer that
// stopped all show here. This only reads.
import type { EventIn } from '../contract/events.ts';
import { Refused } from './net.ts';
import { run } from './read.ts';

export const PHONE_PUSH = 'push:phone';
/** Four turns of the timer without a finished run, or one run that takes this long, is no push. */
const QUIET_MS = 2 * 60_000;

/** `systemctl show --timestamp=unix`: `@1767355200`, empty when it never happened. */
const at = (v: string | undefined): number => Number(v?.slice(1) || 0) * 1000;

export async function phonePush(unit: string, exec: typeof run = run, now = Date.now()): Promise<EventIn[]> {
  const r = await exec('systemctl', ['--user', 'show', '--timestamp=unix', '--property=LoadState,ActiveState,Result,InactiveExitTimestamp,ExecMainExitTimestamp', unit], { limit_ms: 10_000 });
  if (r.code !== 0) throw new Refused('systemctl show failed');
  const p = new Map(r.out.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  // a machine without this unit pushes no page
  if (p.get('LoadState') === 'not-found') return [];
  const running = p.get('ActiveState') === 'activating';
  // a run under way says nothing yet: what the run before it said stands
  if (running && now - at(p.get('InactiveExitTimestamp')) < QUIET_MS) return [];
  const ok = !running && p.get('Result') === 'success' && now - at(p.get('ExecMainExitTimestamp')) < QUIET_MS;
  return [{ kind: 'reading', ref: PHONE_PUSH, data: { ok, value: {} } }];
}
