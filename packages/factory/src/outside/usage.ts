// What the AI tools used, from the files they write themselves: Claude Code transcripts and Codex rollouts. Only numbers are
// taken, never a prompt or an answer. A minute goes to the page at once; ten minutes, once they are over, go to the log.
import { open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import type { DataIn, EventIn } from '../contract/events.ts';
import { quotaRef } from '../contract/ports.ts';
import { Refused } from './net.ts';
import { askClaudeQuota, home } from './read.ts';
import type { Job } from './reader.ts';
import type { Start } from './settings.ts';

type Use = Omit<DataIn<'usage'>, 'tool' | 'model'>;
const FIELDS = ['input', 'output', 'cache_read', 'cache_create', 'calls', 'usd'] as const;
type Tool = 'claude-code' | 'codex';
/** Per file: how far it was read, the last calls in it, and for Codex what its first rows said. */
type Place = { at: number; calls: Record<string, { minute: string; use: Use }>; ref?: string; model?: string; cwd?: string; branch?: string | undefined; ours?: boolean; /** Its session was told. */ told?: boolean; /** An agent of a session: when its `.meta.json` was read, and whether it said the agent has ended. */ meta?: number; done?: boolean };
type State = { files: Record<string, Place>; /** Whole key: session, model, start of the minute or of the ten minutes. */ minutes: Record<string, Use>; due: Record<string, Use>; sent: Record<string, number> };
type Call = { id: string; ref: string; model: string; at: string; use: Use; cwd: string; branch?: string | undefined };

const MIN = 60_000;
const KEEP_MS = 45 * MIN;
/** Rows of a step still come in for this long after its end. */
const SETTLE_MS = 2 * MIN;
/** Bytes read in one look: the first one has a month of files before it, and the page should not wait for all of them. */
const AT_ONCE = 400e6;
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);

/** List prices in dollars per million tokens. Writing to the cache costs 1.25 times the input, for an hour 2 times; reading 0.1. */
const CLAUDE: [RegExp, number, number][] = [[/opus/, 5, 25], [/haiku/, 1, 5], [/^</, 0, 0], [/./, 3, 15]];
function claudeUsd(model: string, u: Use, hour: number): number {
  const [, i, o] = CLAUDE.find(([re]) => re.test(model.toLowerCase())) as [RegExp, number, number];
  const long = Math.min(hour, u.cache_create);
  return (i * (u.input + 1.25 * (u.cache_create - long) + 2 * long + 0.1 * u.cache_read) + o * u.output) / 1e6;
}
const codexUsd = (model: string, u: Use): number => ((model.includes('mini') ? 0.2 : 1) * (1.25 * u.input + 0.125 * u.cache_read + 10 * u.output)) / 1e6;

/** One line of a transcript; nothing when it is not about usage. Throws when the format is not the one known here. */
function claudeCall(line: string, ref: string, ours: (cwd: string) => boolean): Call | undefined {
  if (!line.includes('"assistant"') || !line.includes('"sessionId"')) return undefined;
  const d = JSON.parse(line) as { type?: string; version?: string; cwd?: string; gitBranch?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown> } };
  if (d.type !== 'assistant' || !ours(d.cwd ?? '')) return undefined;
  const u = d.message?.usage;
  const at = Date.parse(d.timestamp ?? '');
  if (!/^[12]\./.test(d.version ?? '') || !d.message?.id || !d.message.model || typeof u?.input_tokens !== 'number' || typeof u.output_tokens !== 'number' || !at) throw new Refused('parser_failed');
  const use = { input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens), cache_create: num(u.cache_creation_input_tokens), calls: 1, usd: 0 };
  use.usd = claudeUsd(d.message.model, use, num((u.cache_creation as Record<string, unknown> | undefined)?.ephemeral_1h_input_tokens));
  return { id: d.message.id, ref, model: d.message.model, at: new Date(at).toISOString(), use, cwd: d.cwd ?? '', branch: d.gitBranch };
}

