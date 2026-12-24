// Random events of every kind a state rests on, few cards and pull requests so that they meet: pull requests change hands,
// times stand out of order and often are the same.
import * as fc from 'fast-check';
import type { EventIn, Kind } from '../../contract/events.ts';

const sha = (n: number): string => n.toString(16).padStart(40, '0');
const REPOS = ['acme/web', 'local/tool'];
const CARDS = ['A-1', 'A-2', 'A-3'];
export const KINDS = ['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'link', 'review', 'branch', 'arrived', 'build', 'setting', 'question', 'answer', 'wait', 'reading'] as const satisfies readonly Kind[];
/** Small numbers that each kind reads as it likes. */
type Ev = { k: (typeof KINDS)[number]; c: number; x: number; y: number; z: number; at: number };

export function event({ k, c, x, y, z, at }: Ev): EventIn {
  const card = CARDS[c] as string;
  const some = CARDS.filter((_, i) => (z >> i) & 1);
  const repo = REPOS[x % 2] as string;
  const ref = `${repo}#${y % 2}`; // few of each, so that events meet
  const when = new Date(Date.UTC(2026, 0, 1) + at * 1000).toISOString();
  const hot = y === 3 ? { hotfix: { base: 'dev', branch: 'main' } } : {};
  const of = (): Omit<EventIn, 'at'> => {
    switch (k) {
      case 'card': return { kind: k, card, data: { by: 'person', kind: 'card' } };
      case 'field': return { kind: k, card, ref: ['verify', 'hold', 'deploy', 'title'][x] as string, data: { value: ['', 'none', 'v1', null][y] as string, by: 'person' } };
      case 'carried': return { kind: k, card, data: { closed: x > 0 } };
      case 'sent_back': case 'dropped': return { kind: k, card, data: { by: 'person', reason: 'no' } };
      case 'lease': return { kind: k, card, ref: `w${y % 2}`, data: { role: x ? 'build' : 'verify', by: 'tiller' } };
      case 'lease_end': return { kind: k, card, ref: `w${y % 2}`, data: { how: (['nothing', 'handed_over', 'interrupted', 'handed_over'] as const)[x] as 'nothing', no_code: x === 3 } };
      case 'verdict': return { kind: k, card, ref: 'v', data: { merges: some.map((_, i) => sha(i)), verify: ['', 'none', 'v1', 'v2'][y] as string, pass: x > 0, runner: 'agent', clauses: [] } };
      case 'pull': return { kind: k, ref, data: { repo, state: (['open', 'draft', 'closed', 'merged'] as const)[(x + z) % 4] as 'open', head: sha(z % 2), base: z > 5 ? 'main' : 'dev', branch: (['b', 'b', 'main', 'backmerge'] as const)[y] as string, cards: some, checks: z % 3 ? 'none' : 'red', ...((x + z) % 4 === 3 ? { merge: sha(y % 2) } : {}), ...(z === 1 || z === 7 ? { off_site: true } : {}) } };
      case 'link': return { kind: k, card, ref, data: { on: z % 2 === 0, by: 'person' } };
      case 'review': return { kind: k, ref, data: { head: sha(z % 2), ok: x > 1, text: '', by: 'coordinator' } };
      case 'branch': return { kind: k, ref: `${repo}:b${y % 2}`, data: { repo, head: sha(z % 4), unmerged: x > 1, cards: some } };
      case 'arrived': return { kind: k, ref: z > 5 ? `base:${repo}` : x ? 'staging' : 'production', data: { repo, merge: sha(y % 2), build: sha(9) } };
      case 'build': return { kind: k, ref: x % 2 ? 'staging' : 'production', data: { repo, sha: sha(y % 2 ? 9 : 8) } };
      case 'setting': return { kind: k, ref: `repo:${repo}`, data: { by: 'tiller', value: { local: x > 1, production: y ? 'production' : null, test_site: z % 2 ? 'staging' : null, ...hot } } };
      case 'question': return { kind: k, card, ref: 'q', data: { kind: 'answer', by: 'coordinator', text: 'x' } };
      case 'answer': return { kind: k, ref: 'q', data: { by: 'person', outcome: 'answer' } };
      case 'wait': return { kind: k, card, data: { by: 'person', until: when } };
      default: return { kind: 'reading', ref: 'site:x', data: { ok: x > 0, value: {} } };
    }
  };
  return { ...of(), at: when } as EventIn;
}

export const START = CARDS.slice(0, 2).map((card): EventIn => ({ kind: 'card', card, data: { by: 'person' }, at: '2025-12-31T00:00:00.000Z' }));
const small = fc.integer({ min: 0, max: 3 });
export const one: fc.Arbitrary<Ev> = fc.record({ k: fc.constantFrom(...KINDS, 'pull', 'pull', 'review', 'review', 'review'), c: fc.integer({ min: 0, max: 2 }), x: small, y: small, z: fc.integer({ min: 0, max: 7 }), at: fc.integer({ min: 0, max: 60 }) });
