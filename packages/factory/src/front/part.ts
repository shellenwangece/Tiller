// The part `front`: the questions, the chat, the cards as a person changes them, the coordinator's inbox and its turns, the
// small files for scripts, the phone's copy, and the new versions of Tiller itself.
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Shown } from '@tiller/protocol';
import { standsOf } from '../state/buckets.ts';
import { boardOf, ceilingOf, modeOf } from '../state/decide.ts';
import { Cards, facesOf } from '../state/cards.ts';
import type { Answer, Caller, Command, Env, Part } from '../contract/ports.ts';
import { extraProjects, memberOf, projectFinder, projectNames, shownName } from '../contract/projects.ts';
import type { Shapes } from '../contract/shapes.ts';
import { Beat } from '../effects/beat.ts';
import { run } from '../effects/run.ts';
import { Turns } from '../effects/turn.ts';
import { systemd } from '../effects/units.ts';
import { LATE, SelfUpdate } from '../effects/update.ts';
import { lookOnly } from '../effects/withheld.ts';
import { settleAnswers } from './answers.ts';
import { cardCommands, isText, listOf, no, ok, waitsThatEnd, type Body } from './cards.ts';
import { Files, whereIs } from './files.ts';
import { pageLang, setPageLang, tillerLine, type Factory } from './home.ts';
import { roView, type Known } from './phone.ts';
import { questionPart, releaseIsYours, type Asked } from './questions.ts';
import { grant } from './rights.ts';
import { rulingCommands, rulingsView } from './rulings.ts';
import { talkCommands, talkView } from './talk.ts';
import { Waker } from './waker.ts';
import type { Age } from './wire.ts';

export type FrontDeps = {
  tillerHome: string;
  factory: Factory;
  /** What another part shows, as the page has it; of one project when one is named. */
  look: <K extends keyof Shapes>(key: K, project?: string) => Shapes[K];
  /** A command of another part. */
  ask: (name: string, body: Body, who: Caller) => Promise<Answer>;
  age: () => { ui: Age; code: Age };
  root: string;
  /** Ends this process so that the service manager starts it again. Only the installed service has it. */
  restart?: () => void;
};

