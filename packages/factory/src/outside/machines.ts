// Processor, memory, disks and load of this machine and of the others. The others are read over ssh with the fixed commands
// below, or tell it themselves in a ping to Healthchecks. A machine that does not answer gives no reading, never zeros.
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { cpus, homedir, loadavg } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { EventIn } from '../contract/events.ts';
import { cardOf, commandKind } from './job-kind.ts';
import { Refused, Source, type Transport } from './net.ts';
import { secret, ssh } from './read.ts';
import type { Job } from './reader.ts';
import type { MachineSettings, OutsideSettings } from './settings.ts';

/** Flat numbers by name: `load1`, `mem_avail_gb`, `disk:/:used_pct`, `containers:prod:up`, ... */
export type Numbers = Record<string, number>;
type Ticks = { total: number; idle: number; iowait: number };
const GB = 2 ** 30;
const r2 = (n: number): number => Math.round(n * 100) / 100;

const LINUX = ['cat /proc/loadavg /proc/uptime', 'head -1 /proc/stat', 'grep -E "^(MemTotal|MemAvailable):" /proc/meminfo', 'grep -c ^processor /proc/cpuinfo', 'LC_ALL=C df -Pk /'].join('; echo @@; ');
const PS =
  '$ProgressPreference="SilentlyContinue";$o=Get-CimInstance Win32_OperatingSystem;$p=Get-CimInstance Win32_Processor;' +
  '"cpu "+(($p|Measure-Object LoadPercentage -Average).Average);"cores "+(($p|Measure-Object NumberOfLogicalProcessors -Sum).Sum);' +
  '"mem "+$o.TotalVisibleMemorySize+" "+$o.FreePhysicalMemory;"up "+[int]((Get-Date)-$o.LastBootUpTime).TotalSeconds;' +
  'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3"|ForEach-Object{"disk "+$_.DeviceID+" "+$_.Size+" "+$_.FreeSpace}';
const WINDOWS = `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(PS, 'utf16le').toString('base64')}`;
const WSL = 'wsl -d Ubuntu -u root -- sh -c "cat /proc/loadavg; echo @@; LC_ALL=C df -Pk /; echo @@; head -1 /proc/stat"';

