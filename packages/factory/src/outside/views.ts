// What the pages show of the world outside: sites, services, machines, GitHub, runners and runs. A reading that did not come,
// or is too old, is unknown with its reason; the last number is never shown as if it were now.
import type * as V from '@tiller/protocol/views';
import type { Data } from '../contract/events.ts';
import type { Log, RepoSettings } from '../contract/ports.ts';
import type { Membership } from '../contract/projects.ts';
import type { Readout, Shapes } from '../contract/shapes.ts';
import { dayIn } from './cost.ts';
import type { Reader, Value } from './outside.ts';
import type { Metric } from './services.ts';
import type { OutsideSettings } from './settings.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Status = V.ServiceRowStatus;
const RANK: Status[] = ['ok', 'unknown', 'warn', 'error'];
const worst = (a: Status, b: Status): Status => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a);
const bad = <T extends { status: Status; label: string }>(rows: T[]): { count: number; names: string[] } => {
  const names = rows.filter((r) => r.status === 'warn' || r.status === 'error').map((r) => r.label);
  return { count: names.length, names };
};
type Unknown = Extract<Readout<never>, { unknown: string }>;
const no = (unknown: Unknown['unknown'], label?: string): Unknown => ({ unknown, ...(label ? { fix: { label } } : {}) });
/** How long a reading stays what it says, and from when on the page writes its age: 3 and 10 rounds of its source. */
const AGED = 90_000;
const STALE = 300_000;

type Out = Pick<Shapes, 'health' | 'services' | 'machines' | 'gateway' | 'cockpit.runners' | 'cockpit.hosts' | 'cockpit.places' | 'cockpit.ci'>;
export type ViewsOf = { [K in keyof Out]: () => Out[K] };

/**
 * A runner named after a machine (`org-local-X`, `phone-X`, `X-2`; case aside) is on that machine. For the others: `X-2` is
 * the second runner of X when there is an X; then the words that all names start with go.
 */
export function hostsOf(names: string[], machines: string[] = []): Map<string, string> {
  const longest = [...machines].sort((a, b) => b.length - a.length);
  const named = (n: string): string | undefined => longest.find((m) => `-${n}`.toLowerCase().endsWith(`-${m}`.toLowerCase()));
  const base = names.map((n) => {
    const m = /^(.*)-\d+$/.exec(n)?.[1];
    return m && names.includes(m) ? m : n;
  });
  const parts = base.map((b) => b.split('-'));
  let k = 0;
  while (base.length > 1 && parts.every((p) => p.length > k + 1 && p[k] === parts[0]?.[k])) k++;
  return new Map(names.map((n, i) => [n, named(n) ?? named(n.replace(/-\d+$/, '')) ?? (parts[i] as string[]).slice(k).join('-')]));
}

