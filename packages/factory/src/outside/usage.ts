// What the AI tools used, from the files they write themselves: Claude Code transcripts and Codex rollouts. Only numbers are
// taken, never a prompt or an answer. A minute goes to the page at once; ten minutes, once they are over, go to the log.
// why-long: one reader with one state; which call is whose is decided while its line is read.
import { open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import type { DataIn, EventIn } from '../contract/events.ts';
import { quotaRef } from '../contract/ports.ts';
import { Refused } from './net.ts';
import { opencodeRuns } from './opencode.ts';
import { askClaudeQuota, askCodexQuota, home } from './read.ts';
import { cardsIn, claudeRow, codexRunOf, copyOf, didOf, isFault,isTillerReview, isWatch, sayKey, triggerOf, whyOf, type Did, type Handed, type Turn, type Why } from './overhead.ts';
import type { Job } from './reader.ts';
import type { Start } from './settings.ts';

type Use = Omit<DataIn<'usage'>, 'tool' | 'model'>;
const FIELDS = ['input', 'output', 'cache_read', 'cache_create', 'calls', 'usd'] as const;
type Tool = 'claude-code' | 'codex';
/** A call as it was judged: `turn` is missing when the file was read from its middle. */
type Judged = { turn?: string | undefined; why?: Why | undefined; trigger?: Why | undefined; fault?: boolean | undefined; did: Did };
/** Per file: how far it was read, the last calls in it, and for Codex what its first rows said. */
type Place = { at: number; calls: Record<string, { minute: string; use: Use } & Judged>; ref?: string; model?: string; cwd?: string; branch?: string | undefined; ours?: boolean; /** Its session was told. */ told?: boolean; /** An agent of a session: when its `.meta.json` was read, and whether it said the agent has ended. */ meta?: number; done?: boolean; turn?: Turn | undefined; /** An agent: the trigger of the turn that launched it, and how often it waited to learn it. */ from?: Why | undefined; waited?: number; /** Codex: what the tools did since the last count of tokens. */ did?: Did; /** Codex: a call of another transcript started it. */ launched?: boolean };
/** A call that started a Codex run: when, in which folder, and whose matter it hands on. */
type Run = { at: string; dir?: string | undefined; names?: string[] | undefined; from: Why | '' };
/** A rollout names no launcher: what it is told within this time of a call that runs Codex is that call's. A script may install first. */
const RUN_MS = 20 * 60_000;
/** The calls of one turn with one reason, in ten minutes. */
type Part = { use: Use; ids: string[] };
type State = { files: Record<string, Place>; /** Whole key: session, model, start of the minute or of the ten minutes. */ minutes: Record<string, Use>; due: Record<string, Use>; /** Key of `due`, then turn and reason (`-`: none). */ turns: Record<string, Part>; /** Id of a launch of an agent or a command, or a message to an agent -> what it hands on. */ launches: Record<string, Handed>; /** Cards the person asked for: those their words and the calls made for them name, and since when. */ asked: Record<string, string>; runs: Run[]; sent: Record<string, number>; /** The floor of the reading that has still to get to its end. */ behind?: string };
type Call = { id: string; ref: string; model: string; at: string; use: Use; cwd: string; branch?: string | undefined; did: Did; /** Calls that may end in a notice or hand on a task; `watch`: it waits for the factory's inbox; `say`: a message to an agent. */ launches: { id: string; watch: boolean; say?: string | undefined; cards: string[] }[]; /** Cards its tools were given. */ names: string[]; /** Codex runs its commands start. */ runs: Pick<Run, 'dir' | 'names'>[] };
const zero = (): Use => ({ input: 0, output: 0, cache_read: 0, cache_create: 0, calls: 0, usd: 0 });

const MIN = 60_000;
const KEEP_MS = 45 * MIN;
/** Rows of a step still come in for this long after its end. */
const SETTLE_MS = 2 * MIN;
/** Bytes read in one look: the first one has a month of files before it, and the page should not wait for all of them. */
const AT_ONCE = 400e6;
/** The service reads in small looks: what a look found is handed on and let go before the next one (REQ-722). */
const SERVICE_AT_ONCE = 4e6;
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);

