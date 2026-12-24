// Entry of the `tiller` command. Everything but `up` runs on plain Node and loads only what it needs: a hook asks before
// every turn end, and a session waits for hours beside `inbox wait`. A command writes nothing by itself: it asks the
// running Tiller, or reads the small files that one leaves beside its log.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedRepo, shownName, type Project } from './contract/projects.ts';
import type { Shapes } from './contract/shapes.ts';
import { cmdCard, cmdGoal, textOf } from './front/cli-card.ts';
import { cmdDecision } from './front/cli-decision.ts';
import { command, factory, flags, GONE, helpText, NoAnswer, only, Refused, send, Usage, type Call } from './front/cli-words.ts';
import { alive, factoriesOf, factoryOf, isLive, LIVE_FLAG, pageLang, readJson, readServing, tillerHome, tillerLine, UI_DIR, writeWhole, type Factory } from './front/home.ts';
import { INBOX_FILE, rowLines, type InboxFile } from './front/rows.ts';
import { SNAPSHOT_FILE, STATUS_FILE, statusText, stopGate, type GateFile, type StatusFile } from './front/snapshots.ts';

const VERSION = '0.1.0';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const text = (c: Call, name: string): string => {
  const v = c.opt[name];
  if (typeof v !== 'string' || !v.trim()) throw new Usage(`--${name} TEXT is required`);
  return v;
};
const lang = (c: Call): 'zh' | 'en' => {
  if (c.opt.lang !== undefined && c.opt.lang !== 'zh' && c.opt.lang !== 'en') throw new Usage('--lang is zh or en');
  return (c.opt.lang as 'zh' | 'en' | undefined) ?? pageLang(c.home);
};
async function view<K extends keyof Shapes>(c: Call, name: K | 'cockpit'): Promise<Record<string, unknown>> {
  const r = await send(c.home, `views/${name}`);
  if (r.status !== 200) throw new Refused(`Tiller gave no view (${r.status})`);
  return r.body;
}

