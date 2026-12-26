// The nightly tests, read in the reading process: the runs of the workflow that were not read yet, oldest first, each from the
// reports it left. A test is its file and its full title.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DataIn, EventIn } from '../../../factory/src/contract/events.ts';
import { NoAnswer, Refused } from '../../../factory/src/outside/net.ts';
import { run as realRun } from '../../../factory/src/outside/read.ts';

const API = 'https://api.github.com';
const JOBS = { e2e: 'E2E suite', db: 'DB tests' };
const REPORTS = { e2e: 'e2e-report', db: 'testdb-report' };
const BAD = ['failure', 'timed_out'];
/** One that is not over holds back those after it, so they are read in order; one older than this never ends. */
const RUNS_MS = 24 * 3_600_000;

type Run = { id: number; event?: string; status?: string; conclusion?: string | null; created_at: string; updated_at?: string; head_sha: string; html_url?: string };
type Json = Record<string, unknown>;
type Status = 'failed' | 'flaky' | 'passed' | 'skipped';
type Result = { status: Status; error: string };
export type NightlyAsk = { repo: string; workflow: string; branch: string; /** Tests with an open card, and the runs that were read. */ tests: string[]; runs: string[] };
export type NightlyDeps = { json: <T>(url: string) => Promise<T>; /** A folder of its own for the reports, emptied after each run, also when the read fails. */ dir: string; /** Puts one report of a run into a folder. */ download?: (repo: string, run: string, name: string, dir: string) => Promise<void>; now?: () => number };

/** The runs to read now. The first time from the newest scheduled one on: what was found before is old. */
export function runsToRead(runs: Run[], read: string[], now: number): Run[] {
  const all = [...runs].sort((a, b) => a.id - b.id);
  const over = all.filter((r) => r.status === 'completed' && ['success', ...BAD].includes(r.conclusion ?? ''));
  const known = read.map(Number).filter(Number.isFinite);
  const from = known.length ? Math.max(...known) + 1 : ((over.findLast((r) => r.event === 'schedule') ?? over.at(-1))?.id ?? Infinity);
  const next = all.filter((r) => r.id >= from);
  const open = next.findIndex((r) => r.status !== 'completed' && now - Date.parse(r.created_at) < RUNS_MS);
  return (open < 0 ? next : next.slice(0, open)).filter((r) => over.includes(r));
}

