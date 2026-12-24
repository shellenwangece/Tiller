// The folder of the factory: where its files are, which process serves it, and whether it is the real one. Plain Node runs
// this file (only types are stripped), so a command that a hook starts before every answer is quick.
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shownName } from '../contract/projects.ts';

export const PORT = 7676;
export const LIVE_FLAG = 'i-know-this-is-live';
const LIVE_MARKER = '.tiller-live';
export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const TILLER_BIN = join(ROOT, 'scripts/tiller');
export const UI_DIR = join(ROOT, 'packages/ui/dist');

export const tillerHome = (env: NodeJS.ProcessEnv = process.env): string => env.TILLER_HOME ?? join(homedir(), '.tiller');
const statePath = (home: string): string => join(home, 'daemon.json');

export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}
/** A reader never sees half a file. */
export function writeWhole(file: string, text: string, mode = 0o644): void {
  writeFileSync(`${file}.tmp`, text, { mode });
  renameSync(`${file}.tmp`, file);
}

/** `name`: what people see. `key`: the name it was made with, when another was given since; that one goes on working. */
export type Factory = { id: string; name: string; dir: string; key?: string };
/** Every folder under `factories` with settings in it. */
export function factoriesOf(home: string): Factory[] {
  const root = join(home, 'factories');
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().flatMap((id) => {
    const s = readJson<{ factory?: unknown; name?: unknown }>(join(root, id, 'settings.json'));
    if (typeof s?.factory !== 'string') return [];
    const name = shownName({ factory: s.factory, name: s.name });
    return [{ id, name, dir: join(root, id), ...(name === s.factory ? {} : { key: s.factory }) }];
  });
}
/** The one that is meant, or what to type instead. */
export function factoryOf(home: string, name?: string | true): Factory | string {
  const all = factoriesOf(home);
  const names = all.map((f) => f.name).join(', ');
  const hit = typeof name === 'string' ? all.find((f) => f.id === name || f.name === name || f.key === name) : all.length === 1 ? all[0] : undefined;
  return hit ?? (typeof name === 'string' ? `unknown factory: ${name}${names ? ` (${names})` : ''}` : all.length ? `more than one factory: name it with --factory (${names})` : `no factory in ${home}`);
}

// ---- the process that serves the home ----

export type Serving = { pid: number; port: number; started_at: string; control_secret: string; version: string; /** Start time of the process: a pid that is used again has another. */ pid_start?: string };
export const readServing = (home: string): Serving | undefined => readJson<Serving>(statePath(home));

export function pidStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}
/** Asked of the system, never of the process: one that is too busy to answer is alive. */
export function alive(s: Serving | undefined): s is Serving {
  if (!s) return false;
  try {
    process.kill(s.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const start = pidStart(s.pid);
  return start === undefined || s.pid_start === undefined || s.pid_start === start;
}
/** The homes this process has, each with the open database that holds its lock. */
const held = new Map<string, { close(): void }>();
/**
 * A lock that the system takes away when its process ends, however it ends: a write transaction of SQLite that is never
 * written. Loaded only here, so that the commands that read this file stay quick.
 */
function lock(home: string): { close(): void } | undefined {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(join(home, 'daemon.lock'));
  try {
    db.exec('BEGIN IMMEDIATE');
    return db;
  } catch (e) {
    db.close();
    if ((e as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY: another has it
    throw e;
  }
}
/** Only when nobody else has the home: two starters cannot both win. Held until `leaveHome`, or until the process ends. */
export function claimHome(home: string, s: Serving): boolean {
  const mine = lock(home);
  if (!mine) return false;
  // a Tiller from before the lock is known by its file alone
  if (alive(readServing(home))) {
    mine.close();
    return false;
  }
  writeWhole(statePath(home), JSON.stringify(s), 0o600);
  held.set(home, mine);
  return true;
}
export function leaveHome(home: string): void {
  if (readServing(home)?.pid === process.pid) rmSync(statePath(home), { force: true });
  held.get(home)?.close();
  held.delete(home);
}

// ---- the real home, or a copy of it ----

/** What a copy cannot take along: the number and the birth time of a file or a folder. */
export type FileId = { ino: string; born: string };
export const idOf = (s: BigIntStats): FileId => ({ ino: String(s.ino), born: String(s.birthtimeNs) });
const fileId = (p: string): FileId => idOf(statSync(p, { bigint: true }));
export const same = (a: FileId | undefined, b: FileId): boolean => a !== undefined && a.ino === b.ino && a.born === b.born;
export const isLive = (home: string): boolean => existsSync(join(home, LIVE_MARKER));

/**
 * Why nothing may leave this home; undefined when it is the one the owner took live. The record is the one the old Tiller
 * wrote at its takeover: the path, the folder and the marker itself. A copy, a restored or a moved home fails it.
 */
export function notLive(home: string): string | undefined {
  const file = join(home, LIVE_MARKER);
  const r = readJson<{ v?: number; home?: string; dir?: FileId; marker?: FileId }>(file);
  if (!existsSync(file)) return `no ${LIVE_MARKER} here: a copy, or a home beside the live one`;
  if (r?.v !== 1 || !r.home) return `${LIVE_MARKER} names no folder`;
  if (r.home !== realpathSync(home)) return `live was granted to ${r.home}: this is a copy, or the home was moved`;
  if (!same(r.dir, fileId(home)) || !same(r.marker, fileId(file))) return 'live was granted to the folder that was here before: this one was copied or restored in its place';
  return undefined;
}

/** The language last chosen on the page. */
export const pageLang = (home: string): 'zh' | 'en' => (readJson<{ lang?: unknown }>(join(home, 'page.json'))?.lang === 'en' ? 'en' : 'zh');
export const setPageLang = (home: string, lang: 'zh' | 'en'): void => writeWhole(join(home, 'page.json'), JSON.stringify({ lang }));

// ---- lines to type ----

const word = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
const homeWord = (home: string): string => (home === join(homedir(), '.tiller') ? '' : `TILLER_HOME=${word(home)} `);
/** Signs the person's browser in. It only opens a page, so a live home does not ask for the flag. */
export const loginLine = (home: string): string => `${homeWord(home)}${word(TILLER_BIN)} login`;
/** A `tiller` command that works as printed, from any folder. */
export const tillerLine = (home: string, factory: string) => (args: string[]): string =>
  `${homeWord(home)}${[TILLER_BIN, ...args, '--factory', factory, ...(isLive(home) ? [`--${LIVE_FLAG}`] : [])].map(word).join(' ')}`;