const memory = (totalKb: number, freeKb: number): Numbers => (totalKb > 0 && freeKb >= 0 ? { mem_total_gb: r2(totalKb / 2 ** 20), mem_avail_gb: r2(freeKb / 2 ** 20), mem_used_pct: r2((100 * (totalKb - freeKb)) / totalKb) } : {});
const disk = (mount: string, size: number, used_pct: number): Numbers => (size > 0 && used_pct >= 0 && used_pct <= 100 ? { [`disk:${mount}:used_pct`]: r2(used_pct), [`disk:${mount}:size_gb`]: r2(size / GB) } : {});
const kb = (text: string, name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
function df(text: string): Numbers {
  const f = text.split('\n').map((l) => l.trim().split(/\s+/)).find((x) => x.length >= 6 && x[5] === '/')?.map(Number);
  // the way df counts its own percentage: used / (used + available)
  return f ? disk('/', (f[1] as number) * 1024, (100 * (f[2] as number)) / ((f[2] as number) + (f[3] as number))) : {};
}
function ticks(stat: string): Ticks | undefined {
  const n = stat.split('\n').find((l) => l.startsWith('cpu '))?.trim().split(/\s+/).slice(1).map(Number);
  return n && n.length >= 5 && n.every(Number.isFinite) ? { total: n.slice(0, 8).reduce((a, b) => a + b, 0), idle: (n[3] as number) + (n[4] as number), iowait: n[4] as number } : undefined;
}
/** The share between two looks; nothing when the counters did not move. */
function busy(a: Ticks | undefined, b: Ticks | undefined): Numbers {
  const d = a && b ? b.total - a.total : 0;
  return a && b && d > 0 ? { cpu_pct: r2((100 * (d - (b.idle - a.idle))) / d), iowait_pct: r2((100 * (b.iowait - a.iowait)) / d) } : {};
}

export function parseLinux(out: string, before?: Ticks): { numbers: Numbers; ticks?: Ticks } {
  const p = out.split('@@');
  const [load, up] = (p[0] ?? '').trim().split('\n').map((l) => Number(l.split(/\s+/)[0]));
  if (p.length < 5 || load === undefined || !Number.isFinite(load)) throw new Refused('bad_output');
  const cores = Number(p[3]);
  const t = ticks(p[1] as string);
  const mem = p[2] as string;
  return { numbers: { load1: load, ...(up !== undefined && Number.isFinite(up) ? { uptime_s: Math.floor(up) } : {}), ...memory(kb(mem, 'MemTotal'), kb(mem, 'MemAvailable')), ...(cores > 0 ? { cores } : {}), ...df(p[4] as string), ...busy(before, t) }, ...(t ? { ticks: t } : {}) };
}
/** Lines this does not know are progress noise of PowerShell. */
export function parseWindows(out: string): Numbers {
  const r: Numbers = {};
  for (const [word, ...rest] of out.split('\n').map((l) => l.trim().split(/\s+/))) {
    const n = rest.map(Number) as [number, number, number];
    const name = { cpu: 'cpu_pct', cores: 'cores', up: 'uptime_s' }[word as 'cpu'];
    if (name && rest.length === 1 && Number.isFinite(n[0])) r[name] = n[0];
    else if (word === 'mem' && rest.length === 2) Object.assign(r, memory(n[0], n[1]));
    else if (word === 'disk' && rest.length === 3 && /^[A-Za-z]:$/.test(rest[0] as string)) Object.assign(r, disk(rest[0] as string, n[1], (100 * (n[1] - n[2])) / n[1]));
  }
  if (r.mem_used_pct === undefined) throw new Refused('bad_output');
  return r;
}
/** What a machine wrote about itself (`machine-report.sh`); undefined: a ping that is only a sign of life. */
export function parseReport(text: string): Numbers | undefined {
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (typeof b?.mem_used_pct !== 'number') return undefined;
  const r: Numbers = {};
  for (const k of ['cpu_pct', 'iowait_pct', 'mem_used_pct', 'mem_avail_gb', 'mem_total_gb']) if (Number.isFinite(b[k])) r[k] = b[k] as number;
  for (const d of Array.isArray(b.disks) ? b.disks : []) {
    if (typeof d.mount !== 'string' || !/^[\w:/. -]{1,40}$/.test(d.mount) || typeof d.used_pct !== 'number' || typeof d.free_gb !== 'number') continue;
    r[`disk:${d.mount}:used_pct`] = d.used_pct;
    if (d.used_pct < 99.9) r[`disk:${d.mount}:size_gb`] = r2(d.free_gb / (1 - d.used_pct / 100));
  }
  // a group with its count, or one row per container; those that are not up are named
  for (const c of Array.isArray(b.containers) ? b.containers : []) {
    const at = `containers:${typeof c.group === 'string' ? c.group : 'docker'}`;
    if (!/^containers:[\w.-]{1,40}$/.test(at)) continue;
    const one = typeof c.name === 'string';
    if (one ? !/^[\w.-]{1,60}$/.test(c.name) || (typeof c.ok !== 'boolean' && typeof c.status !== 'string') : !Number.isInteger(c.up) || !Number.isInteger(c.total)) continue;
    const up = one ? Number(typeof c.ok === 'boolean' ? c.ok : c.status === 'up' && c.health !== 'unhealthy') : c.up;
    r[`${at}:up`] = (one ? (r[`${at}:up`] ?? 0) : 0) + up;
    r[`${at}:total`] = one ? (r[`${at}:total`] ?? 0) + 1 : c.total;
    if (one && !up) r[`${at}:down:${c.name}`] = 1;
  }
  return r;
}

const FILE_SYSTEMS = /^(ext[34]|xfs|btrfs|zfs|f2fs|vfat|exfat|9p|drvfs|virtiofs)$/;
/** Mounts worth a bar: real and writable, each device once; no system shims, read-only images or container layers. */
export function realMounts(mounts: string): string[] {
  const seen = new Set<string>();
  return mounts.split('\n').flatMap((l) => {
    const [dev = '', at = '', fs = '', opts = ''] = l.split(' ');
    if (!FILE_SYSTEMS.test(fs) || opts.split(',').includes('ro') || /^\/(proc|sys|dev|run|snap|boot\/efi|usr\/(lib|src)|mnt\/wsl|init|var\/lib\/docker\/)/.test(at)) return [];
    if (dev.startsWith('/dev/') && (seen.has(dev) || !seen.add(dev))) return [];
    return [at.replaceAll('\\040', ' ')];
  }).sort();
}
/** The mount a folder lies on, also one that `realMounts` leaves out, as a fast disk under /mnt/wsl. */
export function mountOf(mounts: string, folder: string): string | undefined {
  return mounts.split('\n').map((l) => (l.split(' ')[1] ?? '').replaceAll('\\040', ' '))
    .filter((at) => at && (folder === at || folder.startsWith(at === '/' ? '/' : `${at}/`)))
    .sort((a, b) => b.length - a.length)[0];
}
/** The share of the file numbers that is used. A file system that has no fixed count of them says 0: nothing is told then. */
export const inodes = (mount: string, files: number, free: number): Numbers => (files > 0 && free >= 0 && free <= files ? { [`disk:${mount}:inodes_pct`]: r2((100 * (files - free)) / files) } : {});
const alive = (file: string): boolean => {
  try {
    const pid = Number(/^pid=(\d+)$/m.exec(readFileSync(file, 'utf8'))?.[1]);
    return !(pid > 0) || (process.kill(pid, 0), true);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};
/** What a `heavy` call was given (`bash …/heavy npm test`); nothing for another program or a call that only asks `heavy` something. */
function heavyArgs(proc: string, pid: string): string[] | undefined {
  const args = readFileSync(join(proc, pid, 'cmdline'), 'utf8').split('\0').filter(Boolean);
  const at = args.slice(0, 2).findIndex((a) => basename(a) === 'heavy');
  if (at < 0 || (at === 1 && !/^(ba|da)?sh$/.test(basename(args[0] as string)))) return undefined;
  const rest = args.slice(at + 1);
  return rest.length && !['--gate', '-h', '--help'].includes(rest[0] as string) ? rest : undefined;
}
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
/** The slot folder a `heavy` process uses, by what it was started with, as `scripts/heavy` works it out. */
function slotsOf(proc: string, pid: string, cwd: string): string {
  const env = readFileSync(join(proc, pid, 'environ'), 'utf8').split('\0');
  const value = (name: string): string | undefined => env.find((e) => e.startsWith(`${name}=`))?.slice(name.length + 1);
  return real(resolve(cwd, value('HEAVY_STATE_DIR') || join(value('HOME') || homedir(), '.local/state/heavy'), 'slots'));
}
/**
 * The `heavy` calls that wait for a slot of `dir`: live, and no slot file names them. `heavy` leaves no mark of a waiting
 * call, and it holds a slot's lock already while it looks whether it may start, so only the slot file tells. Its own forks
 * bear its command line. A call with another state folder (a test's) waits for other slots. The answer is their process numbers.
 */
function heavyWaiting(dir: string, proc: string, holders: Set<string>): string[] | undefined {
  const here = real(dir);
  let pids: string[];
  try {
    pids = readdirSync(proc).filter((n) => /^\d+$/.test(n));
  } catch {
    return undefined;
  }
  const parents = new Map<string, string>();
  for (const pid of pids) {
    try {
      if (!heavyArgs(proc, pid)) continue;
      const cwd = readlinkSync(join(proc, pid, 'cwd')); // fails for another user's call, which waits for slots of its own
      if (slotsOf(proc, pid, cwd) !== here) continue;
      const stat = readFileSync(join(proc, pid, 'stat'), 'utf8');
      parents.set(pid, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] as string);
    } catch {
      // ended meanwhile
    }
  }
  return [...parents].filter(([pid, parent]) => !holders.has(pid) && !parents.has(parent)).map(([pid]) => pid);
}
/** The name of the repository a folder lies in, also through a worktree; the home folder and what is above it name none. */
function repoOf(folder: string): string | undefined {
  for (let d = folder; d !== dirname(d) && d !== homedir(); d = dirname(d)) {
    const git = join(d, '.git');
    if (!existsSync(git)) continue;
    let at = d;
    try {
      at = /^gitdir: (.+?)\/\.git\/worktrees\//.exec(readFileSync(git, 'utf8'))?.[1] ?? d;
    } catch {
      // a folder, not the file of a worktree
    }
    return /^[\w.-]{1,40}$/.exec(basename(at))?.[0];
  }
  return undefined;
}
/** Kind, card and repository of the `heavy` call of a process; its kind `unknown` when it is none or cannot be read. */
function heavyCall(proc: string, pid: string): string {
  try {
    const args = heavyArgs(proc, pid);
    if (args) {
      // the worktree is named after the card: the nearest folder that names one. Another user's process: unknown
      const cwd = readlinkSync(join(proc, pid, 'cwd'));
      const repo = repoOf(cwd);
      return `${commandKind(args.join(' '))}:${cwd.split('/').reverse().map(cardOf).find(Boolean) ?? '-'}${repo ? `:${repo}` : ''}`;
    }
  } catch {
    // ended meanwhile
  }
  return 'unknown:-';
}
/**
 * What the `heavy` call holding a slot runs, as the name of one number: `heavy_job:<slot>:<kind>:<card or ->[:<repo>]`,
 * its value the second the slot was taken (0: not said). Read from its process; a slot whose process is not a `heavy` call
 * or cannot be read is in use all the same, its kind `unknown`.
 */
function heavyJob(dir: string, file: string, proc: string, path = join(dir, file)): Numbers {
  let [call, start] = ['unknown:-', 0];
  try {
    const meta = readFileSync(path, 'utf8');
    start = Number(/^start=(\d+)$/m.exec(meta)?.[1] ?? 0);
    call = heavyCall(proc, /^pid=(\d+)$/m.exec(meta)?.[1] ?? '-');
  } catch {
    // what could be read stays
  }
  return { [`heavy_job:${file.split('.')[1]}:${call}`]: start };
}
/**
 * One waiting call, as `heavy_wait:<pid>:<kind>:<card or ->[:<repo>]`: the second it started to wait, which is when its
 * process started (0: not said). The kernel counts that in hundredths of a second from the boot.
 */
function heavyWait(proc: string, pid: string): Numbers {
  let start = 0;
  try {
    const boot = Number(/^btime (\d+)$/m.exec(readFileSync(join(proc, 'stat'), 'utf8'))?.[1]);
    const stat = readFileSync(join(proc, pid, 'stat'), 'utf8');
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    if (boot > 0 && ticks >= 0) start = Math.floor(boot + ticks / 100);
  } catch {
    // not said
  }
  return { [`heavy_wait:${pid}:${heavyCall(proc, pid)}`]: start };
}
/**
 * The slots `heavy` has on other computers (REQ-687), from its list of them: `heavy_far:<name>:total`, and for a call that
 * runs there `heavy_far_job:<name>:<slot>:<kind>:<card or ->[:<repo>]`. The name is the machine's name in the factory.
 */
function heavyFar(config: string | undefined, away: string, proc: string): Numbers {
  const out: Numbers = {};
  let list: string;
  if (!config) return out;
  try {
    list = readFileSync(config, 'utf8');
  } catch {
    return out;
  }
  for (const line of list.split('\n')) {
    const [name = '', , n = ''] = line.trim().split(/\s+/);
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || !/^[1-9]\d?$/.test(n)) continue;
    out[`heavy_far:${name}:total`] = Number(n);
    for (let slot = 1; slot <= Number(n); slot++) {
      const file = join(away, `${name}.${slot}.meta`);
      if (!existsSync(file) || !alive(file)) continue;
      const [number, start] = Object.entries(heavyJob(away, `slot.${slot}.meta`, proc, file))[0] as [string, number];
      out[number.replace(/^heavy_job:/, `heavy_far_job:${name}:`)] = start;
    }
  }
  return out;
}
/** The slots of the `heavy` tool. A killed `heavy` leaves its file: a slot counts while its process lives. */
export function heavySlots(dir: string, proc = '/proc', config?: string): Numbers {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return {};
  }
  const total = names.filter((n) => /^slot\.\d+\.lock$/.test(n)).length;
  if (!total) return {};
  const used = names.filter((n) => /^slot\.\d+\.meta$/.test(n) && alive(join(dir, n)));
  const pidOf = (file: string): string => {
    try {
      return /^pid=(\d+)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
    } catch {
      return '';
    }
  };
  // a call that runs on another computer (REQ-687) holds no slot here and does not wait either
  const away = join(dirname(dir), 'remote');
  let elsewhere: string[] = [];
  try {
    elsewhere = readdirSync(away).filter((n) => n.endsWith('.meta')).map((n) => join(away, n));
  } catch {
    // nothing was ever sent away
  }
  const holders = new Set([...used.map((n) => join(dir, n)), ...elsewhere].map(pidOf));
  const queued = heavyWaiting(dir, proc, holders);
  return Object.assign(heavyFar(config, away, proc), { heavy_used: used.length, heavy_total: total, ...(queued === undefined ? {} : { heavy_queued: queued.length }) }, ...used.map((n) => heavyJob(dir, n, proc)), ...(queued ?? []).map((pid) => heavyWait(proc, pid)));
}