export function outsideViews(o: { log: Log; reader: Reader; settings: OutsideSettings; repos: RepoSettings[]; machine: string; timezone: string; now: () => number; /** Only what is of one project. */ member?: Membership }): ViewsOf {
  const { log, reader, settings: s, member } = o;
  /** Sites, monitors, service balances and app builds name no repository: they are of the first project. */
  const first = member?.first ?? true;
  const has = (repo: string): boolean => !member || member.has(repo);
  const day = dayIn(o.timezone);
  const iso = (): string => new Date(o.now()).toISOString();
  const age = (at: string): number => o.now() - Date.parse(at);
  /** The newest value and when it was last seen to be so: from memory, after a restart from the log. */
  const newest = (ref: string): Value | undefined => {
    const x = reader.now.get(ref);
    if (x) return x;
    const r = log.one(`SELECT at, data FROM event WHERE kind = 'reading' AND card = '' AND ref = ? ORDER BY pos DESC LIMIT 1`, ref);
    return r && { at: String(r.at), ...(JSON.parse(String(r.data)) as Omit<Value, 'at'>) };
  };
  const refs = (prefix: string): string[] =>
    [...new Set([...log.all(`SELECT DISTINCT ref FROM event WHERE kind = 'reading' AND ref >= ?1 AND ref < ?1 || '~'`, prefix).map((r) => String(r.ref)), ...[...reader.now.keys()].filter((k) => k.startsWith(prefix))])].sort();
  /** A source that failed last says why. */
  const why = (source: string): Unknown => {
    const r = reader.last.get(source);
    return no(!r || r.ok ? 'no_data_yet' : r.error === 'budget' ? 'budget' : r.error === 'bad_answer' ? 'parser_failed' : 'stale');
  };

  function health(): V.HealthView {
    const certs = new Map(refs('cert:').map((ref) => {
      const c = newest(ref) as Value;
      const left = Math.floor((Date.parse(String(c.value.not_after)) - o.now()) / DAY);
      return [ref.slice(5), reader.now.has(ref) || age(c.at) < 2 * DAY ? { v: left, at: c.at } : no('stale')] as [string, Readout<number>];
    }));
    const backups = [...new Set([...Object.values(s.backups), ...refs('backup:').map((r) => r.slice(7))])].map((target) => {
      const b = newest(`backup:${target}`);
      if (!b) return { target, label: target, age_h: no('not_connected', 'backup check'), ok: no('not_connected') };
      if (age(b.at) > 2.5 * HOUR) return { target, label: target, age_h: no('stale'), ok: no('stale') };
      return { target, label: target, age_h: { v: Number(b.value.age_h), at: b.at }, ok: { v: b.ok, at: b.at } };
    });
    const envs = s.probes.map((p): V.EnvHealth => {
      const label = p.label ?? p.env;
      const x = newest(`site:${p.env}`);
      const own = {
        cert_days: certs.get(new URL(p.url).hostname) ?? no('no_data_yet'),
        backup_age_h: backups.find((b) => b.target === p.backup)?.age_h ?? no('not_connected', p.backup ? 'backup check' : 'backup target'),
      };
      if (!x || age(x.at) > STALE) {
        const u = x ? no('stale') : no('no_data_yet');
        return { name: p.env, role: p.role, label, ok: u, version: u, p95_ms: u, failures_15m: u, lamps: [], ...own };
      }
      const last = (reader.recent.get(`site:${p.env}`) ?? []).filter((r) => age(r.at) < HOUR / 4);
      const ms = last.flatMap((r) => (typeof r.value.ms === 'number' ? [r.value.ms] : [])).sort((a, b) => a - b);
      const lamps = Object.entries((x.value.extra ?? {}) as Record<string, boolean>).map(([name, ok]) => ({ name, ok }));
      const p95 = ms[Math.ceil(0.95 * ms.length) - 1];
      return {
        name: p.env, role: p.role, label, ok: { v: x.ok, at: x.at }, lamps, ...own,
        version: typeof x.value.sha === 'string' ? { v: x.value.sha, at: x.at } : no('not_supported', 'add "version" to the health URL'),
        p95_ms: p95 === undefined ? no('no_data_yet') : { v: p95, at: x.at },
        failures_15m: last.length ? { v: last.filter((r) => !r.ok).length, at: x.at } : no('no_data_yet'),
      };
    });
    const prod = s.probes.find((p) => p.role === 'production');
    const m = newest(`monitor:${prod?.monitor}`) ?? newest(refs('monitor:')[0] ?? '');
    const uptime: V.HealthView['uptime'] = !m ? no('not_connected', 'uptime monitor') : age(m.at) > 20 * 60_000 && !reader.now.size ? no('stale')
      : typeof m.value.uptime_30d === 'number' ? { v: { pct: m.value.uptime_30d, days: (m.value.days ?? []) as number[], source: 'monitor' }, at: m.at } : no('no_data_yet');
    const known = <T>(r: Readout<T>, f: (v: T) => Status): Status => ('v' in r ? f(r.v) : 'unknown');
    const rows: V.HealthView['rows'] = [
      ...envs.map((e) => ({ key: `env:${e.name}`, label: e.label, status: known(e.ok, (ok) => (!ok ? 'error' : e.lamps.some((l) => !l.ok) ? 'warn' : 'ok')) })),
      ...[...certs].map(([host, d]) => ({ key: `cert:${host}`, label: host, status: known(d, (n) => (n < 7 ? 'error' : n < 21 ? 'warn' : 'ok')) })),
      ...backups.map((b) => ({ key: `backup:${b.target}`, label: b.label, status: known(b.age_h, (h) => (('v' in b.ok && !b.ok.v) || h > 48 ? 'error' : h > 26 ? 'warn' : 'ok')) })),
      ...(prod?.monitor && m?.value.up === false ? [{ key: `monitor:${prod.monitor}`, label: prod.monitor, status: 'error' as const }] : []),
    ];
    if (!first) return { envs: [], uptime: no('not_supported'), backups: [], rows: [], attention: bad([]) };
    return { envs, uptime, backups, rows, attention: bad(rows) };
  }

  /** Average spend a day over the last week. A payment in is not a negative spend. */
  function burn(points: { at: number; v: number }[]): number | undefined {
    const [first, last] = [points[0], points.at(-1)];
    if (!first || !last || last.at - first.at < DAY) return undefined;
    const spent = points.reduce((n, p, i) => n + Math.max(0, (points[i - 1]?.v ?? p.v) - p.v), 0);
    return (spent * DAY) / (last.at - first.at);
  }
  function services(): V.ServicesView {
    const list = (first ? [...s.services] : []).sort((a, b) => a.id.localeCompare(b.id)).flatMap(({ id, label }): V.ServiceView[] => {
      const ref = `service:${id}`;
      const last = reader.last.get(ref);
      const x = newest(ref);
      const polled_at = last?.answered_at ?? last?.asked_at ?? x?.at;
      if (!polled_at) return [];
      const at = x?.at ?? polled_at;
      const { every_s = 3600, metrics = [] } = (x?.value ?? {}) as { every_s?: number; metrics?: Metric[] };
      const failed = last?.ok === false;
      // three reads; one read more often than every 15 minutes (DeepSeek, REQ-560) is never shown older than that
      const holds = 3000 * every_s + 60_000;
      const usable = x !== undefined && !failed && age(at) <= (every_s < 900 ? Math.min(holds, 14 * 60_000) : holds);
      // stored when it changed, so between two rows the older one held
      const week = metrics.some((m) => m.kind === 'balance') ? log.events('reading', { ref }).slice(-2000) : [];
      const from = o.now() - 7 * DAY;
      const rows = metrics.map((m): V.ServiceRow => {
        // a value that was read and is too old is stale, not "no data yet"
        const gone = (): Unknown => (x && last?.ok ? no('stale') : why(ref));
        const val = <T>(v: T): Readout<T> => (usable ? { v, at } : gone());
        const row: V.ServiceRow = { key: m.key, label: m.label, kind: m.kind, value: m.value === null ? gone() : val(m.value),status: 'unknown', ...(m.unit ? { unit: m.unit } : {}), ...(m.text ? { text: m.text } : {}) };
        if (!usable) return row;
        row.status = m.state ?? (m.value === null ? 'unknown' : 'ok');
        if (m.kind === 'quota') {
          row.limit = m.limit === undefined ? no('not_supported') : val(m.limit);
          const pct = m.limit === undefined || m.value === null ? undefined : (100 * m.value) / m.limit;
          row.used_pct = pct === undefined ? no('not_supported') : val(Math.round(pct * 10) / 10);
          if (pct !== undefined) row.status = worst(row.status, pct >= 100 ? 'error' : pct > 80 ? 'warn' : 'ok');
        }
        if (m.kind === 'balance' && m.value !== null) {
          const held = [...week.flatMap((e) => {
            const v = (e.data.value.metrics as Metric[] | undefined)?.find((y) => y.key === m.key)?.value;
            return typeof v === 'number' ? [{ at: Date.parse(e.at), v }] : [];
          }), { at: Date.parse(at), v: m.value }];
          const before = (t: number): { at: number; v: number }[] => held.filter((p) => p.at <= t).slice(-1).map((p) => ({ at: t, v: p.v }));
          const spend = burn([...before(from), ...held.filter((p) => p.at > from)]);
          const yesterday = before(o.now() - DAY)[0];
          const days = spend ? m.value / spend : undefined;
          row.trend_24h = yesterday ? val(Math.round((m.value - yesterday.v) * 100) / 100) : no('no_data_yet');
          row.burn_per_day = spend === undefined ? no('no_data_yet') : val(Math.round(spend * 100) / 100);
          row.days_left = days === undefined ? no('no_data_yet') : val(Math.floor(days));
          if (days !== undefined) row.status = worst(row.status, days < 3 ? 'error' : days < 14 ? 'warn' : 'ok');
          if (m.value <= 0) row.status = 'error';
        }
        return row;
      });
      const status = rows.reduce<Status>((a, r) => worst(a, r.status), usable && rows.length ? 'ok' : 'unknown');
      return [{ id, label: label ?? id, status, rows, polled_at, ...(failed ? { failed: { code: last.error ?? 'failed', ...(x ? { last_ok_at: x.at } : {}) } } : {}) }];
    });
    return { services: list, attention: bad(list), next_changes: [] };
  }

  function machines(): V.MachinesView {
    const names = [...new Set([o.machine, ...s.machines.map((m) => m.name)])].sort();
    const cards = names.map((name): V.MachineCard => {
      const ref = `machine:${name}`;
      const [x, last] = [newest(ref), reader.last.get(ref)];
      const n = (x?.value ?? {}) as Record<string, number>;
      const own = name === o.machine;
      const [aged, stale] = own ? [AGED / 3, STALE / 1.67] : [AGED, STALE];
      const old = x ? age(x.at) : Infinity;
      const gone = last?.ok === false;
      const dead = gone || old > stale;
      const get = (k: string): Readout<number> => (n[k] === undefined ? no(x ? 'not_supported' : 'no_data_yet') : dead ? no('stale') : { v: n[k], at: (x as Value).at });
      const both = (a: string, b: string, f: (x: number, y: number) => number): Readout<number> => {
        const [p, q] = [get(a), get(b)];
        return 'v' in p && 'v' in q ? { v: f(p.v, q.v), at: p.at } : 'v' in p ? q : p;
      };
      const parts = (re: RegExp): string[] => Object.keys(n).flatMap((k) => re.exec(k)?.[1] ?? []).sort();
      const disks = parts(/^disk:(.+):used_pct$/).map((mount) => ({ mount, used_pct: get(`disk:${mount}:used_pct`), size_gb: get(`disk:${mount}:size_gb`), free_gb: both(`disk:${mount}:size_gb`, `disk:${mount}:used_pct`, (size, used) => Math.round(size * (100 - used)) / 100) }));
      const full = disks.flatMap((d) => ('v' in d.used_pct ? [{ mount: d.mount, used_pct: d.used_pct.v }] : [])).sort((a, b) => b.used_pct - a.used_pct)[0];
      const heavy = both('heavy_used', 'heavy_total', (used) => used);
      // `heavy_job:` by slot, `heavy_wait:` by process number; `heavy_far*` is what this computer's `heavy` runs elsewhere
      const callsIn = (of: Record<string, number>, prefix: string) => Object.keys(of).filter((k) => k.startsWith(prefix)).sort().map((key) => {
        const [id, kind, card, repo] = key.slice(prefix.length).split(':') as [string, V.JobKind, string, string?];
        const start = of[key] as number;
        return { id: Number(id), call: { kind, ...(card === '-' ? {} : { card }), ...(repo ? { repo } : {}), ...(start > 0 ? { since: new Date(start * 1000).toISOString() } : {}) } };
      });
      const calls = (name: 'heavy_job' | 'heavy_wait') => callsIn(n, `${name}:`);
      const here = newest(`machine:${o.machine}`);
      const far = own || !here || age(here.at) > STALE / 1.67 ? {} : (here.value as Record<string, number>);
      const farTotal = far[`heavy_far:${name}:total`];
      const farJobs = callsIn(far, `heavy_far_job:${name}:`).map((c) => ({ slot: c.id, ...c.call }));
      const jobs = calls('heavy_job').sort((a, b) => a.id - b.id).map((c) => ({ slot: c.id, ...c.call }));
      // the longest wait first; one whose start is not said goes last
      const waiting = calls('heavy_wait').map((c) => c.call).sort((a, b) => (a.since ?? '~').localeCompare(b.since ?? '~'));
      return {
        name, age_s: x ? { v: Math.max(0, Math.round(old / 1000)), at: iso() } : no('no_data_yet'), freshness: dead ? 'stale' : old > aged ? 'aged' : 'fresh', fresh: own ? 'S10' : 'P30',
        ...(gone ? { unreachable: { reason: last.error ?? 'failed' } } : {}),
        uptime_s: get('uptime_s'), load1: get('load1'), cores: get('cores'), cpu_pct: get('cpu_pct'), mem_used_pct: get('mem_used_pct'), mem_avail_gb: get('mem_avail_gb'), iowait_pct: get('iowait_pct'),
        ...(n.heavy_total ? { heavy: 'v' in heavy ? { v: { used: heavy.v, total: n.heavy_total, ...(n.heavy_queued === undefined ? {} : { queued: n.heavy_queued }), ...(jobs.length ? { jobs } : {}), ...(waiting.length ? { waiting } : {}) }, at: heavy.at } : heavy } : {}),
        ...(farTotal && !n.heavy_total ? { heavy: { v: { used: farJobs.length, total: farTotal, ...(farJobs.length ? { jobs: farJobs } : {}) }, at: (here as Value).at } } : {}),
        disks,
        // containers are what the sites run in
        containers: (first ? parts(/^containers:([^:]+):total$/) : []).map((group) => ({ group, up: get(`containers:${group}:up`), total: get(`containers:${group}:total`), down: dead ? [] : parts(/^containers:([^:]+:down:.+)$/).flatMap((d) => (d.startsWith(`${group}:down:`) ? [d.slice(group.length + 6)] : [])) })),
        worst_disk: full && x ? { v: full, at: x.at } : no(dead ? 'stale' : 'not_supported'),
      };
    });
    const points = reader.recent.get(`machine:${o.machine}`) ?? [];
    const trend = (k: string): V.Spark => points.filter((p) => age(p.at) < HOUR / 2 && typeof p.value[k] === 'number').map((p) => ({ t: Math.floor(Date.parse(p.at) / 1000), v: p.value[k] as number }));
    return { machines: cards, local: o.machine, trends: { load1: trend('load1'), mem_avail_gb: trend('mem_avail_gb'), iowait_pct: trend('iowait_pct') } };
  }

  function gateway(): V.GatewayView {
    const g = reader.now.get('gateway:github');
    const n = (g?.value ?? {}) as Partial<Record<'remaining' | 'limit' | 'reset_at' | 'at' | 'counted' | 'free' | 'refused', number>>;
    const repos = s.github.repos.filter(has);
    const failed = reader.last.get(`github:${repos[0]}`);
    const answered = (n.counted ?? 0) + (n.free ?? 0);
    const eas = newest('eas:latest');
    const why = failed?.ok === false ? `GitHub: ${failed.error}` : undefined;
    return {
      remote: !repos.length ? no('not_connected') : n.remaining === undefined ? (why ? no('not_connected', why) : no('no_data_yet')) : (n.reset_at ?? 0) <= o.now() ? no('stale')
        : { v: { remaining: n.remaining, limit: n.limit as number, reset_at: n.reset_at as number }, at: new Date(n.at as number).toISOString() },
      cache_hit_rate: repos.length && answered && g ? { v: (n.free ?? 0) / answered, at: g.at } : no(repos.length ? 'no_data_yet' : 'not_connected'),
      counted_last_hour: n.counted ?? 0, refused_last_hour: n.refused ?? 0,
      ...(s.eas && first ? { eas: eas ? { v: eas.value as { status: string; platform: string }, at: eas.at } : no('no_data_yet') } : {}),
    };
  }

  function runners(): Out['cockpit.runners'] {
    const all = runnersOf();
    // a project without a runner has no runner figures at all, not a zero
    return (member && !all.rows.length ? undefined : all) as Out['cockpit.runners'];
  }
  /** Why the runners of a repository cannot be told now: the last read failed, or none came for long. */
  function unreadOf(repo: string, at: string): string | undefined {
    const last = log.one('SELECT answered_at AS at, ok, error FROM seen WHERE ref = ?', `runners:${repo}`);
    if (last && !last.ok) return String(last.error ?? 'failed');
    // three rounds of the source, and never under ten minutes
    return age(String(last?.at ?? at)) > Math.max(10 * 60_000, 360_000 * s.slower) ? 'stale' : undefined;
  }
  function runnersOf(): Out['cockpit.runners'] {
    const names = refs('runner:').filter((ref) => {
      const [, repo, name] = ref.split(':') as [string, string, string];
      const listed = newest(`runners-listed:${repo}`)?.value.names;
      return has(repo) && (!Array.isArray(listed) || listed.includes(name));
    });
    const short = (ref: string): string => ref.split(':').at(-1) as string;
    const hosts = hostsOf(names.map(short), [o.machine, ...s.machines.map((m) => m.name)]);
    const rows = names.map((ref) => {
      const x = newest(ref) as Value;
      const unread = unreadOf(ref.split(':')[1] as string, x.at);
      if (unread) return { name: short(ref), host: hosts.get(short(ref)) as string, online: false, busy: false, at: x.at, unread };
      const busy = x.value.busy === true;
      const job = busy && typeof x.value.what === 'string' ? { what: x.value.what as V.JobKind, ...(typeof x.value.card === 'string' ? { card: x.value.card } : {}), ...(typeof x.value.since === 'string' ? { since: x.value.since } : {}) } : {};
      return { name: short(ref), host: hosts.get(short(ref)) as string, online: x.value.online === true, busy, at: x.at, ...job };
    });
    const at = rows.map((r) => r.at).sort().at(-1) as string;
    // a part of the runners is no count of them
    const lost = rows.flatMap((r) => ('unread' in r ? [r.unread] : []))[0];
    const count = (f: (r: (typeof rows)[number]) => boolean): Readout<number> => (lost ? no(lost === 'budget' ? 'budget' : 'stale', `GitHub: ${lost}`) : rows.length ? { v: rows.filter(f).length, at } : no('not_connected'));
    return { rows, online: count((r) => r.online), busy: count((r) => r.busy), total: rows.length };
  }
  function hosts(): Out['cockpit.hosts'] {
    const { rows } = runnersOf();
    return [...new Set(rows.map((r) => r.host))].sort().map((name) => {
      const own = rows.filter((r) => r.host === name);
      const unread = own.find((r) => r.unread)?.unread;
      return { name, runners: own.map((r) => r.name), online: own.filter((r) => r.online).length, busy: own.filter((r) => r.busy).length, at: own.map((r) => r.at).sort().at(-1) as string, ...(unread ? { unread } : {}) };
    });
  }
  function ci(): Out['cockpit.ci'] {
    const since = (ms: number): string => new Date(o.now() - ms).toISOString();
    const ran = log.derived('repos that ran', ['run'], () => log.all(`SELECT DISTINCT data ->> 'repo' AS repo FROM event WHERE kind = 'run'`).map((r) => String(r.repo))).filter(has);
    // a project whose repositories never ran anything has no checks to show
    if (member && !ran.length) return undefined as unknown as Out['cockpit.ci'];
    const any = ran.length > 0;
    const these = JSON.stringify(ran);
    const running = log.one(`SELECT count(*) AS n FROM (SELECT data ->> 'repo' AS repo, data ->> 'state' AS state, at, max(pos) FROM event WHERE kind = 'run' GROUP BY ref) WHERE state = 'running' AND at > ? AND repo IN (SELECT value FROM json_each(?))`, since(6 * HOUR), these)?.n;
    const done = log.events('run', { since: since(30 * HOUR) }).filter((e) => e.data.state !== 'running' && day(e.at) === day(o.now()) && has(e.data.repo));
    const WORD = { green: 'success', red: 'failure', cancelled: 'cancelled', running: '' };
    const last: Record<string, V.LastRun> = {};
    for (const what of ['check', 'deploy', 'e2e', 'other'] as const) {
      const r = log.derived(`last run of ${what} ${these}`, ['run'], () => log.one(`SELECT at, data FROM event WHERE kind = 'run' AND data ->> 'what' = ? AND data ->> 'state' <> 'running' AND data ->> 'repo' IN (SELECT value FROM json_each(?)) ORDER BY pos DESC LIMIT 1`, what, these));
      const d = r && (JSON.parse(String(r.data)) as Data<'run'>);
      if (r && d) last[what] = { workflow: d.workflow, conclusion: WORD[d.state], branch: d.branch, at: String(r.at), duration_s: d.seconds ?? null };
    }
    const v = (n: number): Readout<number> => (any ? { v: n, at: iso() } : no('not_connected'));
    const e2e: Readout<V.LastRun> = last.e2e ? { v: last.e2e, at: last.e2e.at } : no(any ? 'no_data_yet' : 'not_connected');
    return { running: v(Number(running)), runs_today: v(done.length), failed_today: v(done.filter((x) => x.data.state === 'red').length), last, ...(member && !last.e2e ? {} : { e2e_last: e2e }) };
  }
  /** Where work happens. A place is on once something from it was seen. */
  function places(): Out['cockpit.places'] {
    const envs = new Set(log.all(`SELECT DISTINCT ref FROM event WHERE kind = 'build'`).map((r) => r.ref));
    const cloud = (id: string, on: boolean) => ({ id, kind: 'cloud' as const, on });
    const repos = member?.repos ?? o.repos;
    const phone = !member || repos.some((r) => r.production?.startsWith('phone'));
    const own = hosts().map((h) => ({ id: h.name, kind: 'host' as const, on: h.online > 0 || !!h.unread }));
    return [
      // a project without runners works on this machine
      ...(member && !own.length ? [{ id: o.machine, kind: 'host' as const, on: true }] : own),
      ...(!member || member.github ? [cloud('github', log.one(`SELECT 1 AS x FROM event WHERE kind IN ('pull', 'run') AND ref NOT LIKE 'local/%' LIMIT 1`) !== undefined)] : []),
      ...(phone ? [cloud('expo', envs.has('phone-cloud'))] : []),
      ...(!member || member.test_site ? [cloud('test_site', repos.some((r) => r.test_site && envs.has(r.test_site)))] : []),
      ...(!member || member.production ? [cloud('production', repos.some((r) => r.production && envs.has(r.production)))] : []),
      ...(phone ? [cloud('stores', envs.has('phone-review') || envs.has('phone-store'))] : []),
      { id: 'people', kind: 'people', on: true },
    ];
  }
  return { health, services, machines, gateway, 'cockpit.runners': runners, 'cockpit.hosts': hosts, 'cockpit.ci': ci, 'cockpit.places': places };
}