/** List prices in dollars per million tokens. Writing to the cache costs 1.25 times the input, for an hour 2 times; reading 0.1. */
const CLAUDE: [RegExp, number, number][] = [[/opus/, 5, 25], [/haiku/, 1, 5], [/^</, 0, 0], [/./, 3, 15]];
function claudeUsd(model: string, u: Use, hour: number): number {
  const [, i, o] = CLAUDE.find(([re]) => re.test(model.toLowerCase())) as [RegExp, number, number];
  const long = Math.min(hour, u.cache_create);
  return (i * (u.input + 1.25 * (u.cache_create - long) + 2 * long + 0.1 * u.cache_read) + o * u.output) / 1e6;
}
const codexUsd = (model: string, u: Use): number => ((model.includes('mini') ? 0.2 : 1) * (1.25 * u.input + 0.125 * u.cache_read + 10 * u.output)) / 1e6;

const LAUNCHES = /^(?:Agent|Task|SendMessage|Bash|Monitor|Workflow)$/;

/** One line of a transcript; nothing when it is not about usage. Throws when the format is not the one known here. */
function claudeCall(line: string, ref: string, ours: (cwd: string) => boolean): Call | undefined {
  if (!line.includes('"assistant"') || !line.includes('"sessionId"')) return undefined;
  const d = JSON.parse(line) as { type?: string; version?: string; cwd?: string; gitBranch?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown>; content?: unknown } };
  if (d.type !== 'assistant' || !ours(d.cwd ?? '')) return undefined;
  const u = d.message?.usage;
  const at = Date.parse(d.timestamp ?? '');
  if (!/^[12]\./.test(d.version ?? '') || !d.message?.id || !d.message.model || typeof u?.input_tokens !== 'number' || typeof u.output_tokens !== 'number' || !at) throw new Refused('parser_failed');
  const use = { input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens), cache_create: num(u.cache_creation_input_tokens), calls: 1, usd: 0 };
  use.usd = claudeUsd(d.message.model, use, num((u.cache_creation as Record<string, unknown> | undefined)?.ephemeral_1h_input_tokens));
  const tools = (Array.isArray(d.message.content) ? (d.message.content as { type?: string; id?: string; name?: string; input?: unknown }[]) : []).filter((x) => x.type === 'tool_use');
  const did = tools.reduce<Did>((all, x) => ({ ...all, ...didOf(x.name ?? '', x.input) }), {});
  const launches = tools.flatMap((x) => {
    if (!x.id || !LAUNCHES.test(x.name ?? '')) return [];
    const i = (x.input ?? {}) as { run_in_background?: unknown; message?: unknown; description?: unknown; prompt?: unknown };
    // the cards an agent is sent to: its work on them is theirs who asked for them
    const cards = /^(?:Agent|Task)$/.test(x.name ?? '') ? cardsIn(`${String(i.description ?? '')}\n${String(i.prompt ?? '')}`) : [];
    return [{ id: x.id, cards, watch: i.run_in_background === true && isWatch(x.input), say: x.name === 'SendMessage' && typeof i.message === 'string' ? sayKey(i.message) : undefined }];
  });
  const names = tools.length ? cardsIn(JSON.stringify(tools.map((x) => x.input))) : [];
  const runs = tools.flatMap((x) => codexRunOf(x.input, d.cwd ?? '') ?? []);
  return { id: d.message.id, ref, model: d.message.model, at: new Date(at).toISOString(), use, cwd: d.cwd ?? '', branch: d.gitBranch, did, launches, names, runs };
}

/** What a row of a rollout says about the turn and what its tools did; the next count of tokens takes it. */
function codexTurn(type: string | undefined, p: Record<string, unknown>, place: Place, at: string, runs: Run[]): void {
  // newer rollouts tell it as a completed item, older ones as a message of its own
  const item = p.type === 'item_completed' ? (p.item as { type?: string; content?: { text?: string }[] } | undefined) : undefined;
  if (type === 'event_msg' && (p.type === 'user_message' || item?.type === 'UserMessage')) {
    const text = String(item ? (item.content ?? []).map((c) => c.text ?? '').join(' ') : (p.message ?? '')).trimStart();
    const t = triggerOf(text, '', false);
    if (t) {
      // one that names the folder says more than one that does not, then the latest
      const run = isTillerReview(text) ? undefined : runs
        .filter((r) => r.at <= at && Date.parse(at) - Date.parse(r.at) <= RUN_MS && (!r.dir || r.dir === place.cwd) && (r.names ?? []).every((n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text)))
        .sort((a, b) => Number(!!b.dir) - Number(!!a.dir) || b.at.localeCompare(a.at))[0];
      if (run) place.launched = true;
      const why = t.why ?? (run?.from || undefined);
      place.turn = { id: at, ...(why ? { why } : {}) };
    }
  }
  if (type !== 'response_item') return;
  if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
    let input: unknown = p.action;
    try {
      input = JSON.parse(String(p.arguments ?? p.input));
    } catch {
      input ??= { command: p.input };
    }
    place.did = { ...place.did, ...didOf(String(p.name ?? ''), input) };
  }
  if (/_call_output$/.test(String(p.type)) && place.turn) {
    const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output);
    place.turn.fault = /exit(?:ed with)?[ _]code\\?"?:? *[1-9]/i.test(out ?? '') && isFault(out ?? '');
  }
}

