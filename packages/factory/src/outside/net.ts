// Every request of the reading process. An unchanged answer (ETag) costs nothing; a server that says "slow down" is left
// alone; and a limit counts only the time this process was running, so a busy machine never makes a site look dead.
import { readFileSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import { request as plain } from 'node:http';
import { createServer, type Server, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { connect } from 'node:tls';

// Node gives each address of a host 250 ms to connect. At load 57 that fails every time ("fetch failed", 12-23 02:30).
setDefaultAutoSelectFamilyAttemptTimeout(10_000);
const agent = new Agent({ keepAlive: true, maxSockets: 8, timeout: 60_000 });

const TICK = 250;
/** How far behind this process was. One timer, never stopped by the readings it judges. */
class Loop {
  private last = performance.now();
  private spent = 0;
  private readonly marks: { at: number; late: number }[] = [];
  private readonly waits = new Set<{ until: number; stop: () => void }>();
  constructor() {
    setInterval(() => this.tick(), TICK).unref();
  }
  tick(now = performance.now()): void {
    const late = now - this.last - TICK;
    if (late > 500) this.marks.push({ at: now, late });
    while (this.marks[0] && this.marks[0].at < now - 600_000) this.marks.shift();
    // a stall counts as one tick: the answers that came during it are read before the next one
    this.spent += Math.min(now - this.last, 2 * TICK);
    this.last = now;
    for (const w of this.waits) if (this.spent >= w.until) w.stop();
  }
  /** The longest stall since `start` (performance.now), in ms. */
  since(start: number): number {
    return Math.round(Math.max(0, performance.now() - this.last - TICK, ...this.marks.filter((m) => m.at >= start).map((m) => m.late)));
  }
  /** Calls `stop` after `ms` in which this process was running. Returns how to call it off. */
  limit(ms: number, stop: () => void): () => void {
    const w = { until: this.spent + ms, stop: () => (this.waits.delete(w), stop()) };
    this.waits.add(w);
    return () => void this.waits.delete(w);
  }
}
export const loop = new Loop();

export type Answer = { status: number; headers: Record<string, string | undefined>; body: string; /** Nothing changed since we asked last. */ same?: boolean };
export type Ask = { url: string; headers?: Record<string, string>; body?: string; limit_ms?: number; /** Judges the address that was reached, before anything is sent. Throws to stop. */ gate?: (address: string) => Promise<void> };
export type Transport = (a: Ask) => Promise<Answer>;
/** Nobody answered. It says nothing about the other side. */
export class NoAnswer extends Error {}
/** An answer that is no use: `code` is short and never holds a body or a key. */
export class Refused extends Error {
  constructor(readonly code: string, readonly status = 0) {
    super(code);
  }
}

const once: Transport = (a) =>
  new Promise((resolve, reject) => {
    const https = a.url.startsWith('https:');
    const req = (https ? request : plain)(a.url, { method: a.body === undefined ? 'GET' : 'POST', headers: { 'user-agent': 'tiller', ...a.headers, ...(a.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(a.body)) }) }, ...(https ? { agent } : {}) }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('error', fail);
      res.on('end', () => {
        off();
        resolve({ status: res.statusCode ?? 0, headers: res.headers as Record<string, string>, body: Buffer.concat(parts).toString('utf8') });
      });
    });
    const off = loop.limit(a.limit_ms ?? 30_000, () => req.destroy(new Error('no answer in time')));
    const fail = (e: Error): void => {
      off();
      reject(e instanceof Refused ? e : new NoAnswer((e as NodeJS.ErrnoException).code ?? e.message));
    };
    req.on('error', fail);
    req.once('socket', (s) => {
      const go = (): void => void (a.gate?.(s.remoteAddress ?? '') ?? Promise.resolve()).then(() => req.end(a.body), (e: Error) => req.destroy(e));
      if (s.connecting) s.once('connect', go);
      else go();
    });
  });
/** Only reads go through here, so a lost connection is tried a second time. */
export const send: Transport = (a) => once(a).catch((e: unknown) => (e instanceof Refused ? Promise.reject(e) : once(a)));

type Kept = { etag: string; body: string; headers: Answer['headers'] };
export type Rate = { remaining: number; limit: number; reset_at: number };
/** A lock of the kernel, on this machine and outside every home (homes are copied). It ends with the process that has it. */
export class OnlyOne {
  private server: Server | undefined;
  constructor(private readonly name: string) {}
  take(): Promise<boolean> {
    if (this.server) return Promise.resolve(true);
    return new Promise((resolve) => {
      const s = createServer((c) => c.destroy()).unref();
      s.once('error', () => resolve(false));
      s.listen(`\0${this.name}`, () => ((this.server = s), resolve(true)));
    });
  }
  close(): void {
    this.server?.close();
    this.server = undefined;
  }
}

type Spent = { n: number; free: number; refused: number };
type SourceOptions = {
  auth?: () => Promise<Record<string, string>>;
  /** Our own limit, in requests or points. */
  per_hour?: number;
  /** Of the server's limit, left for everybody else with this login. */
  keep?: number;
  /** The lock and the spent hour that all readers of this machine share. For a stand-in on this machine neither counts. */
  shared?: { only: OnlyOne; file: string };
  send?: Transport;
  now?: () => number;
};
/** One service: its login, its patience, and what it was asked in the last hour. */
export class Source {
  private readonly kept = new Map<string, Kept>();
  private cool = { until: 0, step: 30_000 };
  /** By minute. */
  private spent: Record<string, Spent> = {};
  rate: (Rate & { at: number }) | undefined;

