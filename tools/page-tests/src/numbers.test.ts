// Every number that opens something is the number of rows that show (REQ-646): the pages are drawn of a factory's own
// views, and each number is read from the markup and held against the rows of what it opens.
import { expect, test } from 'vitest';
import type { Env } from '../../../packages/factory/src/contract/ports.ts';
import { EMPTY } from '../../../packages/factory/src/front/empty.ts';
import { roView } from '../../../packages/factory/src/front/phone.ts';
import { Asked, questionPart } from '../../../packages/factory/src/front/questions.ts';
import { journeyOf } from '../../../packages/upkeep/src/jobs/journey.ts';
import { at, events, factory, more, settings, T0, type At } from '../../../packages/factory/src/testing/words-factory.ts';
import { agentsView, type ViewDeps } from '../../../packages/factory/src/work/views.ts';
import { CARD_WORD } from '../../../packages/protocol/src/index.ts';
import { accepted, desk, finished, goalRows, holderRows, layoutOf, phone, sceneOf, stationRows } from '../../../packages/ui/src/testing/pages.tsx';

const alert = (id: string, data: Record<string, unknown> = {}, min = -30): At => [min, { kind: 'alert', ref: `card-stuck@${id}`, data: { code: 'card-stuck', on: id, phase: 'lit', text: `stuck ${id}`, evidence: [], ...data } } as At[1]];
/** Lit, then taken by somebody until a time. */
const taken = (id: string, until: number): At[] => [alert(id), alert(id, { phase: 'given', until: at(until), to: 'coordinator' }, -25)];
const used = (ref: string): At => [-1, { kind: 'usage', ref, data: { tool: 'claude-code', model: 'm', input: 1, output: 1, cache_read: 0, cache_create: 0, calls: 1, usd: 0 } } as At[1]];
const extra: At[] = [
  // one alert of each state: nobody has it, somebody has it, over his time, handed to the person
  alert('A-1'), alert('A-2'), ...taken('A-3', 60), ...taken('A-4', -1), alert('A-5'),
  [-20, { kind: 'question', ref: `alert:card-stuck@A-5:${at(-30)}`, data: { kind: 'only_you', by: 'tiller', text: 'fix it', options: [], about: {} } } as At[1]],
  [-10, { kind: 'question', card: 'A-8', ref: 'ask:1', data: { kind: 'answer', by: 'coordinator', text: 'which?', options: [], about: {} } } as At[1]],
  used('claude-code:boss'), used('claude-code:boss/helper'),
];

type Told = ReturnType<Parameters<typeof journeyOf>[4]['told']>;
function pages(o: { also?: At[]; set?: typeof settings; told?: (from: string, to: string) => Told; seen?: boolean; branch?: string } = {}) {
  const set = o.set ?? settings;
  const f = factory([...events, ...more, ...extra, ...(o.also ?? [])], set);
  const questions = questionPart({ log: f.log, clock: f.clock, effects: { mode: 'withheld' } as unknown as Env['effects'], asked: new Asked(f.log), factory: () => 'f', releasable: () => false });
  const work = { log: f.log, clock: f.clock, settings: set, machine: 'm', workers: { output: () => ({ heard: 0, read: () => ({}) }), lost: () => false }, dispatcher: { room: () => ({ free: 1 }), next: () => [] } } as unknown as ViewDeps;
  const agents = agentsView(work);
  // every merge is in the version on its way; no build holds a later one, so none was rolled back
  const history = { seen: (sha: string, of: string) => (o.seen ?? false) && (sha === of || !/^[78f]/.test(of)), told: o.told ?? (() => undefined) } as unknown as Parameters<typeof journeyOf>[4];
  const journey = journeyOf(f.log, set, { env: 'production', repo: { id: 'acme/web' } } as Parameters<typeof journeyOf>[2], o.branch ?? 'main', history, T0);
  const alerts = f.view('cockpit.alerts') as NonNullable<ReturnType<typeof f.view<'cockpit.alerts'>>>;
  // what nobody could check is told on the page and counted nowhere
  alerts.alerts.push({ ...(alerts.alerts[0] as (typeof alerts.alerts)[number]), id: 'machine-disk@x', sev: 'info', state: 'lit' });
  const cockpit: Record<string, unknown> = Object.fromEntries(Object.entries(EMPTY).filter(([k]) => k.startsWith('cockpit.')).map(([k, v]) => [k.slice('cockpit.'.length), v]));
  for (const k of ['items', 'lines', 'step_sources','stations', 'line_signs', 'group_counts', 'line_station_counts', 'lists', 'waits', 'goals', 'nobody', 'p0_open', 'done_today'] as const) cockpit[k] = f.view(`cockpit.${k}`);
  Object.assign(cockpit, { alerts, release_journey: journey, needs_you: questions.needsYou() });
  const views = { flow: f.view('flow'), cockpit, decisions: questions.decisions(), agents, sessions: { sessions: [], counts: EMPTY.sessions.counts, running: { v: agents.tally.running, at: at(0) } } };
  return { d: desk(views, T0), v: roView(views, at(0)), lists: f.view('cockpit.lists'), agents, alerts, goals: f.view('cockpit.goals'), stations: f.view('cockpit.stations'), journey };
}