/** The name of a test as a card has it: on one line, without the checkout folder of a runner. */
export const plain = (test: string): string => test.replace(/^\S*\/_?work\/[^/\s]+\/[^/\s]+\//, '').replace(/\s+/g, ' ').trim();

const RANK: Record<Status, number> = { failed: 3, flaky: 2, passed: 1, skipped: 0 };
const rows = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
/** The first line that says something, without colours. */
function firstLine(text: unknown, n = 160): string {
  const line = String(text ?? '').replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length <= n ? line : `${line.slice(0, n - 1)}…`;
}
/** The same test in two projects counts once, with its worst result. */
const worst = (out: Map<string, Result>, id: string, r: Result): void => {
  const had = out.get(id);
  if (!had || RANK[r.status] > RANK[had.status]) out.set(id, r);
};

export function playwright(report: Json): Map<string, Result> {
  const out = new Map<string, Result>();
  const walk = (suite: Json, chain: string[], from: string): void => {
    const file = String(suite.file || from);
    const title = String(suite.title ?? '');
    const names = title && title !== file && !(file && file.endsWith(title)) ? [...chain, title] : chain;
    for (const spec of rows(suite.specs)) {
      const id = `${String(spec.file || file)} :: ${[...names, String(spec.title ?? '')].join(' > ')}`;
      const seen = rows(spec.tests).map((t): Result => ({
        status: ({ expected: 'passed', unexpected: 'failed', flaky: 'flaky' } as Record<string, Status>)[String(t.status)] ?? 'skipped',
        error: String((rows(t.results).find((r) => ['failed', 'timedOut', 'interrupted'].includes(String(r.status)))?.error as Json | undefined)?.message ?? ''),
      }));
      for (const r of seen.length ? seen : [{ status: 'skipped' as const, error: '' }]) worst(out, id, r);
    }
    for (const s of rows(suite.suites)) walk(s, names, file);
  };
  for (const s of rows(report.suites)) walk(s, [], '');
  return out;
}
export function vitest(report: Json): Map<string, Result> {
  const out = new Map<string, Result>();
  for (const f of rows(report.testResults)) {
    // the checkout folder of the runner is no part of the name
    const file = String(f.name ?? '').replace(/^.*\/_?work\/[^/]+\/[^/]+\//, '');
    for (const a of rows(f.assertionResults)) worst(out, `${file} :: ${String(a.fullName ?? a.title ?? '')}`, { status: a.status === 'failed' ? 'failed' : a.status === 'passed' ? 'passed' : 'skipped', error: rows(a.failureMessages).map(String).join('\n') });
  }
  return out;
}

/** The whole suite on one of the branches that count. Without a word about a filter only a scheduled run is trusted. */
export const isFull = (meta: Json, event: string | undefined): boolean => ['dev', 'main'].includes(String(meta.branch ?? '')) && ('grep' in meta ? !String(meta.grep ?? '').trim() : event !== 'workflow_dispatch');

const read = (file: string): Json | undefined => {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined;
  } catch {
    return undefined;
  }
};
const ghDownload: NonNullable<NightlyDeps['download']> = async (repo, id, name, dir) => {
  const r = await realRun('gh', ['run', 'download', id, '-R', repo, '-n', name, '-D', dir], { limit_ms: 180_000 });
  if (r.code !== 0) throw new Refused(`gh run download ${id} ${name}: ended with ${r.code}`);
};

export async function readNightly(a: NightlyAsk, d: NightlyDeps): Promise<EventIn[]> {
  const api = `${API}/repos/${a.repo}/actions`;
  const { workflow_runs: runs } = await d.json<{ workflow_runs: Run[] }>(`${api}/workflows/${encodeURIComponent(a.workflow)}/runs?per_page=30`);
  const out: EventIn[] = [];
  const tracked = new Set(a.tests);
  for (const run of runsToRead(runs, a.runs, (d.now ?? Date.now)())) {
    const dir = join(d.dir, String(run.id));
    // what a reader that ended on the way left is gone before anything is put
    rmSync(d.dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    try {
      out.push(...(await reportsOf(run, dir)));
    } catch (e) {
      // it stays unread and is tried again; those before it are good
      if (!out.length || !(e instanceof Refused || e instanceof NoAnswer)) throw e;
      break;
    } finally {
      rmSync(d.dir, { recursive: true, force: true });
    }
  }
  return out;

  async function reportsOf(run: Run, dir: string): Promise<EventIn[]> {
    const { artifacts } = await d.json<{ artifacts: { name: string; expired?: boolean }[] }>(`${api}/runs/${run.id}/artifacts?per_page=100`);
    const { jobs } = await d.json<{ jobs: { name: string; conclusion?: string | null }[] }>(`${api}/runs/${run.id}/jobs?per_page=100`);
    const ended = (name: string): string => jobs.find((j) => j.name === name)?.conclusion ?? 'skipped';
    const report = async (name: string): Promise<string | undefined> => {
      if (!artifacts.some((x) => x.name === name && !x.expired)) return undefined;
      mkdirSync(join(dir, name));
      await (d.download ?? ghDownload)(a.repo, String(run.id), name, join(dir, name));
      return join(dir, name);
    };
    const event = (suite: string, finished: string, sha: string, o: { full: boolean; crashed: boolean; tests: Map<string, Result>; stats?: Json; crash?: string }): EventIn => {
      const list = (s: Status): { test: string; note: string }[] => [...o.tests].filter(([, r]) => r.status === s).map(([test, r]) => ({ test, note: firstLine(r.error) }));
      const count = (key: string, s: Status): number => (typeof o.stats?.[key] === 'number' ? o.stats[key] : list(s).length);
      const data: DataIn<'nightly'> = {
        suite, repo: a.repo, sha: /^[0-9a-f]{7,40}$/.test(sha) ? sha : run.head_sha, full: o.full, crashed: o.crashed, passed: count('expected', 'passed'), skipped: count('skipped', 'skipped'),
        passed_tests: list('passed').map((x) => x.test).filter((x) => tracked.has(plain(x))), failed: o.crash ? [{ test: '(suite)', note: o.crash }] : list('failed'), flaky: list('flaky'), ...(run.html_url ? { url: run.html_url } : {}),
      };
      return { kind: 'nightly', ref: `${suite}:${run.id}`, src: `nightly:${suite}:${run.id}`, at: new Date(finished).toISOString(), data };
    };

    const found: EventIn[] = [];
    // the database job checks out the branch the suite ran on, not the commit the workflow was started from
    let tested = '';
    const e2e = await report(REPORTS.e2e);
    // the suite of the night that went down before it could leave a report is a result too
    if (e2e || (run.event === 'schedule' && BAD.includes(ended(JOBS.e2e)))) {
      const meta = (e2e && read(join(e2e, 'meta.json'))) || (e2e ? {} : { branch: a.branch, notes: `the job "${JOBS.e2e}" failed and left no report` });
      const text = e2e && existsSync(join(e2e, 'report.json')) ? read(join(e2e, 'report.json')) : undefined;
      const crashed = meta.suiteCrashed === true || !text;
      const full = isFull(meta, run.event);
      if (full) tested = String(meta.sha ?? '');
      // a part of the suite on a branch of somebody says nothing about the night
      if (full || meta.branch === a.branch) found.push(event('e2e', String(meta.finishedAt ?? run.updated_at ?? run.created_at), String(meta.sha ?? ''), { full, crashed, tests: crashed ? new Map() : playwright(text), ...(text?.stats ? { stats: text.stats as Json } : {}), ...(crashed ? { crash: firstLine(meta.notes, 200) || 'no report.json' } : {}) }));
    }
    const db = await report(REPORTS.db);
    const job = ended(JOBS.db);
    if (db || job !== 'skipped') {
      const tests = vitest((db && read(join(db, 'report.json'))) || {});
      const named = [...tests.values()].some((r) => r.status === 'failed');
      const red = [...BAD, 'cancelled'].includes(job) && !named;
      found.push(event('db', run.updated_at ?? run.created_at, tested, { full: true, crashed: red, tests, ...(red ? { crash: 'no failing test is named, read the log of the job' } : {}) }));
    }
    // nothing to read in it: it is over all the same
    return found.length ? found : [event('none', run.updated_at ?? run.created_at, '', { full: false, crashed: false, tests: new Map() })];
  }
}