/** One line of a rollout. The first rows name the session, its folder and its model. */
function codexRow(line: string, place: Place, ours: (cwd: string) => boolean): { call?: Call; quota?: EventIn[] } {
  const { type, timestamp, payload: p = {} } = JSON.parse(line) as { type?: string; timestamp?: string; payload?: Record<string, unknown> };
  const at = Date.parse(timestamp ?? '');
  if (type === 'session_meta') Object.assign(place, { ref: `codex:${String(p.id ?? p.session_id)}`, cwd: String(p.cwd ?? ''), branch: (p.git as { branch?: string } | undefined)?.branch, ours: ours(String(p.cwd ?? '')) });
  if (type === 'turn_context' && typeof p.model === 'string') place.model = p.model;
  if (type === 'event_msg' && p.type === 'token_count' && p.rate_limits && at) {
    // the plan belongs to the account: any session tells it
    const windows = Object.values(p.rate_limits as Record<string, { used_percent?: number; window_minutes?: number; resets_at?: number } | null>);
    return { quota: windows.flatMap((w) => {
      const window = w?.window_minutes === 300 ? '5h' : w?.window_minutes === 10_080 ? 'week' : undefined;
      if (!window || typeof w?.used_percent !== 'number') return [];
      const value = { window, remaining_pct: Math.max(0, 100 - w.used_percent), ...(w.resets_at ? { resets_at: new Date(w.resets_at * 1000).toISOString() } : {}) };
      return [{ kind: 'reading', ref: quotaRef('codex', window), at: new Date(at).toISOString(), data: { ok: true, value } }];
    }) };
  }
  const id = p.response_id ?? p.turn_id;
  if (type !== 'token_usage_record' || !place.ours || !place.ref || typeof id !== 'string' || !at) return {};
  const u = (p.usage ?? {}) as Record<string, unknown>;
  const model = typeof p.model === 'string' ? p.model : (place.model ?? 'unknown');
  const use = { input: Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), output: num(u.output_tokens), cache_read: num(u.cached_input_tokens), cache_create: num(u.cache_write_input_tokens), calls: 1, usd: 0 };
  use.usd = codexUsd(model, use);
  return { call: { id, ref: place.ref, model, at: new Date(at).toISOString(), use, cwd: place.cwd ?? '', branch: place.branch } };
}

/** Calls `row` with every whole line after `place.at`. A line still being written is read again next time. */
async function tail(path: string, place: Place, size: number, row: (line: string) => void): Promise<void> {
  if (size < place.at) place.at = 0; // written anew
  if (size === place.at) return;
  const file = await open(path, 'r');
  try {
    for (let want = 1 << 20; place.at < size; ) {
      const buf = Buffer.alloc(Math.min(want, size - place.at));
      const { bytesRead } = await file.read(buf, 0, buf.length, place.at);
      const end = buf.subarray(0, bytesRead).lastIndexOf(10);
      if (end < 0) {
        if (bytesRead === 0 || place.at + bytesRead >= size) return;
        want *= 2; // one line longer than this
        continue;
      }
      for (const line of buf.toString('utf8', 0, end).split('\n')) if (line) row(line);
      place.at += end + 1;
    }
  } finally {
    await file.close();
  }
}

/** The card in the task name of an agent: Claude Code keeps the name beside its transcript. */
const namedCard = (transcript: string): Promise<string | undefined> =>
  readFile(transcript.replace(/\.jsonl$/, '.meta.json'), 'utf8').then((t) => /^\s*([A-Z][A-Z0-9]*-\d+)\b/.exec(String((JSON.parse(t) as { description?: unknown }).description))?.[1], () => undefined);

