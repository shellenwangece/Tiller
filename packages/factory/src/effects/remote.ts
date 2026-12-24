// Another computer of the same owner, reached over ssh: it holds its own clone, its agents run as systemd user units there,
// and what they write is copied here. The key, the host key and the logins (git, gh, the agent) are set up by hand, once.
import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { git, type Run } from './run.ts';
import { systemd, type Units } from './units.ts';

/** One entry of `work.machines`. `dir` is a folder of Tiller's own over there; `claude` the full path of the CLI. */
export type Host = {
  id: string; host: string; user: string; key?: string; dir: string; claude: string; at_once: number; off?: boolean;
  /** Names of this computer's `work.pass_env` and repository `env` that may be sent there. None: nothing of them is. */
  send_env?: string[];
  repos: Record<string, { path: string; node_bin: string; env?: Record<string, string> }>;
};
export type RemoteTree = { repo: string; base: string; branch: string; path: string; prepare?: string; env: Record<string, string>; /** Here: what `prepare` wrote. */ log: string };

/** ssh's own exit when the other side could not be reached. */
export const UNREACHED = 255;
const DOWN_MS = 30_000;
const PART = 512 * 1024;
const PREPARE_MS = 10 * 60_000;

const quoted = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** A worktree on the branch: made, or found and brought up to what the remote has. */
const TREE = `set -e
cd "$0"
git fetch --quiet origin "$1"
git fetch --quiet origin "+refs/heads/$2:refs/remotes/origin/$2" 2>/dev/null || true
git worktree prune
theirs="refs/remotes/origin/$2"
if [ ! -e "$3/.git" ]; then
  mkdir -p "$(dirname "$3")"
  if git rev-parse -q --verify "refs/heads/$2" >/dev/null; then
    git worktree add --quiet "$3" "$2"
  else
    from="origin/$1"
    git rev-parse -q --verify "$theirs" >/dev/null && from="$theirs"
    git worktree add --quiet --no-track -b "$2" "$3" "$from"
  fi
fi
if git rev-parse -q --verify "$theirs" >/dev/null; then git -C "$3" merge --quiet --ff-only "$theirs" || true; fi`;

export class Remotes {
  private readonly down = new Map<string, number>();

  constructor(private readonly local: Run, private readonly uptime: () => number) {}

  /** `Run` on that machine. One that just did not answer is not asked again for a moment, so it holds up nobody else. */
  on(h: Host): Run {
    return async (command, args, o = {}) => {
      if (this.uptime() - (this.down.get(h.id) ?? -Infinity) < DOWN_MS) return { exit: UNREACHED, out: '', err: `${h.id} could not be reached` };
      // values go through the input: a command line is there for every user of both machines to read. No caller has both
      const env = Object.entries(o.env ?? {}).map(([k, v]) => `export ${k}=${quoted(v)}\n`).join('');
      const input = env || o.input;
      const line = `${env ? 'eval "$(cat)" && ' : ''}${o.cwd ? `cd ${quoted(o.cwd)} && ` : ''}${[command, ...args].map(quoted).join(' ')}`;
      const key = h.key ? ['-i', h.key.replace(/^~\//, `${homedir()}/`)] : [];
      const to = [...key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3', `${h.user}@${h.host}`, line];
      const r = await this.local('ssh', to, { ...(o.limit_ms ? { limit_ms: o.limit_ms } : {}), ...(input === undefined ? {} : { input }) });
      if (r.exit === UNREACHED) this.down.set(h.id, this.uptime());
      return r;
    };
  }

  private async done(h: Host, command: string, args: string[], o?: Parameters<Run>[2]): Promise<string> {
    const r = await this.on(h)(command, args, o);
    if (r.exit !== 0) throw new Error(`${h.id}: ${command} ended with ${r.exit}: ${(r.err || r.out).trim().slice(-300)}`);
    return r.out;
  }

  /** A file over there that only its owner reads. The text goes through the input, never the command line. */
  async write(h: Host, file: string, text: string): Promise<void> {
    await this.done(h, 'sh', ['-c', 'umask 077; mkdir -p "$(dirname "$0")" && cat > "$0"', file], { input: text });
  }

  units(h: Host): Units {
    return systemd(this.on(h), (file, text) => this.write(h, file, text));
  }

  /** Appends to `to` what `from` holds beyond it. False: it could not be read, and nothing is concluded. */
  async pull(h: Host, from: string, to: string): Promise<boolean> {
    for (;;) {
      const at = existsSync(to) ? statSync(to).size : 0;
      const r = await this.on(h)('sh', ['-c', `[ ! -e "$0" ] || tail -c "+$1" "$0" | head -c ${PART} | base64`, from, String(at + 1)]);
      if (r.exit !== 0) return false;
      const bytes = Buffer.from(r.out, 'base64');
      if (bytes.length) appendFileSync(to, bytes, { mode: 0o600 });
      if (bytes.length < PART) return true;
    }
  }

  /** As `makeTree` answers: a command that fails is `not_ready`; a machine that fails throws. */
  async tree(h: Host, o: RemoteTree): Promise<Record<string, unknown>> {
    await this.done(h, 'bash', ['-c', TREE, o.repo, o.base, o.branch, o.path], { limit_ms: PREPARE_MS });
    if (!o.prepare) return { path: o.path, prepared: false, no_browser: '' };
    const r = await this.on(h)('bash', ['-c', o.prepare], { cwd: o.path, env: o.env, limit_ms: PREPARE_MS });
    if (r.exit === UNREACHED) throw new Error(`${h.id}: ${r.err.trim().slice(-300)}`);
    writeFileSync(o.log, r.out + r.err, { mode: 0o600 });
    if (r.exit !== 0) return { path: o.path, prepared: false, not_ready: `\`${o.prepare.slice(0, 80)}\` ended with ${r.exit}: on ${h.id}: ${(r.err || r.out).trim().slice(-300)}` };
    return { path: o.path, prepared: true, no_browser: '' };
  }

  /** The environment files of an ended attempt, and a tree that is clean. Never by force. */
  async clean(h: Host, o: { files: string[]; repo?: string; path?: string }): Promise<Record<string, unknown>> {
    await this.done(h, 'rm', ['-f', ...o.files]);
    if (o.repo && o.path) await git(this.on(h), o.repo, 'worktree', 'remove', o.path);
    return {};
  }
}
