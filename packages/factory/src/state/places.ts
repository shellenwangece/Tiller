// Where a card stands on its line and who has it, in the words the pages draw with. The state and the labels come from
// states.sql; here they only get a station, a holder and the times at which the card came to each station.
import type { CardRow, State } from '../contract/states.ts';
import type { Log, Settings } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';

export type LineDef = Omit<NonNullable<Shapes['flow']['line']>, 'stations'> & {
  /** The cards of this line; the line without it takes the rest. `p0`: also every P0 card of a repository that no other line names. */
  repos?: string[];
  p0?: boolean;
  stations: (NonNullable<Shapes['flow']['line']>['stations'][number] & { setup?: string })[];
};
type Row = Shapes['cockpit.lists']['all'][number];
/** Who has it, before the lists sort it: what the pages show is the list it stands in (buckets.ts). */
type Holder = 'ai' | 'machine' | 'queued' | 'parked' | 'you' | 'outside' | 'none';
/**
 * Every reason a card can wait for. A new one is added here, and then the build asks who watches it: alerts/alarms.ts.
 * A refusal to start is no reason of its own: it is the `why` of a wait.
 */
export type WaitFor = 'worker' | 'verify' | 'cards' | 'awaits_parked' | 'wait' | 'event' | 'checks_on_head' | 'landing' | 'staging_batch' | 'production' | 'backmerge' | 'release' | 'coordinator' | 'review_failed' | 'no_time' | 'wait_due' | 'failed' | 'no_clauses' | 'no_rule';
type Waits = Omit<NonNullable<Row['waits']>, 'for'> & { for?: WaitFor };
type Step = { at: string; station: string };
export type Place = {
  key: string; title: string; state: State; line: string; station: string; since: string; holder: Holder; waits?: Waits;
  priority?: string; type?: string; goal?: string; goal_at: string;
  created: string; first_work?: string; /** Accepted, or closed by a person. */ done_at?: string; live_at?: string; rounds: number; back_at?: string;
  steps: Step[]; /** Tiller's own review of an open head said NOT OK or failed, and no record has passed it. */ review_failed?: boolean; /** Work on it has begun, in any round. */ begun: boolean; /** It has cards that had to be done first. */ waited: boolean; verify: string; merged_at?: string;
};

