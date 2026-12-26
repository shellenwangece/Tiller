// Where the version on its way to production stands, for the drawing and the phone: the accepted cards at the gate, the release
// branch, the build, the launch, production. A step nobody can tell is `unknown`, and only a build seen in production is a
// launch, never a merge.
import type { Log, Settings } from '../../../factory/src/contract/ports.ts';
import type { Shapes } from '../../../factory/src/contract/shapes.ts';
import { storeWaits } from '../../../factory/src/state/places.ts';
import type { History } from './release-git.ts';
import { titleOf, type Target } from './release-gate.ts';
import { runsOf } from './release-road.ts';

type Journey = NonNullable<Shapes['cockpit.release_journey']>;
type Stage = Journey['stages'][number];
type Station = { id: string; kind: string; release?: { source: string } };
type Line = { repos?: string[]; p0?: boolean; stations: Station[] };
const HOUR = 3_600_000;
/** A deploy that ended well is seen in production within this; later nobody can say where the build is. */
const LANDING_MS = HOUR / 2;

function stationsOf(settings: Settings): Station[] {
  const lines = (settings.state.lines ?? []) as Line[];
  return (lines.find((l) => !l.repos && !l.p0) ?? lines[0])?.stations ?? [];
}
/** What an environment ran, one build after the other, each since when. */
export function changesOf(log: Log, env: string): { sha: string; at: string }[] {
  return log.events('build', { ref: env }).map((b) => ({ sha: b.data.sha, at: b.at })).filter((b, i, all) => all[i - 1]?.sha !== b.sha);
}
export const newest = (log: Log, t: Target, branch: string, states: string[]): { ref: string; sha: string | null; at: string } | undefined => {
  const p = log.one(`SELECT p.ref, p.merge_sha, p.at, max(p.at) AS last, (SELECT min(at) FROM event f WHERE f.kind = 'pull' AND f.ref = p.ref) AS first FROM pull p JOIN event e ON e.pos = p.pos
    WHERE p.repo = ?1 AND e.data ->> 'base' = ?2 AND p.state IN (SELECT value FROM json_each(?3)) AND p.ref NOT IN (SELECT ref FROM hot)`, t.repo.id, branch, JSON.stringify(states));
  return p?.ref ? { ref: String(p.ref), sha: p.merge_sha as string | null, at: String(states.includes('merged') ? p.at : p.first) } : undefined;
};

type Landing = { sha: string; from: string; at: string };
/** The builds that came to production within a day, and the last one, each with the one before it. */
const landings = (builds: { sha: string; at: string }[], now: number): Landing[] =>
  builds.slice(1).map((b, i) => ({ ...b, from: (builds[i] as { sha: string }).sha })).filter((b, i, all) => i === all.length - 1 || now - Date.parse(b.at) <= 24 * HOUR);

/** The pairs of commits the journey needs to know about, asked of git before it is drawn. */
export async function prepare(log: Log, t: Target, branch: string, history: History, now: number): Promise<void> {
  const builds = changesOf(log, t.env);
  const [prod, before] = [builds.at(-1)?.sha, builds.at(-2)?.sha];
  const head = newest(log, t, branch, ['merged'])?.sha ?? prod;
  if (prod && head) await history.has(prod, head);
  if (prod && before) await history.has(before, prod);
  for (const c of landings(builds, now)) await history.range(c.from, c.sha);
  if (head) for (const w of waitingFor(log, t)) await history.has(head, w.merge);
}
/** Accepted cards that production does not have. */
const waitingFor = (log: Log, t: Target): { card: string; merge: string; since: string }[] => log.all(`SELECT c.card, m.merge_sha AS merge, max(m.at), (SELECT max(v.at) FROM event v WHERE v.card = c.card AND v.kind = 'verdict') AS since
    FROM card c JOIN merged m ON m.card = c.card AND m.in_production = 0 WHERE c.state = 'to_release' AND m.repo = ? GROUP BY c.card ORDER BY c.card`, t.repo.id).map((r) => ({ card: String(r.card), merge: String(r.merge), since: String(r.since) }));