let before: Ticks | undefined;
/** `folders`: where Tiller works; the disks under them are read too. */
async function thisMachine(folders: string[]): Promise<Numbers> {
  const now = ticks(readFileSync('/proc/stat', 'utf8'));
  const mem = readFileSync('/proc/meminfo', 'utf8');
  const out: Numbers = { load1: r2(loadavg()[0] as number), cores: cpus().length, ...busy(before, now), ...memory(kb(mem, 'MemTotal'), kb(mem, 'MemAvailable')) };
  before = now;
  const mounts = readFileSync('/proc/mounts', 'utf8');
  const under = folders.flatMap((f) => (existsSync(f) ? (mountOf(mounts, realpathSync(f)) ?? []) : []));
  for (const m of new Set([...realMounts(mounts).slice(0, 8), ...under])) {
    try {
      const s = await statfs(m);
      Object.assign(out, disk(m, s.blocks * s.bsize, (100 * (s.blocks - s.bfree)) / s.blocks), inodes(m, s.files, s.ffree));
    } catch {
      // the mount went away
    }
  }
  return { ...out, ...heavySlots(join(process.env.HEAVY_STATE_DIR || join(homedir(), '.local/state/heavy'), 'slots'), '/proc', process.env.HEAVY_REMOTE_CONFIG || join(homedir(), '.config/heavy/machines')) };
}

