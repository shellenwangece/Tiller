// The passphrase that confirms a release: a salted scrypt hash in the Tiller home, in the file and shape of the old Tiller.
// It is never stored or logged itself. Five wrong ones within 15 minutes lock the check for 15 minutes from the fifth;
// while it is locked the right one is refused too. The tries stand in a file, so a restart lifts no lock.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pass: string, salt: Buffer, length: number, o: Params) => Promise<Buffer>;
type Params = { N: number; r: number; p: number };
const PARAMS: Params = { N: 16384, r: 8, p: 1 };
const MAX_WRONG = 5;
const WINDOW_MS = 15 * 60_000;
const MIN_LENGTH = 8;

type Check = { ok: true } | { ok: false; reason: 'not_set' } | { ok: false; reason: 'wrong'; left: number } | { ok: false; reason: 'locked'; until: string };

export class Passphrase {
  private readonly file: string;
  private readonly tries: string;
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {
    this.file = join(dir, 'release-passphrase.json');
    this.tries = join(dir, 'release-passphrase.tries.json');
  }

  isSet(): boolean {
    return existsSync(this.file);
  }

  async set(pass: string): Promise<void> {
    if (pass.length < MIN_LENGTH) throw new Error(`the passphrase needs at least ${MIN_LENGTH} characters`);
    const salt = randomBytes(16);
    const hash = await scrypt(pass, salt, 32, PARAMS);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify({ v: 1, salt: salt.toString('hex'), hash: hash.toString('hex'), ...PARAMS }), { mode: 0o600 });
    chmodSync(this.file, 0o600);
    writeFileSync(this.tries, '[]', { mode: 0o600 });
  }

  /** The wrong ones that still count. A file that cannot be read locks: it may hold five. */
  private wrong(): number[] {
    if (!existsSync(this.tries)) return [];
    try {
      const all = JSON.parse(readFileSync(this.tries, 'utf8')) as number[];
      return all.filter((t) => this.now() - t < WINDOW_MS);
    } catch {
      return Array.from({ length: MAX_WRONG }, () => this.now());
    }
  }
  lockedUntil(): string | undefined {
    const fifth = this.wrong()[MAX_WRONG - 1];
    return fifth === undefined ? undefined : new Date(fifth + WINDOW_MS).toISOString();
  }

  async check(pass: string): Promise<Check> {
    if (!this.isSet()) return { ok: false, reason: 'not_set' };
    const until = this.lockedUntil();
    if (until) return { ok: false, reason: 'locked', until };
    const s = JSON.parse(readFileSync(this.file, 'utf8')) as Params & { salt: string; hash: string };
    // counted before it is looked at, so that many at the same time are no way round the lock
    const before = this.wrong();
    writeFileSync(this.tries, JSON.stringify([...before, this.now()]), { mode: 0o600 });
    const want = Buffer.from(s.hash, 'hex');
    const got = await scrypt(pass, Buffer.from(s.salt, 'hex'), want.length, { N: s.N, r: s.r, p: s.p });
    if (timingSafeEqual(got, want)) {
      writeFileSync(this.tries, '[]', { mode: 0o600 });
      return { ok: true };
    }
    const locked = this.lockedUntil();
    return locked ? { ok: false, reason: 'locked', until: locked } : { ok: false, reason: 'wrong', left: MAX_WRONG - before.length - 1 };
  }
}

/** Two lines from the terminal, not shown while they are typed, or from a pipe. */
async function twoLines(input: NodeJS.ReadableStream, tty: boolean): Promise<string[]> {
  const out = new Writable({ write: (_, __, done) => done() });
  const rl = createInterface({ input, output: out, terminal: tty });
  const lines: string[] = [];
  const say = (text: string): void => void (tty && process.stderr.write(text));
  say('new release passphrase: ');
  for await (const line of rl) {
    lines.push(line);
    say(lines.length < 2 ? '\nagain: ' : '\n');
    if (lines.length === 2) break;
  }
  rl.close();
  return lines;
}

/** `tiller release-passphrase` */
export async function cmdReleasePassphrase(home: string, o: { stdin?: NodeJS.ReadableStream; log: (s: string) => void; err: (s: string) => void }): Promise<number> {
  const [a, b] = await twoLines(o.stdin ?? process.stdin, o.stdin === undefined && process.stdin.isTTY === true);
  if (a === undefined || a !== b) return (o.err('two equal lines are needed; nothing changed'), 2);
  try {
    await new Passphrase(home).set(a);
  } catch (e) {
    return (o.err((e as Error).message), 2);
  }
  o.log('release passphrase set');
  return 0;
}