export function journeyOf(log: Log, settings: Settings, t: Target, branch: string, history: History, now: number): Journey {
  const stations = stationsOf(settings);
  const place = (...kinds: string[]): string => kinds.map((k) => stations.find((s) => s.kind === k)?.id).find(Boolean) ?? '';
  const builds = changesOf(log, t.env);
  const prod = builds.at(-1);
  const merged = newest(log, t, branch, ['merged']);
  const head = merged?.sha ?? prod?.sha;
  const pull = newest(log, t, branch, ['open', 'draft']);
  const shipped = !!prod && !!head && history.seen(prod.sha, head) === true;
  /** Production ran this version and left it again. */
  const back = !shipped && builds.some((b) => b.sha === head);
  const site = log.one('SELECT ok FROM seen WHERE ref = ?', `site:${t.env}`);
  const run = log.one(`SELECT ref, data ->> 'state' AS state, at, max(pos) AS pos, (SELECT min(at) FROM event f WHERE f.kind = 'run' AND f.ref = event.ref) AS first FROM event WHERE kind = 'run' AND data ->> 'what' = 'deploy' AND data ->> 'repo' = ?1 AND data ->> 'sha' = ?2`, t.repo.id, head ?? '');
  const deploy = run?.ref ? { run: String(run.ref), state: run.state === 'running' ? ('running' as const) : run.state === 'green' ? ('done' as const) : ('failed' as const), at: String(run.first), ...(run.state === 'running' ? {} : { ended: String(run.at) }) } : undefined;
  const road = runsOf(log).find((r) => r.mode === 'live' && r.left.merge === head);
  const waiting = waitingFor(log, t);
  const inHead = (merge: string): boolean => !!head && history.seen(head, merge) === true;
  // 待放行 is every accepted card that is not in production (the state's own word, `to_release`), also of another
  // repository: what is not on the way with this version stands at the gate
  const mine = new Set(waiting.map((w) => w.card));
  const others = log.all(`SELECT c.card, (SELECT max(v.at) FROM event v WHERE v.card = c.card AND v.kind = 'verdict') AS since FROM card c WHERE c.state = 'to_release' ORDER BY c.card`).map((r) => ({ card: String(r.card), merge: '', since: String(r.since) })).filter((w) => !mine.has(w.card));
  const accepted = [...waiting, ...others];
  const atGate = accepted.filter((w) => !w.merge || !inHead(w.merge));
  // the drawing has one frame per product: the store's holds what the app store lacks, the web one all the rest, so a
  // card that only the phone app still waits for is in the store's frame alone (REQ-725)
  const phone = storeWaits(log, settings);
  const phoneOnly = (card: string): boolean => phone.get(card) === 'only';
  const frame = (of: typeof accepted): { waiting: number; since?: string } => ({ waiting: of.length, ...(of.length ? { since: of.map((w) => w.since).sort()[0] as string } : {}) });

  /** After a step that is not through, the later ones wait. */
  let blocked = false;
  const stateOf = (source: string): Pick<Stage, 'state' | 'at' | 'run'> => {
    if (source === 'gate') return { state: atGate.length ? 'waiting' : 'idle' };
    if (source === 'base') {
      blocked = !!pull;
      return pull ? { state: 'running', at: pull.at, run: pull.ref } : head ? { state: 'done', ...(merged ? { at: merged.at } : {}) } : { state: 'not_connected' };
    }
    if (source === 'none') return { state: shipped ? 'done' : 'not_connected' };
    if (source === 'env' && !prod) return { state: 'not_connected' };
    if (blocked) return { state: 'waiting' };
    if (shipped) return { state: 'done', ...(source === 'env' ? { at: prod.at } : {}) };
    if (source === 'env') return back ? { state: 'failed', at: prod?.at as string } : { state: site?.ok ? 'waiting' : 'unknown' };
    if (!head) return { state: 'not_connected' };
    const on = deploy ? { at: deploy.ended ?? deploy.at, run: deploy.run } : {};
    if (source === 'ci') {
      blocked = !deploy || deploy.state === 'running';
      // one run builds and deploys: when it failed, how far the build got is not known
      return { state: !deploy ? 'waiting' : deploy.state === 'failed' ? 'unknown' : deploy.state, ...on };
    }
    const rocket = road?.stages.find((s) => s.stage === 'rocket');
    if (rocket && rocket.state !== 'waiting') {
      blocked = rocket.state !== 'ok';
      return { state: rocket.state === 'ok' ? 'done' : rocket.state, ...(rocket.at ? { at: rocket.at } : {}), run: road?.id as string };
    }
    blocked = !back;
    if (!deploy || deploy.state === 'running') return { state: 'waiting' };
    return { state: deploy.state === 'failed' ? 'failed' : back ? 'done' : now - Date.parse(deploy.ended as string) > LANDING_MS ? 'unknown' : 'running', ...on };
  };
  const stages: Stage[] = stations.filter((s) => s.release).map((s) => ({ id: s.id, source: s.release?.source ?? 'none', count: 0, ...stateOf(s.release?.source ?? 'none') }));

  // the cards stand at the gate, or with the version at the furthest step that is through or busy
  const gate = stages.find((s) => s.source === 'gate')?.id;
  const busy = stages.findLast((s) => !['gate', 'env'].includes(s.source) && ['running', 'failed', 'done', 'unknown'].includes(s.state))?.id;
  const count = (id: string | undefined, n = 1): void => {
    const s = stages.find((x) => x.id === id);
    if (s) s.count += n;
  };
  // the gate's number is 待放行, all of it; a step on the way counts those of them that this version carries
  count(gate, accepted.length);
  const batch: Journey['batch'] = accepted.map((w) => {
    const step = w.merge && inHead(w.merge) ? (busy ?? gate) : gate;
    if (step !== gate) count(step);
    return { key: w.card, title: titleOf(log, w.card), verified: true, station: place('gate', 'done'), since: w.since, ...(step ? { step } : {}), ...(phone.has(w.card) ? { phone: phone.get(w.card) as 'only' | 'also' } : {}) };
  });
  const outside: Journey['outside'] = [];
  for (const c of log.all(`SELECT c.card, c.on_test, c.state FROM card c WHERE c.state IN ('to_verify', 'to_start', 'working', 'to_merge') AND EXISTS (SELECT 1 FROM merged m WHERE m.card = c.card AND m.repo = ? AND m.in_production = 0 AND NOT m.hot) ORDER BY c.card`, t.repo.id)) {
    const row = { key: String(c.card), title: titleOf(log, String(c.card)), station: c.state === 'to_verify' ? place('merge') : place('work') };
    if (c.on_test) batch.push({ ...row, station: c.state === 'to_verify' ? place('deploy', 'accept') : row.station, verified: false });
    else outside.push(row);
  }
  batch.sort((a, b) => (a.key < b.key ? -1 : 1));

  /** The finished cards whose merge is in what a build brought. */
  const came = (l: Landing): string[] => {
    const range = history.told(l.from, l.sha);
    const shas = range?.ok ? range.commits.map((c) => c.sha) : [];
    return log.all(`SELECT DISTINCT p.card FROM card_pull p JOIN card c ON c.card = p.card WHERE p.merge_sha IN (SELECT value FROM json_each(?)) AND c.state = 'done' ORDER BY 1`, JSON.stringify(shas)).map((r) => String(r.card));
  };
  const today = landings(builds, now).filter((l) => now - Date.parse(l.at) <= 24 * HOUR);
  const env = stages.find((s) => s.source === 'env')?.id;
  const arrivedToday = [...new Set(today.flatMap(came))].sort().map((key) => ({ key, title: titleOf(log, key), station: env ?? '' }));
  count(env, arrivedToday.length);
  const from = builds.at(-2)?.sha;
  const went = !!prod && !!from && history.seen(from, prod.sha) === true;
  const forward = went ? undefined : prod && from ? { ...prod, from } : undefined;
  return {
    sha: head ?? null, stages, batch, outside, shipped: arrivedToday, gate: { ...frame(accepted), held: batch.filter((b) => !b.verified).length, ...(phone.size ? { web: frame(accepted.filter((w) => !phoneOnly(w.card))), phone: frame(accepted.filter((w) => phone.has(w.card))) } : {}) },
    ...(prod ? { production: { ...prod, up: !!site?.ok } } : {}), ...(forward ? { landed: { ...forward, cards: came(forward) } } : {}), ...(went && prod && from ? { rolled_back: { ...prod, from } } : {}),
    ...(deploy ? { deploy } : {}), ...(pull ? { pull: { ref: pull.ref, at: pull.at } } : {}),
  };
}