export class Usage {
  private state: State = { files: {}, minutes: {}, due: {}, sent: {} };
  private saved: string | undefined;
  private savedAt = 0;
  private started = false;
  private scans = 0;
  private paths: { path: string; tool: Tool }[] = [];
  private changed = new Set<string>();
  private readonly roots: Record<Tool, string>;
  private readonly file: string;
  /** Rows before this are in the log, or older than any page looks back. */
  private readonly floor: string;

  constructor(private readonly o: { home: string; since: string; prefixes: string[]; tools: Tool[]; roots?: Record<Tool, string>; now?: () => number }) {
    this.roots = o.roots ?? { 'claude-code': join(homedir(), '.claude/projects'), codex: join(homedir(), '.codex/sessions') };
    this.file = join(o.home, 'usage-read.json');
    const month = new Date(this.now()).toISOString().slice(0, 7);
    const back = [`${month}-01`, new Date(this.now() - 15 * 86_400_000).toISOString().slice(0, 10)].sort()[0] as string;
    this.floor = o.since > back ? `${o.since.slice(0, 15)}0:00.000Z` : back;
  }
  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  private readonly ours = (cwd: string): boolean => this.o.prefixes.length === 0 || this.o.prefixes.some((p) => cwd === p || cwd.startsWith(`${p}/`));

  private add(c: Call, place: Place): void {
    if (c.at < this.floor) return;
    // rows of one call repeat its id while it streams: the largest of each number is what it used
    const had = place.calls[c.id];
    const minute = had?.minute ?? `${c.at.slice(0, 16)}:00.000Z`;
    const use = had ? (Object.fromEntries(FIELDS.map((f) => [f, Math.max(had.use[f], c.use[f])])) as Use) : c.use;
    delete place.calls[c.id];
    place.calls[c.id] = { minute, use };
    const ids = Object.keys(place.calls);
    if (ids.length > 6) delete place.calls[ids[0] as string];
    for (const [map, at] of [[this.state.minutes, minute], [this.state.due, `${minute.slice(0, 15)}0:00.000Z`]] as const) {
      const key = `${c.ref} ${c.model} ${at}`;
      const sum = (map[key] ??= { input: 0, output: 0, cache_read: 0, cache_create: 0, calls: 0, usd: 0 });
      for (const f of FIELDS) sum[f] += use[f] - (had?.use[f] ?? 0);
      if (map === this.state.minutes) this.changed.add(key);
    }
  }

  /** Every file is looked for once a minute; those that grew lately are read every time. */
  private async list(): Promise<void> {
    const all = await Promise.all(this.o.tools.map(async (tool) => {
      const names = await readdir(this.roots[tool], { recursive: true }).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      return names.filter((n) => (tool === 'codex' ? /(^|\/)rollout-[^/]*\.jsonl$/ : /^[^/]+\/([0-9a-f-]{36}\/subagents\/agent-)?[^/]+\.jsonl$/).test(n)).map((n) => ({ path: join(this.roots[tool], n), tool }));
    }));
    this.paths = all.flat();
  }