  private real = false;

  constructor(private readonly o: SourceOptions = {}) {}

  /** Asked with the address that was really reached: only the server itself takes the lock, and only its answers spend. */
  readonly gate = async (address: string): Promise<void> => {
    const { shared } = this.o;
    if (!shared || /^(127\.|::1$|::ffff:127\.)/.test(address)) return;
    if (!(await shared.only.take())) this.refuse('other_reader');
    if (this.real) return;
    this.real = true;
    try {
      const before = JSON.parse(readFileSync(shared.file, 'utf8')) as typeof this.spent;
      this.spent = { ...before, ...this.spent };
    } catch {
      // the first start on this machine
    }
    if (this.used().n >= (this.o.per_hour ?? Infinity)) this.refuse('budget');
  };

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** The last hour: what counted, what was free because nothing had changed, and what we did not ask. */
  used(): Spent {
    const old = this.now() / 60_000 - 60;
    for (const m of Object.keys(this.spent)) if (Number(m) < old) delete this.spent[m];
    return Object.values(this.spent).reduce((a, b) => ({ n: a.n + b.n, free: a.free + b.free, refused: a.refused + b.refused }), { n: 0, free: 0, refused: 0 });
  }
  private note(k: keyof Spent, n = 1): void {
    const m = (this.spent[Math.floor(this.now() / 60_000)] ??= { n: 0, free: 0, refused: 0 });
    m[k] += n;
    if (this.o.shared && this.real && k === 'n') writeFileSync(this.o.shared.file, JSON.stringify(this.spent));
  }
  /** An answer that cost more than one, as GraphQL counts. */
  cost(points: number): void {
    this.note('n', points - 1);
  }
  /** The server said in its answer that there is nothing left. */
  pause(ms: number): void {
    this.cool.until = Math.max(this.cool.until, this.now() + ms);
  }

  private refuse(code: string): never {
    this.note('refused');
    throw new Refused(code);
  }

  async get(a: Ask): Promise<Answer> {
    if (this.now() < this.cool.until) this.refuse('cooling');
    if (this.used().n >= (this.o.per_hour ?? Infinity)) this.refuse('budget');
    if (this.rate && this.rate.reset_at > this.now() && this.rate.remaining < (this.o.keep ?? 0)) this.refuse('budget');
    const old = a.body === undefined ? this.kept.get(a.url) : undefined;
    const r = await (this.o.send ?? send)({ ...a, ...(this.o.shared ? { gate: this.gate } : {}), headers: { ...a.headers, ...(await this.o.auth?.()), ...(old ? { 'if-none-match': old.etag } : {}) } });
    this.note(r.status === 304 ? 'free' : 'n');
    this.limits(r);
    if (r.status === 304 && old) return { status: 200, headers: old.headers, body: old.body, same: true };
    if (r.status >= 400) throw new Refused(`http_${r.status}`, r.status);
    if (r.headers.etag && a.body === undefined) {
      this.kept.delete(a.url);
      this.kept.set(a.url, { etag: r.headers.etag, body: r.body, headers: r.headers });
      if (this.kept.size > 300) this.kept.delete(this.kept.keys().next().value as string);
    }
    return r;
  }

  async json<T>(a: Ask): Promise<T> {
    try {
      return JSON.parse((await this.get(a)).body) as T;
    } catch (e) {
      throw e instanceof SyntaxError ? new Refused('bad_answer') : e;
    }
  }

  private limits({ status, headers: h }: Answer): void {
    const [remaining, limit, reset] = ['remaining', 'limit', 'reset'].map((k) => Number(h[`x-ratelimit-${k}`] ?? NaN)) as [number, number, number];
    if (Number.isFinite(remaining + limit + reset)) this.rate = { remaining, limit, reset_at: reset * 1000, at: this.now() };
    if (status < 400) this.cool = { until: 0, step: 30_000 };
    const retry = Number(h['retry-after'] ?? 0);
    // a plain 403 is about rights, not about pace
    // GraphQL says it with a 200, so nothing left counts whatever the status
    if (status !== 429 && remaining !== 0 && !(status === 403 && retry > 0)) return;
    const step = Math.min(this.cool.step * 2, 900_000);
    this.cool = { step, until: this.now() + Math.max(step, retry * 1000, remaining === 0 && retry === 0 ? reset * 1000 - this.now() : 0) };
  }
}

/** When the certificate of a host ends. Nothing is sent after the handshake. */
export function certEnd(host: string, port = 443): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port, servername: host }, () => {
      off();
      const end = sock.getPeerCertificate().valid_to;
      sock.end();
      if (end) resolve(new Date(end).toISOString());
      else reject(new Refused('no_certificate'));
    });
    const off = loop.limit(20_000, () => sock.destroy(new Error('no answer in time')));
    sock.on('error', (e) => {
      off();
      reject(new NoAnswer((e as NodeJS.ErrnoException).code ?? e.message));
    });
  });
}
