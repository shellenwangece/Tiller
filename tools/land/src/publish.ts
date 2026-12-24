// A repository with a remote named `public` publishes the files of main there after a landing, as one commit on top
// of what is there: the local history never leaves. A push cannot be taken back, so everything that would go up is
// read first, and anything doubtful holds it (docs/landing.md).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const TOKENS = String.raw`ghp_[A-Za-z0-9]{30,}|github_pat_\w{40,}|\bsk-(?:ant-|live-|proj-)?[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|\bre_[A-Za-z0-9]{20,}|\b(?:AC|SK)[0-9a-f]{32}\b|ATATT[\w=-]{20,}|ntfy\.sh/[\w-]{8,}|hc-ping\.com/[0-9a-f-]{20,}|\bxox[bp]-[\w-]{10,}`;

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(?!AUTHOR_|COMMITTER_|CONFIG)/.test(k))), GIT_TERMINAL_PROMPT: '0' };

function git(repo: string, args: string[], input?: string, more: Record<string, string> = {}): Buffer {
  const r = spawnSync('git', args, { cwd: repo, env: { ...env, ...more }, input, maxBuffer: 1024 * 1024 * 1024, timeout: 120_000 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.error?.message ?? r.stderr.toString().trim()}`);
  return r.stdout;
}

const lines = (file: string): string[] => readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

/** What must not go up: each private word or token found, and each binary file nobody has looked at. */
function findings(repo: string, state: string, range: string): string[] {
  // no list, no push: throws
  const words = lines(join(state, 'private-words'));
  if (words.length === 0) throw new Error('private-words is empty');
  let ok: string[] = [];
  try {
    ok = lines(join(state, 'publish-ok'));
  } catch {
    // nothing is excused
  }
  const bad = new RegExp(`${words.join('|')}`, 'gi');
  const token = new RegExp(TOKENS, 'g');
  const found: string[] = [];
  const read = (where: string, text: string): void => {
    for (const re of [bad, token]) for (const m of text.match(re) ?? []) if (!ok.includes(m)) found.push(`${where}: ${re === token ? `a token (${m.slice(0, 6)}…)` : m}`);
  };
  read('the commit message or author', git(repo, ['log', '--format=%an %ae %cn %ce%n%B', range]).toString());
  const names = new Map(git(repo, ['rev-list', '--objects', range]).toString().split('\n').filter(Boolean).map((l) => [l.slice(0, 40), l.slice(41)]));
  if (names.size === 0) return found;
  const all = git(repo, ['cat-file', '--batch'], `${[...names.keys()].join('\n')}\n`);
  for (let at = 0; at < all.length; ) {
    const end = all.indexOf(10, at);
    const [sha = '', type, size] = all.subarray(at, end).toString().split(' ');
    const body = all.subarray(end + 1, end + 1 + Number(size));
    at = end + Number(size) + 2;
    const name = names.get(sha) ?? '';
    read(`the name ${name}`, name);
    if (type !== 'blob') continue;
    if (!body.includes(0)) read(name, body.toString());
    else if (!ok.includes(sha)) found.push(`${name}: a binary file, look at it and add ${sha} to publish-ok`);
  }
  return found;
}

/** The files of main as one commit on `there`, signed as `publish.name` and `publish.email` of the repository. */
function snapshot(repo: string, there: string): string {
  const get = (key: string): string => git(repo, ['config', '--get', key]).toString().trim();
  const [name, email] = [get('publish.name'), get('publish.email')];
  const message = git(repo, ['log', '-1', '--format=%s', 'refs/heads/main']).toString();
  const as = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  return git(repo, ['commit-tree', 'refs/heads/main^{tree}', '-p', there], message, as).toString().trim();
}

/** Never a reason for a landing to fail: it has landed. */
export function publish(repo: string, state: string, say: (line: string) => void): void {
  try {
    if (!git(repo, ['remote']).toString().split('\n').includes('public')) return;
    git(repo, ['fetch', '--quiet', '--no-tags', 'public', '+refs/heads/main:refs/remotes/public/main']);
    const rev = (name: string): string => git(repo, ['rev-parse', '--verify', name]).toString().trim();
    const there = rev('refs/remotes/public/main');
    if (rev(`${there}^{tree}`) === rev('refs/heads/main^{tree}')) return;
    const commit = snapshot(repo, there);
    const found = findings(repo, state, `${there}..${commit}`);
    if (found.length > 0) {
      say(`NOT PUBLISHED, ${found.length} finding(s); fix or excuse them, then: pnpm land main`);
      for (const f of [...new Set(found)].slice(0, 20)) say(`  ${f}`);
      return;
    }
    git(repo, ['push', '--quiet', 'public', `${commit}:refs/heads/main`]);
    say('published main');
  } catch (e) {
    say(`NOT PUBLISHED: ${(e as Error).message}`);
  }
}