type Run = (c: Call) => Promise<number>;
const COMMANDS: Record<string, { /** Refused on the live home without the flag. */ writes: boolean | ((pos: string[]) => boolean); run: Run }> = {
  up: { writes: true, run: async (c) => (await import('./up.ts')).up(c, VERSION) },
  card: { writes: true, run: (c) => cmdCard(c) },
  goal: { writes: true, run: cmdGoal },
  decision: { writes: (pos) => pos[0] === 'add' || pos[0] === 'link', run: cmdDecision },
  status: {
    writes: false,
    run: async (c) => {
      if (only(c.opt, ['lang', 'full'])) throw new Usage('usage: tiller status [CARD | PR | COMMIT] [--lang zh|en]   e.g. tiller status, tiller status REQ-1, tiller status #12, tiller status 1a2b3c4');
      const f = factory(c);
      if (c.pos.length) {
        const r = await send(c.home, `where?${new URLSearchParams({ of: c.pos.join(' '), lang: lang(c) })}`, undefined, 5000);
        if (r.status !== 200) throw new Refused(String(r.body.error ?? r.status));
        return (c.log(String(r.body.text)), r.body.known ? 0 : 1);
      }
      const s = readJson<StatusFile>(join(f.dir, STATUS_FILE));
      if (s?.v !== 1) throw new Refused(`no state beside the log of ${f.name}: start it with tiller up`);
      return (c.log(statusText(s, alive(readServing(c.home)), lang(c), Date.now())), 0);
    },
  },
  'stop-gate': {
    writes: false,
    // it never traps a session: what it cannot judge is allowed, and it says why
    run: async (c) => {
      const f = factoryOf(c.home, c.opt.factory);
      const s = typeof f === 'string' ? undefined : readJson<GateFile>(join(f.dir, SNAPSHOT_FILE));
      const n = Number(c.opt.ceiling);
      const out = s?.v === 1 ? stopGate(s, Date.now(), Number.isInteger(n) && n >= 0 ? n : undefined) : { allow: true, reasons: [], error: typeof f === 'string' ? f : 'no state beside the log: start `tiller up`' };
      if ('error' in out) c.err(`stop-gate could not judge, the turn may end: ${out.error}`);
      return (c.log(JSON.stringify(out)), 0);
    },
  },
  inbox: { writes: (pos) => pos[0] === 'done' || pos[0] === 'reply', run: inbox },
  ack: {
    writes: true,
    run: async (c) => {
      if (!c.pos[0]) throw new Usage('usage: tiller ack ALERT --note TEXT --eta 30m');
      const r = await command(c, 'alerts/ack', { id: c.pos[0], note: text(c, 'note'), eta: text(c, 'eta') });
      return (c.log(`acknowledged ${c.pos[0]}, eta ${String(r.eta)}`), 0);
    },
  },
  wait: {
    writes: true,
    run: async (c) => {
      const [action, item] = c.pos;
      if ((action !== 'set' && action !== 'clear') || !item) throw new Usage('usage: tiller wait set ITEM --on time:ISO|pr:N|ci:ID|deploy:SHA|deploy-prod:SHA [--check-at ISO] [--note TEXT]   |   tiller wait clear ITEM [--note TEXT]');
      const r = await command(c, 'drive/wait', { item, action, on: c.opt.on, ...(c.opt['check-at'] ? { check_at: c.opt['check-at'] } : {}), ...(c.opt.note ? { note: c.opt.note } : {}) });
      return (c.log(action === 'set' ? `${item} waits on ${String(c.opt.on)}, next check ${String(r.check_at)}` : `${item} wait cleared`), 0);
    },
  },
  link: {
    writes: true,
    run: async (c) => {
      const { kind, item: to, unlink, exclude, include } = c.opt;
      const item = to ?? unlink;
      const out = exclude === true || include === true;
      if (!['session', 'branch', 'pr'].includes(String(kind)) || (typeof item === 'string') === out) throw new Usage('usage: tiller link --kind session|branch|pr --ref R (--item K | --unlink K | --exclude | --include)');
      const ref = text(c, 'ref');
      await command(c, 'link', { kind, ref, ...(out ? { action: 'exclude', excluded: exclude === true } : { action: to ? 'link' : 'unlink', item }) });
      return (c.log(out ? `${ref} is ${exclude ? 'no ' : ''}work for this factory` : `${ref} ${to ? 'belongs' : 'does not belong'} to ${String(item)}`), 0);
    },
  },
  verify: { writes: (pos) => pos[0] !== 'check', run: verify },
  drive: { writes: (pos) => pos.length > 0, run: drive },
  coordinator: { writes: (pos) => pos.length > 1, run: coordinator },
  grant: { writes: true, run: (c) => grant(c, 'grant') },
  revoke: { writes: true, run: (c) => grant(c, 'revoke') },
  login: { writes: (pos) => pos[0] === 'end', run: login },
  readonly: { writes: false, run: readonlyCopy },
  doctor: { writes: false, run: doctor },
  factory: { writes: (pos) => pos[0] === 'create' || pos[0] === 'rename', run: async (c) => factories(c) },
  // `add` and `remove` refuse the live home themselves: their dry run changes nothing
  project: { writes: false, run: projects },
  'release-passphrase': { writes: true, run: async (c) => (await import('./jobs/passphrase.ts')).cmdReleasePassphrase(c.home, c) },
};