/** One line of a rollout. The first rows name the session, its folder and its model. */
function codexRow(line: string, place: Place, ours: (cwd: string) => boolean, runs: Run[]): { call?: Call; quota?: EventIn[] } {
  const { type, timestamp, payload: p = {} } = JSON.parse(line) as { type?: string; timestamp?: string; payload?: Record<string, unknown> };
  const at = Date.parse(timestamp ?? '');
  if (type === 'session_meta') Object.assign(place, { ref: `codex:${String(p.id ?? p.session_id)}`, cwd: String(p.cwd ?? ''), branch: (p.git as { branch?: string } | undefined)?.branch, ours: ours(String(p.cwd ?? '')) });
  if (type === 'turn_context' && typeof p.model === 'string') place.model = p.model;
  if (at) codexTurn(type, p, place, new Date(at).toISOString(), runs);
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
  const did = place.did ?? {};
  delete place.did;
  return { call: { id, ref: place.ref, model, at: new Date(at).toISOString(), use, cwd: place.cwd ?? '', branch: place.branch, did, launches: [], names: [], runs: [] } };
}

/** Calls `row` with every whole line after `place.at`. A line still being written is read again next time. */
async function tail(path: string, place: Place, size: number, row: (line: string) => void): Promise<void> {
  if (size < place.at) place.at = 0; // written anew
  if (size === place.at) return;
  const file = await open(path, 'r');
  try {
    // one buffer and one string per line: a string of a whole piece is let go only by a full collection (REQ-722)
    for (let buf = Buffer.alloc(Math.min(1 << 18, size - place.at)); place.at < size; ) {
      const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, size - place.at), place.at);
      const end = buf.subarray(0, bytesRead).lastIndexOf(10);
      if (end < 0) {
        if (bytesRead === 0 || place.at + bytesRead >= size) return;
        buf = Buffer.alloc(buf.length * 2); // one line longer than this
        continue;
      }
      for (let from = 0; from <= end; ) {
        const to = buf.indexOf(10, from);
        if (to > from) row(buf.toString('utf8', from, to));
        from = to + 1;
      }
      place.at += end + 1;
    }
  } finally {
    await file.close();
  }
}

/** What Claude Code keeps beside the transcript of an agent: the card in its task name (for the link to the card), and the call that launched it. */
const metaOf = (transcript: string): Promise<{ card?: string | undefined; launch?: string | undefined }> =>
  readFile(transcript.replace(/\.jsonl$/, '.meta.json'), 'utf8').then((t) => {
    const m = JSON.parse(t) as { description?: unknown; toolUseId?: unknown };
    return { card: /^\s*([A-Z][A-Z0-9]*-\d+)\b/.exec(String(m.description))?.[1], launch: typeof m.toolUseId === 'string' ? m.toolUseId : undefined };
  }).catch(() => ({}));
/** Looks an agent waits for its launch to be read, when its parent's file was looked at first. */
const WAITS = 2;

export class Usage {
  private state: State = { files: {}, minutes: {}, due: {}, turns: {}, launches: {}, asked: {}, runs: [], sent: {} };
  private saved: string | undefined;
  private savedAt = 0;
  private started = false;
  private scans = 0;
  private paths: { path: string; tool: Tool }[] = [];
  private changed = new Set<string>();
  private readonly roots: Record<Tool, string>;
  private readonly file: string;
  /** Rows before this are in the log, or older than any page looks back. */
  private floor: string;
  /** The last look stopped before the end of what there is to read. */
  behind = false;
  /** The newest quota told: a later look reads older files. */
  private readonly quotaAt: Record<string, string> = {};