  async read(): Promise<EventIn[]> {
    if (!this.started) {
      const text = await readFile(this.file, 'utf8').catch(() => '');
      if (text) this.state = JSON.parse(text) as State;
      for (const k of Object.keys(this.state.minutes)) this.changed.add(k);
      this.started = true;
    } else await this.save();
    if (this.scans++ % 4 === 0) await this.list();
    const quota = new Map<string, EventIn>();
    const failed = new Set<Tool>();
    const sessions: EventIn[] = [];
    const next: typeof this.paths = [];
    let left = AT_ONCE;
    const looked = await Promise.all(this.paths.map(async (p) => ({ ...p, st: await stat(p.path).catch(() => undefined) })));
    // the newest first: today is right before the month is
    for (const { path, tool, st } of looked.sort((a, b) => (b.st?.mtimeMs ?? 0) - (a.st?.mtimeMs ?? 0))) {
      if (!st || st.mtimeMs < Date.parse(this.floor)) continue;
      if (st.mtimeMs > this.now() - 3_600_000) next.push({ path, tool });
      const name = relative(homedir(), path);
      if (left <= 0 || this.state.files[name]?.at === st.size) continue;
      const place = (this.state.files[name] ??= { at: 0, calls: {} });
      left -= st.size - place.at;
      const id = /([^/]+)(?:\/subagents\/agent-([^/]+))?\.jsonl$/.exec(path) as RegExpExecArray;
      const named = id[2] && !place.told ? await namedCard(path) : undefined;
      await tail(path, place, st.size, (line) => {
        try {
          const r = tool === 'codex' ? codexRow(line, place, this.ours) : { call: claudeCall(line, `claude-code:${id[1]}${id[2] ? `/${id[2]}` : ''}`, this.ours) };
          if (r.call) this.add(r.call, place);
          if (r.call && !place.told) {
            place.told = true;
            sessions.push({ kind: 'session', ref: r.call.ref, at: r.call.at, data: { tool, cwd: r.call.cwd } });
            // the reader knows no cards: `card` is the branch of the folder here, and the main process puts the card in its place
            // an agent names its card in its task name (the hook refuses one that does not); that says more than the folder
            const card = named ?? (r.call.branch === 'HEAD' ? undefined : r.call.branch);
            if (card) sessions.push({ kind: 'link', card, ref: r.call.ref, data: { on: true, by: 'tiller', what: 'session' } });
          }
          for (const q of 'quota' in r ? (r.quota ?? []) : []) if ((quota.get(q.ref as string)?.at ?? '') < (q.at as string)) quota.set(q.ref as string, q);
        } catch (e) {
          if (e instanceof Refused) failed.add(tool); // else a line that is not JSON: cut off by a crash
        }
      });
    }
    if (left > 0) this.paths = next;
    const agents = this.o.tools.map((tool): EventIn => ({ kind: 'reading', ref: `agents:${tool}`, data: failed.has(tool) ? { ok: false, value: {}, error: 'parser_failed' } : { ok: true, value: {} } }));
    return [...agents, ...quota.values(), ...sessions, ...(await this.ended(looked)), ...this.news()];
  }

  /** Claude Code writes `"finished": true` beside the transcript of an agent when it ends, and takes it back when the agent goes on. */
  private async ended(looked: { path: string; st: { mtimeMs: number } | undefined }[]): Promise<EventIn[]> {
    const out: EventIn[] = [];
    for (const { path, st } of looked) {
      const id = /([^/]+)\/subagents\/agent-([^/]+)\.jsonl$/.exec(path);
      const place = this.state.files[relative(homedir(), path)];
      // the pages look a day back
      if (!id || !place?.told || !st || st.mtimeMs < this.now() - 86_400_000) continue;
      const meta = path.replace(/jsonl$/, 'meta.json');
      const at = (await stat(meta).catch(() => undefined))?.mtimeMs;
      if (at === undefined || at === place.meta) continue;
      let done: boolean;
      try {
        done = (JSON.parse(await readFile(meta, 'utf8')) as { finished?: unknown }).finished === true;
      } catch {
        continue; // being written: read again next time
      }
      place.meta = at;
      if (done === !!place.done) continue;
      place.done = done;
      out.push({ kind: 'reading', ref: `finished:claude-code:${id[1]}/${id[2]}`, data: { ok: true, value: { finished: done, at: new Date(at).toISOString() } } });
    }
    return out;
  }