async function inbox(c: Call): Promise<number> {
  const [what, id] = c.pos;
  if (what === 'wait') return inboxWait(c);
  if (what === 'done' && id) {
    await command(c, 'inbox/done', { id, note: text(c, 'note') });
    return (c.log(`answered ${id}`), 0);
  }
  if (what === 'reply' && id) {
    if (!c.opt.file && process.stdin.isTTY) throw new Usage('the reply is read from standard input or from --file PATH');
    const r = await command(c, 'inbox/reply', { id, text: textOf({ 'text-file': c.opt.file ?? '-' }, 'text', () => readFileSync(0)) });
    return (c.log(`${r.again ? 'already there' : 'replied'}: ${String(r.id)}`), 0);
  }
  if (what !== undefined) throw new Usage('usage: tiller inbox wait   |   tiller inbox done ROW --note TEXT   |   tiller inbox reply ROW [--file PATH]   |   tiller inbox [--reader NAME] [--read]');
  const reader = typeof c.opt.reader === 'string' ? c.opt.reader : 'coordinator';
  const r = await send(c.home, `inbox?reader=${encodeURIComponent(reader)}`);
  const rows = (r.body.rows ?? []) as { id: string; sev: string; text: string }[];
  c.log(`${rows.length} unread for ${reader}`);
  for (const x of rows) c.log(`${x.sev}\t${x.id}\t${x.text}`);
  if (c.opt.read) await command(c, 'inbox/read', { reader });
  return 0;
}
/** Blocks until something needs the coordinator. Rows stay until they are answered: what came while nobody waited is there. 3: nobody writes rows any more. */
async function inboxWait(c: Call): Promise<number> {
  const f = factory(c);
  const line = tillerLine(c.home, f.name);
  for (let gone = 0; ; await sleep(5000)) {
    const box = readJson<InboxFile>(join(f.dir, INBOX_FILE));
    if (box?.v === 1 && box.rows.length) {
      c.log(`${box.rows.length} thing(s) need the coordinator (${f.name})`);
      for (const l of rowLines(box.rows.slice(0, 20), line)) c.log(l);
      if (box.rows.length > 20) c.log(`${box.rows.length - 20} more: answer these first, then wait again`);
      c.log('Nothing is lost while nobody waits: the next `tiller inbox wait` shows what is new and what is still unanswered.');
      return 0;
    }
    if (box && alive(readServing(c.home))) gone = 0;
    else if ((gone ||= Date.now()) < Date.now() - 10 * 60_000) return (c.log(`No news can come: Tiller has not run for 10 minutes. Look with: ${line(['doctor'])}`), 3);
  }
}

async function verify(c: Call): Promise<number> {
  const [action, item] = c.pos;
  if (action === 'check' || action === 'pass') {
    // it runs the clauses itself and reads its own words
    const own = new Set(['--factory', `--${LIVE_FLAG}`]);
    const argv = process.argv.slice(2);
    process.argv = [...process.argv.slice(0, 2), ...argv.filter((a, i) => !own.has(a) && argv[i - 1] !== '--factory')];
    await import('./effects/verify-cli.ts');
    return Number(process.exitCode ?? 0);
  }
  if ((action !== 'script' && action !== 'skip') || !item) throw new Usage("usage: tiller verify check|pass|script|skip ITEM ... (tiller help verify)");
  const r = await command(c, `verify/${action}`, { item, cwd: process.cwd(), ...(action === 'skip' ? { reason: text(c, 'reason') } : {}) });
  return (c.log(String(r.text ?? `${item}: ${action} is written down`)), 0);
}