const listOf = (v: unknown): string[] => {
  try {
    const x: unknown = JSON.parse(String(v));
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
};

/** The lines of the settings; without any, one line that has a station for every state. */
export function linesOf(settings: Settings): LineDef[] {
  const own = (settings.state?.lines ?? []) as LineDef[];
  if (own.length) return own;
  const s = (id: string, kind: string, group: string) => ({ id, kind, group });
  return [{ id: 'main', stage_groups: ['work', 'check', 'done'], stations: [s('registered', 'intake', 'work'), s('ready', 'ready', 'work'), s('building', 'work', 'work'), s('pr_ci', 'review', 'work'), s('merged', 'merge', 'check'), s('test_room', 'deploy', 'check'), s('gate', 'gate', 'done'), s('done', 'done', 'done')] }];
}
const byKind = (l: LineDef, ...kinds: string[]): string | undefined => kinds.map((k) => l.stations.find((s) => s.kind === k)?.id).find(Boolean);
const mainLine = (lines: LineDef[]): LineDef => lines.find((l) => !l.repos && !l.p0) ?? (lines[0] as LineDef);

/** A line that ends at an app store: it builds in the cloud and has no release gate. */
const toStore = (l: LineDef): boolean => l.stations.some((s) => s.kind === 'cloud') && !l.stations.some((s) => s.kind === 'gate');

/** The accepted cards that an app store lacks: `only` when nothing else of theirs waits for production, `also` when
 * something does (REQ-725). */
export function storeWaits(log: Log, settings: Settings): Map<string, 'only' | 'also'> {
  const named = new Set(linesOf(settings).filter(toStore).flatMap((l) => l.repos ?? []));
  if (!named.size) return new Map();
  const store = new Set(settings.repos.filter((r) => [r.id, ...r.aliases].some((n) => named.has(n))).map((r) => r.id));
  const lacks = log.all('SELECT DISTINCT card, repo FROM merged WHERE in_production = 0').map((r) => ({ card: String(r.card), store: store.has(String(r.repo)) }));
  const rest = new Set(lacks.filter((l) => !l.store).map((l) => l.card));
  return new Map(lacks.filter((l) => l.store).map((l) => [l.card, rest.has(l.card) ? 'also' : 'only'] as const));
}

/** After these a card can stand elsewhere. */
export const MOVES = ['card', 'field', 'carried', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'branch', 'link', 'review', 'arrived', 'build', 'run', 'question', 'answer', 'message', 'wait', 'wait_end', 'setting'] as const;
/** The settings the places were made with: a file that was read again has new objects in it. */
const used = new WeakMap<Log, { lines: unknown; repos: unknown; n: number }>();
/** Everything above for every card, in one pass over the log. Made once for all who ask, until something moved a card or a minute is over: some labels change with the clock. */
export function placesOf(log: Log, settings: Settings): ReadonlyMap<string, Place> {
  const [lines, repos, had] = [settings.state?.lines, settings.repos, used.get(log)];
  const now = had && had.lines === lines && had.repos === repos ? had : { lines, repos, n: (had?.n ?? 0) + 1 };
  used.set(log, now);
  const minute = String(log.one('SELECT now() AS at')?.at).slice(0, 16);
  return log.derived('places', MOVES, () => allPlaces(log, settings), `${minute} ${now.n}`);
}
function allPlaces(log: Log, settings: Settings): Map<string, Place> {
  const lines = linesOf(settings);
  const names = new Map(settings.repos.flatMap((r) => [r.id, ...r.aliases].map((n) => [n, r])));
  const fields = new Map<string, Record<string, { value: string; at: string }>>();
  for (const f of log.all(`SELECT card, name, value, pos FROM field WHERE name IN ('title', 'priority', 'labels', 'goal', 'repo', 'depends_on') AND value IS NOT NULL`)) {
    const mine = fields.get(String(f.card)) ?? {};
    mine[String(f.name)] = { value: String(f.value), at: String(f.pos).slice(0, 24) };
    fields.set(String(f.card), mine);
  }
  const labels = new Map<string, Map<string, string[]>>();
  for (const l of log.kept('SELECT card, label, about FROM label')) {
    const mine = labels.get(String(l.card)) ?? new Map<string, string[]>();
    labels.set(String(l.card), mine.set(String(l.label), [...(mine.get(String(l.label)) ?? []), String(l.about ?? '')]));
  }
  const queue = new Map(log.kept('SELECT card, role FROM queue').map((q, i) => [String(q.card), { place: i + 1, role: String(q.role) }]));
  const pulls = new Map<string, { local: boolean; held: boolean }>();
  for (const p of log.all(`SELECT p.card, p.held, s.local FROM now_pull p LEFT JOIN repo s ON s.repo = p.repo WHERE p.state IN ('open', 'draft')`)) // a check or a review that is still to come is Tiller's own to bring (user, 2026-12-28): the card waits for it, not for anybody
    pulls.set(String(p.card), { local: !!p.local, held: (JSON.parse(String(p.held)) as string[]).some((h) => !OWN_TO_BRING.includes(h)) });

  // which branch the card's work goes into says which line it is on: straight into production's is the hotfix line, also
  // without P0; into the branch of the work is not, also with P0. Before there is a pull request P0 says it
  const hot = new Set<string>();
  const usual = new Set<string>();
  for (const p of log.all(`SELECT p.card, p.ref IN (SELECT ref FROM hot) AS hot FROM now_pull p JOIN repo s ON s.repo = p.repo WHERE p.state <> 'closed' AND s.hot_branch IS NOT NULL AND (p.base = s.hot_base OR p.ref IN (SELECT ref FROM hot))`)) (p.hot ? hot : usual).add(String(p.card));
  const lineFor = (card: string): LineDef => {
    const f = fields.get(card) ?? {};
    const fast = lines.find((l) => l.p0);
    if (hot.has(card) && fast) return fast;
    const repo = names.get(f.repo?.value ?? '');
    const own = repo && lines.find((l) => l.repos?.some((r) => r === repo.id || repo.aliases.includes(r)));
    return own ?? (f.priority?.value === 'P0' && !usual.has(card) ? fast : undefined) ?? mainLine(lines);
  };
  // where a hotfix that is not in production yet is on its way: the newest deploy of its merge
  const deploys = new Map(log.all(`SELECT m.card, r.data ->> 'state' AS state, max(r.pos) AS pos FROM merged m JOIN event r ON r.kind = 'run' AND r.data ->> 'sha' = m.merge_sha AND r.data ->> 'what' = 'deploy' WHERE m.hot AND NOT m.on_test GROUP BY m.card`).map((r) => [String(r.card), String(r.state)]));
  const steps = log.derived('steps', STEPS, () => stepsOf(log, hot));
  const known = new Map<string, string | undefined>();
  const stationAt = (line: LineDef, step: string): string | undefined => {
    const key = `${line.id} ${step}`;
    if (!known.has(key)) known.set(key, stationOf(line, step));
    return known.get(key);
  };
  // a line with a station `dev_ci`: a merged card stands there until a green run of the base began after its merge (user, 2026-12-28)
  const baseGreen = String(log.one(`SELECT max(strftime('%Y-%m-%dT%H:%M:%fZ', at, '-' || coalesce(data ->> '$.seconds', 0) || ' seconds')) AS at FROM event WHERE kind = 'run' AND data ->> '$.branch' = 'dev' AND data ->> '$.what' = 'check' AND data ->> '$.state' = 'green'`)?.at ?? '');
  const judging = new Set(log.all(`SELECT card FROM now_lease WHERE role = 'verify' AND end_pos IS NULL`).map((r) => r.card));
  const taken = new Set(log.all('SELECT card FROM taken').map((r) => r.card));
  const onEvent = new Set(log.all(`SELECT card FROM wait WHERE kind = 'wait' AND until IS NULL AND note LIKE '[%'`).map((r) => r.card));
  const still = new Set(log.all('SELECT card FROM still_held').map((h) => h.card));
  const yours = new Set(log.all('SELECT card FROM for_you').map((h) => h.card));
  // jobs/review.ts stores how its run of each head ended
  const unpassed = new Set(log.all(`SELECT p.card FROM now_pull p JOIN event e ON e.kind = 'reading' AND e.ref IN ('review:' || p.ref || '@' || p.head, 'shop:' || p.ref || '@' || p.head)
    WHERE p.state = 'open' AND iif(e.ref LIKE 'shop:%', p.held LIKE '%blank_shop_pass_missing%', coalesce(p.review_ok, 0) = 0) AND e.data ->> '$.value.state' = 'not_ok'`).map((r) => r.card));
  // one that was refused stays with the coordinator; one whose run failed is run again by Tiller itself (user, 2026-12-28)
  for (const [card, p] of pulls) if (unpassed.has(card)) p.held = true;
  // the newest lease of the card is a script that ran its commands and did not pass: the page says a verifier is needed
  const scriptFailed = new Set(log.all(`SELECT l.card FROM event l JOIN event e ON e.kind = 'lease_end' AND e.card = l.card AND e.ref = l.ref AND e.pos > l.pos
    WHERE l.kind = 'lease' AND l.data ->> 'tool' = 'script' AND e.data ->> 'why' LIKE 'script:%'
    AND l.pos = (SELECT max(pos) FROM event WHERE kind = 'lease' AND card = l.card)`).map((r) => r.card));
  const out = new Map<string, Place>();
  const phone = storeWaits(log, settings);
  const storeLine = lines.find(toStore);
  for (const c of log.all('SELECT * FROM card ORDER BY card') as (CardRow & { closed_before: number })[]) {
    const f = fields.get(c.card) ?? {};
    // only the phone app still waits for it: it stands on that app's line, not at the web gate (REQ-725)
    const line = (c.state === 'to_release' && phone.get(c.card) === 'only' ? storeLine : undefined) ?? lineFor(c.card);
    const l = labels.get(c.card) ?? new Map<string, string[]>();
    const t = steps.get(c.card) ?? { steps: [], rounds: 1 };
    const id = (step: string): string | undefined => stationAt(line, step);
    const mine: Step[] = [];
    for (const s of t.steps) {
      // a hotfix passed its gate before the verdict: after it comes the way back
      const station = id(s.station === 'accepted' && hot.has(c.card) ? 'backmerge' : s.station);
      if (station && mine.at(-1)?.station !== station) mine.push({ at: s.at, station });
    }
    const pull = pulls.get(c.card);
    const q = queue.get(c.card);
    const begun = t.first_work !== undefined || !['to_start', 'dropped'].includes(c.state);
    const built = t.env && ['to_verify', 'to_release'].includes(c.state) ? id(`env:${t.env}`) : undefined;
    const now = c.state === 'dropped' ? mine.at(-1)?.station : id((hot.has(c.card) ? hotStep(c, l, deploys.get(c.card)) : undefined) ?? stepNow(c, l, t, pull));
    // a build that holds the card moves it on, never back: the test site comes after the build it runs
    const far = (s: string | undefined): number => line.stations.findIndex((x) => x.id === s);
    // merged and not on the test site: it waits for the dev CI, then for the test build; nothing waits at the merge itself
    const after = c.state === 'to_verify' && l.has('needs_test_site') && !built && !!t.merged && far('dev_ci') >= 0 ? (t.merged > baseGreen ? 'dev_ci' : 'test_build') : undefined;
    const station = (after && far(after) >= 0 ? after : far(built) > far(now) ? built : now) ?? line.stations[0]?.id ?? '';
    const held = heldBy(c, l, pull, q, begun, still.has(c.card), yours.has(c.card), { judging: judging.has(c.card), taken: taken.has(c.card), onEvent: onEvent.has(c.card) });
    const { holder } = held;
    const waits: Waits | undefined = held.waits?.for === 'verify' && scriptFailed.has(c.card) ? { ...held.waits, script_failed: true } : held.waits;
    const type = listOf(f.labels?.value)[0];
    out.set(c.card, {
      key: c.card, title: f.title?.value ?? c.card, state: c.state, line: line.id, station, since: mine.findLast((s) => s.station === station)?.at ?? mine.at(-1)?.at ?? c.created, holder, ...(waits ? { waits } : {}),
      ...(f.priority ? { priority: f.priority.value } : {}), ...(type ? { type } : {}), ...(f.goal?.value ? { goal: f.goal.value } : {}), goal_at: f.goal?.at ?? '',
      created: c.created, ...(t.first_work ? { first_work: t.first_work } : {}), ...(c.state === 'done' || c.state === 'to_release' ? { done_at: t.accepted ?? t.merged ?? c.created } : {}),
      ...(t.live && c.state === 'done' ? { live_at: t.live } : {}), ...(t.merged ? { merged_at: t.merged } : {}), rounds: Math.max(c.round, t.rounds), ...(t.back ? { back_at: t.back } : {}),
      steps: mine, ...(unpassed.has(c.card) ? { review_failed: true } : {}), begun, waited: listOf(f.depends_on?.value).length > 0, verify: c.verify,
    });
  }
  deadWaits(out);
  return out;
}

/** A card that waits for a shelved one goes on by nobody's doing, nor does one that waits for it: somebody has to look. */
function deadWaits(places: Map<string, Place>): void {
  for (let more = true; more; ) {
    more = false;
    for (const p of places.values()) {
      if (p.waits?.for !== 'cards') continue;
      if (!p.waits.on?.some((k) => places.get(k)?.holder === 'parked' || places.get(k)?.waits?.for === 'awaits_parked')) continue;
      p.waits = { for: 'awaits_parked', on: p.waits.on };
      more = true;
    }
  }
}

type Told = { /** The last build that held it, of those that are no site. */ env?: string; steps: Step[]; rounds: number; first_work?: string; accepted?: string; merged?: string; live?: string; back?: string };
/** What `stepsOf` reads; which card a pull request and a hotfix is of comes with the pull requests and their links. */
const STEPS = ['card', 'field', 'carried', 'sent_back', 'lease', 'verdict', 'pull', 'arrived', 'link', 'review', 'setting'] as const;
/** When each card came to each step, over all its rounds. */
function stepsOf(log: Log, hot: ReadonlySet<string>): Map<string, Told> {
  const out = new Map<string, Told>();
  const owners = new Map<string, string[]>();
  const add = (card: string, at: string, station: string): Told => {
    const t = out.get(card) ?? { steps: [], rounds: 1 };
    out.set(card, t);
    if (t.steps.at(-1)?.station !== station) t.steps.push({ at, station });
    return t;
  };
  const sites = new Map(log.all('SELECT test_site, production FROM repo').flatMap((r) => [[String(r.test_site), 'test'], [String(r.production), 'live']] as const));
  const refs = new Map<string, string[]>();
  for (const p of log.all('SELECT card, ref FROM now_pull')) refs.set(String(p.ref), [...(refs.get(String(p.ref)) ?? []), String(p.card)]);
  const rows = log.each(`SELECT at, kind, card, ref, data ->> 'role' AS role, data ->> 'state' AS state, data ->> 'merge' AS merge_sha, data ->> 'pass' AS pass, data ->> 'closed' AS closed, data ->> 'rounds' AS rounds, data ->> 'first_work_at' AS first_work
    FROM event WHERE kind IN ('card', 'carried', 'sent_back', 'lease', 'verdict', 'pull', 'arrived') OR kind = 'field' AND ref = 'verify' ORDER BY pos`);
  for (const r of rows) {
    const [at, card] = [String(r.at), String(r.card)];
    if (r.kind === 'card') add(card, at, 'registered');
    else if (r.kind === 'field') {
      if (out.get(card)?.steps.at(-1)?.station === 'registered') add(card, at, 'ready');
    } else if (r.kind === 'carried') {
      const t = add(card, at, r.closed ? 'done' : out.get(card)?.merged ? 'merged' : 'ready');
      if (r.closed) t.accepted = at;
      if (r.first_work) t.first_work = String(r.first_work);
      t.rounds = Number(r.rounds ?? t.rounds);
    } else if (r.kind === 'sent_back' || (r.kind === 'verdict' && !r.pass)) Object.assign(add(card, at, 'again'), { back: at });
    else if (r.kind === 'verdict') Object.assign(add(card, at, 'accepted'), { accepted: at });
    else if (r.kind === 'lease') {
      if (r.role === 'verify') continue;
      const t = add(card, at, out.get(card)?.steps.at(-1)?.station === 'review' ? 'review' : 'building');
      t.first_work ??= at;
    } else if (r.kind === 'pull') {
      for (const c of refs.get(String(r.ref)) ?? []) {
        if (r.state === 'closed' || !out.has(c)) continue;
        const t = add(c, at, r.state === 'merged' ? 'merged' : 'review');
        t.first_work ??= at;
        if (r.state === 'merged' && r.merge_sha && !owners.get(String(r.merge_sha))?.includes(c)) {
          t.merged = at;
          owners.set(String(r.merge_sha), [...(owners.get(String(r.merge_sha)) ?? []), c]);
        }
      }
    } else {
      for (const c of owners.get(String(r.merge_sha)) ?? []) {
        const now = out.get(c)?.steps.at(-1)?.station;
        // the branch of the work is no place a card stands at
        if (String(r.ref).startsWith('base:')) continue;
        // a hotfix has no test site and no build of its own on the way; in production it is not finished
        if (hot.has(c)) {
          if (sites.get(String(r.ref)) === 'live') (out.get(c) as Told).live = at;
        } else if (sites.get(String(r.ref)) === 'test' && now === 'merged') add(c, at, 'test');
        // a build of the phone app that holds it: the road to the store has a station for each
        else if (!sites.has(String(r.ref))) Object.assign(add(c, at, `env:${r.ref}`), { env: String(r.ref) });
        else if (sites.get(String(r.ref)) === 'live') {
          (out.get(c) as Told).live = at;
          if (now === 'accepted') add(c, at, 'done');
        }
      }
    }
  }
  return out;
}

/** The station of a line for a step of the work. A line without that station has the card one step earlier. */
function stationOf(l: LineDef, step: string): string | undefined {
  if (step.startsWith('env:')) return l.stations.find((s) => s.env === step.slice(4))?.id;
  const build = byKind(l, 'work');
  switch (step) {
    case 'registered': return byKind(l, 'intake');
    case 'ready': return byKind(l, 'ready', 'intake');
    case 'building': return build;
    case 'again': return build && `before:${build}`;
    case 'review': return byKind(l, 'review', 'work');
    case 'merged': return byKind(l, 'merge', 'main', 'review');
    case 'test': return byKind(l, 'deploy', 'merge');
    // the steps of a hotfix only
    case 'gate': return byKind(l, 'gate', 'review', 'work');
    case 'ci': return byKind(l, 'cloud', 'main', 'merge');
    case 'launch': return byKind(l, 'launch', 'cloud', 'main', 'merge');
    case 'judge': return byKind(l, 'accept', 'deploy', 'merge');
    case 'backmerge': return byKind(l, 'backmerge', 'gate', 'done');
    // a line without a gate ends at the verdict, the phone's at the store
    case 'accepted': return byKind(l, 'gate') ?? (l.stations.some((s) => s.kind === 'cloud') ? byKind(l, 'merge') : byKind(l, 'done'));
    default: return byKind(l, 'done');
  }
}

/** Where a hotfix stands, when the usual step is not it: gate, main, cloud, launch, production, the check there, the way back. */
function hotStep(c: CardRow, l: ReadonlyMap<string, string[]>, deploy: string | undefined): string | undefined {
  if (c.state === 'to_merge') return l.has('needs_backmerge') ? 'backmerge' : l.has('at_gate') ? 'gate' : undefined;
  if (c.state !== 'to_verify' || !c.hot) return undefined;
  if (!l.has('needs_production')) return 'judge';
  return deploy === 'running' ? 'ci' : deploy === 'green' ? 'launch' : 'merged';
}

/** The step a card stands at now. */
function stepNow(c: CardRow, l: ReadonlyMap<string, string[]>, t: Told, pull: { local: boolean } | undefined): string {
  switch (c.state) {
    case 'to_start': return pull && !pull.local ? 'review' : t.back && (c.builds === 0 || t.steps.at(-1)?.station === 'again') ? 'again' : t.first_work ? 'building' : c.verify ? 'ready' : 'registered';
    case 'working': return pull && !pull.local ? 'review' : 'building';
    case 'to_merge': return pull?.local ? 'building' : 'review';
    case 'to_verify': return l.has('needs_test_site') ? 'merged' : 'test';
    case 'to_release': return 'accepted';
    default: return 'done';
  }
}

/** Who has it and what it waits for. A person comes first, then who works on it, then what it waits for. */
const OWN_TO_BRING = ['checks_missing', 'review_missing', 'blank_shop_pass_missing'];

function heldBy(c: CardRow, l: ReadonlyMap<string, string[]>, pull: { local: boolean; held: boolean } | undefined, q: { place: number; role: string } | undefined, begun: boolean, still: boolean, yours: boolean, now: { judging: boolean; taken: boolean; onEvent: boolean }): { holder: Holder; waits?: Waits } {
  if (c.state === 'done' || c.state === 'dropped') return { holder: 'none' };
  if (l.has('asked_you')) return { holder: 'you' };
  if (now.taken && !yours && !l.get('waits_for_person')?.some((who) => who !== 'coordinator')) return { holder: 'ai' };
  if (l.has('more_to_merge')) return { holder: 'machine', waits: { for: 'coordinator' } };
  if (c.state === 'working' || l.has('verifying') || now.judging) return { holder: l.has('by_hand') ? 'you' : 'ai' };
  if (yours) return { holder: 'you' };
  // the coordinator is no outside person: a worker that stopped with a question waits here, not on somebody's reply
  if (l.has('waits_for_person')) return l.get('waits_for_person')?.[0] === 'coordinator' ? { holder: 'machine', waits: { for: 'coordinator' } } : { holder: 'outside' };
  // a time the coordinator set is its answer to the failed checks: the card waits for that time (user, 2026-12-28, REQ-824)
  if (l.has('failed_often') && !l.has('not_before')) return { holder: 'machine', waits: { for: 'coordinator', why: 'failed_often' } };
  if (l.has('answered')) return { holder: 'machine', waits: { for: 'coordinator' } };
  if (l.has('facts_conflict')) return { holder: 'machine', waits: { for: 'coordinator', why: 'facts_conflict' } };
  if (l.has('after')) return { holder: 'machine', waits: { for: 'cards', on: [...new Set(l.get('after'))].sort() } };
  const at = l.get('not_before')?.[0];
  if (at !== undefined) return { holder: 'machine', waits: { for: now.onEvent ? 'event' : 'wait', ...(at ? { at } : {}) } };
  if (still) return { holder: 'machine', waits: { for: 'coordinator' } };
  if (l.has('on_hold')) return { holder: 'parked' };
  if (c.state === 'to_release') return { holder: 'machine', waits: { for: 'release' } };
  if (l.has('needs_backmerge')) return { holder: 'machine', waits: { for: 'backmerge' } };
  if (l.has('at_gate')) return { holder: 'you' };
  if (c.state === 'to_merge') return { holder: 'machine', waits: { for: pull?.held ? 'coordinator' : pull?.local ? 'landing' : 'checks_on_head' } };
  if (l.has('needs_test_site')) return { holder: 'machine', waits: { for: 'staging_batch' } };
  if (l.has('needs_production')) return { holder: 'machine', waits: { for: 'production' } };
  if (q) {
    const waits: Waits = { for: q.role === 'verify' ? 'verify' : 'worker', place: q.place };
    // a card nobody has begun yet stands in the store, not in somebody's way
    return { holder: begun ? 'queued' : 'none', waits };
  }
  return { holder: 'none', waits: { for: l.has('stuck') ? 'failed' : l.has('no_verify') ? 'no_clauses' : 'no_rule' } };
}
