// A second reading of the card rules, for the self-check of the rules (REQ-696): `judgeAll` judges twice by states.sql, so a
// wrong rule agrees with itself. This one is plain code over the events, slow and without a cache, and shares nothing with
// states.sql: change a rule there and this must be changed on purpose, or the tests and `pnpm replay` say where they differ.
import type { State } from '../contract/states.ts';

/** An event as it is in the log. */
export type Fact = { pos: string; at: string; kind: string; card: string; ref: string; data: unknown; seq?: number; source_rev?: string | null; cause?: number | null };
/** `merges`: of the present round, what a verdict has to have judged. `unreleased`: those of them that production lacks. `untested`: those that no verifier can look at yet. */
export type Judged = { card: string; state: State; round: number; merges: string[]; unreleased: string[]; untested: string[] };

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type E = Omit<Fact, 'data'> & { data: Data };
type Pull = { ref: string; repo: string; state: string; head: string; merge: string; base: string; branch: string; cards: string[]; refused: boolean; headPos: string; mergedPos: string; mergedAt: string; offSite: boolean };
type Lease = { card: string; pos: string; role: string; endPos: string; how: string; noCode: boolean };
type Merge = { pull: Pull; now: boolean; inProduction: boolean; onTest: boolean; owes: boolean };

const group = <T>(list: T[], key: (x: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const had = out.get(k);
    if (had) had.push(x);
    else out.set(k, [x]);
  }
  return out;
};
/** A field or setting as the rules compare it: text, a yes as 1. */
const word = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'boolean' ? String(Number(v)) : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Every card of `facts`, in any order: the log orders by `pos`. */
export function reference(facts: readonly Fact[]): Judged[] {
  const all = ([...facts] as E[]).sort((a, b) => (a.pos < b.pos ? -1 : 1));
  const of = group(all, (e) => e.kind);
  const kind = (k: string): E[] => of.get(k) ?? [];
  /** The last word on each thing; a Map keeps the last one set. */
  const last = (k: string, key: (e: E) => string): Map<string, E> => new Map(kind(k).map((e) => [key(e), e]));

  const fields = last('field', (e) => `${e.card} ${e.ref}`);
  const field = (card: string, name: string): string => word(fields.get(`${card} ${name}`)?.data.value);
  const repos = new Map([...last('setting', (e) => e.ref)].filter(([ref]) => ref.startsWith('repo:')).map(([ref, e]) => [ref.slice(5), e.data.value as Data]));
  const reviews = last('review', (e) => `${e.ref} ${e.data.head}`);
  const links = last('link', (e) => `${e.card} ${e.ref}`);

  const pulls = new Map<string, Pull>();
  const seenOfRef = group(kind('pull'), (e) => e.ref);
  for (const [ref, seen] of seenOfRef) {
    // Looks of one moment have no order of arrival: a merged one counts, then the newer version of its source, else what they
    // say picks one, whichever came first. A `pos` begins with its `at`, so the last one is of the newest moment.
    const newest = seen.filter((e) => e.at === (seen.at(-1) as E).at);
    const rank = (e: E): string => `${Number(e.data.state === 'merged')}${e.source_rev ?? ''} ${JSON.stringify(e.data)}`;
    const d = newest.reduce((a, b) => (rank(b) > rank(a) ? b : a)).data;
    const merged = d.merge === undefined ? undefined : seen.find((e) => e.data.merge === d.merge);
    pulls.set(ref, {
      ref, repo: d.repo, state: d.state, head: d.head, merge: d.merge ?? '', base: d.base, branch: d.branch, cards: d.cards,
      refused: d.checks === 'red' || d.conflict === true || reviews.get(`${ref} ${d.head}`)?.data.ok === false,
      headPos: (seen.find((e) => e.data.head === d.head) as E).pos, mergedPos: merged?.pos ?? '', mergedAt: merged?.at ?? '', offSite: d.off_site === true,
    });
  }
  // whose a pull request is: what its branch and title name, then what a link says
  const named = new Map<string, Set<Pull>>();
  const give = (card: string, p: Pull): void => void named.set(card, (named.get(card) ?? new Set()).add(p));
  for (const p of pulls.values()) for (const card of p.cards) if (links.get(`${card} ${p.ref}`)?.data.on !== false) give(card, p);
  for (const l of links.values()) {
    const p = pulls.get(l.ref);
    if (l.data.on && p) give(l.card, p);
  }

  const isHot = (p: Pull): boolean => {
    const h = repos.get(p.repo)?.hotfix as Data | undefined;
    return !!h && p.base === h.branch && !/^release\//i.test(p.branch) && p.branch !== h.base;
  };
  /** What only brings a hotfix back into the branch of the work is nobody's work. */
  const bringsBack = (p: Pull): boolean => {
    const h = repos.get(p.repo)?.hotfix as Data | undefined;
    return !!h && p.base === h.base && (p.branch === h.branch || /back-?merge/i.test(p.branch));
  };

  const builds = last('build', (e) => `${e.ref} ${e.data.repo}`);
  const everIn = new Set(kind('arrived').map((e) => `${e.ref} ${e.data.merge}`));
  const runsNow = new Set(kind('arrived').filter((e) => e.data.build === (builds.get(`${e.ref} ${e.data.repo}`)?.data.sha ?? e.data.build)).map((e) => `${e.ref} ${e.data.merge}`));

  const ends = group(kind('lease_end'), (e) => `${e.card} ${e.ref}`);
  const leases = group(
    kind('lease').map((g): Lease => {
      const end = ends.get(`${g.card} ${g.ref}`)?.find((e) => e.pos > g.pos);
      return { card: g.card, pos: g.pos, role: g.data.role, endPos: end?.pos ?? '', how: end?.data.how ?? '', noCode: end?.data.no_code === true };
    }),
    (l) => l.card,
  );

  const mergedHeads = new Set(kind('pull').filter((e) => e.data.state === 'merged').map((e) => `${e.data.repo} ${e.data.head}`));
  /** The newest look of each branch that holds commits which are in no merge. */
  const unmerged = new Map<string, string[]>();
  for (const b of last('branch', (e) => e.ref).values()) {
    if (b.data.unmerged && !mergedHeads.has(`${b.data.repo} ${b.data.head}`)) for (const card of b.data.cards) unmerged.set(card, [...(unmerged.get(card) ?? []), b.pos]);
  }

  const byCard = group(all.filter((e) => e.card !== ''), (e) => e.card);
  const out: Judged[] = [];
  for (const [card, events] of byCard) {
    const born = events.filter((e) => e.kind === 'card');
    if (!born.length) continue;
    const first = born.reduce((a, b) => (b.at < a.at ? b : a));
    if (first.data.kind === 'goal') continue;
    const ofKind = (k: string): E[] => events.filter((e) => e.kind === k);
    const back = events.filter((e) => e.kind === 'sent_back' || (e.kind === 'verdict' && e.data.pass === false));
    const start = back.at(-1)?.pos ?? '';
    const after = start > first.at ? start : first.at;
    const own = [...(named.get(card) ?? [])].filter((p) => !bringsBack(p));
    const open = own.filter((p) => p.state === 'open' || p.state === 'draft');
    const merges = own.filter((p) => p.state === 'merged').map((p): Merge => {
      const s = repos.get(p.repo);
      const hot = isHot(p);
      const way = s?.hotfix as Data;
      const owes = hot && !everIn.has(`base:${p.repo} ${p.merge}`)
        && ![...pulls.values()].some((b) => b.repo === p.repo && b.state === 'merged' && b.base === way.base && b.branch === way.branch && b.mergedAt > p.mergedAt);
      // a hotfix is looked at on production; a card that deploys nothing, a merge that changes nothing the test site runs, and a
      // repository without a test site need none
      const onTest = hot ? runsNow.has(`${s?.production} ${p.merge}`) : !s?.test_site || field(card, 'deploy') === 'none' || p.offSite || runsNow.has(`${s.test_site} ${p.merge}`);
      return { pull: p, now: p.mergedPos > after, inProduction: !s?.production || everIn.has(`${s.production} ${p.merge}`), onTest, owes };
    });
    const now = merges.filter((m) => m.now);
    const leased = leases.get(card) ?? [];
    const builders = leased.filter((l) => l.role !== 'verify' && !l.endPos);
    const more = (unmerged.get(card) ?? []).some((pos) => pos > start);
    const lastBuild = leased.filter((l) => l.role === 'build' && l.pos > start).at(-1);
    const noCode = lastBuild?.how === 'handed_over' && lastBuild.noCode && !open.length && !own.some((p) => p.state === 'merged' && p.mergedPos > start);
    const early = leased.filter((l) => l.role !== 'verify' && l.pos < start && (!l.endPos || l.endPos > start)).map((l) => l.pos).sort()[0];
    const handed = open.some((p) => p.state === 'open' && !p.refused && p.headPos > (early ?? start));

    const verdict = ofKind('verdict').at(-1);
    const judged: string[] = verdict?.data.merges ?? [];
    const accepted = !!verdict && verdict.data.pass === true && verdict.pos > start
      && (!judged.length || merges.some((m) => judged.includes(m.pull.merge)))
      && !ofKind('carried').some((e) => !e.data.closed && e.pos > verdict.pos)
      && verdict.data.verify === field(card, 'verify')
      && now.every((m) => judged.includes(m.pull.merge));
    const released = now.length ? now : merges.filter((m) => judged.includes(m.pull.merge));

    const dropped = ofKind('dropped').at(-1);
    const carried = ofKind('carried').at(-1);
    const state = ((): State => {
      if (dropped && dropped.pos > start) return 'dropped';
      if (carried?.data.closed && carried.pos > start) return 'done';
      if (accepted && !open.length) return merges.some((m) => m.owes) ? 'to_merge' : released.some((m) => !m.inProduction) ? 'to_release' : 'done';
      const goesOn = now.length > 0 && builders.some((l) => l.pos > (now.map((m) => m.pull.mergedPos).sort().at(-1) as string));
      if (now.length && !open.length && !goesOn && !more) return 'to_verify';
      if (builders.length) return 'working';
      if (noCode) return 'to_verify';
      if (held(card, merges)) return 'to_start';
      if (now.length && !open.length && more) return 'working';
      return handed ? 'to_merge' : 'to_start';
    })();
    out.push({
      card, state, round: 1 + back.length,
      merges: now.map((m) => m.pull.merge).sort(),
      unreleased: now.filter((m) => !m.inProduction).map((m) => m.pull.merge).sort(),
      untested: now.filter((m) => !m.onTest).map((m) => m.pull.merge).sort(),
    });
  }

  /** A person put the card aside, and nothing that lifts it came after. */
  function held(card: string, merges: Merge[]): boolean {
    const said = (byCard.get(card) as E[]).filter((e) => e.kind === 'field' && e.ref === 'hold');
    // words of one moment have no order: one of them that holds is enough
    const moment = said.filter((e) => e.at === said.at(-1)?.at);
    // one that another of them followed from is past
    const newest = moment.filter((e) => !moment.some((c) => c.cause != null && c.cause === e.seq));
    if (!newest.some((e) => !['', '0', 'false'].includes(word(e.data.value)))) return false;
    const since = (newest.at(-1) as E).pos;
    const leased = leases.get(card) ?? [];
    if (leased.some((l) => l.role === 'build' && l.pos > since)) return false;
    // work that began after the hold, was not merged when first seen, and is merged now
    return !merges.some(({ pull }) => {
      const seen = seenOfRef.get(pull.ref) as E[];
      const oldest = seen.filter((e) => e.at === (seen[0] as E).at);
      const e = oldest.find((x) => x.data.state !== 'merged') ?? (oldest[0] as E);
      if (e.pos <= since || e.data.state === 'merged') return false;
      if (kind('branch').some((b) => b.ref === `${pull.repo}:${e.data.branch}` && b.pos < since)) return false;
      const began = leased.filter((l) => l.role !== 'verify' && l.pos < e.pos).map((l) => l.pos).sort().at(-1) ?? e.pos;
      return began > since;
    });
  }
  return out.sort((a, b) => (a.card < b.card ? -1 : 1));
}
