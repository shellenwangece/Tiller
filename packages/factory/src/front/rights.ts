// Who may do what. The person at this machine owns the factory and has all eight rights; they can be given to others, one
// by one. Nobody changes their own, nobody gives what they do not hold, and an attempt never sends any of this.
import type { Answer, Caller, Log } from '../contract/ports.ts';
import { isText, type Body } from './cards.ts';

const RIGHTS = ['view', 'decide', 'dispatch', 'release', 'caps', 'connect', 'permissions', 'delete_factory'];
const OWNER = 'local';

export function grant(log: Log, b: Body, who: Caller): Answer {
  const { action, user, right } = b;
  if ((action !== 'grant' && action !== 'revoke') || !isText(user) || !isText(right)) return { status: 422, body: { error: 'action (grant or revoke), user and right are required' } };
  if (!RIGHTS.includes(right)) return { status: 422, body: { code: 'unknown_right', error: `no right "${right}"` } };
  if (who.token) return { status: 409, body: { code: 'no_right', error: `${action} needs permissions` } };
  // the caller is always the owner: who holds everything, and is the last holder of `permissions` that cannot lose it
  if (user === OWNER) return { status: 409, body: { code: 'self', error: 'nobody changes their own rights' } };
  const changed = log.appendIfNew({ kind: 'setting', ref: `right:${user}:${right}`, data: { value: action === 'grant', by: who.by } });
  return { status: 200, body: { ok: true, changed } };
}
