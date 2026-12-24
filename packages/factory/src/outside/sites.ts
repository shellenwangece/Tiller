// The sites themselves, their certificates, UptimeRobot as the second witness, and the builds of the phone app.
import type { EventIn } from '../contract/events.ts';
import type { Settings } from '../contract/ports.ts';
import { certEnd, Refused, send, Source, type Transport } from './net.ts';
import { secret } from './read.ts';
import type { Job } from './reader.ts';
import type { OutsideSettings } from './settings.ts';

const LAMPS = ['db', 'jobs', 'storage', 'ai', 'mail'] as const;
const word = (v: unknown): boolean | undefined => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return /^(ok|up|healthy|pass|true)$/i.test(v) ? true : /^(error|down|fail|false|degraded)$/i.test(v) ? false : undefined;
  if (v && typeof v === 'object') return word((v as { ok?: unknown }).ok ?? (v as { status?: unknown }).status);
  return undefined;
};
/** What a health address says. A field it does not name stays out: its lamp is not drawn, never guessed. */
export function parseHealth(status: number, body: string): { ok: boolean; status: number; sha?: string; extra: Record<string, boolean> } {
  let j: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) j = parsed as Record<string, unknown>;
  } catch {
    // not JSON: only the status says something
  }
  const parts = (j.services ?? j.checks ?? {}) as Record<string, unknown>;
  const lamps = LAMPS.flatMap((l) => {
    const v = word(j[l] ?? parts[l]);
    return v === undefined ? [] : [[l, v] as const];
  });
  const sha = [j.version, j.sha, j.commit, j.git_sha, j.build].find((v): v is string => typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v));
  return { ok: status >= 200 && status < 300 && word(j.ok ?? j.status) !== false, status, ...(sha ? { sha: sha.toLowerCase() } : {}), extra: Object.fromEntries(lamps) };
}

const DAY = 86_400;
export type Monitor = { id: number; friendly_name: string; status: number; custom_uptime_ratio?: string; custom_uptime_ranges?: string };
/** UptimeRobot looks from somewhere else: the only one here that can say a site is down when we get no answer. */
export class UptimeRobot {
  private last: { at: number; list: Monitor[] } | undefined;
  constructor(private readonly source: Source, private readonly key: () => string) {}

