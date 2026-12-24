// What was started in the background and forgotten: processes whose folder was removed, preview servers nobody opens, test
// databases nobody uses. Only what is clearly one of these ends. Doubt is listed for the coordinator and never ended.
import { under, type Known, type Verdict } from './clean-rules.ts';

/** `gone`: a removed folder was seen for so long. `used`: a connection this recent means in use. */
const MINUTES = { gone: 20, used: 60, preview: 1440, database: 2880 };

type Role = 'session' | 'runner' | 'docker' | 'emulator' | 'database' | 'init';
const ROLES: [RegExp, Role][] = [
  [/^(claude|codex|opencode|ccd-cli|gemini|cursor-agent|tmux|screen|sshd|sshd-session)$/, 'session'],
  [/^(Runner\.(Listener|Worker|PluginHost)|runsvc\.sh|RunnerService|gitlab-runner|act_runner|buildkite-agent)$/, 'runner'],
  [/^(docker|dockerd|docker-proxy|docker-compose|docker-buildx|containerd|containerd-shim.*|runc|buildkitd|podman|conmon)$/, 'docker'],
  [/^(adb|emulator|emulator64.*|qemu-system-.*|crosvm|netsimd|emu)$/, 'emulator'],
  [/^(postgres|postmaster|mysqld|mariadbd|redis-server|mongod)$/, 'database'],
  [/^(systemd|\(sd-pam\)|init|dbus-daemon|dbus-broker|gpg-agent|ssh-agent)$/, 'init'],
];
const base = (s: string): string => s.slice(s.lastIndexOf('/') + 1);
/** The program and, for an interpreter, its script. A process may have a title of its own (`postgres: writer`). */
function programs(argv: string[]): string[] {
  const first = base((argv[0] ?? '').split(/[ :]/)[0] ?? '').replace(/^-/, '');
  return /^(node|python[\d.]*|bash|sh|bun|deno|MainThread)$/.test(first) ? [first, ...argv.slice(1).filter((a) => !a.startsWith('-')).slice(0, 1).map(base)] : [first];
}
/** Programs that are never a leftover themselves. */
export function roleOf(argv: string[]): Role | undefined {
  if (/\/ccd-cli\/|\/\.claude\/remote\//.test(argv[0] ?? '')) return 'session';
  return programs(argv).flatMap((p) => ROLES.find(([re]) => re.test(p) || re.test(p.replace(/\.(js|mjs|cjs|exe)$/, '')))?.[1] ?? [])[0];
}
/** It only shows pages to somebody who looks. */
export function isPreview(argv: string[]): boolean {
  if (/^next-server\b/.test(argv[0] ?? '')) return true;
  const [prog = '', script = ''] = programs(argv);
  if (/^python/.test(prog)) return argv.some((a, i) => a === '-m' && argv[i + 1] === 'http.server') || /^(serve|preview)([-_][\w-]*)?\.py$/.test(script);
  if (prog === 'php') return argv.includes('-S');
  // what the shim of a package manager starts is the package's own file, not the command's name
  const file = argv.slice(1).find((a) => !a.startsWith('-')) ?? '';
  const [, pack] = /\/(vite|serve|live-server|sirv|browser-sync)(?:-cli)?\/(?:bin\/vite\.js|build\/main\.js|live-server\.js|bin\.js|dist\/bin\.js)$/.exec(file) ?? [];
  const name = pack ?? (script || prog);
  if (name === 'next') return argv.includes('dev') || argv.includes('start');
  if (name === 'vite') return !argv.includes('build');
  return /^(http-server|serve|live-server|sirv|browser-sync)$/.test(name) || /^(serve|preview|static)([-_][\w-]*)?\.(m?js|cjs|ts|mts)$/.test(name);
}
/** A waiting loop or watch script is made of shells and what they wait in, and of nothing else. */
export function waitsAs(argv: string[]): 'shell' | 'sleeper' | undefined {
  const [prog = ''] = programs(argv);
  if (/^(sh|bash|dash|zsh)$/.test(prog)) return 'shell';
  return /^(sleep|inotifywait|tail)$/.test(prog) ? 'sleeper' : undefined;
}
/** The command as it may be written down: shell text, `a=b` and whatever could be a key stay out. */
export function shortCommand(argv: string[]): string {
  const out = [base((argv[0] ?? '').split(' ')[0] ?? '').slice(0, 40) || '?'];
  for (let i = 1; i < argv.length && out.length < 5; i++) {
    const a = argv[i] as string;
    if (/^-l?c$/.test(a)) break;
    if (/token|key|secret|pass|auth|cred/i.test(a)) i++;
    else if (/^[\w.-]{1,40}$/.test(base(a)) && !/[A-Za-z0-9_]{24,}/.test(a)) out.push(base(a));
  }
  return out.join(' ');
}

export type Proc = {
  pid: number; /** With the pid it names one process for good. */ start: string; ppid: number; command: string; role?: Role; preview: boolean; cwd: string;
  /** Its folder was removed, or belongs to a test run that ended; since how many minutes; and whether the path is there again. */
  gone: Known; gone_min?: number; path_back: boolean;
  tty: boolean; unit?: string; ci: boolean; /** An agent started it, or it works in a worktree or session folder. */ ai: boolean;
  waits?: 'shell' | 'sleeper'; /** The session that started it no longer runs: since how many minutes. */ over_min?: number;
  listens: { port: number; idle_min: number | 'unknown' }[];
  /** What of it could not be read. It may be what keeps it, or what runs below it. */
  unread?: string;
};
export type LeftVerdict = Verdict & { doubt?: true; rule?: 'gone' | 'preview' | 'over' };
const keep = (why: string): LeftVerdict => ({ go: false, why });
const doubt = (why: string): LeftVerdict => ({ go: false, doubt: true, why });

/** One verdict for each process that looks like a leftover, the highest in its tree first. `live`: worktrees with a lease. */
export function procVerdicts(procs: Proc[], c: { self: number; unit?: string; live: string[]; /** Something of the whole look failed: nobody ends. */ blind?: string }): { proc: Proc; v: LeftVerdict }[] {
  const by = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number, Proc[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  /** It and what it runs under, up to the system. */
  const chain = (p: Proc): Proc[] => {
    const out = [p];
    for (let a = by.get(p.ppid); a && !out.includes(a); a = by.get(a.ppid)) out.push(a);
    return out;
  };
  const task = (top: Proc): Proc[] => {
    const out = [top];
    for (const p of out) out.push(...(kids.get(p.pid) ?? []).filter((k) => !out.includes(k)));
    return out;
  };
  const verdict = (p: Proc, up: Proc[]): LeftVerdict => {
    if (up.some((a) => a.pid === c.self)) return keep('belongs to Tiller');
    if (up.some((a) => c.live.some((w) => under(a.cwd, w)))) return keep('a live worker');
    if (up.some((a) => a.role === 'runner' || a.ci)) return keep('a CI job');
    if (p.role) return p.gone === true && p.role === 'session' ? doubt('an agent or terminal session, its folder was removed') : keep(`${p.role}, never ended`);
    if (p.unit && p.unit !== c.unit) return keep('a service');
    const used = Math.min(...p.listens.map((l) => (l.idle_min === 'unknown' ? 0 : l.idle_min))); // Infinity: does not listen
    // not read is not known, and that is never a reason to end anything. What the system runs is known by its name
    const unread = (all: Proc[]): Proc | undefined => all.find((a) => a.unread && a.role !== 'init');
    const not = c.blind ?? unread(up)?.unread;
    if (not) return keep(`could not be read: ${not}`);
    // a loop or a script nobody waits for any more. One that listens goes by the rules of a server
    if (p.gone === false && p.over_min !== undefined && !p.listens.length) {
      if (up.some((a) => a.role === 'session')) return keep('its session runs');
      const at = up.findIndex((a, i) => i > 0 && a.role === 'init');
      if ((at < 0 ? up.at(-1) : up[at - 1]) !== p) return keep('a part of a larger task');
      const all = task(p);
      const below = unread(all);
      if (below) return keep(`could not be read below it: ${below.unread}`);
      if (p.over_min < MINUTES.gone) return keep('its session ended a moment ago');
      if (!all.every((m) => m.waits && m.over_min !== undefined && !m.listens.length && !m.role) || !all.some((m) => m.waits === 'sleeper')) return doubt('its session ended, it does more than wait');
      return all.some((m) => m.tty) ? doubt('its session ended, it has a terminal') : { go: true, rule: 'over', why: 'a waiting loop, its session ended' };
    }
    if (p.gone === false) {
      if (used < MINUTES.preview) return keep('in use');
      const idle = `nobody connected for ${Math.floor(used / 60)} h`;
      if (!p.preview) return doubt(`${idle}, not a known preview server`);
      return p.tty ? doubt(`${idle}, it has a terminal`) : { go: true, rule: 'preview', why: `preview server, ${idle}` };
    }
    if (used < MINUTES.used) return keep('somebody is connected');
    if (p.gone_min === undefined || p.gone_min < MINUTES.gone) return keep('its folder went a moment ago');
    if (p.gone === 'unknown') return doubt('its folder seems removed, not certain');
    if (p.path_back) return doubt('its folder was removed and made again');
    if (p.tty) return doubt('its folder was removed, it has a terminal');
    // the whole task it is part of, from below the session or the system down
    const at = up.findIndex((a, i) => i > 0 && (a.role === 'session' || a.role === 'init'));
    const over = up[at];
    if (over?.role === 'session' && over.gone !== false) return doubt('the folder of its whole session was removed');
    const all = task((at < 0 ? up.at(-1) : up[at - 1]) as Proc);
    const below = unread(all);
    if (below) return keep(`could not be read below it: ${below.unread}`);
    if (all.some((m) => m.listens.some((l) => l.idle_min === 'unknown' || l.idle_min < MINUTES.used))) return keep('somebody is connected to a part of it');
    if (all.some((m) => m.role)) return doubt('its folder was removed, but a session, a database, docker or an emulator runs below it');
    if (all.some((m) => m.gone !== true)) return doubt('its folder was removed, other parts of the same task still have theirs');
    return { go: true, rule: 'gone', why: 'its working folder was removed' };
  };
  return procs.filter((p) => p.gone !== false || p.over_min !== undefined || (p.ai && p.listens.length > 0)).map((p) => ({ p, up: chain(p) })).sort((a, b) => a.up.length - b.up.length || a.p.pid - b.p.pid).map(({ p, up }) => ({ proc: p, v: verdict(p, up) }));
}

/** `managed`: compose or a CI service made it. `volatile`: stopping it would lose the data. */
export type Container = { id: string; name: string; restart: string; managed: boolean; volatile: boolean; named_volume: boolean; idle_min: number | 'unknown' };
const TEST_NAME = /(^|[-_.])(test|tests|tmp|temp|e2e|ci|eval|verify|vfy|req|inc|pr)[-_]?\d*($|[-_.])/i;
export function containerVerdict(d: Container): LeftVerdict {
  if (d.restart !== 'no' && d.restart !== '') return keep('a standing database, docker restarts it');
  if (d.managed) return keep('compose or CI manages it');
  if (d.idle_min === 'unknown') return doubt('a database that does not say when it was last used');
  if (d.idle_min < MINUTES.database) return keep('in use');
  const idle = `nobody connected for ${Math.floor(d.idle_min / 60)} h`;
  if (!TEST_NAME.test(d.name)) return doubt(`${idle}, its name does not say test`);
  if (d.volatile) return doubt(`${idle}, but stopping it would lose its data`);
  return d.named_volume ? doubt(`${idle}, its data has a volume with a name`) : { go: true, why: `test database, ${idle}` };
}
