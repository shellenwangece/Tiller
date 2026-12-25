// The reading process. It asks each source in its own rhythm and writes one line of JSON per reading (contract/ports.ts).
// It has no rules and never opens the log. It ends when its input closes.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { EventIn } from '../contract/events.ts';
import type { Reading } from '../contract/ports.ts';
import { guardModelStarts } from '../effects/model-gate.ts';
import { Github } from './github.ts';
import { branches, Builds, inOrigin, localJobs, ownHeads, serverHeads } from './local.ts';
import { machineJobs } from './machines.ts';
import { loop, NoAnswer, OnlyOne, Refused, Source } from './net.ts';
import { ownWork } from './own.ts';
import { PHONE_PUSH, phonePush } from './phone-push.ts';
import { ghToken, secret } from './read.ts';
import { serviceJobs } from './services.ts';
import type { Start } from './settings.ts';
import { siteJobs, UptimeRobot } from './sites.ts';
import { usageJobs } from './usage.ts';

export type Job = { source: string; every_ms: () => number; read: () => Promise<EventIn[]> };
/** `ask`: the number of the question this line answers. `stuck`: the source did not end within its limit. */
export type Line = Reading & { ask?: number; stuck?: string };
export type Question = { ask: number; source: string; repo?: string; build?: string; merges?: string[]; tests?: string[]; runs?: string[] };

/** One look at a source. No answer leaves `answered_at` out: that is "not known", never "bad". */
export async function look(source: string, read: () => Promise<EventIn[]>): Promise<Reading> {
  const start = performance.now();
  const asked_at = new Date().toISOString();
  const answered = (): object => ({ answered_at: new Date().toISOString(), late_ms: loop.since(start) });
  try {
    const events = await read();
    return { source, asked_at, late_ms: 0, ...answered(), ok: true, events };
  } catch (e) {
    const error = e instanceof Refused || e instanceof NoAnswer ? e.message : String(e).slice(0, 300);
    return { source, asked_at, late_ms: loop.since(start), ...(e instanceof Refused && e.status > 0 ? answered() : {}), ok: false, error, events: [] };
  }
}

/** A source that takes longer is told and asked again: its requests have limits of their own, far below this one. */
const JOB_LIMIT_MS = 10 * 60_000;

