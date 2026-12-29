// why-long: all eleven alerts in one list, with the helpers and the memory they share.
// The eleven alerts. Each says what goes wrong when nobody acts, what in the log speaks for it, and who else can say so. Nothing
// here lights anything: round.ts does, and only when the witness says yes. An answer that did not come is "not known".
import { hostname } from 'node:os';
import { LATE_MS, type Alarm, type Env, type Evidence, type Log, type Outside, type Reading, type Witness } from '../contract/ports.ts';
import { bucketsOf, WAITING } from '../state/buckets.ts';
import { Cards } from '../state/cards.ts';
import { STATES_REF } from '../state/check.ts';
import { boardOf, idleNow, refusedBy, startable } from '../state/decide.ts';
import { storeWaits, type WaitFor } from '../state/places.ts';
import { straysOf } from '../state/strays.ts';
import { diskFloor } from '../state/disk-floor.ts';
import { agentHeld, coordinatorWaits, movedAt, parked } from './coordinator.ts';
import { hung } from './hung.ts';
import { PHONE_PUSH } from '../outside/phone-push.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const ASK_MS = 30_000;
const ms = (iso: unknown): number => Date.parse(String(iso));
const ago = (now: string, by: number): string => new Date(ms(now) - by).toISOString();
const span = (from: string, now: string): string => {
  const min = Math.max(0, Math.round((ms(now) - ms(from)) / MIN));
  return min < 120 ? `${min} min` : `${Math.round(min / 60)} h`;
};

/** The last reading of everything under a name, with when it began to say so. */
type Read = { ref: string; since: string; ok: boolean; value: Record<string, unknown> };
const readings = (log: Log, prefix: string): Read[] =>
  log.all(`SELECT ref, data, at, max(pos) AS pos FROM event WHERE kind = 'reading' AND ref LIKE ? || '%' GROUP BY ref`, prefix).map((r) => {
    const d = JSON.parse(String(r.data)) as { ok: boolean; value: Record<string, unknown> };
    return { ref: String(r.ref), since: String(r.at), ok: d.ok, value: d.value };
  });
const answered = (log: Log, source: string): string => String(log.one('SELECT answered_at AS at FROM seen WHERE ref = ?', source)?.at ?? '');
/** Somebody has them already, or knows what they wait for. */
const parkedCards = (log: Log): Set<unknown> => new Set(log.all(`SELECT card FROM label WHERE label IN ('not_before', 'waits_for_person', 'asked_you', 'answered', 'on_hold', 'after')`).map((r) => r.card));
/** Several unrelated sources that stopped answering at once have one cause: this machine. Then nothing is known of any of them. */
const blind = (log: Log, now: string): boolean => {
  const all = log.all(`SELECT ref, ok, answered_at AS at FROM seen WHERE asked_at > ? AND ref NOT LIKE 'local:%'`, ago(now, 5 * MIN));
  const away = new Set(all.filter((r) => !r.ok && !(r.at && String(r.at) > ago(now, 2 * MIN))).map((r) => String(r.ref).split(':')[0]));
  return away.size >= 3;
};

const says = (from: string, at: string, v: boolean | undefined): Witness => ({ from, at, says: v === undefined ? 'unknown' : v ? 'yes' : 'no' });
async function asked(ask: Outside, source: string): Promise<Reading | undefined> {
  try {
    const r = await ask.ask(source, ASK_MS);
    return r.ok && r.answered_at ? r : undefined;
  } catch {
    return undefined; // no answer says nothing about the other side
  }
}
const valueOf = (r: Reading | undefined, ref: (ref: string) => boolean): Record<string, unknown> | undefined => {
  const e = r?.events.find((x) => x.kind === 'reading' && ref(x.ref ?? ''));
  return e?.kind === 'reading' ? e.data.value : undefined;
};

type Settings = { probes?: { env: string; monitor?: string }[]; services?: { id: string; kind: string }[]; backups?: Record<string, string> };
/** A disk is low when this much of its room or of its file numbers is used; the disks of this machine also have floors in the settings. */
const DISK_PCT = 80;
const IDLE_MS = 10 * MIN;
/** A card could start and a place is free; a worker's process is gone and its attempt is still open: both pass in seconds. */
const DISPATCH_MS = 2 * MIN;
const HANDOVER_MS = 5 * MIN;
/** Who watches a wait: `card-stuck` after `ms`, or what is named in `by`. */
type Watch = { ms: number } | { by: string };
/**
 * Every reason a card can wait for has its line here; one without does not compile. A refused start: REFUSED_MS. What waits
 * for the coordinator is counted from coordinator.ts, not from the list the card stands in.
 */
