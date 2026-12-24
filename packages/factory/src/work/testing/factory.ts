// A small factory for tests: a repository without a remote and one with a remote, stand-in agents that are shell scripts,
// a stand-in GitHub that is a folder, and the server the `tiller` of a session talks to.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { EventIn } from '../../contract/events.ts';
import { cardsIn } from '../../contract/names.ts';
import type { Outside, Reading, RepoSettings, Settings } from '../../contract/ports.ts';
import { pathOf, type Units } from '../../effects/units.ts';
import { EventLog } from '../../state/log.ts';
import { shortOf } from '../attempts.ts';
import { makeWork, type WorkOptions } from '../index.ts';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Processes in place of systemd units: they too outlive the object that started them, and leave the same file at the end. */
export function processes(): Units & { pid(unit: string): number } {
  const pids = new Map<string, number>();
  const lives = (pid: number): boolean => existsSync(`/proc/${pid}`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  return {
    pid: (unit) => pids.get(unit) ?? 0,
    start: async (s) => {
      const script = `"$@" < "$IN" > "$OUT" 2> "$ERR"; c=$?; if [ $c -gt 128 ]; then echo "killed $((c-128))"; else echo "exited $c"; fi > "$END"`;
      const child = spawn('sh', ['-c', script, 'sh', ...s.argv], { cwd: s.cwd, env: { ...s.env, IN: s.stdin, OUT: s.out, ERR: s.err, END: s.exit }, detached: true, stdio: 'ignore' });
      child.unref();
      pids.set(s.unit, child.pid as number);
    },
    alive: async (unit) => (lives(pids.get(unit) ?? 0) ? 'yes' : 'no'),
    stop: async (unit) => {
      const pid = pids.get(unit) ?? 0;
      // the script lives on and writes down the end, as systemd does
      const child = Number(readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ')[0]);
      if (child) process.kill(child, 'SIGTERM');
    },
  };
}

/** What an agent does: `build` or `verify`, then the card, then `any`; the first script there is wins. */
const AGENT = `#!/bin/bash
brief=$(cat)
say() { printf '{"type":"result","session_id":"s-%s","is_error":false,"result":"%s","permission_denials":[%s]}\\n' "$TILLER_ATTEMPT" "$1" "\${2:-}"; }
echo '{"type":"system","subtype":"init","session_id":"s-'$TILLER_ATTEMPT'","model":"claude-opus-5-6"}'
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
for f in "$PLAN/$1.$TILLER_CARD" "$PLAN/$1"; do [ -e "$f" ] && . "$f" && exit; done
`;
/** The two calls a worker makes, kept in a folder: the pull request as it was asked for, under the name of its branch. */
const GH = `#!/bin/bash
[ "$1 $2" = "pr create" ] || { echo "refused: $*" >&2; exit 9; }
shift 2
b=$(git rev-parse --abbrev-ref HEAD)
while [ $# -gt 0 ]; do case $1 in --title) title=$2;; --body-file) body=$2;; esac; shift 2; done
echo "$title" > "$PLAN/../pulls/$b.title"; cp "$body" "$PLAN/../pulls/$b.body"; echo open > "$PLAN/../pulls/$b.state"
`;
export const BUILD = `echo "$TILLER_ATTEMPT" >> work.txt; git add -A; git commit -qm "$TILLER_CARD: work"\n`;
export const PUSH = 'git push -q -u origin HEAD; echo proof > "$TMPDIR/pr.md"; [ -e "$PLAN/../pulls/$(git rev-parse --abbrev-ref HEAD).title" ] || gh pr create --base main --title "$TILLER_CARD: work" --body-file "$TMPDIR/pr.md"\n';
export const ACCEPT = 'tiller verify pass $TILLER_CARD --sha $(git rev-parse HEAD) --text "grep -q . work.txt" && say accepted\n';

export type Stand = Awaited<ReturnType<typeof standIn>>;

/** The two repositories, the agent and the stand-in for `gh`, in a folder. */
export function standRepos(root: string): { at: (...p: string[]) => string; repos: RepoSettings[]; tools: Settings['tools'] } {
  const at = (...p: string[]): string => join(root, ...p);
  for (const d of ['plan', 'pulls', 'node', 'home']) mkdirSync(at(d), { recursive: true });
  symlinkSync(process.execPath, at('node', 'node'));
  for (const [file, text] of [['agent', AGENT], ['node/gh', GH]] as const) {
    writeFileSync(at(file), text);
    chmodSync(at(file), 0o755);
  }
  const make = (name: string): string => {
    mkdirSync(at(name));
    git(at(name), 'init', '-q', '-b', 'main');
    git(at(name), 'config', 'user.name', 't');
    git(at(name), 'config', 'user.email', 't@example.com');
    writeFileSync(at(name, 'read.me'), 'hello\n');
    git(at(name), 'add', '-A');
    git(at(name), 'commit', '-qm', 'first');
    return at(name);
  };
  make('tool');
  execFileSync('git', ['clone', '-q', '--bare', make('seed'), at('origin.git')]);
  execFileSync('git', ['clone', '-q', at('origin.git'), at('web')]);
  git(at('web'), 'config', 'user.name', 't');
  git(at('web'), 'config', 'user.email', 't@example.com');

  const repo = (id: string, path: string, local: boolean): RepoSettings => ({ id, aliases: [path], path: at(path), base: 'main', local, production: null, test_site: null, gate: 'true', node_bin: at('node'), env: { PLAN: at('plan') }, allow: { build: ['Read'], verify: ['Read'], script: [] } });
  return { at, repos: [repo('local/tool', 'tool', true), repo('acme/web', 'web', false)], tools: [{ id: 'stand-in', driver: 'argv', model: 'claude-opus-5-6', argv: [at('agent'), '{role}'], at_once: 5 }] };
}

export async function standIn(root: string, more: Partial<Omit<WorkOptions, 'settings'>> & { settings?: Partial<Settings> } = {}) {
  const { at, repos, tools } = standRepos(root);
  const settings: Settings = {
    factory: `stand-${process.pid}`, timezone: 'UTC', drive: { mode: 'drive', ceiling: 3, min_mem_gb: 0, min_disk_gb: 0 },
    repos, tools, state: {}, work: {}, outside: {}, front: {}, ...more.settings,
  };
  const clock = { ahead: 0, up: 0, now: () => new Date(Date.now() + clock.ahead).toISOString() };
  const log = new EventLog(at('home', 'log.db'), clock);
  log.append(...settings.repos.map((r): EventIn => ({ kind: 'setting', ref: `repo:${r.id}`, data: { by: 'tiller', value: { local: r.local, production: null, test_site: null } } })));

  const hub = { answers: true, asked: [] as string[], checks: 'none' as 'none' | 'red' | 'green' | 'no_machine' };
  const landed = new Map<string, string>();
  /** Reads the branches of the repository without a remote and the stand-in GitHub into the log. */
  const look = (): void => {
    for (const branch of git(at('tool'), 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((b) => b !== 'main')) {
      const merge = landed.get(branch);
      if (!merge && git(at('tool'), 'rev-list', '--count', `main..${branch}`) === '0') continue;
      const last = log.one(`SELECT how FROM lease l JOIN event e ON e.pos = l.pos WHERE e.data ->> 'branch' = ? AND l.how IS NOT NULL ORDER BY l.pos DESC`, branch);
      const state = merge ? 'merged' : last && last.how !== 'handed_over' ? 'draft' : 'open';
      const title = git(at('tool'), 'log', '-1', '--format=%s', branch);
      log.appendIfNew({ kind: 'pull', ref: `local/tool:${branch}`, data: { repo: 'local/tool', state, head: git(at('tool'), 'rev-parse', branch), base: 'main', branch, title, cards: cardsIn(`${branch} ${title}`, () => true), ...(merge ? { merge } : {}) } });
    }
    for (const f of readdirSync(at('pulls')).filter((x) => x.endsWith('.state'))) {
      const branch = f.slice(0, -6);
      const title = readFileSync(at('pulls', `${branch}.title`), 'utf8').trim();
      const [state, merge] = readFileSync(at('pulls', f), 'utf8').trim().split(' ') as ['open' | 'merged', string | undefined];
      log.appendIfNew({ kind: 'pull', ref: `acme/web#${branch}`, data: { repo: 'acme/web', state, head: git(at('origin.git'), 'rev-parse', branch), base: 'main', branch, title, checks: hub.checks, cards: cardsIn(`${branch} ${title}`, () => true), ...(merge ? { merge } : {}) } });
    }
  };
  const outside: Outside = {
    alive: () => clock.now(),
    ask: async (source): Promise<Reading> => {
      hub.asked.push(source);
      if (!hub.answers) throw new Error('no answer');
      look();
      return { source, asked_at: clock.now(), answered_at: clock.now(), late_ms: 0, ok: true, events: [] };
    },
  };
  const faults: string[] = [];
  const server = createServer((q, a) => {
    let body = '';
    q.on('data', (d) => (body += d));
    q.on('end', () => {
      const command = work.now.part.commands?.[String(q.url).replace('/api/', '')];
      const token = q.headers.authorization?.replace('Bearer ', '');
      void Promise.resolve(command?.(JSON.parse(body) as Record<string, unknown>, { by: 'cli', from: 'cli', ...(token ? { token } : {}) })).then((r) => a.writeHead(r?.status ?? 404).end(JSON.stringify(r?.body)));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const units = more.units ?? processes();
  const begin = (): ReturnType<typeof makeWork> => makeWork({ home: at('home'), clock, log, outside, mode: 'live', url, units, rest_ms: 0, uptime: () => performance.now() + clock.up, machine: () => ({ mem_gb: 64, disk_gb: 500 }), fault: (where, e) => void faults.push(`${where}: ${String(e)}`), ...more, settings });
  const work = { now: begin() };

  return {
    at, settings, clock, log, hub, faults, look, units,
    work: () => work.now,
    /** Tiller ends and comes back; its workers go on. */
    restart: () => void (work.now = begin()),
    plan: (name: string, script: string) => writeFileSync(at('plan', name), script),
    card: (card: string, repoName: string, fields: Record<string, string> = {}) =>
      log.append({ kind: 'card', card, data: { by: 'person' } }, ...Object.entries({ title: `the title of ${card}`, text: 'do it', verify: 'work.txt holds a line', repo: repoName, ...fields }).map(([ref, value]): EventIn => ({ kind: 'field', card, ref, data: { value, by: 'person' } }))),
    state: (card: string) => log.one('SELECT state FROM card WHERE card = ?', card)?.state,
    leases: (card: string) => log.all('SELECT attempt, role, how FROM lease WHERE card = ? ORDER BY pos', card).map((l) => `${l.attempt} ${l.role} ${l.how ?? 'open'}`),
    why: (card: string) => log.events('lease_end', { card }).at(-1)?.data.why,
    briefOf: (attempt: string) => readFileSync(work.now.attempts.files(attempt).brief, 'utf8'),
    /** Merges what stands on a branch, as the landing or GitHub would. */
    merge: (repoName: 'tool' | 'web', branch: string): string => {
      if (repoName === 'tool') {
        git(at('tool'), 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch);
        const sha = git(at('tool'), 'rev-parse', 'HEAD');
        landed.set(branch, sha);
        look();
        return sha;
      }
      git(at('web'), 'fetch', '-q', 'origin');
      git(at('web'), 'checkout', '-q', '-B', 'main', 'origin/main');
      git(at('web'), 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`);
      git(at('web'), 'push', '-q', 'origin', 'main');
      const sha = git(at('web'), 'rev-parse', 'HEAD');
      writeFileSync(at('pulls', `${branch}.state`), `merged ${sha}`);
      look();
      return sha;
    },
    path: () => pathOf(),
    /** Rounds until `ready`. */
    until: async (what: string, ready: () => boolean): Promise<void> => {
      for (const end = Date.now() + 50_000; ; ) {
        await work.now.dispatcher.round();
        if (ready()) return;
        if (Date.now() > end) throw new Error(`never: ${what}\n${JSON.stringify({ faults, refusals: [...work.now.attempts.refusals], events: log.all('SELECT kind, card, ref, data FROM event ORDER BY pos DESC LIMIT 12') }, null, 1)}`);
        await new Promise((done) => setTimeout(done, 100));
      }
    },
    close: () => {
      server.close();
      server.closeAllConnections();
      // an attempt that a test leaves open still has its short link, outside the folder of the test
      const attempts = at('home', 'attempts');
      for (const id of existsSync(attempts) ? readdirSync(attempts) : []) rmSync(shortOf(join(attempts, id, 'tmp')), { force: true });
    },
  };
}