async function drive(c: Call): Promise<number> {
  const [what, arg, more] = c.pos;
  const cmd =
    what === undefined ? undefined
    : (what === 'on' || what === 'off') && !arg ? ['mode', { mode: what === 'on' ? 'drive' : 'observe' }] as const
    : what === 'ceiling' && /^\d+$/.test(arg ?? '') && !more ? ['ceiling', { workers: Number(arg) }] as const
    : what === 'login' && (arg === 'on' || arg === 'off') && !more ? ['login', { tool: c.opt.tool ?? 'claude-code', subscription: arg === 'on' }] as const
    : what === 'stop' && arg && !more ? ['cancel', { item: arg }] as const
    : null;
  if (cmd === null) throw new Usage('usage: tiller drive [on|off]   |   tiller drive ceiling N   |   tiller drive stop ITEM   |   tiller drive login on|off [--tool claude-code]');
  if (cmd) {
    const r = await command(c, `drive/${cmd[0]}`, cmd[1]);
    if (what === 'stop') c.log(`${arg}: its worker was told to stop (${String(r.status ?? '')})`);
  }
  const meta = (await view(c, 'meta')) as Shapes['meta'];
  const d = (await view(c, 'cockpit')).dispatch as NonNullable<Shapes['cockpit.dispatch']> | undefined;
  c.log(`dispatch ${meta.mode === 'drive' ? 'on' : 'off'} (${meta.effects}), ceiling ${meta.drive?.ceiling ?? '?'}, running ${d?.running ?? '?'}, free ${d?.free_benches ?? meta.drive?.free_slots ?? '?'}`);
  for (const w of d?.why?.causes ?? []) c.log(`nothing starts: ${w.code}${w.items.length ? ` (${w.items.slice(0, 10).join(', ')})` : ''}${w.setting ? `, ${w.setting}` : ''}`);
  for (const b of d?.blocks ?? []) c.log(`held: ${b.kind}${b.reading === undefined ? '' : ` ${b.reading} (limit ${b.limit})`}`);
  return 0;
}

async function coordinator(c: Call): Promise<number> {
  const [what, name] = c.pos;
  if (what !== undefined && what !== 'model') throw new Usage('usage: tiller coordinator   |   tiller coordinator model NAME');
  if (name) {
    const r = await command(c, 'drive/coordinator_model', { model: name });
    return (c.log(`the next wake uses ${String(r.model)}; a turn that runs ends with the model it began with`), 0);
  }
  const w = ((await view(c, 'talk')) as Shapes['talk']).wakes;
  if (!w) return (c.log('no coordinator section in settings.json (docs/coordinator.md)'), 0);
  const { today: t } = w;
  const n = (x: number): string => x.toLocaleString('en-US');
  c.log(`coordinator: ${w.state}, model of the next wake: ${w.model ?? 'not set'} (${w.models.join(', ')})`);
  for (const r of w.running) c.log(`runs now: ${r.id} on ${r.model}`);
  c.log(`woken today: ${t.n} of ${t.cap}, ${t.urgent} urgent${t.reasons.length ? `; ${t.reasons.map((r) => `${r.reason} ${r.n}`).join(', ')}` : ''}`);
  c.log(`tokens today: ${n(t.tokens.read)} read (${n(t.tokens.cached)} from the cache), ${n(t.tokens.written)} written${t.tokens.missing ? `; ${t.tokens.missing} turn(s) not known` : ''}`);
  c.log(`waiting: ${w.waiting.n}${w.waiting.at ? `, next wake ${w.waiting.at} at the latest` : ''}`);
  if (w.held) c.log(`held back: ${w.held.detail}`);
  return 0;
}

async function grant(c: Call, action: 'grant' | 'revoke'): Promise<number> {
  const r = await command(c, 'grant', { action, user: text(c, 'user'), right: text(c, 'right') });
  return (c.log(r.changed ? `${action === 'grant' ? 'given' : 'taken'}: ${text(c, 'right')}` : 'already so, nothing changed'), 0);
}