export function makeFront(env: Env, d: FrontDeps): Part {
  const { log, clock, effects, settings } = env;
  const setting = (ref: string): unknown => log.latest('setting', { ref })?.data.value;
  const mode = (): string => modeOf(log, settings);
  const ceiling = (): number => ceilingOf(log, settings);
  const live = (): boolean => effects.mode === 'live';
  const now = (): string => clock.now();

  // scripts outside read these files: they keep the word the factory was made with
  // the lists as they are now, not as the page last got them: a file is written right after what changed
  const places = new Cards(env);
  const holders = (): Map<string, Shown> => new Map([...standsOf(places)].map(([key, b]) => [key, b.list]));
  const files = new Files({ log, settings, now, dir: d.factory.dir, factory: d.factory.key ?? d.factory.name, look: d.look, holders, mode, ceiling, forSession: (rows) => waker.forSession(rows), board: () => boardOf(env) });
  const q = questionPart({ log, clock, effects, asked: env.questions as Asked, factory: () => shownName(settings), releasable: () => releaseIsYours(d.look('cockpit.release_pipeline'), d.look('cockpit.release_journey')) });
  const waker = new Waker({ log, clock, settings, effects, turns: new Turns(join(d.factory.dir, 'coordinator'), d.tillerHome, systemd(live() ? run : lookOnly(run))), line: (args) => tillerLine(d.tillerHome, shownName(settings))(args) });
  const beatUrl = live() && d.restart ? process.env.TILLER_HEARTBEAT_URL : undefined;
  const beat = new Beat(beatUrl);
  const updater = new SelfUpdate(d.root, join(d.factory.dir, 'self-update'));

  /** The new card's writer is told at once whether a script will accept it. */
  const outlook = async (card: string): Promise<Body> => {
    const a = await d.ask('verify/outlook', { item: card }, { by: 'tiller', from: 'cli' }).catch(() => undefined);
    const script = (a?.body as Body | undefined)?.script;
    return script ? { script } : {};
  };
  const cards = cardCommands({ log, clock, settings, attempts: env.attempts, live, mode, outlook });

  /** The switch at the top: what waits for the person in each project that the page does not show. `here` none: all of them are shown. */
  function switcher(here?: string): Pick<Shapes['meta'], 'projects'> {
    const names = projectNames(settings);
    if (!names.length) return {};
    const find = projectFinder(log, settings);
    const waiting = q.needsYou().map((r) => find(r.item ?? ''));
    return { projects: names.map((name) => ({ name, here: name === here, yours: waiting.filter((w) => w === name).length })) };
  }

  function meta(): Shapes['meta'] {
    const { panel, probes, monitors } = settings.front as { panel?: string; probes?: { env: string; label?: string }[]; monitors?: string[] };
    const tool = settings.tools[0];
    const repo = settings.repos[0]?.id ?? '—';
    const subscription = (id: string): boolean => setting(`login:${id}`) === true;
    return {
      factory: { id: d.factory.id, name: shownName(settings) }, mode: mode() === 'drive' ? 'drive' : 'observe', effects: live() ? 'live' : 'shadow', machine: hostname(), timezone: settings.timezone,
      drive: tool ? {
        mode: mode() === 'drive' ? 'drive' : 'observe', effects: live() ? 'live' : 'shadow', tools: settings.tools.map((t) => ({ id: t.id, label: LABEL[t.id] ?? t.id, subscription: subscription(t.id) })), ceiling: ceiling(), free_slots: boardOf(env).room().free, estimate: null,
        lists: { will: [{ kind: 'worktree.create', repo }, { kind: 'session.start', tool: LABEL[tool.id] ?? tool.id, subscription: subscription(tool.id) }], will_not: [{ kind: 'release' }, { kind: 'other_repos' }] },
      } : null,
      ...(/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(panel ?? '') ? { release_panel: panel as string } : {}),
      connected: { repos: settings.repos.map((r) => ({ id: r.id, bases: [r.base] })), probes: (probes ?? []).map((p) => ({ env: p.env, label: p.label ?? p.env })), monitors: monitors ?? [] },
    } as Shapes['meta'];
  }

  function phoneView(project?: string): Shapes['ro'] {
    const known = new Map<string, Record<string, unknown>>();
    for (const f of log.all(`SELECT card, name, value FROM field WHERE name IN ('priority', 'type', 'labels', 'verify', 'reporter') AND value IS NOT NULL`)) known.set(String(f.card), { ...known.get(String(f.card)), [String(f.name)]: f.name === 'labels' ? listOf(String(f.value)) : String(f.value) });
    const look = <K extends keyof Shapes>(k: K): Shapes[K] => d.look(k, project);
    const cockpit = Object.fromEntries(PHONE_READS.map((k) => [k, look(`cockpit.${k}`)]));
    const meta = look('meta');
    return { ...roView({ meta, flow: look('flow'), cockpit, decisions: look('decisions'), agents: look('agents'), health: look('health'), services: look('services'), machines: look('machines') }, now(), known as Known), ...(meta.projects ? { projects: meta.projects } : {}) };
  }

  // ---- what of the questions is of one project ----

  const decisionsOf = (project: string): Shapes['decisions'] => {
    const find = projectFinder(log, settings);
    const mine = (x: { subject: string }): boolean => find(x.subject.startsWith('item:') ? x.subject.slice(5) : '') === project;
    const all = q.decisions();
    const open = all.open.filter(mine);
    const held = all.held?.filter(mine) ?? [];
    return { open, ...(held.length ? { held } : {}), deferred: all.deferred.filter(mine), waiting: { v: open.length, at: now() }, ...(open[0] ? { oldest_raised_at: open[0].raised_at } : {}) };
  };
  const needsOf = (project: string): NonNullable<Shapes['cockpit.needs_you']> => {
    const find = projectFinder(log, settings);
    return q.needsYou().filter((r) => find(r.item ?? '') === project);
  };
  function metaOf(project: string): Shapes['meta'] {
    const base = meta();
    if (!projectNames(settings).length) return base;
    // a new card of this page is for its repository
    const repo = extraProjects(settings).find((p) => p.name === project)?.repos[0];
    const member = memberOf(settings, project);
    const { release_panel, connected, ...rest } = base;
    return {
      ...rest, factory: { id: d.factory.id, name: project }, ...switcher(project), ...(repo ? { new_repo: repo } : {}),
      scope: { first: member.first, github: member.github, test_site: member.test_site },
      connected: { repos: connected.repos.filter((r) => member.has(r.id)), probes: member.first ? connected.probes : [], monitors: member.first ? connected.monitors : [] },
      ...(release_panel && member.production ? { release_panel } : {}),
    };
  }
  /** A decision is of the projects of its cards; one that names none is of the first. */
  function rulingsOfProject(project: string): Shapes['rulings'] {
    const find = projectFinder(log, settings);
    return { rows: rulingsView(log).rows.filter((r) => (r.cards.length ? r.cards.some((c) => find(c) === project) : find('') === project)) };
  }

  /** An effect still open after this long was cut off by a restart: it ends no more and holds no update back. */
  const STUCK_EFFECT_MS = 10 * 60_000;

  /** Only the installed service of a live home updates itself. */
  const stale = (): boolean => !!d.restart && live() && (d.age().ui === 'stale' || d.age().code === 'stale');

  /** The checkout holds a landed commit that is newer than what runs: go there. Asked every 3 s: a landed fix shows within seconds (REQ-616). */
  async function update(): Promise<void> {
    const { ui, code } = d.age();
    if (!stale()) return;
    const sha = await updater.checked();
    // a worker that is being started, a comment that is being written: not in the middle of it
    if (!sha || log.one(`SELECT 1 AS x FROM (SELECT data ->> 'phase' AS phase, max(pos) AS pos, at FROM event WHERE kind = 'effect' GROUP BY ref) WHERE phase = 'asked' AND at > ?`, new Date(Date.parse(now()) - STUCK_EFFECT_MS).toISOString())) return;
    const args = { ui: ui === 'stale', code: code === 'stale', sha };
    let r = await effects.ask('self.update', `update:${sha}`, args);
    // a disk that stood still does that to a good commit: once more
    if (r.phase === 'failed' && String(r.result.error).includes(LATE)) r = await effects.ask('self.update', `update:${sha}:again`, args);
    log.appendIfNew({ kind: 'self', ref: 'update', data: { sha, text: r.phase === 'done' ? 'done' : `failed: ${String(r.result.error)}`.slice(0, 500) } });
    if (r.phase === 'done' && r.result.restart === true) d.restart?.();
  }

  function cleanCandidate(b: Body, who: Caller): Answer {
    return q.cleanCandidate(b, (text, title, key) => {
      const by = who.by;
      log.append({ kind: 'card', card: key, data: { by }, src: `clean_candidate:${key}` }, { kind: 'field', card: key, ref: 'title', data: { value: title, by } }, { kind: 'field', card: key, ref: 'text', data: { value: text, by } });
      return key;
    });
  }
  // What the user said in chat and nobody wrote down leaves the question standing on the page, and they are asked again
  // (REQ-582, 12-24). So the coordinator cannot send the work on around an open question. The page and a worker can.
  const answerFirst = (act: Command): Command => (b, who) => {
    const open = who.from !== 'browser' && !who.token && isText(b.item) ? (env.questions as Asked).ofCard(b.item) : undefined;
    return open ? no(409, 'question_open', `${b.item} still asks the user: "${open.q.data.text}". If they answered in chat: tiller card answer ${b.item} --text 'their words' --go-on. If it no longer counts: tiller card withdraw ${b.item}`) : act(b, who);
  };
  const commands: Record<string, Command> = {
    ...cards, ...talkCommands(log, now), ...rulingCommands(log, now),
    'decisions/resolve': q.resolve, 'decisions/close_gap': q.closeGap, 'decisions/accept_change': q.acceptChange, 'decisions/clean_candidate': cleanCandidate,
    'drive/retry_item': answerFirst(cards['drive/retry_item']!),
    'drive/edit_item': (b, who) => (b.acceptance === undefined ? cards['drive/edit_item']!(b, who) : answerFirst(cards['drive/edit_item']!)(b, who)),
    'drive/ask_user': q.askUser, 'drive/withdraw_question': q.withdraw, 'drive/record_answer': q.record,
    'drive/coordinator_model': (b, who) => waker.chooseModel(b, who.by),
    lang: (b) => {
      if (b.lang !== 'zh' && b.lang !== 'en') return { status: 422, body: { error: 'lang is zh or en' } };
      setPageLang(d.tillerHome, b.lang);
      return { status: 200, body: { lang: b.lang } };
    },
    grant: (b, who) => grant(log, b, who),
    // what `tiller project add --dry-run` shows: which cards a set of repositories would take, with nothing changed
    'project/plan': (b) => {
      if (!isText(b.name) || !isText(b.repos)) return no(422, 'invalid', 'name and repos are required');
      const unknown = b.repos.split(',').find((w) => !settings.repos.some((r) => r.id === w || r.aliases.includes(w)));
      if (unknown !== undefined) return no(422, 'invalid', `no repository "${unknown}": settings.json lists ${settings.repos.map((r) => r.aliases[0] ?? r.id).join(', ')}`);
      const find = projectFinder(log, { ...settings, projects: [...extraProjects(settings).filter((p) => p.name !== b.name), { name: b.name, repos: b.repos.split(',') }] });
      const cards = log.all('SELECT card, state FROM card ORDER BY card').map((c) => ({ card: String(c.card), open: c.state !== 'done' && c.state !== 'dropped', project: find(String(c.card)) }));
      return ok({ cards });
    },
    where: (b) => (isText(b.of) ? ok(whereIs(log, b.of, b.lang === 'en' ? 'en' : b.lang === 'zh' ? 'zh' : pageLang(d.tillerHome), facesOf(places))) : no(422, 'invalid', 'of is a card, a pull request or a commit')),
  };
  // a command that fails half way leaves nothing behind, and one that wrote something is in the inbox file before its answer
  for (const [name, run] of Object.entries(commands)) {
    commands[name] = async (b, who) => {
      const seen = Number(log.one('SELECT max(seq) AS n FROM event')?.n ?? 0);
      const a = await run(b, who);
      if (Number(log.one('SELECT max(seq) AS n FROM event')?.n ?? 0) > seen) {
        try {
          files.inbox();
        } catch (e) {
          env.fault('inbox file', e);
        }
      }
      return a;
    };
  }

  const TALK = ['message', 'message_seen', 'turn', 'setting', 'question', 'answer', 'alert', 'wait', 'pull'] as const;
  return {
    name: 'front',
    commands,
    views: { meta: () => ({ ...meta(), ...switcher() }), decisions: q.decisions, 'cockpit.needs_you': q.needsYou, talk: () => talkView(log, waker.view()), rulings: () => rulingsView(log), ro: () => phoneView() },
    of: (project) => ({ meta: () => metaOf(project), decisions: () => decisionsOf(project), 'cockpit.needs_you': () => needsOf(project), rulings: () => rulingsOfProject(project), ro: () => phoneView(project) }),
    reads: { meta: ['setting', 'lease', 'lease_end', 'card', 'field', 'question', 'answer', 'wait', 'wait_end', 'verdict', 'dropped', 'arrived', 'build', 'pull'], talk: TALK, rulings: ['ruling'] },
    doers: { 'coordinator.wake': waker.wake, 'self.update': (a) => updater.update({ ui: a.ui === true, code: a.code === true }), 'phone.page': () => Promise.reject(new Error('the page of the phone is fetched with `tiller readonly snapshot`')) },
    // asked and no result seen: a turn that is in the log is watched to its end by the round; anything else is closed
    observers: { 'coordinator.wake': (a) => Promise.resolve(log.latest('turn', { ref: String(a.turn) }) ? { is: 'done' as const, result: {} } : { is: 'failed' as const, error: 'there is no such turn' }) },
    rounds: [
      { name: 'files', every_ms: 60_000,limit_ms: 5 * 60_000, on: WRITES_FILES, run: () => files.write() },
      { name: 'cards.json', every_ms: 60_000, limit_ms: 5 * 60_000, on: ['verdict', 'pull', 'arrived', 'build', 'lease', 'lease_end'], run: () => files.writeCards() },
      { name: 'waits', every_ms: 5 * 60_000,limit_ms: 5 * 60_000, on: ['pull', 'run', 'arrived', 'build', 'wait'], run: () => waitsThatEnd(log) },
      { name: 'answers', every_ms: 5 * 60_000,limit_ms: 5 * 60_000, on: ['answer'], run: () => settleAnswers(log, cards['drive/drop_item']) },
      // a rule comes first: an answer it settles wakes nobody
      { name: 'coordinator', every_ms: 60_000, limit_ms: 5 * 60_000, on: ['message', 'answer', 'alert'], next: () => waker.next(), run: async () => {
        if (waker.next()) await settleAnswers(log, cards['drive/drop_item']);
        await waker.round();
      } },
      { name: 'heartbeat', every_ms: beatUrl ? 60_000 : 10 * 60_000, limit_ms: 2 * 60_000, run: () => beat.ping() },
      // building and checking a new version takes several steps of minutes, at times twice
      { name: 'update', every_ms: 60_000, limit_ms: 45 * 60_000, next: () => (stale() ? 3_000 : undefined), run: update },
    ],
  };
}

const LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
const PHONE_READS = ['stations', 'items','lists', 'goals', 'alerts', 'waits', 'metrics', 'line_station_counts', 'lines', 'step_sources', 'release_journey', 'release_pipeline', 'release', 'quota', 'ci', 'needs_you', 'done_today', 'done_yesterday', 'p0_open', 'lead_time_median_min', 'first_time_right_pct', 'runners', 'tokens'] as const;
const WRITES_FILES = ['card', 'field', 'sent_back', 'dropped', 'lease', 'lease_end', 'verdict', 'pull', 'link', 'review', 'arrived', 'build', 'question', 'answer', 'wait', 'wait_end', 'message', 'alert', 'setting', 'turn'] as const;