  /** The minutes that changed, and every ten minutes that are over; `src` makes a repeated one harmless. */
  private news(): EventIn[] {
    const { minutes, due, sent } = this.state;
    const now = this.now();
    const event = (key: string, use: Use, src?: string): EventIn => {
      const [ref, model, at] = key.split(' ') as [string, string, string];
      return { kind: 'usage', ref, at, ...(src ? { src } : {}), data: { tool: ref.split(':')[0] as string, model, ...use, usd: Math.round(use.usd * 1e6) / 1e6 } };
    };
    const time = (key: string): number => Date.parse(key.slice(key.lastIndexOf(' ') + 1));
    for (const k of Object.keys(minutes)) if (time(k) < now - KEEP_MS) delete minutes[k];
    for (const k of Object.keys(sent)) if (time(k) < now - 2 * 86_400_000) delete sent[k];
    const out = [...this.changed].flatMap((k) => (minutes[k] ? [event(k, minutes[k])] : []));
    this.changed.clear();
    for (const [k, use] of Object.entries(due)) {
      if (time(k) + 10 * MIN + SETTLE_MS > now) continue;
      const n = sent[k] ?? 0;
      out.push(event(k, use, `usage:${k}${n ? `:${n}` : ''}`));
      sent[k] = n + 1;
      delete due[k];
    }
    return out;
  }

  /** Written one look later, when the main process has long stored what came before it. */
  private async save(): Promise<void> {
    if (this.saved && this.now() - this.savedAt >= MIN) {
      await writeFile(`${this.file}.new`, this.saved);
      await rename(`${this.file}.new`, this.file);
      this.savedAt = this.now();
    }
    this.saved = JSON.stringify(this.state);
  }
}

/** The file that `scripts/refresh-claude-usage.sh` writes: percent used of each window, `at` in ms. */
export function claudeQuota(text: string): { at: number; events: EventIn[] } {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Refused('bad_answer');
  }
  const at = num(j.at);
  const one = (window: '5h' | 'week', used: unknown, resets: unknown, model?: string): EventIn[] => {
    if (typeof used !== 'number' || !(used >= 0 && used <= 100)) return [];
    const reset = Date.parse(String(resets));
    const value = { window, remaining_pct: Math.round((100 - used) * 10) / 10, ...(reset ? { resets_at: new Date(reset).toISOString() } : {}), ...(model ? { model } : {}) };
    return [{ kind: 'reading', ref: quotaRef('claude-code', window, model), at: new Date(at).toISOString(), data: { ok: true, value } }];
  };
  const models = (Array.isArray(j.models) ? j.models : []) as { name?: string; week?: number; week_resets_at?: string }[];
  const events = [...one('5h', j.h5, j.h5_resets_at), ...one('week', j.week, j.week_resets_at), ...models.flatMap((m) => (m.name ? one('week', m.week, m.week_resets_at, m.name) : []))];
  if (!at || typeof j.week !== 'number') throw new Refused('bad_answer');
  return { at, events };
}

export function usageJobs(s: Start): Job[] {
  const { claude_code, codex, cwd_prefixes, claude_quota_file, ask_quota } = s.settings.agents;
  const usage = new Usage({ home: s.home, since: s.usage_since, prefixes: cwd_prefixes, tools: [...(claude_code ? (['claude-code'] as const) : []), ...(codex ? (['codex'] as const) : [])] });
  let tries = 0;
  let next = 0;
  /** Asks again when the numbers are 8 minutes old; after a try that brought none in 1, 2, 4, then every 8 minutes. */
  const renew = async (file: string, had: number): Promise<void> => {
    if (!ask_quota || Date.now() < next || Date.now() - had < 8 * MIN) return;
    next = Date.now() + Math.min(8, 2 ** tries++) * MIN + 3 * MIN;
    await askClaudeQuota(file).then(() => ((tries = 0), (next = 0)), () => undefined);
  };
  return [
    { source: 'usage', every_ms: () => 15_000, read: () => usage.read() },
    ...(claude_code ? [{ source: 'quota:claude-code', every_ms: () => MIN, read: async () => {
      const file = home(claude_quota_file);
      const r = await readFile(file, 'utf8').then(claudeQuota, () => ({ at: 0, events: [] }));
      void renew(file, r.at);
      if (!r.at) throw new Refused('no_data');
      return r.events;
    } }] : []),
  ];
}