  constructor(private readonly o: { home: string; since: string; /** Bytes of one look; a file is always read whole. */ atOnce?: number;/** No row is too old; a report reads the same however late it runs. */ whole?: boolean;prefixes: string[]; tools: Tool[]; roots?: Record<Tool, string>; now?: () => number; /** Of the files found, those to read; a report of some sessions. */ only?: (path: string) => boolean }) {
    this.roots = o.roots ?? { 'claude-code': join(homedir(), '.claude/projects'), codex: join(homedir(), '.codex/sessions') };
    this.file = join(o.home, 'usage-read.json');
    const month = new Date(this.now()).toISOString().slice(0, 7);
    const back = [`${month}-01`, new Date(this.now() - 15 * 86_400_000).toISOString().slice(0, 10)].sort()[0] as string;
    this.floor = o.whole ? '' : o.since > back ? `${o.since.slice(0, 15)}0:00.000Z` : back;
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
    // what broke before this call or came in since the last one belongs to its first row
    const t = place.turn;
    const did: Did = { ...had?.did, ...c.did };
    const trigger = had ? had.trigger : t?.why;
    const fault = had ? had.fault : t?.fault;
    if (t && !had) t.fault = false;
    const turn = had ? had.turn : t?.id;
    // a call is in the copy it names, else in the one its transcript runs in
    const card = did.card ?? copyOf(c.cwd);
    const since = card ? this.state.asked[card] : undefined;
    const why = turn ? whyOf(trigger, did, fault === true, since !== undefined && since <= c.at) : undefined;
    place.calls[c.id] = { minute, use, did, turn, why, trigger, fault };
    const ids = Object.keys(place.calls);
    if (ids.length > 6) delete place.calls[ids[0] as string];
    const ten = `${minute.slice(0, 15)}0:00.000Z`;
    for (const [map, at] of [[this.state.minutes, minute], [this.state.due, ten]] as const) {
      const key = `${c.ref} ${c.model} ${at}`;
      const sum = (map[key] ??= zero());
      for (const f of FIELDS) sum[f] += use[f] - (had?.use[f] ?? 0);
      if (map === this.state.minutes) this.changed.add(key);
    }
    // a later row of the call may say what it did: it moves from one reason to the other
    const move = (reason: Why | undefined, u: Use, sign: 1 | -1): void => {
      const part = (this.state.turns[`${c.ref} ${c.model} ${ten} ${turn} ${reason ?? '-'}`] ??= { use: zero(), ids: [] });
      for (const f of FIELDS) part.use[f] += sign * u[f];
      part.ids = [...part.ids.filter((x) => x !== c.id), ...(sign > 0 ? [c.id] : [])];
    };
    if (!turn) return;
    if (had) move(had.why, had.use, -1);
    move(why, use, 1);
  }

  /** The earliest time stays: files are not read in the order of their rows. */
  private ask(cards: string[], at: string): void {
    for (const card of cards) if (!((this.state.asked[card] ?? '~') <= at)) this.state.asked[card] = at;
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
    this.paths = all.flat().filter((p) => this.o.only?.(p.path) ?? true);
  }

  /** The Codex sessions that a call of a transcript read here started. */
  launched(): Set<string> {
    return new Set(Object.values(this.state.files).flatMap((p) => (p.launched && p.ref ? [p.ref] : [])));
  }

