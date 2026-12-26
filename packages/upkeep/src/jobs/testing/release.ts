// A release on real git with a stand-in GitHub, for the tests: nothing here starts a workflow, deploys or touches GitHub.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTemp } from '../../../../../tools/test-setup/temp-root.ts';
import type { EventIn } from '../../../../factory/src/contract/events.ts';
import type { Caller, Outside, Settings } from '../../../../factory/src/contract/ports.ts';
import { EffectPort } from '../../../../factory/src/effects/port.ts';
import { run } from '../../../../factory/src/effects/run.ts';
import { Asked } from '../../../../factory/src/front/questions.ts';
import { EventLog } from '../../../../factory/src/state/log.ts';
import { Releases } from '../release.ts';
import { JobSettings } from '../settings.ts';

export const PASS = 'correct horse battery';
const BROWSER: Caller = { by: 'person', from: 'browser' };
const LINE = { stages: [], stations: [['work', 'work'], ['merged', 'merge'], ['room', 'deploy'], ['verify', 'accept'], ['gate', 'gate', 'gate'], ['main', 'main', 'base'], ['build', 'cloud', 'ci'], ['launch', 'launch', 'launch'], ['prod', 'prod', 'env']].map(([id, kind, source]) => ({ id, kind, ...(source ? { release: { source } } : {}) })) };