export function machineJobs(o: OutsideSettings, self: string, send?: Transport, folders: string[] = []): Job[] {
  const event = (name: string, numbers: Numbers, at?: string): EventIn[] => [{ kind: 'reading', ref: `machine:${name}`, ...(at ? { at } : {}), data: { ok: true, value: numbers } }];
  const robot = o.services.find((s) => s.kind === 'healthchecks');
  const http = new Source({ auth: async () => ({ 'x-api-key': secret(robot?.vars.key, robot?.env_file) }), per_hour: 400, ...(send ? { send } : {}) });
  const reader = (m: MachineSettings): (() => Promise<EventIn[]>) => {
    let last: Ticks | undefined;
    if (m.kind === 'linux')
      return async () => {
        const p = parseLinux(await ssh(m, LINUX), last);
        last = p.ticks;
        return event(m.name, p.numbers);
      };
    if (m.kind !== 'report')
      return async () => {
        const host = parseWindows(await ssh(m, WINDOWS));
        // the runners live in its WSL; when that does not answer the host still counts
        const [load, disks, stat] = (await ssh(m, WSL).catch(() => '')).split('@@');
        // Windows has no disk wait of its own: the one of its WSL, where the runners work
        const now = ticks((stat ?? '').trim());
        const wait = busy(last, now).iowait_pct;
        last = now;
        return event(m.name, { ...host, ...(wait === undefined ? {} : { iowait_pct: wait }), ...(Number.parseFloat(load ?? '') >= 0 ? { load1: Number.parseFloat(load as string) } : {}), ...df(disks ?? '') });
      };
    const { check } = m;
    return async () => {
      const { pings } = await http.json<{ pings: { date: string; body_url?: string }[] }>({ url: `https://healthchecks.io/api/v3/checks/${check}/pings/` });
      for (const p of pings.slice(0, 3)) {
        if (!p.body_url?.startsWith('https://healthchecks.io/')) continue;
        const numbers = parseReport((await http.get({ url: p.body_url })).body);
        if (numbers) return event(m.name, numbers, new Date(p.date).toISOString());
      }
      throw new Refused('bad_output');
    };
  };
  return [
    { source: `machine:${self}`, every_ms: () => 10_000, read: async () => event(self, await thisMachine(folders)) },
    ...o.machines.map((m) => ({ source: `machine:${m.name}`, every_ms: () => (m.kind === 'report' ? 60_000 : 30_000), read: reader(m) })),
  ];
}