const count = (html: string, re: RegExp): number => [...html.matchAll(re)].length;
const numberAt = (html: string, re: RegExp): number => {
  const m = re.exec(html);
  if (!m) throw new Error(`no number ${re} in ${html.slice(0, 400)}`);
  return Number(m[1]);
};
/** A list shows 20 units to a page; the factory here is smaller. */
const listRows = (html: string): number => count(html, /data-item="/g);
const queueRows = (html: string): number => count(html, /data-dec="|data-queue-item="/g);
const tile = (html: string, id: string): number => numberAt(html, new RegExp(`data-kpi="${id}".*?<b>(\\d+)`));
const panel = (html: string, id: string): string => new RegExp(`data-panel="${id}".*?</section>`, 's').exec(html)?.[0] ?? '';
/** The rows of one list of the release drawer: those drawn and those behind its `+N`. */
const releaseRows = (html: string, id: string): number => {
  const list = new RegExp(`data-testid="${id}".*?</ul>`, 's').exec(html)?.[0] ?? '';
  return count(list, /data-item="/g) + Number(/class="dmore"[^>]*>\+(\d+)/.exec(list)?.[1] ?? 0);
};

test('the desk: top bar, list tabs, left strip, queue', () => {
  const { d } = pages();
  const waiting = queueRows(d.queue());
  expect(waiting).toBeGreaterThan(2);
  const top = d.top();
  expect(numberAt(top, /data-testid="youpill"[^>]*><i>(\d+)/)).toBe(waiting);
  expect(numberAt(top, /data-testid="kpi-waits".*?<b>(\d+)/)).toBe(waiting);
  expect(numberAt(top, /data-testid="kpi-p0".*?<b>(?:<[^>]*>)*(\d+)/)).toBe(listRows(d.list('p0')));
  expect(numberAt(top, /data-testid="kpi-nobody".*?<b>(?:<[^>]*>)*(\d+)/)).toBe(listRows(d.list('none')));

  const tabs = d.list('all');
  const nav = d.nav();
  for (const list of [...(Object.keys(CARD_WORD) as (keyof typeof CARD_WORD)[]), 'all', 'p0'] as const) {
    const rows = list === 'you' ? waiting : listRows(d.list(list));
    // no tab for the waits at a merge and at the app store (user, 2026-12-28): nothing may stand in them
    if (list === 'merge' || list === 'ship') { expect([list, rows]).toEqual([list, 0]); continue; }
    expect([list, numberAt(tabs, new RegExp(`data-testid="count-${list}">(\\d+)<`))]).toEqual([list, rows]);
    if (nav.includes(`data-nav="${list}"`)) expect([list, numberAt(nav, new RegExp(`data-nav="${list}".*?<b>(\\d+)<`))]).toEqual([list, rows]);
  }
});

test('the plant: lamps, stations, the gate, and the waits and agents panels', () => {
  const { d, lists, agents } = pages();
  const plant = d.plant();
  for (const lamp of plant.legend?.lamps ?? []) expect([lamp.key, lamp.n]).toEqual([lamp.key, lamp.key === 'you' ? queueRows(d.queue()) : listRows(d.list(lamp.key as 'ai'))]);
  let stations = 0;
  for (const [id, s] of Object.entries(plant.stations)) {
    if (!s.count) continue;
    stations++;
    const drawer = d.drawer({ k: 'station', line: 'main', id });
    // the gate's parcels open the release: 待放行, on its dial and on its list
    if (id === 'gate') {
      const release = d.drawer({ k: 'release' });
      const rows = releaseRows(release, 'release-waiting');
      expect(rows).toBeGreaterThan(0);
      expect([s.count, lists.release.length, numberAt(release, /data-testid="release-waiting">[^<]*· (\d+)/), numberAt(release, /data-testid="release-dials".*?<b[^>]*>(\d+)/)]).toEqual([rows, rows, rows, rows]);
    } else expect([id, s.count, numberAt(drawer, /<div class="dn[^"]*"><b>(\d+)/)]).toEqual([id, count(drawer, /data-item="/g), count(drawer, /data-item="/g)]);
  }
  expect(stations).toBeGreaterThan(2);
  // a line's sign opens its steps: their numbers add up to its own
  const signs = Object.entries(plant.lineSigns ?? {});
  expect(signs.length).toBeGreaterThan(0);
  for (const [id, sign] of signs) expect([id, Number(sign.sub)]).toEqual([id, [...d.drawer({ k: 'line', id }).matchAll(/<b>(\d+)<\/b><\/li>/g)].reduce((n, m) => n + Number(m[1]), 0)]);
  expect(plant.waiting).toBe(listRows(d.list('release')));

  const waits = d.waits();
  expect(numberAt(waits, /<h2>[^<]*?(?:<!-- -->)?\s*(?:<!-- -->)?(\d+)/)).toBe(listRows(d.list('machine')));
  expect(numberAt(waits, /搁置(?:<!-- -->)?\s*<b>(\d+)/)).toBe(listRows(d.list('parked')));

  const panelAgents = d.agents();
  const running = count(panelAgents, /<em class="run">/g);
  expect(numberAt(panelAgents, /AI 在跑(?:<!-- -->)?\s*(?:<!-- -->)?(\d+)/)).toBe(running);
  // the top bar leaves the coordinator out, and says how many it counts
  const coordinator = agents.rows.filter((r) => r.role === 'coordinator' && r.state === 'running').length;
  expect(coordinator).toBe(1);
  expect(numberAt(d.top(), /data-testid="kpi-agents".*?<b>(?:<[^>]*>)*(\d+)/)).toBe(running - coordinator);
});

/** A release road with every step, two landings today and an accepted card on its way. */
const road = { ...settings, state: { lines: (settings.state.lines as { stations: { id: string }[] }[]).map((l) => ({ ...l, stations: l.stations.flatMap((s) => (s.id === 'gate' ? [s, ...(['base', 'ci', 'env'] as const).map((source) => ({ id: `r-${source}`, kind: 'deploy', name: `r-${source}`, group: 'out', release: { source } }))] : [s])) })) } } as unknown as typeof settings;
const build = (min: number, c: string): At => [min, { kind: 'build', ref: 'production', data: { repo: 'acme/web', sha: c.repeat(40) } } as At[1]];
const came = (c: string): Told => ({ ok: true, commits: [{ sha: c.repeat(40) }], files: [], tree: '' }) as unknown as Told;

test('the release road: each step, and the banner, against the lists of the drawer', () => {
  // a pull request into the release branch is open: the accepted card is with the version there
  const before = pages({ set: road, seen: true, branch: 'dev' });
  // two landings today, the last a few minutes ago: A-10 came with the first, A-13 with the last
  const done: At[] = [[-600, { kind: 'card', card: 'A-13', data: { by: 'person' } }], [-600, { kind: 'field', card: 'A-13', ref: 'verify', data: { value: 'works', by: 'person' } } as At[1]], [-60, { kind: 'verdict', card: 'A-13', ref: 'v', data: { merges: ['d'.repeat(40)], verify: 'works', pass: true, runner: 'agent', clauses: [] } }],[-90, { kind: 'pull', ref: 'acme/web#13', data: { repo: 'acme/web', state: 'merged', head: 'a'.repeat(40), base: 'dev', branch: 'A-13', cards: ['A-13'], merge: 'd'.repeat(40) } } as At[1]], [-40, { kind: 'arrived', ref: 'production', data: { repo: 'acme/web', merge: 'd'.repeat(40), build: 'c'.repeat(40) } } as At[1]]];
  const after = pages({ set: road, seen: true, also: [...done, build(-200, '7'), build(-120, '8'), build(-5, 'f')], told: (_, to) => came(to.startsWith('f') ? 'd' : '0') });
  const seen = new Set<string>();
  for (const { d } of [before, after]) {
    const release = d.drawer({ k: 'release' });
    const stations = d.plant().stations;
    for (const source of ['base', 'ci', 'env']) {
      const n = stations[`r-${source}`]?.count;
      if (!n) continue;
      seen.add(source);
      const rows = source === 'env' ? releaseRows(release, 'release-shipped') : releaseRows(release, 'release-step');
      expect([source, n]).toEqual([source, rows]);
    }
  }
  expect([...seen].sort()).toEqual(['base', 'ci', 'env']);
  const brought = numberAt(after.d.banner(), /(\d+) 张卡/);
  expect([brought, after.journey.shipped?.length]).toEqual([1, 2]);
  expect(releaseRows(after.d.drawer({ k: 'release' }), 'release-brought')).toBe(brought);
});

test('the desk: alert tabs and pill', () => {
  const { d } = pages();
  // alerts of one cause are one group that is closed: its number is its rows
  const grouped = (tab: 'open' | 'assigned' | 'asked' | 'acked') => [...d.alerts(tab).matchAll(/data-n="(\d+)"/g)].reduce((n, m) => n + Number(m[1]), 0);
  const tally = d.alerts('open');
  for (const [tab, id] of [['open', 'unacked'], ['assigned', 'assigned'], ['asked', 'asked'], ['acked', 'acked']] as const) {
    expect([tab, grouped(tab)]).toEqual([tab, numberAt(tally, new RegExp(`data-testid="al-${id}">(\\d+)<`))]);
    expect(grouped(tab)).toBeGreaterThan(0);
  }
  const pill = /data-testid="alert-pill".*?<\/button>/.exec(d.top())?.[0] ?? '';
  expect([numberAt(pill, /<i>(\d+)/), numberAt(pill, /data-testid="alert-assigned">(\d+)/), numberAt(pill, /<i class="b">(\d+)/)]).toEqual([grouped('open'), grouped('assigned'), grouped('acked')]);
});

test('the desk: goals and goal groups', () => {
  const { d, goals } = pages();
  const g = goals.rows[0] as (typeof goals.rows)[number];
  const open = d.goals({ opened: [g.key] });
  const items = /data-testid="items-G-1".*?<\/button><\/div>/.exec(open)?.[0] ?? '';
  const holding = (word: string) => count(items, new RegExp(`<i></i>${word}</small>`, 'g'));
  const chips = /<div class="gl-chips">(.*?)<\/div>/.exec(open)?.[1] ?? '';
  const shown = [...chips.matchAll(/<i><\/i>([^<]+?)(?:<!-- -->)? (?:<!-- -->)?(\d+)/g)];
  expect(shown.length).toBeGreaterThan(5);
  for (const [, word, n] of shown) expect([word, Number(n)]).toEqual([word, holding(word as string)]);
  expect(numberAt(open, /class="gl-ai on"><i><\/i>AI 在做 (\d+)/)).toBe(holding('AI 在做'));

  const tabs = d.goals();
  expect(numberAt(tabs, /data-testid="gtab-active">[^<]*<b>(\d+)/)).toBe(count(tabs, /data-goal="/g));
  const groups = d.goals({ tab: 'groups' });
  expect(numberAt(groups, /data-testid="gtab-groups">[^<]*<b>(\d+)/)).toBe(count(groups, /class="gg" data-group=/g));
  const none = d.goals({ tab: 'none' });
  expect(numberAt(none, /data-testid="gtab-none">[^<]*<b>(\d+)/)).toBe(count(none, /data-item="/g));
  // a group adds up the cards its goals show
  const fact = (word: string) => numberAt(groups, new RegExp(`<span>${word}(?:<!-- -->)? (?:<!-- -->)?<b>(\\d+)`));
  expect(fact('在做')).toBe(holding('AI 在做'));
  expect(fact('等你/等人')).toBe(holding('等你') + holding('等外面的人'));
});

test('the phone: tiles, panels, legend, lines, stations, goals', () => {
  const { v } = pages();
  const html = phone(v);
  const needs = panel(html, 'needs');
  expect(tile(html, 'needs')).toBe(count(needs, /class="ro-need"/g));
  const running = panel(html, 'running');
  expect(tile(html, 'running')).toBe(new Set([...running.matchAll(/data-open="card:([^"]+)"/g)].map((m) => m[1])).size);
  const waits = panel(html, 'waits');
  expect(tile(html, 'machine')).toBe(count(waits, /data-open="card:/g));
  const patrol = panel(html, 'alerts');
  const sums = [...patrol.matchAll(/<span[^>]*><b>(\d+)<\/b>/g)].map((m) => Number(m[1]));
  const of = (dot: string) => count(patrol, new RegExp(`<i class="${dot}"></i>`, 'g'));
  expect([tile(html, 'alerts'), sums[0]]).toEqual([v.alerts.filter((a) => a.state === 'overdue').length, tile(html, 'alerts')]);
  expect(sums.reduce((a, b) => a + b, 0)).toBe(of('held') + of('bad') + of('warn'));
  expect(sums[2]).toBe(of('held'));

  const holders = [...html.matchAll(/data-open="holder:(\w+)">(?:<i class="\w+"><\/i>)?[^<]*<b>(\d+)/g)];
  expect(holders.length).toBeGreaterThan(5);
  for (const [, id, n] of holders) expect([id, Number(n)]).toEqual([id, holderRows(v, id as string).length]);

  const lines = [...html.matchAll(/data-line="(\w+)"><h3>[^<]*<b>(\d+)/g)];
  expect(lines.length).toBeGreaterThan(0);
  // a line's number on the board and on the phone's plant is the rows of its sheet
  const layout = layoutOf(v);
  const signs = layout ? sceneOf(v, layout, (x) => x).lineSigns : {};
  for (const [, line, n] of lines) {
    const rows = stationRows(v, line as string, undefined);
    const shown = (rows?.here.length ?? 0) + (rows?.done.length ?? 0);
    expect([line, Number(n), Number(signs?.[line as string]?.sub)]).toEqual([line, shown, shown]);
  }
  // and one of them has cards that are over: they count, so they are listed
  expect(lines.some(([, line]) => stationRows(v, line as string, undefined)?.done.length)).toBe(true);
  let stations = 0;
  for (const [, at_, n] of html.matchAll(/data-open="station:([\w/]+)">[^<]*<b>(\d+)/g)) {
    const [line, id] = (at_ as string).split('/') as [string, string];
    const rows = stationRows(v, line, id);
    stations++;
    expect([at_, Number(n)]).toEqual([at_, rows?.done.length || rows?.here.length]);
  }
  expect(stations).toBeGreaterThan(2);
  expect(v.release.gate?.waiting).toBe(accepted(v).filter((k) => v.cards[k]?.h === 'release').length);
  expect(v.records.total).toBe(finished(v).length);

  for (const g of v.goals) {
    const rows = goalRows(v, g);
    expect([g.key, g.done, g.total - g.done, g.ai, g.you]).toEqual([g.key, rows.done.length, rows.open.length, rows.open.filter((k) => v.cards[k]?.h === 'ai').length, rows.open.filter((k) => ['you', 'outside'].includes(v.cards[k]?.h ?? '')).length]);
  }
});