  async monitors(fresh = false): Promise<Monitor[]> {
    if (!fresh && this.last && Date.now() - this.last.at < 60_000) return this.last.list;
    const now = Math.floor(Date.now() / 1000);
    const today = Math.floor(now / DAY) * DAY;
    const days = Array.from({ length: 29 }, (_, i) => `${today - (29 - i) * DAY}_${today - (28 - i) * DAY}`);
    const form = { api_key: this.key(), format: 'json', custom_uptime_ratios: '30', custom_uptime_ranges: [...days, `${today}_${Math.max(today + 1, now)}`].join('-') };
    const j = await this.source.json<{ stat?: string; monitors?: Monitor[] }>({ url: 'https://api.uptimerobot.com/v2/getMonitors', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
    if (j.stat !== 'ok' || !Array.isArray(j.monitors)) throw new Refused('bad_answer');
    this.last = { at: Date.now(), list: j.monitors };
    return j.monitors;
  }
  /** Up, down, or not known (paused, not looked at yet). */
  static up(m: Monitor): boolean | null {
    return m.status === 2 ? true : m.status === 8 || m.status === 9 ? false : null;
  }
  async read(): Promise<EventIn[]> {
    return (await this.monitors(true)).map((m) => {
      const pct = Number.parseFloat(m.custom_uptime_ratio ?? '');
      const days = (m.custom_uptime_ranges ?? '').split('-').filter(Boolean).map(Number).filter((n) => n >= 0 && n <= 100);
      return { kind: 'reading', ref: `monitor:${m.friendly_name}`, data: { ok: UptimeRobot.up(m) !== false, value: { up: UptimeRobot.up(m), ...(Number.isFinite(pct) ? { uptime_30d: pct } : {}), days } } };
    });
  }
}

type Probe = OutsideSettings['probes'][number];
export async function readSite(p: Probe, repo: string | undefined, robot: UptimeRobot | undefined, ask: Transport = send): Promise<EventIn[]> {
  const start = performance.now();
  const reading = (ok: boolean, value: Record<string, unknown>): EventIn => ({ kind: 'reading', ref: `site:${p.env}`, data: { ok, value } });
  try {
    const r = await ask({ url: p.url, headers: { accept: 'application/json' } });
    const h = parseHealth(r.status, r.body);
    return [reading(h.ok, { ...h, ms: Math.round(performance.now() - start) }), ...(h.ok && h.sha && repo ? [{ kind: 'build' as const, ref: p.env, data: { repo, sha: h.sha } }] : [])];
  } catch (e) {
    // no answer may be our own fault: only when UptimeRobot says down too, something is known
    const m = p.monitor && robot ? (await robot.monitors(true).catch(() => [])).find((x) => x.friendly_name === p.monitor) : undefined;
    if (m && UptimeRobot.up(m) === false) return [reading(false, { ok: false, witness: 'uptimerobot', extra: {} })];
    throw e;
  }
}

type EasBuild = { id: string; status: string; platform: string; distribution?: string; gitCommitHash?: string; completedAt?: string; buildProfile?: string };
const EAS = 'query B($a:String!){app{byId(appId:$a){builds(offset:0,limit:30){id status platform distribution gitCommitHash completedAt buildProfile}}}}';
/** The newest finished build of each road to a phone, and the newest of any state for the dial. */
export function easEvents(builds: EasBuild[], repo: string): EventIn[] {
  const newest = (xs: EasBuild[]): EasBuild | undefined => xs.filter((b) => b.status === 'FINISHED' && /^[0-9a-f]{7,40}$/.test(b.gitCommitHash ?? '')).sort((a, b) => ((a.completedAt ?? '') < (b.completedAt ?? '') ? 1 : -1))[0];
  const road = (env: string, b: EasBuild | undefined): EventIn[] => (b ? [{ kind: 'build', ref: env, data: { repo, sha: b.gitCommitHash as string } }] : []);
  const b = builds[0];
  const dial = b ? { status: b.status, platform: b.platform.toLowerCase(), ...(b.buildProfile ? { profile: b.buildProfile } : {}), ...(b.completedAt ? { completed_at: b.completedAt } : {}) } : undefined;
  return [...road('phone-cloud', newest(builds)), ...road('phone-internal', newest(builds.filter((x) => x.platform === 'ANDROID' && x.distribution === 'INTERNAL'))), ...(dial ? [{ kind: 'reading' as const, ref: 'eas:latest', data: { ok: true, value: dial } }] : [])];
}

export function siteJobs(o: OutsideSettings, repos: Settings['repos'], robot: UptimeRobot | undefined): Job[] {
  const jobs: Job[] = o.probes.map((p) => {
    const repo = repos.find((r) => r.production === p.env || r.test_site === p.env)?.id;
    return { source: `site:${p.env}`, every_ms: () => 30_000, read: () => readSite(p, repo, robot) };
  });
  for (const host of o.certs ?? [...new Set(o.probes.filter((p) => p.url.startsWith('https:')).map((p) => new URL(p.url).hostname))])
    jobs.push({ source: `cert:${host}`, every_ms: () => 6 * 3_600_000, read: async () => [{ kind: 'reading', ref: `cert:${host}`, data: { ok: true, value: { not_after: await certEnd(host) } } }] });
  const eas = o.eas;
  if (eas) {
    const source = new Source({ auth: async () => ({ authorization: `Bearer ${secret('EXPO_TOKEN', eas.env_file)}`, 'content-type': 'application/json' }) });
    jobs.push({
      source: 'eas:latest', every_ms: () => 300_000,
      read: async () => {
        const r = await source.json<{ data?: { app?: { byId?: { builds?: EasBuild[] } } } }>({ url: 'https://api.expo.dev/graphql', body: JSON.stringify({ query: EAS, variables: { a: eas.app_id } }) });
        const builds = r.data?.app?.byId?.builds;
        if (!builds) throw new Refused('bad_answer');
        return easEvents(builds, eas.repo);
      },
    });
  }
  return jobs;
}
