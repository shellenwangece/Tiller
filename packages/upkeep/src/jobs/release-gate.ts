// The gate of a release: which build of the test site goes to production, what it carries and whose that is, and what is
// proven about it. Everything in the range ships: there is no way to leave a commit out.
import { matchesGlob } from 'node:path';
import type { Log, Settings } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import type { Commit, History, Range } from './release-git.ts';
import type { JobSettings } from './settings.ts';

type Pipeline = NonNullable<Shapes['cockpit.release_pipeline']>;
export type Gate = NonNullable<Pipeline['gate']>;
type Decision = Shapes['decisions']['open'][number];
type Row = Decision['evidence'][number];
export type Change = NonNullable<NonNullable<Decision['scope']>['changes']>[number] & { approved: boolean };
export type Target = { repo: Settings['repos'][number]; env: string; from: string };
type Build = { sha: string; at: string };
type Batch = Build & { range: Range; changes: Change[]; items: string[] };
export type Proposal = { base?: Build; batches: Batch[]; pick?: Batch; /** A build came to the test site, whatever it holds. */ builds: number };

/** A name that starts with a dot is a name like any other. */
const undot = (path: string): string => path.replace(/(^|[/{,])\./g, '$1_dot_');
export const fits = (file: string, glob: string): boolean => matchesGlob(undot(file), undot(glob));

/** The page shows four; more are looked at because the first clean one may stand further back. */
const BATCHES = 8;

export function targetOf(settings: Settings, o: JobSettings['release']): Target | undefined {
  const repo = settings.repos.find((r) => r.production && r.test_site && (!o.repo || r.id === o.repo));
  return repo && { repo, env: repo.production as string, from: repo.test_site as string };
}

/** Every build that ran in an environment, the newest sighting first, each once. */
export const buildsOf = (log: Log, env: string): Build[] =>
  log.all(`SELECT data ->> 'sha' AS sha, max(at) AS at, max(pos) AS pos FROM event WHERE kind = 'build' AND ref = ? GROUP BY 1 ORDER BY pos DESC`, env).map((r) => ({ sha: String(r.sha), at: String(r.at) }));

export const titleOf = (log: Log, card: string): string => String(log.one(`SELECT value FROM field WHERE card = ? AND name = 'title'`, card)?.value ?? card);

/** What `attribute` reads of the log, once for all builds: `card_pull` and `pull` are worked out whole at every look, so not one look per commit. */
function known(log: Log, question: string) {
  const state = new Map(log.all('SELECT card, state FROM card').map((c) => [String(c.card), String(c.state)]));
  const pulls = new Map(log.all(`SELECT p.merge_sha, p.ref, e.data ->> 'title' AS title FROM pull p JOIN event e ON e.pos = p.pos WHERE p.state = 'merged' AND p.merge_sha IS NOT NULL`).map((p) => [String(p.merge_sha), { ref: String(p.ref), title: String(p.title ?? '') }]));
  const cardsOf = new Map<string, string[]>();
  for (const r of log.all('SELECT ref, card FROM card_pull ORDER BY card')) cardsOf.set(String(r.ref), [...(cardsOf.get(String(r.ref)) ?? []), String(r.card)]);
  const byName = new Map(log.events('answer').filter((a) => a.ref.startsWith(`${question}:change:`)).map((a) => [a.data.text, a.data.by]));
  return { state, pulls, cardsOf, byName };
}

/** Whose each commit is: the cards of the pull request that brought it, an `Item:` line, or a person who accepted it by name. */
function attribute({ state, pulls, cardsOf, byName }: ReturnType<typeof known>, commits: Commit[]): Change[] {
  const accepted = (card: string): boolean => ['done', 'to_release'].includes(state.get(card) ?? '');
  const via = new Map<string, { ref: string; title: string }>();
  for (const c of commits) {
    const pull = pulls.get(c.sha);
    if (pull) for (const x of [c.sha, ...c.side.filter((s) => !pulls.has(s) && !via.has(s))]) via.set(x, pull);
  }
  return commits.map((c) => {
    const pull = via.get(c.sha);
    const title = pull?.title || c.title;
    const all = pull ? (cardsOf.get(pull.ref) ?? []).filter((k) => state.has(k)) : [];
    // a card that was dropped is out as long as another one carries the change; all the others must be accepted
    const open = all.filter((k) => state.get(k) !== 'dropped');
    const cards = open.length ? open : all.length ? all : c.items.filter((k) => state.has(k)).slice(0, 1);
    const item = cards.find((k) => !accepted(k)) ?? cards[0];
    if (item) return { commit: c.sha, title, attributed_to: { item }, approved: accepted(item), ...(accepted(item) ? { accepted_by: 'decision' } : {}) };
    if (c.empty) return { commit: c.sha, title, attributed_to: { accepted_change: 'empty_merge' }, approved: true };
    const by = byName.get(c.sha);
    return by ? { commit: c.sha, title, attributed_to: { accepted_change: by }, approved: true } : { commit: c.sha, title, attributed_to: 'none', approved: false };
  });
}

/** Git cannot say what a build brings: then what the log knows of it, the merges seen there and not in production, and the build itself. Never "nothing". */
function guessed(log: Log, t: Target, sha: string): Commit[] {
  const seen = log.all(`SELECT a.data ->> 'merge' AS sha FROM event a WHERE a.kind = 'arrived' AND a.ref = ?1 AND NOT EXISTS (SELECT 1 FROM event b WHERE b.kind = 'arrived' AND b.ref = ?2 AND b.data ->> 'merge' = a.data ->> 'merge') ORDER BY a.pos DESC LIMIT 200`, t.from, t.env).map((r) => String(r.sha));
  return [...new Set([sha, ...seen])].map((x) => ({ sha: x, title: '', items: [], empty: false, side: [] }));
}

/** The newest build of the test site with nothing unaccepted in it; without one, the newest, with what holds it. */
export async function propose(log: Log, history: History, t: Target, question: string): Promise<Proposal> {
  const base = buildsOf(log, t.env)[0];
  const builds = buildsOf(log, t.from);
  const found: (Build & { range: Range })[] = [];
  let old = 0;
  for (const b of base ? builds : []) {
    const range = await history.range((base as Build).sha, b.sha);
    // builds from before the last release bring nothing; a few of them in a row, and there is nothing further back
    if (range.ok && !range.commits.length && ++old >= 3) break;
    if (range.ok && !range.commits.length) continue;
    found.push({ ...b, range });
    if (found.length >= BATCHES) break;
  }
  // after git, in one go: all builds are judged by the log as it is at one moment
  const facts = found.length ? known(log, question) : undefined;
  const batches: Batch[] = found.map((b) => {
    const changes = attribute(facts as ReturnType<typeof known>, b.range.ok ? b.range.commits : guessed(log, t, b.sha));
    return { ...b, changes, items: [...new Set(changes.flatMap((c) => (typeof c.attributed_to === 'object' && 'item' in c.attributed_to && c.approved ? [c.attributed_to.item] : [])))].sort() };
  });
  const clean = batches.find((b) => b.range.ok && b.changes.every((c) => c.approved));
  const pick = clean ?? batches[0];
  return { ...(base ? { base } : {}), batches, ...(pick ? { pick } : {}), builds: builds.length };
}

/** The checks on a commit: the newest run of each workflow. */
export function checksOn(log: Log, sha: string): 'green' | 'red' | 'open' | 'none' {
  const runs = log.derived(`checks on ${sha}`, ['run'], () => log.all(`SELECT data ->> 'state' AS state, max(pos) AS pos FROM event WHERE kind = 'run' AND data ->> 'sha' = ? AND data ->> 'what' NOT IN ('deploy', 'e2e') GROUP BY data ->> 'workflow'`, sha).map((r) => r.state));
  return !runs.length ? 'none' : runs.includes('red') ? 'red' : runs.every((s) => s === 'green') ? 'green' : 'open';
}

export function gateOf(log: Log, p: Proposal, o: { passphrase: boolean; running: boolean }): Gate {
  const batches: Gate['batches'] = p.batches.map((b) => {
    if (!b.range.ok) return { sha: b.sha, at: b.at, ok: false, held: b.range.why, items: [] };
    const items = b.changes.map((c) => {
      const item = typeof c.attributed_to === 'object' && 'item' in c.attributed_to ? c.attributed_to.item : undefined;
      return { key: item ?? c.commit.slice(0, 7), title: item ? titleOf(log, item) : c.title, verdict: c.approved ? ('ok' as const) : item ? ('not_verified' as const) : ('no_item' as const), commit: c.commit };
    });
    const ok = b.changes.every((c) => c.approved);
    return { sha: b.sha, at: b.at, ok, ...(ok ? {} : { held: 'unverified' }), items };
  });
  const good = p.batches.find((b) => batches.some((x) => x.ok && x.sha === b.sha));
  const ci = good && checksOn(log, good.sha);
  const said = { green: 'checks_passed', red: 'checks_failed', open: 'checks_skipped', none: 'no_checks_on_version' };
  const checks: Gate['checks'] = [
    { id: 'verified', ok: !!good, ...(good ? {} : { text: batches.length ? 'all_held' : 'no_build' }) }, { id: 'ci', ok: ci === 'green', ...(ci ? { text: said[ci] } : {}) },
    { id: 'passphrase', ok: o.passphrase }, { id: 'no_run', ok: !o.running }, { id: 'new_content', ok: !!good },
  ];
  const files = good?.range.ok ? good.range.files.filter((f) => fits(f, '**/migrations/**')) : [];
  return { ...(good && p.base ? { pick: { sha: good.sha, base: p.base.sha, commits: good.changes.length, items: good.items, migrations: files } } : {}), batches, checks, can_start: checks.every((c) => c.ok) };
}

/**
 * All that stops a release from here: the checks of the gate, the open rows of the record, the switch and the lock. `cards`:
 * those behind it; a change of nobody stands there with its commit.
 */
export function blockersOf(gate: Gate, evidence: Row[], o: { switchedOff: boolean; locked: boolean }): NonNullable<Gate['blockers']> {
  const newest = gate.batches[0];
  const unaccepted = [...new Set(newest?.items.filter((i) => i.verdict !== 'ok').map((i) => i.key))];
  const check = (id: Gate['checks'][number]['id']) => gate.checks.find((c) => c.id === id);
  const verified = check('verified');
  const out: NonNullable<Gate['blockers']> = [];
  const add = (id: string, cards: string[] = []): void => void out.push({ id, cards });
  if (o.switchedOff) add('switched_off');
  if (!verified?.ok) add(!newest ? 'no_build' : newest.held && newest.held !== 'unverified' ? newest.held : 'all_held', unaccepted);
  const ci = check('ci');
  if (verified?.ok && !ci?.ok) add(ci?.text ?? 'checks_failed', gate.pick?.items);
  if (!check('passphrase')?.ok) add('passphrase');
  if (!check('no_run')?.ok) add('no_run');
  if (o.locked) add('locked');
  // the rows of the record that keep the button shut; scope and checks are said above
  if (verified?.ok) for (const e of evidence) if (e.id !== 'scope' && e.id !== 'checks' && (e.status === 'gap' || (e.status === 'unknown' && !e.non_blocking))) add(e.id, e.id === 'staging' && unaccepted.length ? unaccepted : gate.pick?.items);
  return out;
}

/** The record the person decides on,as the page shows it: `about` of the question. `had`: the one of before. */
export function recordOf(log: Log, p: Proposal, t: Target, o: JobSettings['release'], now: number, had?: Partial<Decision>): Partial<Decision> | undefined {
  const { base, pick } = p;
  if (!base || !pick) return undefined;
  const { sha, range, changes, items } = pick;
  const open = changes.filter((c) => !c.approved).length;
  const row = (id: string, status: Row['status'], text: string, more: Partial<Row> = {}): Row => ({ id, claim: id, status, text, facts: [], needs: 'observed', has: status === 'unknown' ? null : 'observed', ...more }) as Row;
  const ci = checksOn(log, sha);
  const rerun = { as_of: sha, close_with: { command: 'rerun_checks' as const, label: 'rerun' } };
  const on = buildsOf(log, t.from)[0];
  const backup = log.one(`SELECT ref, at, data, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE 'backup:%'`);
  const hours = backup?.data ? Number((JSON.parse(String(backup.data)) as { value: { age_h?: number } }).value.age_h) + (now - Date.parse(String(backup.at))) / 3_600_000 : NaN;
  const fresh = hours <= o.backup_max_h ? 'ok' : 'gap';
  // its age alone is no news: the record would be a new one every hour, and an answer on its way would be too late
  const before = had?.evidence?.find((e) => e.id === 'backup');
  const evidence: Row[] = [
    range.ok ? row('scope', open ? 'gap' : 'ok', open ? `unapproved:${open}` : `items:${items.length}`, { needs: 'authorized', has: open ? null : 'authorized', as_of: sha }) : row('scope', range.why === 'history_unknown' ? 'unknown' : 'gap', `${range.why}:0`, { needs: 'authorized', has: null, as_of: sha }),
    row('checks', ci === 'green' ? 'ok' : ci === 'none' ? 'unknown' : 'gap', { green: 'checks_passed', red: 'checks_failed', open: 'checks_skipped', none: 'no_checks_on_version' }[ci], rerun),
    on?.sha === sha ? row('staging', 'ok', 'runs_candidate', { as_of: sha }) : row('staging', 'gap', `runs_other:${on?.sha.slice(0, 7)}`, { as_of: sha }),
    ...o.risk.map((r) => {
      const n = range.ok ? range.files.filter((f) => r.paths.some((g) => fits(f, g))).length : 0;
      const more = { claim: r.dimension, as_of: sha, ...(r.unknown_blocks === false ? { non_blocking: true } : {}) };
      return r.paths.length && range.ok ? row(`risk:${r.dimension}`, n ? 'warn' : 'ok', `count:${n}`, { ...more, ...(n && r.irreversible ? { irreversible: true } : {}) }) : row(`risk:${r.dimension}`, 'unknown', 'unknown', { ...more, close_with: { command: 'assess_risk', label: 'assess' } });
    }),
    Number.isNaN(hours) ? row('backup', 'unknown', 'no_data_yet') : before?.status === fresh ? before : row('backup', fresh, `age_h:${Math.floor(hours)}`),
    row('rollback', 'unknown', 'not_measured'),
  ].map((r) => (r.status === 'unknown' && o.non_blocking.includes(r.id) ? { ...r, non_blocking: true } : r));
  return {
    kind: 'release', subject: `release:${t.env}`, title: t.env, target: { env: t.env, route: 'release' }, base: base.sha, version: sha, ...(range.ok ? { build: { kind: 'tree', value: range.tree } } : {}),
    scope: { items, changes }, evidence, ...({ consequence: { approve: 'release.approve', send_back: 'release.send_back', defer: 'defer' }, required_right: 'release' } as object),
  };
}