type Browsers = { browsers?: { made: number; used: number; trusted?: boolean; yours?: boolean }[];last_login?: number; url?: string; ended?: number };
/** Opens the person's own browser, signed in. The link is never printed and is on no command line: an assistant can run this for a person who has only the chat. */
async function login(c: Call): Promise<number> {
  const action = c.pos[0] ?? 'open';
  if (c.pos.length > 1 || !['open', 'list', 'end'].includes(action)) throw new Usage('usage: tiller login   |   tiller login list   |   tiller login end');
  const up = alive(readServing(c.home));
  const ask = async (name: string, post = false): Promise<Browsers> => (await send(c.home, name, post ? {} : undefined, 30_000)).body as Browsers;
  const { forgetBrowsers, readBrowsers } = await import('./front/login.ts');
  if (action === 'list') {
    // the running one says `yours`, the file says `trusted`
    const all: NonNullable<Browsers['browsers']> = up ? ((await ask('browsers')).browsers ?? []) : readBrowsers(c.home);
    const when = (t: number): string => new Date(t).toLocaleString('sv-SE').slice(0, 16);
    c.log(all.length ? `${all.length} browser(s) signed in` : 'no browser is signed in');
    for (const b of all.toSorted((x, y) => y.used - x.used)) c.log(`  since ${when(b.made)}, last used ${when(b.used)}${(b.yours ?? b.trusted) === false ? ', not counted as yours' : ''}`);
    return 0;
  }
  if (action === 'end') {
    if (!up) return (forgetBrowsers(c.home), c.log('signed out every browser'), 0);
    const r = await ask('browsers/end', true);
    if (r.ended === undefined) return (c.log('signed out now, but that could not be stored: it does not outlast a restart. Look at the disk, then try again'), 1);
    return (c.log(`signed out ${r.ended} browser(s)`), 0);
  }
  const { url } = await ask('login-url', true);
  if (!url) return (c.log('Tiller does not answer: it is starting or busy. Try again in a minute'), 1);
  const before = (await ask('browsers')).last_login ?? 0;
  const why = await (await import('./effects/browser.ts')).openBrowser(url);
  if (why) return (c.log(`could not open a browser here (${why})`), 1);
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(300)) {
    if (((await ask('browsers').catch(() => ({}) as Browsers)).last_login ?? 0) > before) return (c.log('signed in: the page is open in your browser'), 0);
  }
  return (c.log('the browser was asked to open the page and has not arrived. Look at it, or run this again'), 1);
}

async function readonlyCopy(c: Call): Promise<number> {
  if (c.pos[0] === 'token') {
    const file = join(c.home, 'readonly.token');
    if (c.opt.rotate !== undefined || !existsSync(file)) writeWhole(file, `${randomBytes(24).toString('base64url')}\n`, 0o600);
    return (c.log(readFileSync(file, 'utf8').trim()), 0);
  }
  if (c.pos[0] !== 'snapshot' || typeof c.opt.to !== 'string') throw new Usage('usage: tiller readonly token [--rotate]   |   tiller readonly snapshot --to FILE [--lang zh|en]');
  const page = join(UI_DIR, 'phone.js');
  if (!existsSync(page)) throw new Refused('the page is not built: pnpm --filter @tiller/ui build');
  // the timer that sends the page runs twice a minute: who takes longer gives no page this time
  const r = await send(c.home, 'views/ro', undefined, 25_000);
  if (r.status !== 200 || !r.body.at) throw new Refused(`Tiller gave no view (${r.status})`);
  const { renderPhone } = (await import(pathToFileURL(page).href)) as { renderPhone: (v: unknown, lang: string) => string | Promise<string> };
  writeWhole(c.opt.to, await renderPhone(r.body, lang(c)), 0o600);
  return 0;
}