/** Reads one source for ever in its rhythm, also after a read that never ends; what that one brings late is dropped. */
export function keep(j: Job, out: (l: Line) => void, limit_ms = JOB_LIMIT_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let ok_at: string | undefined;
  const round = async (): Promise<void> => {
    const started = new Date().toISOString();
    let off = (): void => undefined;
    const late = new Promise<Line>((resolve) => {
      off = loop.limit(limit_ms, () => {
        const stuck = `started ${started}, last success ${ok_at ?? 'none since the start'}, over its limit of ${limit_ms / 1000} s; it was let go`;
        resolve({ source: j.source, asked_at: started, late_ms: 0, ok: false, error: 'no end within its limit', events: [], stuck });
      });
    });
    const r: Line = await Promise.race([look(j.source, j.read), late]);
    off();
    if (stopped) return;
    if (r.ok) ok_at = new Date().toISOString();
    out(r);
    // no answer: soon again, for a page that says "not known" should not say so for long
    timer = setTimeout(() => void round(), r.ok ? j.every_ms() : Math.min(j.every_ms(), 60_000));
  };
  void round();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** A question a part beside the core answers in this process; undefined: not one of its own. */
export type Ask = (q: Question, o: { settings: Start['settings']; home: string; json: <T>(url: string) => Promise<T> }) => Promise<EventIn[]> | undefined;

export function readings(s: Start, asks: Ask[] = []): { jobs: Job[]; one: (q: Question) => Promise<EventIn[]> } {
  const o = s.settings;
  const token = ghToken();
  const auth = async (): Promise<Record<string, string>> => ({ authorization: `Bearer ${await token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' });
  // `gh` of every worker spends from the same two limits of 5000 an hour, so one reader asks at a time and leaves them their part
  const only = new OnlyOne(`tiller-reads-github-${process.getuid?.()}`);
  const limit = (name: string): Source => new Source({ auth, per_hour: 1000, keep: 500, shared: { only, file: join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), `tiller-github-${name}.json`) } });
  const [api, graph] = [limit('rest'), limit('graphql')];
  const repos = o.github.repos.map((id) => new Github(id, { api, graph, since: s.pulls_since[id] ?? new Date(Date.now() - 7 * 86_400_000).toISOString(), ...(o.github.automerge ? { automerge: o.github.automerge } : {}) }));
  const builds = new Builds(s.repos);
  const robotSettings = o.services.find((x) => x.kind === 'uptimerobot');
  const robot = robotSettings && new UptimeRobot(new Source({ per_hour: 400 }), () => secret(robotSettings.vars.key, robotSettings.env_file));
  const heads = repos.flatMap((r): Job[] => {
    const at = s.repos.find((x) => x.id === r.repo);
    return at ? [{ source: `branches:${r.repo}`, every_ms: () => 120_000, read: async () => r.branches(at.base, await ownHeads(at), await serverHeads(at), { inBase: (h) => inOrigin(at, h), work: (heads, merged) => ownWork(at.path, `refs/remotes/origin/${at.base}`, heads, merged) }) }] : [];
  });
  const github = [...repos.flatMap((r) => r.jobs()), ...heads].map((j) => ({ ...j, every_ms: () => j.every_ms() * o.slower }));
  const jobs: Job[] = [
    ...machineJobs(o, s.machine, undefined, [s.home, ...(s.worktrees_dir ? [s.worktrees_dir] : [])]),...siteJobs(o, s.repos, robot), ...github, ...localJobs(s.repos),
    ...(robot ? [{ source: 'monitors', every_ms: () => 120_000, read: () => robot.read() }] : []),
    ...serviceJobs(o, robot), ...usageJobs(s),
  ];
  const push = o.phone_push;
  if (push) jobs.push({ source: PHONE_PUSH, every_ms: () => 60_000, read: () => phonePush(push) });
  // what GitHub says about its own limit came with the last answer; this asks nothing
  if (repos.length) jobs.push({ source: 'gateway:github', every_ms: () => 30_000, read: async () => {
    const [a, b] = [api.used(), graph.used()];
    return [{ kind: 'reading', ref: 'gateway:github', data: { ok: true, value: { ...(api.rate ?? {}), counted: a.n + b.n, free: a.free, refused: a.refused + b.refused } } }];
  } });
  const one = async (q: Question): Promise<EventIn[]> => {
    if (q.build) return builds.arrived(q.source.slice(8), q.repo ?? '', q.build, q.merges ?? []);
    for (const ask of asks) {
      const answer = ask(q, { settings: o, home: s.home, json: (url) => api.json({ url }) });
      if (answer) return answer;
    }
    const pull = /^pull:([\w.-]+\/[\w.-]+)([#:].+)$/.exec(q.source);
    const repo = repos.find((r) => r.repo === pull?.[1]);
    const local = pull && s.repos.find((r) => r.local && r.id === pull[1]);
    const job = jobs.find((j) => j.source === q.source);
    if (repo && pull) return repo.pull(pull[2] as string);
    if (local) return (await branches(local)).filter((e) => e.ref === q.source.slice(5));
    if (!job) throw new Refused(`no such source: ${q.source}`);
    return job.read();
  };
  return { jobs, one };
}

export function main(asks: Ask[] = []): void {
  guardModelStarts();
  const out = (l: Line): void => void process.stdout.write(`${JSON.stringify(l)}\n`);
  let one: ReturnType<typeof readings>['one'] | undefined;
  const begin = (s: Start): void => {
    const made = readings(s, asks);
    one = made.one;
    // not all at the same moment
    made.jobs.forEach((j, i) => setTimeout(() => keep(j, out), i * 150));
  };
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const q = JSON.parse(line) as Start | Question;
      if (!('ask' in q)) begin(q);
      else void look(q.source, () => (one ? one(q) : Promise.reject(new Refused('not started')))).then((r) => out({ ...r, ask: q.ask }));
    })
    .on('close', () => process.exit(0));
  process.stdout.on('error', () => process.exit(0));
}
if (process.argv[1] === import.meta.filename) main();