const WAITS: Record<WaitFor, Watch> = {
  cards: { ms: 24 * HOUR },
  awaits_parked: { ms: HOUR },
  staging_batch: { ms: 4 * HOUR },
  checks_on_head: { ms: 2 * HOUR },
  production: { ms: 2 * HOUR },
  backmerge: { ms: 2 * HOUR },
  landing: { ms: HOUR },
  coordinator: { ms: 2 * HOUR },
  review_failed: { ms: 2 * HOUR },
  failed: { ms: 2 * HOUR },
  no_clauses: { ms: 2 * HOUR },
  no_rule: { ms: HOUR },
  no_time: { ms: HOUR },
  wait_due: { ms: HOUR },
  worker: { by: 'card-stuck, when a place is free and nobody starts it; a full house is an ordinary turn' },
  verify: { by: 'card-stuck, when a place is free and nobody starts it; a full house is an ordinary turn' },
  wait: { by: 'its own time: once that has passed it is wait_due' },
  event: { by: 'its own time, when somebody has to look: once that has passed it is wait_due' },
  release: { by: 'no alert: an accepted card stands in the release list, never in these' },
};
const REFUSED_MS = HOUR;
const limitOf = (why: string): number | undefined => {
  const watch = (WAITS as Record<string, Watch | undefined>)[why];
  return watch && 'ms' in watch ? watch.ms : undefined;
};

/** A wait for other cards begins when they were named, which can be long after the card came to its station. */
const namedAt = (log: Log, card: string, since: string): string => [since, String(log.one(`SELECT max(at) AS at FROM (
  SELECT at FROM wait WHERE card = ?1 AND kind = 'wait'
  UNION ALL SELECT substr(pos, 1, 24) FROM field WHERE card = ?1 AND name = 'depends_on')`, card)?.at ?? '')].sort()[1] as string;