async function doctor(c: Call): Promise<number> {
  const found = (name: string): string | undefined => (process.env.PATH ?? '').split(delimiter).map((d) => join(d, name)).find((p) => existsSync(p));
  const missing = ['git', 'gh', 'systemd-run', 'claude', 'pnpm'].filter((n) => !found(n));
  for (const n of ['node', 'git', 'gh', 'systemd-run', 'claude', 'pnpm', 'docker']) c.log(`${found(n) ? 'ok' : '--'}  ${n}  ${found(n) ?? 'not on PATH'}`);
  const st = readServing(c.home);
  if (!alive(st)) return (c.log(`--  no Tiller runs on ${c.home}`), missing.length ? 1 : 0);
  const h = await fetch(`http://127.0.0.1:${st.port}/api/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json() as Promise<{ last_tick?: string; core?: { silent_ms: number; ready: boolean } }>, () => undefined);
  const age = h?.last_tick ? Math.round((Date.now() - Date.parse(h.last_tick)) / 1000) : undefined;
  const good = age !== undefined && age < 180 && h?.core?.ready === true;
  c.log(`${good ? 'ok' : '!!'}  Tiller (pid ${st.pid}) on port ${st.port}: ${age === undefined ? 'no answer' : `last_tick ${age}s ago${h?.core?.ready ? '' : ', still starting'}`}`);
  return good && !missing.length ? 0 : 1;
}

function factories(c: Call): number {
  if (c.pos[0] === 'list') {
    for (const f of factoriesOf(c.home)) c.log(`${f.id}  ${f.name}  ${f.dir}`);
    return 0;
  }
  if (c.pos[0] === 'rename') return rename(c);
  if (c.pos[0] !== 'create') throw new Usage('usage: tiller factory create --name NAME [--id ID]   |   tiller factory rename FACTORY --to NAME   |   tiller factory list');
  const name = text(c, 'name');
  const id = typeof c.opt.id === 'string' && /^[\w-]+$/.test(c.opt.id) ? c.opt.id : randomBytes(8).toString('hex');
  const dir = join(c.home, 'factories', id);
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, 'settings.json'))) throw new Refused(`${dir} is there already`);
  writeWhole(join(dir, 'settings.json'), `${JSON.stringify({ factory: name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, drive: { mode: 'observe', ceiling: 0, min_mem_gb: 4, min_disk_gb: 40 }, repos: [], tools: [], work: {}, outside: {}, front: {} }, null, 2)}\n`);
  return (c.log(`created factory ${name} (${id}): fill in ${join(dir, 'settings.json')}`), 0);
}

const NAME = /^[^@,\s]([^@,]{0,38}[^@,\s])?$/;
type SettingsText = { factory: string; name?: string; repos?: { id: string; aliases?: string[] }[]; projects?: Project[] };
const settingsOf = (f: Factory): SettingsText => JSON.parse(readFileSync(join(f.dir, 'settings.json'), 'utf8')) as SettingsText;
/** A running Tiller reads it again within seconds. */
const writeSettings = (f: Factory, s: SettingsText): void => writeWhole(join(f.dir, 'settings.json'), `${JSON.stringify(s, null, 2)}\n`);

/** The name people see. The word it was made with stays in the facts and goes on working in every `--factory`. */
function rename(c: Call): number {
  const f = factoryOf(c.home, c.pos[1]);
  if (typeof f === 'string' || !c.pos[1]) throw new Refused(typeof f === 'string' ? f : 'usage: tiller factory rename FACTORY --to NAME');
  const to = text(c, 'to').trim();
  if (!NAME.test(to)) throw new Usage('a name has up to 40 characters, and no @ or comma');
  const taken = factoriesOf(c.home).find((x) => x.id !== f.id && [x.id, x.name, x.key].includes(to));
  if (taken) throw new Refused(`${to} is a word of the factory ${taken.name} (${taken.id}) already`);
  const s = settingsOf(f);
  if (s.projects?.some((p) => p.name === to)) throw new Refused(`${to} is a project of this factory already`);
  if (to === s.factory) delete s.name;
  else s.name = to;
  writeSettings(f, s);
  return (c.log(`${f.name} is now ${to}. Back: tiller factory rename ${f.id} --to ${f.name}`), 0);
}

async function projects(c: Call): Promise<number> {
  const usage = 'usage: tiller project list   |   tiller project add NAME --repo REPO[,REPO] [--dry-run]   |   tiller project remove NAME [--dry-run]';
  const [what, name] = c.pos;
  const f = factory(c);
  const s = settingsOf(f);
  const all = s.projects ?? [];
  if (what === 'list') {
    c.log(`${shownName(s)}  every card no other project names`);
    for (const p of all) c.log(`${p.name}  ${p.repos.join(', ')}`);
    return 0;
  }
  if ((what !== 'add' && what !== 'remove') || !name) throw new Usage(usage);
  const dry = c.opt['dry-run'] !== undefined;
  const had = all.find((p) => p.name === name);
  if (what === 'remove' && !had) throw new Refused(`no project "${name}"`);
  const repos = what === 'add' ? text(c, 'repo').split(',').map((r) => r.trim()).filter(Boolean) : (had as Project).repos;
  if (what === 'add') {
    if (!NAME.test(name) || name === shownName(s)) throw new Usage(`a project needs a name of its own, up to 40 characters, no @ or comma; ${shownName(s)} is the first one's`);
    const unknown = repos.find((w) => !s.repos?.some((r) => r.id === w || r.aliases?.includes(w)));
    if (unknown !== undefined) throw new Refused(`no repository "${unknown}" in settings.json`);
    const twice = sharedRepo([...all.filter((p) => p.name !== name), { name, repos }], s.repos ?? []);
    if (twice) throw new Refused(twice);
  }
  if (!dry && isLive(c.home) && c.opt[LIVE_FLAG] === undefined) throw new Refused(`refusing to change the live home ${c.home}. Look with --dry-run, or pass --${LIVE_FLAG}.`);
  // which cards it is about, asked of the running Tiller; without one the change is made all the same
  const plan = alive(readServing(c.home)) ? await send(c.home, `project/plan?${new URLSearchParams({ factory: f.id, name, repos: repos.join(',') })}`) : undefined;
  if (plan && plan.status !== 200) throw new Refused(String(plan.body.error ?? plan.status));
  if (!plan && dry) throw new Refused('a dry run asks the running Tiller which cards it is about: start it with tiller up');
  if (plan) {
    const cards = plan.body.cards as { card: string; open: boolean; project: string }[];
    const mine = cards.filter((x) => x.project === name);
    c.log(`${mine.length} of ${cards.length} cards, ${mine.filter((x) => x.open).length} open, ${what === 'add' ? `go to ${name}` : `go back from ${name} to ${shownName(s)}`}; their numbers stay`);
    if (mine.length) c.log(mine.map((x) => x.card).join(' '));
  }
  if (dry) return (c.log('dry run: nothing changed'), 0);
  const next = [...all.filter((p) => p.name !== name), ...(what === 'add' ? [{ name, repos }] : [])];
  if (next.length) s.projects = next;
  else delete s.projects;
  writeSettings(f, s);
  return (c.log(what === 'add' ? `added ${name}. Back: tiller project remove ${name}` : `removed ${name}. Back: tiller project add ${name} --repo ${repos.join(',')}`), 0);
}

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  const { pos, opt } = flags(rest);
  const c: Call = { home: tillerHome(), pos, opt, log: (s) => console.log(s), err: (s) => console.error(s) };
  if (name === '--version' || name === '-v') return (c.log(VERSION), 0);
  if (name === undefined || ['help', '--help', '-h'].includes(name)) return (c.log(helpText(VERSION, pos[0])), 0);
  if (Object.hasOwn(GONE, name)) return (c.err(`tiller ${name} is no more: ${GONE[name]}`), 2);
  const cmd = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!cmd) return (c.err(`unknown command: ${name}\n\n${helpText(VERSION)}`), 2);
  // before anything is read, opened or started
  if (rest.includes('--help') || rest.includes('-h')) return (c.log(helpText(VERSION, name === 'revoke' ? 'grant' : name)), 0);
  if ((typeof cmd.writes === 'function' ? cmd.writes(pos) : cmd.writes) && isLive(c.home) && opt[LIVE_FLAG] === undefined) return (c.err(`refusing to change the live home ${c.home}. Work on a copy, or pass --${LIVE_FLAG}.`), 2);
  try {
    return await cmd.run(c);
  } catch (e) {
    if (e instanceof Usage) return (c.err(e.message), 2);
    if (e instanceof Refused || e instanceof NoAnswer) return (c.err(e.message), 1);
    throw e;
  }
}
process.exitCode = await main(process.argv.slice(2));
