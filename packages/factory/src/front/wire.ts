// What the main thread and the HTTP thread say to each other. The HTTP thread owns the public port and holds no facts, so
// a slow query or a disk that stands still never delays a page or the health check.
import type { Caller } from '../contract/ports.ts';

export type ThreadData = {
  port: number;
  version: string;
  startedAt: number;
  controlSecret: string;
  home: string;
  uiDir: string;
  factory: { id: string; name: string; key?: string };
  heartbeatMs?: number;
  /** How long a command may wait to be taken. Default 25 s, below the patience of the command line. */
  takeMs?: number;
  /** Hash of the sources this process runs, when an earlier HTTP thread read it. */
  started?: string;
  /** The installed service: the sources are looked at only after a commit landed (age.ts). */
  service?: boolean;
  /** The read-only copy: its own port, GET only, behind its own token. */
  phone?: { port: number; token: string; allowHosts?: string[] };
};
export type PatchText = { rev: number; view: string; text: string };

export type ToThread =
  /** The main thread turned. */
  | { t: 'beat'; last_tick: string | null; /** Why the log takes nothing, for the bar on the page. */ trouble?: string }
  /** Views as text: all of them (`full`), or the changed ones with the patches that led there. */
  | { t: 'views'; epoch: string; rev: number; full: boolean; views: Record<string, string>; patches: PatchText[] }
  /** Every change up to the `sync` with this number is sent. */
  | { t: 'synced'; n: number }
  | { t: 'answer'; n: number; status: number; body: unknown }
  | { t: 'close' };

export type Age = 'current' | 'stale' | 'unknown';
export type ToMain =
  | { t: 'ready'; port: number; phone?: number }
  | { t: 'failed'; code: string | undefined; message: string }
  /** Somebody reads these views: make those that are behind and send them. */
  | { t: 'sync'; n: number; views: string[] }
  /** Open streams, and the views they listen to: changes of those are pushed. */
  | { t: 'open'; streams: number; want: string[] }
  /** `flag`: WAITS, then exactly one of TAKEN (the main thread runs it) and WITHDRAWN (the caller was told "not taken"). */
  | { t: 'command'; n: number; name: string; body: Record<string, unknown>; who: Caller; flag: Int32Array }
  | { t: 'age'; ui: Age; code: Age; started?: string }
  /** A task of this thread ran over its limit (rounds.ts). */
  | { t: 'stuck'; key: string; text: string };

export const WAITS = 0;
export const TAKEN = 1;
export const WITHDRAWN = 2;
/** Said only when nothing was done. The caller may send the same command again. */
export const NOT_TAKEN = { status: 503, body: { code: 'not_taken', error: 'not taken: Tiller starts, stops or is busy. Nothing was done; send it again' } };