export function alarms(env: Env, machine_ = hostname(), cards = new Cards(env)): Alarm[] {
  const { log, settings } = env;
  const outside = (): Settings => settings.outside as Settings;
  /** Asked again at this moment: is it still so? The answer is in the log when `ask` comes back. */
  const again = (a: () => Alarm, source: (e: Evidence) => string) => async (e: Evidence, ask: Outside, _w: unknown, now: string): Promise<Witness> => {
    const r = await asked(ask, source(e));
    return says(source(e), now, r && a().evidence(log, now).some((x) => x.on === e.on));
  };
  const lowDisks = (value: Record<string, unknown>, ref: string): { disk: string; says: string }[] =>
    Object.entries(value).flatMap(([k, v]) => {
      const disk = /^disk:(.+):used_pct$/.exec(k)?.[1];
      if (!disk) return [];
      const free = (Number(value[`disk:${disk}:size_gb`]) * (100 - Number(v))) / 100;
      const files = Number(value[`disk:${disk}:inodes_pct`]);
      const full = Number(v) >= DISK_PCT || free < (diskFloor(settings, ref.slice(8), disk, machine_) ?? 0);
      const says = [...(full ? [`is ${Math.round(Number(v))}% full`] : []), ...(files >= DISK_PCT ? [`has ${Math.round(files)}% of its file numbers used`] : [])];
      return says.length ? [{ disk, says: says.join(' and ') }] : [];
    });
  const self = (ref: string): boolean => ref === `machine:${machine_}`;

  const production: Alarm = {
    code: 'production-down', phone: true, fix: 'Look at the site and its last release; go back to the release before if it began there.',
    evidence: (l, now) =>
      l.all('SELECT DISTINCT production FROM repo WHERE production IS NOT NULL').flatMap(({ production: site }) => {
        const ref = `site:${site}`;
        const last = l.one('SELECT * FROM seen WHERE ref = ?', ref);
        const bad = readings(l, ref).find((r) => r.ref === ref && !r.ok);
        if (!last || Number(last.late_ms) >= LATE_MS) return [];
        // it said so itself, twice; or it gave no answer to two questions, half a minute apart, while our own loop was on time
        const since = bad ? bad.since : last.ok || !last.answered_at ? undefined : String(last.answered_at);
        if (!since || ms(last.asked_at) - ms(since) < (bad ? 30_000 : 55_000)) return [];
        const what = bad?.value.status ? `answers its health check with HTTP ${bad.value.status}` : 'does not answer its health check';
        return [{ on: `env:${site}`, since, text: `${site} ${what} for ${span(since, now)}`, facts: [ref] }];
      }),
    witness: async (e, ask, _w, now) => {
      const name = outside().probes?.find((p) => p.env === e.on.slice(4))?.monitor;
      const up = name ? valueOf(await asked(ask, 'monitors'), (ref) => ref === `monitor:${name}`)?.up : undefined;
      return says('UptimeRobot', now, typeof up === 'boolean' ? !up : undefined);
    },
  };

  const line: Alarm = {
    code: 'line-stuck', phone: false, fix: 'See what holds it: the merge timer, a label, the deploy of the test site; finish it by hand or send the card back.',
    evidence: (l, now) => {
      const out: Evidence[] = [];
      const parked = parkedCards(l);
      const worked = agentHeld(l);
      // what waits for the coordinator is not let off by a delay
      const owed = new Set<unknown>(coordinatorWaits(l).map((w) => w.card));
      // accepted work that does not go out (REQ-582): only where the release by itself has ever run
      const site = l.events('auto').length ? l.one('SELECT production AS env FROM repo WHERE production IS NOT NULL AND test_site IS NOT NULL')?.env : undefined;
      if (site) {
        // what only the app store still lacks is not held by this line (user, 2026-12-28)
        const stores = storeWaits(log, settings);
        const old = l.all(`SELECT c.card, max(v.at) AS at FROM card c JOIN event v ON v.kind = 'verdict' AND v.card = c.card WHERE c.state = 'to_release' GROUP BY c.card HAVING max(v.at) < ? ORDER BY 2`, ago(now, 48 * HOUR)).filter((r) => stores.get(String(r.card)) !== 'only');
        const oldest = old[0];
        if (oldest) out.push({ on: `env:${site}`, since: String(oldest.at), text: `${old.length} accepted cards wait for ${site}, ${oldest.card} for ${span(String(oldest.at), now)}`, facts: old.slice(0, 10).map((r) => String(r.card)) });
      }
      // green and not merged; a finished branch without a remote has no checks
      for (const p of l.all(`SELECT p.ref, p.at, p.cards, s.local FROM pull p JOIN repo s ON s.repo = p.repo WHERE p.state = 'open' AND NOT p.conflict AND p.held = '[]' AND coalesce(p.review_ok, 1) AND (p.checks = 'green' OR s.local) AND p.at < ?`, ago(now, HOUR))) {
        const cards = JSON.parse(String(p.cards)) as string[];
        if (cards.some((c) => parked.has(c) || worked.has(c) || l.one('SELECT 1 AS x FROM card WHERE card = ? AND state <> ?', c, 'to_merge'))) continue;
        out.push({ on: `pr:${p.ref}`, since: String(p.at), text: `${p.ref} (${cards.join(', ') || 'no card'}) is finished and not merged for ${span(String(p.at), now)}`, facts: [String(p.ref)] });
      }
      // commits that nobody goes on with hold their card in work
      // counted from the last merge at the earliest: the look at the branch can be older than that merge, and is taken again later.
      // And from the end of the last run: until then somebody did go on with it
      for (const b of l.all(`SELECT * FROM (SELECT m.card, u.ref, max(u.since, coalesce((SELECT max(g.at) FROM merged g WHERE g.card = m.card), ''), coalesce((SELECT max(end_at) FROM lease e WHERE e.card = m.card), '')) AS since
        FROM label m JOIN unmerged u ON u.card = m.card AND u.ref = m.about WHERE m.label = 'more_to_merge') WHERE since < ?`, ago(now, HOUR)))
        if (!worked.has(String(b.card)) && (!parked.has(b.card) || owed.has(b.card))) out.push({ on: `branch:${b.ref}`, since: String(b.since), text: `${b.card} is merged, but ${b.ref} holds commits in no merge for ${span(String(b.since), now)}, and nobody goes on with it`, facts: [String(b.card)] });
      const waiting = l.all(`SELECT m.card, m.at FROM merged m JOIN card c ON c.card = m.card WHERE c.state = 'to_verify' AND NOT m.on_test AND NOT m.hot AND m.at < ? ORDER BY m.at`, ago(now, 2 * HOUR));
      const first = waiting[0];
      if (first) out.push({ on: 'env:test-site', since: String(first.at), text: `${new Set(waiting.map((w) => w.card)).size} merged cards wait for the test site, ${first.card} for ${span(String(first.at), now)}`, facts: waiting.slice(0, 10).map((w) => String(w.card)) });
      const tests = new Set(l.all('SELECT DISTINCT test_site FROM repo WHERE test_site IS NOT NULL').map((r) => `site:${r.test_site}`));
      for (const r of readings(l, 'site:')) if (tests.has(r.ref) && !r.ok && r.since < ago(now, 10 * MIN) && answered(l, r.ref) > ago(now, 2 * MIN)) out.push({ on: `env:${r.ref.slice(5)}`, since: r.since, text: `the test site is bad for ${span(r.since, now)}`, facts: [r.ref] });
      return out;
    },
    witness: (e, ask, w, now) => {
      const kind = e.on.slice(0, e.on.indexOf(':'));
      const rest = e.on.slice(kind.length + 1);
      const env_ = rest === 'test-site' ? log.one('SELECT test_site AS env FROM repo WHERE test_site IS NOT NULL')?.env : rest;
      return again(() => line, () => (kind === 'pr' || kind === 'branch' ? `pull:${rest}` : `site:${env_}`))(e, ask, w, now);
    },
  };

  /** The newest finished run of the check on each base branch: one that waits or runs says nothing, and hides nothing (REQ-822). */
  const baseRuns = (l: Log): { repo: string; branch: string; ref: string; sha: string; state: string; at: string; no_machine: unknown }[] =>
    l.all(`SELECT data ->> 'repo' AS repo, data ->> 'branch' AS branch, ref, data ->> 'sha' AS sha, data ->> 'state' AS state, data ->> 'no_machine' AS no_machine, max(at) AS at
      FROM event WHERE kind = 'run' AND data ->> 'what' = 'check' AND data ->> 'state' IN ('green', 'red') GROUP BY 1, 2`)
      .filter((r) => r.branch === 'main' || settings.repos.some((s) => s.id === r.repo && s.base === r.branch)) as ReturnType<typeof baseRuns>;
  const base: Alarm = {
    code: 'base-red', phone: false, fix: 'P0: find the commit that broke it, mend it or take it back, with [P0] in the title.',
    evidence: (l) => baseRuns(l).filter((r) => r.state === 'red' && !r.no_machine).map((r) => ({ on: `branch:${r.repo}:${r.branch}`, since: r.at, text: `the checks of ${r.repo} ${r.branch} are red on ${r.sha.slice(0, 8)}`, facts: [r.ref, r.sha] })),
    // lit at once: a second run of the same commit took an hour, and the next merge replaced it
    witness: async (_e, _ask, _w, now) => says('the run', now, true),
  };

  /** Attempts whose process was found gone, and when first. */
  const gone = new Map<string, string>();
  /** Cards that were refused a start, and since when that was seen. */
  const refused = new Map<string, string>();
  let freeSince = '';
  /** Cards shown as worked on that nobody holds, and since when that was seen. */
  const unheld = new Map<string, string>();
  /** The promises of the lists that are broken: see state/buckets.ts. */
  const buckets = (l: Log, now: string): Evidence[] => {
    const out: Evidence[] = [];
    const row = (card: string, since: string, text: string, ...facts: string[]): void => void out.push({ on: `item:${card}`, since, text: `${card} ${text}`, facts });
    const own =new Map(l.all(`SELECT g.card, g.ref FROM lease a JOIN event g ON g.pos = a.pos WHERE a.end_pos IS NULL AND g.data ->> 'unit' IS NOT NULL`).map((r) => [String(r.card), String(r.ref)]));
    const held = new Set(l.all('SELECT card FROM lease WHERE end_pos IS NULL UNION SELECT card FROM taken').map((r) => String(r.card)));
    const answered_ = new Set(l.all(`SELECT card FROM label WHERE label = 'answered'`).map((r) => String(r.card)));
    const lines = line.evidence(l, now);
    const unmergedPulls = new Set(lines.map((e) => e.on));
    const branches = new Set(lines.filter((e) => e.on.startsWith('branch:')).map((e) => e.facts[0]));
    // what waits for the coordinator stands here until the card moves on; an answer and a branch with more commits have their own alert
    const owed = coordinatorWaits(l);
    const worked = agentHeld(l);
    for (const w of owed) if (w.since <= ago(now, limitOf(w.why ?? 'coordinator') ?? (limitOf('coordinator') as number)) && !worked.has(w.card) && !answered_.has(w.card) && !branches.has(w.card)) row(w.card, w.since, `is stuck for ${span(w.since, now)}: ${w.why ?? 'coordinator'}`, '', 'bucket');
    const waiting = new Set(owed.map((w) => w.card));
    const all = bucketsOf(cards);
    const lists = new Map(all.map(([p, b]) => [p.key, b.list]));
    // one that waits for its worker stands there while the worker is started; the idle place says when none comes
    const starting = (b: (typeof all)[number][1]): boolean => b.waits?.for === 'worker' || b.waits?.for === 'verify';
    const loose = new Set(all.filter(([p, b]) => b.list === 'ai' && !starting(b) && !own.has(p.key) && !held.has(p.key)).map(([p]) => p.key));
    for (const card of unheld.keys()) if (!loose.has(card)) unheld.delete(card);
    for (const card of loose) if (!unheld.has(card)) unheld.set(card, now);
    for (const [p, b] of all) {
      const why = b.waits?.why ?? b.waits?.for;
      const attempt = own.get(p.key);
      if (b.list === 'ai' && attempt) row(p.key, p.since, `shows as worked on, and ${attempt} has no living process`, attempt, 'gone');
      else if (loose.has(p.key)) row(p.key, p.since, 'shows as worked on, and nobody holds it', '', 'unheld');
      // `none` holds what Tiller itself could not place (no_rule); a parked card is left to what it waits for
      if ((b.list !== 'stuck' && !WAITING.includes(b.list) && why !== 'no_rule') || !why || waiting.has(p.key) || parked(log, p.key)) continue;
      if (b.waits?.why && !refused.has(p.key)) refused.set(p.key, now);
      // what waits on an answer or on more commits has its own alert
      const limit = b.waits?.why ? REFUSED_MS : limitOf(why);
      // what stands behind a card that the user or an outside person has is already with them
      if (why === 'cards' && b.waits?.on?.some((k) => ['you', 'outside'].includes(lists.get(k) as string))) continue;
      // a card that only waits for the test site or a release is not stuck itself: line-stuck says it once, for the site
      if (why === 'staging_batch' || why === 'production' || why === 'backmerge' || why === 'release') continue;
      // a finished pull request that waits for its merge has its own alert too: line-stuck says it
      if ((why === 'landing' || why === 'checks_on_head') && l.all('SELECT ref FROM now_pull WHERE card = ?', p.key).some((r) => unmergedPulls.has(`pr:${r.ref}`))) continue;
      const since = b.waits?.why ? (refused.get(p.key) as string) : why === 'wait_due' ? String(b.waits?.at) : why === 'no_time' ? String(l.one(`SELECT at FROM wait WHERE card = ? AND kind = 'wait'`, p.key)?.at ?? p.since) :movedAt(log, p.key, why === 'cards' ? namedAt(l, p.key, p.since) : p.since);
      if (limit !== undefined && since <= ago(now, limit)) row(p.key, since, `is stuck for ${span(since, now)}: ${why}`, '', 'bucket');
    }
    const still = refusedBy(boardOf(env));
    // a card that is out of the queue while a start is tried keeps its time: the dispatcher still remembers why it was refused
    for (const card of refused.keys()) if (!still.has(card) && env.attempts.refusal?.(card, 'build') === undefined && env.attempts.refusal?.(card, 'verify') === undefined) refused.delete(card);
    // goingIsFree: a start that never comes to a lease must not reset how long nobody started
    const { idle } = idleNow(env, { goingIsFree: true });
    const next = idle ? startable(boardOf(env))[0] : undefined;
    if (!next) freeSince = '';
    else {
      const last = String(l.one(`SELECT max(at) AS at FROM event WHERE kind IN ('lease', 'lease_end')`)?.at ?? '');
      freeSince = [freeSince || now, last].sort()[1] as string;
      if (freeSince <= ago(now, DISPATCH_MS)) row(String(next.card), freeSince, `could start and a place is free for ${span(freeSince, now)}, and nobody started it`, '', 'bucket');
    }
    return out;
  };

  const stuck: Alarm = {
    code: 'card-stuck', phone: false, fix: 'Read how its last runs ended, change the card or its text, then send it on. Stuck or not started: remove what the alert names; `tiller drive` says why a card does not start. Held by an agent that Tiller did not start: see whether it still works; when it has ended, say so with tiller drive stop CARD.',
    evidence: (l, now) => {
      const held = straysOf(l, now).filter((s) => s.state !== 'recent' && l.one(`SELECT 1 AS x FROM card WHERE card = ? AND state NOT IN ('done', 'to_release', 'dropped')`, s.card))
        .map((s) => ({ on: `item:${s.card}`, since: s.since, text: `${s.card}: ${s.attempt}, which Tiller did not start, ${s.state === 'quiet' ? `has it and was not heard of for ${span(s.since, now)}` : `has it, and Tiller cannot tell whether it still works (last known ${s.since})`}. Look where it runs; if it has ended: tiller drive stop ${s.card}`, facts: [s.attempt, 'stray'] }));
      const parked = parkedCards(l);
      const worked = agentHeld(l);
      const spent =[...held, ...l.all(`SELECT s.card, s.about, (SELECT max(end_at) FROM lease e WHERE e.card = s.card) AS at, (SELECT attempt FROM lease e WHERE e.card = s.card ORDER BY pos DESC LIMIT 1) AS attempt FROM label s WHERE s.label = 'stuck'`)
        // where commits wait in no merge, the pull request of the last run may still be on its way: it is read a moment after the run ended
        .filter((r) => r.at && (String(r.at) <= ago(now, HANDOVER_MS) || !l.one('SELECT 1 AS x FROM now_unmerged WHERE card = ?', String(r.card))) && !parked.has(r.card) && !worked.has(String(r.card)) && !held.some((h) => h.on === `item:${r.card}`)).map((r) => ({ on: `item:${r.card}`, since: String(r.at), text: `${r.card}: ${r.about} runs, and nothing was handed over`, facts: [String(r.attempt)] }))];
      // one alert for a card
      return [...spent, ...buckets(l, now).filter((b) => !spent.some((s) => s.on === b.on))];
    },
    // a card that is worked on has its row in the log; with a living process that is no reason to stay lit
    over: async (e, attempts) => e.facts[1] === 'gone' && (await attempts.alive(e.facts[0] as string)) === 'yes',
    witness: async (e, ask, attempts, now) => {
      if (e.facts[1] === 'bucket') return says('its log', now, stuck.evidence(log, now).some((x) => x.on === e.on));
      // at a hand-over the list and the holder disagree for seconds (the places are made anew once a minute): only what stays counts
      if (e.facts[1] === 'unheld') return says('its log', now, stuck.evidence(log, now).some((x) => x.on === e.on) && (unheld.get(e.on.slice(5)) ?? now) <= ago(now, DISPATCH_MS));
      if (e.facts[1] === 'gone') {
        const attempt = e.facts[0] as string;
        const lives = await attempts.alive(attempt).catch(() => 'unknown' as const);
        if (lives !== 'no') return void gone.delete(attempt), says('systemd', now, lives === 'unknown' ? undefined : false);
        const first = gone.get(attempt) ?? now;
        gone.set(attempt, first);
        // the dispatcher ends it within seconds; one that stays open longer is not being ended
        return says('systemd', now, first <= ago(now, DISPATCH_MS));
      }
      // its transcript is read again. No answer is no sign of life: whether it has ended cannot be known, so somebody is asked
      if (e.facts[1] === 'stray') return says('its transcript', now, !(await asked(ask, 'usage')) || straysOf(log, now).some((s) => s.state !== 'recent' && s.attempt === e.facts[0]));
      const lives = await attempts.alive(e.facts[0] as string).catch(() => 'unknown' as const);
      return says('systemd', now, lives === 'unknown' ? undefined : lives === 'no');
    },
  };

  const settled = `NOT EXISTS (SELECT 1 FROM event d WHERE d.kind = 'message' AND d.data ->> 'kind' = 'done' AND d.data ->> 'answers' = `;
  /** A worker or an agent was sent to the card since, or it was closed. */
  const sentOrClosed = (card: string, since: string): boolean => agentHeld(log).has(card) || !!log.one(`SELECT 1 AS x FROM event WHERE card = ? AND at > ? AND kind IN ('lease', 'dropped', 'verdict')`, card, since);
  const word: Alarm = {
    code: 'your-word-waiting', phone: false, fix: 'Read it, do what it says, and settle its row in the inbox.',
    evidence: (l, now) => [
      ...l.all(`SELECT ref, card, at FROM event m WHERE kind = 'message' AND data ->> 'kind' IN ('message', 'answer', 'comment') AND at < ?1 AND ${settled} 'message:' || m.ref)
        AND NOT EXISTS (SELECT 1 FROM event r WHERE r.kind = 'message' AND r.data ->> 'kind' = 'reply' AND r.data ->> 'answers' = m.ref)`, ago(now, 30 * MIN)).map((r) => ({ r, on: r.card ? `item:${r.card}` : `message:${r.ref}`, what: 'a message' })),
      ...l.all(`SELECT s.about AS ref, s.card, max(a.at) AS at FROM label s JOIN card c ON c.card = s.card AND c.state NOT IN ('done', 'dropped') JOIN event a ON a.kind = 'answer' AND a.ref = s.about WHERE s.label = 'answered' GROUP BY s.about HAVING max(a.at) < ?`, ago(now, 30 * MIN)).map((r) => ({ r, on: `item:${r.card}`, what: 'an answer' })),
    ].map(({ r, on, what }) => ({ on, since: String(r.at), text: `${what} of yours${r.card ? ` on ${r.card}` : ''} was not used for ${span(String(r.at), now)}`, facts: [String(r.ref)] })),
    // somebody took it up without settling the row: then it was not forgotten
    over: async (e) => e.on.startsWith('item:') && sentOrClosed(e.on.slice(5), e.since),
    witness: async (e, _ask, _w, now) => {
      const card = e.on.startsWith('item:') ? e.on.slice(5) : '';
      const later = card && (sentOrClosed(card, e.since) || log.one(`SELECT 1 AS x FROM event WHERE card = ? AND at > ? AND kind IN ('sent_back', 'field', 'wait', 'told')`, card, e.since));
      return says('the log of the card', now, !later);
    },
  };

  const backup: Alarm = {
    code: 'backup-stale', phone: false, fix: 'Run the backup by hand and look at its timer on the server.',
    evidence: (l, now) => readings(l, 'backup:').filter((r) => Number(r.value.age_h) + (ms(now) - ms(r.since)) / HOUR > 36)
      .map((r) => ({ on: `service:${r.ref.slice(7)}`, since: ago(r.since, Number(r.value.age_h) * HOUR), text: `the last backup of ${r.ref.slice(7)} is ${Math.round(Number(r.value.age_h))} h old`, facts: [r.ref] })),
    witness: async (e, ask, _w, now) => {
      // the bucket holds all backups: its newest file being old says yes, a fresh one says something only when there is one kind
      const list = outside().services ?? [];
      const metrics = async (id: string | undefined) => (id ? (valueOf(await asked(ask, `service:${id}`), (ref) => ref === `service:${id}`)?.metrics as { key: string; value: number | null }[] | undefined) : undefined);
      const newest = (await metrics(list.find((s) => s.kind === 'b2' && /backup/i.test(s.id))?.id))?.find((m) => m.key === 'newest')?.value;
      const old = newest ? ms(now) - newest > 36 * HOUR : undefined;
      if (old || Object.keys(outside().backups ?? {}).length < 2) return says('the newest file in B2', now, old);
      const watch = list.find((s) => s.kind === 'healthchecks');
      const r = watch && (await asked(ask, `service:${watch.id}`));
      return says('Healthchecks', now, r ? backup.evidence(log, now).some((x) => x.on === e.on) : undefined);
    },
  };

  const disk: Alarm = {
    code: 'disk-low', phone: true, fix: 'Free space: old worktrees, the build cache, old backups; then look at what grew.',
    // one alert for a machine, which names all its full disks
    evidence: (l) => readings(l, 'machine:').flatMap((r) => {
      const low = lowDisks(r.value, r.ref);
      const name = r.ref.slice(8);
      return low.length ? [{ on: `machine:${name}`, since: r.since, text: `${name} ${low.map((d) => `${d.disk} ${d.says}`).join(', ')}`, facts: [r.ref, ...low.map((d) => d.disk)] }] : [];
    }),
    witness: async (e, ask, _w, now) => {
      const ref = e.facts[0] as string;
      // the janitor and a second look a minute later
      if (ms(now) - ms(e.since) < MIN) return says('a second reading', now, undefined);
      const v = valueOf(await asked(ask, ref), (x) => x === ref);
      return says('a second reading', now, v && lowDisks(v, ref).some((d) => e.facts.slice(1).includes(d.disk)));
    },
  };

  const machine: Alarm = {
    code: 'machine-offline', phone: false, fix: 'Look whether it is on and in the network; its jobs wait.',
    evidence: (l, now) =>
      blind(l, now) ? [] : l.all(`SELECT ref, answered_at AS at FROM seen WHERE ref LIKE 'machine:%' AND asked_at > ?1 AND answered_at < ?2`, ago(now, 5 * MIN), ago(now, 10 * MIN)).filter((r) => !self(String(r.ref)))
        .map((r) => ({ on: String(r.ref), since: String(r.at), text: `${String(r.ref).slice(8)} has not answered for ${span(String(r.at), now)}`, facts: [String(r.ref)] })),
    witness: async (e, ask, _w, now) => {
      const name = e.on.slice(8).toLowerCase();
      const repos = [...new Set(readings(log, 'runner:').map((r) => r.ref.slice(7, r.ref.lastIndexOf(':'))))];
      for (const repo of repos) {
        const events = (await asked(ask, `runners:${repo}`))?.events ?? [];
        const its = events.flatMap((x) => (x.kind === 'reading' && (x.ref ?? '').slice(`runner:${repo}:`.length).toLowerCase().includes(name) ? [x.data.value.online] : []));
        if (its.length) return says('GitHub: its runners', now, its.every((on) => on === false));
      }
      return says('GitHub: its runners', now, undefined);
    },
  };

  const cert: Alarm = {
    code: 'cert-expiring', phone: false, fix: 'Renew it: see why the proxy on the server did not.',
    evidence: (l, now) => readings(l, 'cert:').filter((r) => ms(r.value.not_after) < ms(now) + 14 * 24 * HOUR).map((r) => ({ on: `service:${r.ref.slice(5)}`, since: r.since, text: `the certificate of ${r.ref.slice(5)} ends on ${String(r.value.not_after).slice(0, 10)}`, facts: [r.ref] })),
    // it carries its own date, so one more look is enough: a failed one shows no date at all
    witness: (e, ask, w, now) => again(() => cert, () => `cert:${e.on.slice(8)}`)(e, ask, w, now),
  };

  let idleSince = '';
  const sick: Alarm = {
    code: 'tiller-sick', phone: true, fix: 'Read the journal of the service: `journalctl --user -u tiller`.',
    evidence: (l, now) => {
      const out: Evidence[] = [];
      const row = (on: string, since: string, text: string): void => void out.push({ on: `daemon:${on}`, since, text, facts: [on] });
      const started = String(l.one(`SELECT max(at) AS at FROM event WHERE kind = 'self' AND ref = 'start'`)?.at ?? now);
      const ends = l.all(`SELECT at FROM event WHERE kind = 'self' AND ref = 'reader' AND at > ? ORDER BY at`, ago(now, 10 * MIN));
      const heard = env.outside.alive();
      if (ends.length >= 3) row('reader', String(ends[0]?.at), `the reading process ended ${ends.length} times in ten minutes`);
      else if (started < ago(now, 3 * MIN) && (heard === undefined || heard < ago(now, 3 * MIN))) row('reader', heard ?? started, 'the reading process is silent: nothing outside is known');
      const wrong = readings(l, STATES_REF).find((r) => !r.ok);
      if (wrong) row('states', wrong.since, `${String(wrong.value.n)} cards were in a wrong state until all were judged anew: ${((wrong.value.cards ?? []) as { card: string }[]).slice(0, 5).map((c) => c.card).join(', ')}`);
      const crashes = l.all(`SELECT at FROM event WHERE kind = 'self' AND ref = 'crash' AND at > ? ORDER BY at`, ago(now, 30 * MIN));
      if (crashes.length) row('crash', String(crashes[0]?.at), `Tiller fell over ${crashes.length} times in half an hour`);
      for (const h of hung(l, ago(now, 30 * MIN))) row(`stuck:${h.place}`, h.since, h.text);
      // one error is a line in the log (at most one a minute for a place); the same place again and again is somebody's work
      const failing = l.one(`SELECT substr(data ->> 'text', 1, instr(data ->> 'text', ': ') - 1) AS place, min(at) AS since, count(*) AS n FROM event
        WHERE kind = 'self' AND ref = 'fault' AND at > ? GROUP BY 1 HAVING n >= 3 ORDER BY since LIMIT 1`, ago(now, 10 * MIN));
      if (failing) row('fault', String(failing.since), `${String(failing.place)} failed ${Number(failing.n)} times in ten minutes`);
      const update = l.one(`SELECT at, data ->> 'text' AS text, max(pos) AS pos FROM event WHERE kind = 'self' AND ref = 'update'`);
      if (update?.at && String(update.text).startsWith('failed')) row('update', String(update.at), 'Tiller could not take its own new version');
      // a free place and ready work, and nobody starts
      // without the starts under way: after two minutes a place that only awaits a lease is alerted too
      const { idle, ready } = idleNow(env, { goingIsFree: true });
      if (!idle) idleSince = '';
      else {
        const last = String(l.one(`SELECT max(at) AS at FROM event WHERE kind IN ('lease', 'lease_end')`)?.at ?? '');
        idleSince = [idleSince || now, last].sort()[1] as string;
        if (idleSince < ago(now, IDLE_MS)) row('idle', idleSince, `${ready} cards could start and a place is free for ${span(idleSince, now)}`);
      }
      return out;
    },
    // of itself Tiller is the one who knows; that all of it is down says the heartbeat at Healthchecks, from outside
    witness: async (e, _ask, _w, now) => says('its own log', now, sick.evidence(log, now).some((x) => x.on === e.on)),
  };

  const phone: Alarm = {
    code: 'phone-stale', phone: false, fix: 'The phone page is old: read `journalctl --user` of the unit named by outside.phone_push and see that its timer runs.',
    // since the first bad look after the last good one: a restart of Tiller does not start the ten minutes anew
    evidence: (l, now) => {
      const since = l.one(`SELECT min(at) AS at FROM event WHERE kind = 'reading' AND ref = ?1 AND pos > coalesce(
        (SELECT max(pos) FROM event WHERE kind = 'reading' AND ref = ?1 AND data ->> 'ok'), 0)`, PHONE_PUSH)?.at;
      return since && String(since) < ago(now, 10 * MIN) ? [{ on: 'service:phone-page', since: String(since), text: `the phone page has not been pushed for ${span(String(since), now)}`, facts: [PHONE_PUSH] }] : [];
    },
    witness: again(() => phone, () => PHONE_PUSH),
  };

  return [production, line, base, stuck, word, backup, disk, machine, cert, sick, phone];
}