  async read(): Promise<EventIn[]> {
    if (!this.started) {
      const text = await readFile(this.file, 'utf8').catch(() => '');
      // a state of an older version has no turns
      if (text) this.state = { turns: {}, launches: {}, asked: {}, runs: [], ...(JSON.parse(text) as Omit<State, 'turns' | 'launches' | 'asked' | 'runs'>) };
      for (const k of Object.keys(this.state.minutes)) this.changed.add(k);
      // Written before anything is told: after a restart `since` is the time of the newest rows, and what was not read
      // yet lies before it
      if (!this.o.whole) {
        this.floor = this.state.behind ??= this.floor;
        await this.write(JSON.stringify(this.state));
      }
      this.started = true;
    } else await this.save();
    if (this.scans++ % 4 === 0) await this.list();
    const quota = new Map<string, EventIn>();
    const failed = new Set<Tool>();
    const sessions: EventIn[] = [];
    const next: typeof this.paths = [];
    let left = this.o.atOnce ?? AT_ONCE;
    const waiting: Place[] = [];
    const looked = await Promise.all(this.paths.map(async (p) => ({ ...p, st: await stat(p.path).catch(() => undefined) })));
    // Claude Code first, as its calls say who started a Codex run; else the newest first: today is right before the month is
    let held = false;
    for (const { path, tool, st } of looked.sort((a, b) => Number(a.tool === 'codex') - Number(b.tool === 'codex') || (b.st?.mtimeMs ?? 0) - (a.st?.mtimeMs ?? 0))) {
      if (!st || st.mtimeMs < Date.parse(this.floor)) continue;
      if (st.mtimeMs > this.now() - 3_600_000) next.push({ path, tool });
      // an agent that waits for its own launch may have started one
      if (held && tool === 'codex') continue;
      const name = relative(homedir(), path);
      if (left <= 0 || this.state.files[name]?.at === st.size) continue;
      const place = (this.state.files[name] ??= { at: 0, calls: {} });
      const id = /([^/]+)(?:\/subagents\/agent-([^/]+))?\.jsonl$/.exec(path) as RegExpExecArray;
      const meta = id[2] && !place.told ? await metaOf(path) : {};
      if (place.at === 0 && meta.launch) {
        const from = this.state.launches[meta.launch];
        // its parent may be read after it in this look: what an agent does counts as what launched it
        if (from === undefined && (place.waited ?? 0) < WAITS) {
          waiting.push(place);
          held = true;
          continue;
        }
        place.from = from === 'watch' ? 'inbox' : from || undefined;
      }
      const start = place.at;
      const named = meta.card;
      await tail(path, place, st.size, (line) => {
        try {
          if (tool === 'claude-code' && (line.includes('"type":"user"') || line.includes('"queued_command"'))) {
            const d = JSON.parse(line) as Parameters<typeof claudeRow>[0] & { isSidechain?: boolean; timestamp?: string };
            if (id[2] || !d.isSidechain) {
              const before = place.turn?.id;
              place.turn = claudeRow(d, place.turn, place.from, !!id[2], (launch) => this.state.launches[launch]);
              // the person's own words
              if (!id[2] && d.type === 'user' && d.origin?.kind === 'human' && place.turn && !place.turn.why && place.turn.id !== before) this.ask(cardsIn(JSON.stringify(d.message?.content)), d.timestamp ?? '');
            }
            return;
          }
          const r = tool === 'codex' ? codexRow(line, place, this.ours, this.state.runs) :{ call: claudeCall(line, `claude-code:${id[1]}${id[2] ? `/${id[2]}` : ''}`, this.ours) };
          if (r.call) {
            const why = place.turn?.why;
            if (!why && !id[2]) this.ask(r.call.names, r.call.at);
            for (const { id: launch, watch, say, cards } of r.call.launches) {
              const asked = cards.some((card) => (this.state.asked[card] ?? '~') <= (r.call as Call).at);
              this.state.launches[launch] = watch ? 'watch' : asked ? '' : (why ?? '');
              if (say && !why) this.state.launches[say] = '';
            }
            for (const { dir, names } of r.call.runs) this.state.runs.push({ at: r.call.at, dir, names, from: why ?? '' });
            this.add(r.call, place);
          }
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
      // only what was read: a line still being written counts in no look, or it could use up every one of them
      left -= place.at - start;
    }
    this.behind = left <= 0;
    if (!this.behind) {
      this.paths = next;
      delete this.state.behind;
      // a look counts for an agent's wait only when it could have read the parent
      for (const place of waiting) place.waited = (place.waited ?? 0) + 1;
    }
    const newer = [...quota.values()].filter((q) => (q.at as string) >= (this.quotaAt[q.ref as string] ?? ''));
    for (const q of newer) this.quotaAt[q.ref as string] = q.at as string;
    const agents = this.o.tools.map((tool): EventIn => ({ kind: 'reading', ref: `agents:${tool}`, data: failed.has(tool) ? { ok: false, value: {}, error: 'parser_failed' } : { ok: true, value: {} } }));
    return [...agents, ...newer, ...sessions,...(await this.ended(looked)), ...this.news()];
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
    const out = [...this.changed].flatMap((k) => (minutes[k] ? [event(k, minutes[k])] : []));
    this.changed.clear();
    for (const [k, use] of Object.entries(due)) {
      if (time(k) + 10 * MIN + SETTLE_MS > now) continue;
      const n = sent[k] ?? 0;
      out.push(event(k, use, `usage:${k}${n ? `:${n}` : ''}`));
      sent[k] = n + 1;
      delete due[k];
    }
    for (const [k, part] of Object.entries(this.state.turns)) {
      const [ref, model, at, turn, why] = k.split(' ') as [string, string, string, string, string];
      if (Date.parse(at) + 10 * MIN + SETTLE_MS > now) continue;
      delete this.state.turns[k];
      // moved away again before it was told
      if (FIELDS.every((f) => !part.use[f])) continue;
      // the time comes last: what was sent is forgotten by it
      const told = `turn_use:${ref} ${model} ${turn} ${why} ${at}`;
      const n = sent[told] ?? 0;
      sent[told] = n + 1;
      out.push({ kind: 'turn_use', ref, at, src: `${told}${n ? `:${n}` : ''}`, data: { tool: ref.split(':')[0] as string, model, turn, ...(why === '-' ? {} : { why: why as Why }), ids: part.ids.slice(0, 20), ...part.use, usd: Math.round(part.use.usd * 1e6) / 1e6 } });
    }
    // not while behind: a later look still needs the `src` numbers, the launches and the runs of an earlier one
    if (!this.behind) {
      for (const k of Object.keys(sent)) if (time(k) < now - 2 * 86_400_000) delete sent[k];
      for (const k of Object.keys(this.state.launches).slice(0, -20_000)) delete this.state.launches[k];
      this.state.runs.splice(0, Math.max(0, this.state.runs.length - 2000));
    }
    return out;
  }

  /** Written one look later, when the main process has long stored what came before it. */
  private async save(): Promise<void> {
    if (this.saved && this.now() - this.savedAt >= MIN) {
      await this.write(this.saved);
      this.savedAt = this.now();
    }
    this.saved = JSON.stringify(this.state);
  }

  private async write(state: string): Promise<void> {
    await writeFile(`${this.file}.new`, state);
    await rename(`${this.file}.new`, this.file);
  }
}

/** What `codex app-server` answers: percent used of each window, `resetsAt` in seconds. */
export function codexQuota(limits: Record<string, unknown>, at: number): EventIn[] {
  return Object.values(limits).flatMap((x) => {
    const w = x as { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
    const window = w?.windowDurationMins === 300 ? '5h' : w?.windowDurationMins === 10_080 ? 'week' : undefined;
    if (!window || typeof w?.usedPercent !== 'number') return [];
    const value = { window, remaining_pct: Math.max(0, 100 - w.usedPercent), ...(w.resetsAt ? { resets_at: new Date(w.resetsAt * 1000).toISOString() } : {}) };
    return [{ kind: 'reading', ref: quotaRef('codex', window), at: new Date(at).toISOString(), data: { ok: true, value } }];
  });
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
  const { claude_code, codex, opencode, cwd_prefixes,claude_quota_file, ask_quota, codex_command } = s.settings.agents;
  const usage = new Usage({ home: s.home, since: s.usage_since, atOnce: SERVICE_AT_ONCE, prefixes: cwd_prefixes,tools: [...(claude_code ? (['claude-code'] as const) : []), ...(codex ? (['codex'] as const) : [])] });
  let tries = 0;
  let next = 0;
  /** Asks again when the numbers are 8 minutes old; after a try that brought none in 1, 2, 4, then every 8 minutes. */
  const renew = async (file: string, had: number): Promise<void> => {
    if (!ask_quota || Date.now() < next || Date.now() - had < 8 * MIN) return;
    next = Date.now() + Math.min(8, 2 ** tries++) * MIN + 3 * MIN;
    await askClaudeQuota(file).then(() => ((tries = 0), (next = 0)), () => undefined);
  };
  return [
    // nothing more is read while the main process has not taken what was found: it would wait here, in memory
    { source: 'usage', every_ms: () => (usage.behind ? 500 : 15_000), read: async () => (process.stdout.writableLength > 0 ? [] : usage.read()) },
    ...(opencode ? [{ source: 'opencode', every_ms: () => 15_000, read: opencodeRuns({ copies: join(s.home, 'opencode-copy'), prefixes: cwd_prefixes }) }] : []),
    ...(claude_code ? [{ source: 'quota:claude-code', every_ms: () => MIN, read: async () => {
      const file = home(claude_quota_file);
      const r = await readFile(file, 'utf8').then(claudeQuota, () => ({ at: 0, events: [] }));
      void renew(file, r.at);
      if (!r.at) throw new Refused('no_data');
      return r.events;
    } }] : []),
    ...(codex && ask_quota ? [{ source: 'quota:codex', every_ms: () => 10 * MIN, read: async () => codexQuota(await askCodexQuota(home(codex_command)), Date.now()) }] : []),
  ];
}
