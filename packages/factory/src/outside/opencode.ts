// The runs of OpenCode, from its own database. Read: which session, its folder, title and model, whether it is at work, and
// the start of the first prompt, only to find the card it names. No tokens and no cost: nothing here is a number of use.
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { EventIn } from '../contract/events.ts';
import { Refused } from './net.ts';
import { cardsIn } from './overhead.ts';

const SHOWN_MS = 86_400_000;

type Row = { id: string; parent_id: string | null; directory: string; title: string | null; model: string | null; time_created: number; time_busy: number | null; time_idle: number | null; at: number; prompt: string | null };
type Options = {
  /** Where the copies of far databases lie. */ copies: string;
  prefixes: string[];
  dbs?: () => Promise<string[]>;
  /** SQLite cannot read a database of Windows where it lies (its `-shm` file does not work over 9p): such a one is copied. */
  far?: (path: string) => boolean;
  now?: () => number;
};

async function found(): Promise<string[]> {
  const users = await readdir('/mnt/c/Users').catch(() => [] as string[]);
  return [homedir(), ...users.map((u) => `/mnt/c/Users/${u}`)].map((dir) => join(dir, '.local/share/opencode/opencode.db'));
}

/** A folder as this machine names it, also when OpenCode on Windows told it. */
function here(folder: string): string {
  const p = folder.replaceAll('\\', '/');
  return p.replace(/^\/\/wsl(?:\.localhost|\$)\/[^/]+/i, '').replace(/^([a-z]):/i, (_, drive: string) => `/mnt/${drive.toLowerCase()}`);
}

function modelOf(text: string | null): string | undefined {
  try {
    return (JSON.parse(text ?? '') as { id?: string }).id;
  } catch {
    return undefined;
  }
}

export function opencodeRuns(o: Options): () => Promise<EventIn[]> {
  /** Per far database: size and time of each of its files as they were copied. */
  const copied = new Map<string, string>();
  const now = o.now ?? Date.now;

  /** The database to open, or none when nothing was written to it lately. */
  async function reach(path: string, n: number): Promise<string | undefined> {
    const [db, wal] = await Promise.all([path, `${path}-wal`].map((p) => stat(p).catch(() => undefined)));
    if (!db || Math.max(db.mtimeMs, wal?.mtimeMs ?? 0) < now() - SHOWN_MS) return undefined;
    if (!(o.far ?? ((p) => p.startsWith('/mnt/')))(path)) return path;
    const copy = join(o.copies, `${n}.db`);
    await mkdir(o.copies, { recursive: true });
    // the large file changes only now and then; the log beside it is what grows
    for (const [suffix, s] of [['', db], ['-wal', wal]] as const) {
      const stamp = s ? `${s.size} ${s.mtimeMs}` : '';
      if (copied.get(path + suffix) === stamp) continue;
      if (s) await copyFile(path + suffix, copy + suffix);
      else await rm(copy + suffix, { force: true });
      await rm(`${copy}-shm`, { force: true });
      copied.set(path + suffix, stamp);
    }
    return copy;
  }

  function rows(file: string): Row[] {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare(`SELECT s.id, s.parent_id, s.directory, s.title, s.model, s.time_created, s.time_busy, s.time_idle,
          max(s.time_updated, coalesce((SELECT max(m.time_updated) FROM session_message m WHERE m.session_id = s.id), 0)) AS at,
          (SELECT substr(json_extract(m.data, '$.text'), 1, 500) FROM session_message m WHERE m.session_id = s.id AND m.type = 'user' ORDER BY m.seq LIMIT 1) AS prompt
        FROM session_v2 s WHERE s.time_busy IS NOT NULL AND s.time_updated >= ?`).all(now() - SHOWN_MS) as unknown as Row[];
    } finally {
      db.close();
    }
  }

  function events(r: Row): EventIn[] {
    const cwd = here(r.directory);
    if (o.prefixes.length && !o.prefixes.some((p) => cwd === p || cwd.startsWith(`${p}/`))) return [];
    const ref = `opencode:${r.parent_id ? `${r.parent_id}/` : ''}${r.id}`;
    const busy = r.time_idle === null || (r.time_busy as number) > r.time_idle;
    // to the minute while it works, so that a long run is not a new row every look
    const at = new Date(busy ? r.at - (r.at % 60_000) : (r.time_idle as number)).toISOString();
    const since = new Date(r.time_created).toISOString();
    const model = modelOf(r.model);
    const card = [r.title, cwd, r.prompt].flatMap((text) => cardsIn(text ?? ''))[0];
    return [
      { kind: 'session', ref, src: `opencode:session:${ref}`, at: since, data: { tool: 'opencode', cwd } },
      ...(card ? [{ kind: 'link' as const, card, ref, src: `opencode:link:${ref}:${card}`, at: since, data: { on: true, by: 'tiller' as const, what: 'session' as const } }] : []),
      { kind: 'reading', ref: `run:${ref}`, at, data: { ok: true, value: { since, at, busy, ...(model ? { model } : {}) } } },
    ];
  }

  return async () => {
    const out: EventIn[] = [];
    let failed = false;
    for (const [n, path] of (await (o.dbs ?? found)()).entries()) {
      try {
        const file = await reach(path, n);
        if (file) out.push(...rows(file).flatMap(events));
      } catch {
        failed = true;
        copied.delete(path);
        copied.delete(`${path}-wal`);
      }
    }
    if (failed && !out.length) throw new Refused('parser_failed');
    return out;
  };
}