export async function stand(o: { live?: boolean; mode?: 'live' | 'withheld'; jobs?: object } = {}) {
  const root = makeTemp('tiller-release-');
  const [repo, home] = [join(root, 'web'), join(root, 'home/factories/f1')];
  for (const d of [repo, home]) mkdirSync(d, { recursive: true });
  const git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'dev');
  let tick = Date.UTC(2026, 11, 20);
  const clock = { now: () => new Date((tick += 1000)).toISOString() };
  const log = new EventLog(join(home, 'log.db'), clock);
  const settings = {
    timezone: 'UTC', state: { lines: [LINE] },
    repos: [{ id: 'me/web', path: repo, base: 'dev', local: false, production: 'production', test_site: 'staging' }],
  } as unknown as Settings;
  log.append({ kind: 'setting', ref: 'repo:me/web', data: { by: 'tiller', value: { local: false, production: 'production', test_site: 'staging' } } });
  const jobs = JobSettings.parse({ release: { live: o.live ?? true, deploy_on: 'merge', non_blocking: ['rollback', 'backup'], risk: [{ dimension: 'database', paths: ['**/migrations/**'], irreversible: true }] }, ...o.jobs });

  let n = 0;
  const commit = (file: string, message = file, text = ''): string => {
    mkdirSync(join(repo, file, '..'), { recursive: true });
    writeFileSync(join(repo, file), `${++n}\n${text}`);
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  /** What the stand-in GitHub does, and what it was asked. */
  const hub = { calls: [] as string[], pulls: 0, checks: 'green', deploys: true, deploy: 'green' as 'green' | 'red', merge: '', health: 'ok' as 'ok' | 'bad' | 'silent',rollback: true, real: false };
  const put = (...e: EventIn[]): void => void log.append(...e);
  const runOf = (sha: string, what: 'check' | 'deploy', state: 'green' | 'red' | 'running', branch = 'dev'): void => put({ kind: 'run', ref: `me/web:${++n}`, data: { repo: 'me/web', workflow: what, branch, sha, state, what } });
  const build = (env: string, sha: string): void => {
    put({ kind: 'build', ref: env, data: { repo: 'me/web', sha } });
    for (const p of log.all(`SELECT merge_sha FROM pull WHERE merge_sha IS NOT NULL`)) if (!/^f+$/.test(sha) && git('rev-list', sha).includes(String(p.merge_sha))) put({ kind: 'arrived', ref: env, src: `${env}:${p.merge_sha}:${sha}`, data: { repo: 'me/web', merge: String(p.merge_sha), build: sha } });
  };
  const github = {
    holds: async (_: string, __: string, sha: string) => (hub.calls.push('holds'), hub.merge !== '' && sha !== hub.merge && (!hub.real || git('branch', '--list', 'main', '--contains', sha) !== '')),
    releasePull: async (_: string, base: string, sha: string) => {
      hub.calls.push(`pull into ${base}`);
      put({ kind: 'pull', ref: `me/web#${900 + ++hub.pulls}`, data: { repo: 'me/web', state: 'open', head: sha, base, branch: `release/${sha.slice(0, 7)}`, cards: [], checks: hub.checks as 'green' } });
      return 900 + hub.pulls;
    },
    merge: async (_: string, num: number, sha: string) => {
      hub.calls.push(`merge #${num}`);
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '-m', `Release #${num}`, sha);
      hub.merge = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'dev');
      put({ kind: 'pull', ref: `me/web#${num}`, data: { repo: 'me/web', state: 'merged', head: sha, base: 'main', branch: 'release/x', cards: [], merge: hub.merge } });
      if (hub.deploys) runOf(hub.merge, 'deploy', 'running', 'main');
      return hub.merge;
    },
    dispatch: async (_: string, workflow: string, ref: string, inputs: Record<string, string>) => {
      hub.calls.push(`dispatch ${workflow} ${ref} ${JSON.stringify(inputs)}`);
    },
    repeat: async (r: string) => void hub.calls.push(`repeat ${r}`),
  };
  const outside: Outside = {
    alive: () => clock.now(),
    ask: async (source) => {
      const last = log.events('run').findLast((r) => r.data.what === 'deploy' && r.data.branch === 'main');
      if (source === 'runs:me/web' && last?.data.state === 'running' && hub.calls.includes('building')) put({ ...last, src: undefined, at: undefined, kind: 'run', data: { ...last.data, state: hub.deploy } } as unknown as EventIn);
      if (source === 'runs:me/web' && last) hub.calls.push('building');
      // the workflow that puts the old build back, when it works
      if (source === 'site:production' && hub.rollback && hub.calls.some((c) => c.startsWith('dispatch rollback'))) build('production', base);
      else if (source === 'site:production' && last?.data.state === 'green') build('production', last.data.sha);
      const events: EventIn[] = source === 'site:production' ? [{ kind: 'reading', ref: source, data: { ok: hub.health === 'ok', value: {} } }] : [];
      const silent = source === 'site:production' && hub.health === 'silent';
      return { source, asked_at: clock.now(), ...(silent ? {} : { answered_at: clock.now() }), late_ms: 0, ok: !silent, events: silent ? [] : events };
    },
  };
  let effects = new EffectPort(log, o.mode ?? 'live', () => clock.now());
  const faults: string[] = [];
  const make = (): Releases => new Releases({ log, clock, home, settings, effects, outside, questions: new Asked(log), run, jobs: () => jobs, github, step_ms: 0, wait: async () => void (tick += 60_000), fault: (w, e) => void faults.push(`${w}: ${String(e)}`) });
  let r = make();
  effects.register(r.doers, r.observers);
  await r.passphrase.set(PASS);

  /** A card whose pull request was squashed into dev. */
  const card = (name: string, more: { accepted?: boolean; with?: string; file?: string; text?: string } = {}): string => {
    const sha = commit(more.file ?? `${name}.txt`, `work (#${++n})`, more.text);
    const cards = [name, ...(more.with ? [more.with] : [])];
    for (const c of cards) if (!log.one(`SELECT 1 AS x FROM event WHERE kind = 'card' AND card = ?`, c)) put({ kind: 'card', card: c, data: { by: 'person' } }, { kind: 'field', card: c, ref: 'title', data: { value: `title of ${c}`, by: 'person' } }, { kind: 'field', card: c, ref: 'verify', data: { value: 'v', by: 'person' } });
    put({ kind: 'pull', ref: `me/web#${n}`, data: { repo: 'me/web', state: 'merged', head: sha, base: 'dev', branch: name.toLowerCase(), title: `PR of ${name}`, cards, merge: sha } });
    if (more.accepted !== false) accept(name);
    return sha;
  };
  const accept = (name: string): void => put({ kind: 'verdict', card: name, ref: `v${++n}`, data: { merges: log.all('SELECT merge_sha FROM merged WHERE card = ?', name).map((m) => String(m.merge_sha)), verify: 'v', pass: true, runner: 'agent', clauses: [] } });
  const base = commit('first.txt');
  git('branch', 'main');
  build('production', base);
  const asked = new Asked(log);
  return {
    git, log, hub, put, commit, card, accept, build, runOf, base, faults, asked, jobs, github,
    get r() {
      return r;
    },
    get effects() {
      return effects;
    },
    again: () => (r = make()),
    /** A new process over the same log: nothing that ran is known to it. */
    restart: () => {
      effects = new EffectPort(log, o.mode ?? 'live', () => clock.now());
      r = make();
      effects.register(r.doers, r.observers);
    },
    later: (min: number) => void (tick += min * 60_000),
    now: () => clock.now(),
    gate: () => r.pipeline()?.gate,
    runs: () => r.pipeline()?.runs ?? [],
    start: (body: object, who = BROWSER) => {
      const s = asked.state('release:production');
      return r.start({ decision: 'release:production', revision: s?.revision, decision_hash: s?.hash, idempotency_key: `k${++n}`, ...body }, who);
    },
    /** One accepted card on the test site, checks green, everything else as it should be. */
    ready: async (): Promise<string> => {
      const sha = card('REQ-1', { file: 'prisma/migrations/1/m.sql' });
      build('staging', sha);
      runOf(sha, 'check', 'green');
      await r.round();
      return sha;
    },
  };
}
