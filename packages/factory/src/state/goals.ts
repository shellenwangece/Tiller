// The goals with what is done under them. A goal is done when it has cards and none is open, unless a person
// took it back; one that was put away comes back when a card is opened under it afterwards.
import type { Shapes } from '../contract/shapes.ts';
import { spentOn } from '../outside/whose.ts';
import { median } from './days.ts';
import type { Shown } from '@tiller/protocol';
import { standsOf, type Bucket } from './buckets.ts';
import { nameOf, type Cards } from './cards.ts';
import type { Place } from './places.ts';

type View = Shapes['cockpit.goals'];
type Goal = View['rows'][number];
type Group = NonNullable<View['groups']>[number];
const DAY = 86_400_000;

/** 100 only when nothing is open: 264 of 265 is 99, so what reads 100 % is never still open. */
const pctDone = (done: number, total: number): number | null => (total ? (done === total ? 100 : Math.min(99, Math.round((100 * done) / total))) : null);

export function goalsView(c: Cards): View {
  const now = Date.parse(c.now);
  const rows = new Map<string, Goal>();
  const put = new Map<string, string>();
  const blank = (key: string): Goal => ({ key, title: key, archived: false, status: 'active', autofill: false, keep_open: false, total: 0, done: 0, pct: null, chips: {}, in_work: [], dispatchable: 0, items: [] });
  for (const g of c.log.all(`SELECT DISTINCT card FROM event WHERE kind = 'card' AND data ->> 'kind' = 'goal'`)) rows.set(String(g.card), blank(String(g.card)));
  for (const f of c.log.all(`SELECT card, name, value, pos FROM field WHERE card IN (SELECT card FROM event WHERE kind = 'card' AND data ->> 'kind' = 'goal') AND value IS NOT NULL`)) {
    const g = rows.get(String(f.card)) as Goal;
    const on = f.value === 1 || f.value === 'true';
    if (f.name === 'title') g.title = String(f.value);
    else if (f.name === 'done_when' && f.value) g.done_when = String(f.value);
    else if (f.name === 'rank') g.rank = Number(f.value);
    else if (f.name === 'autofill') g.autofill = on;
    else if (f.name === 'group' && String(f.value).trim()) g.group = String(f.value).trim();
    // a person took it back: it stays open, also with nothing left to do, until somebody puts it away again
    else if (f.name === 'archived' && !on) g.keep_open = true;
    else if (f.name === 'archived' && on) [g.archived] = [true, put.set(g.key, String(f.pos).slice(0, 24))];
  }

  const alone: View['unassigned'] = { total: 0, open: 0, items: [] };
  const cards = c.list();
  const spent = spentOn(c.log);
  const cents = (usd: number): { usd?: number } => (usd > 0 ? { usd: Math.round(usd * 100) / 100 } : {});
  const stands = standsOf(c);
  const can = c.canBuild();
  for (const p of cards) {
    const open = !p.done_at;
    const stand = stands.get(p.key) as Bucket;
    const item = { ...nameOf(p, stand),since: p.since, ...cents(spent.get(p.key) ?? 0), ...(p.priority ? { priority: p.priority } : {}) };
    const g = p.goal ? (rows.get(p.goal) ?? rows.set(p.goal, blank(p.goal)).get(p.goal)) : undefined;
    if (!g) {
      alone.total++;
      if (open) alone.open++;
      alone.items.push(item);
      continue;
    }
    g.total++;
    g.items.push(item);
    if (!open) {
      g.done++;
      if (p.state === 'to_release') g.to_release = (g.to_release ?? 0) + 1;
      if ((g.done_on ?? '') < (p.done_at as string)) g.done_on = p.done_at as string;
      continue;
    }
    if (g.archived && ([p.goal_at, p.back_at ?? ''].sort()[1] as string) > (put.get(g.key) ?? '')) g.archived = false;
    g.chips[stand.list] = (g.chips[stand.list] ?? 0) + 1;
    if (stand.list === 'ai')g.in_work.push({ key: p.key, title: p.title });
    if (can.has(p.key)) g.dispatchable++;
  }
  for (const g of rows.values()) {
    g.pct = pctDone(g.done, g.total);
    Object.assign(g, cents(g.items.reduce((n, i) => n + (spent.get(i.key) ?? 0), 0)));
    g.status = g.archived ? 'archived' : g.total > 0 && g.done === g.total && !g.keep_open ? 'done' : 'active';
    if (g.status === 'active') delete g.done_on;
    const recent = cards.filter((p) => p.goal === g.key && p.done_at && now - Date.parse(p.done_at) <= 14 * DAY).length;
    if (g.status === 'active' && g.total > g.done && recent) g.eta = new Date(now + ((g.total - g.done) / (recent / 14)) * DAY).toISOString().slice(0, 10);
  }
  const order = { active: 0, done: 1, archived: 2 };
  const goals = [...rows.values()].filter((g) => c.ofGoal(g.key, g.total)).sort((a, b) => order[a.status] - order[b.status] || (a.rank ?? 1e9) - (b.rank ?? 1e9) || (a.key < b.key ? -1 : 1));
  const live = goals.filter((g) => g.status === 'active');
  const sum = (gs: Goal[], n: (g: Goal) => number): number => gs.reduce((a, g) => a + n(g), 0);
  return {
    rows: goals, trend: trendOf(c, cards, live), groups: groupsOf(goals), active: c.read(rows.size ? live.length : undefined), unassigned: alone,
    dispatchable: { all: sum(live, (g) => g.dispatchable), autofill: sum(live.filter((g) => g.autofill), (g) => g.dispatchable) },
  };
}

/** The goals of one meeting with a client, added up. */
function groupsOf(goals: Goal[]): Group[] {
  const out = new Map<string, Group>();
  const n = (g: Goal, ...h: Shown[]): number => h.reduce((a, k) => a + (g.chips[k] ?? 0), 0);
  for (const g of goals) {
    // a finished goal stays in its meeting after it is put away; one put away unfinished was given up
    if (!g.group || (g.status === 'archived' && g.done < g.total)) continue;
    const status = g.status === 'archived' ? 'done' : g.status;
    const x = out.get(g.group) ?? { name: g.group, goals: [], total: 0, done: 0, pct: null, working: 0, waiting: 0, other: 0, goals_done: 0 };
    x.goals.push({ key: g.key, title: g.title, status, total: g.total, done: g.done, pct: g.pct });
    x.total += g.total;
    x.done += g.done;
    x.working += n(g, 'ai');
    x.waiting += n(g, 'you', 'outside');
    x.other += n(g, 'machine', 'queued', 'ci', 'merge', 'deploy', 'ship', 'step', 'stuck', 'parked', 'none', 'backlog');
    x.pct = pctDone(x.done, x.total);
    if (status === 'done') x.goals_done++;
    out.set(g.group, x);
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

function trendOf(c: Cards, cards: Place[], live: Goal[]): NonNullable<View['trend']> {
  const over = cards.filter((p) => p.done_at);
  const days = c.days(7).map(({ day }) => ({ day, n: over.filter((p) => c.day(p.done_at as string) === day).length }));
  const recent = over.filter((p) => Date.parse(c.now) - Date.parse(p.done_at as string) <= 30 * DAY);
  const cycle = median(recent.flatMap((p) => (p.first_work && p.first_work <= (p.done_at as string) ? [(Date.parse(p.done_at as string) - Date.parse(p.first_work)) / 60_000] : [])));
  const [done, total] = [live.reduce((a, g) => a + g.done, 0), live.reduce((a, g) => a + g.total, 0)];
  return { days, week: days.reduce((a, d) => a + d.n, 0), cycle_min: cycle === undefined ? null : Math.round(cycle), rework_pct: recent.length ? Math.round((100 * recent.filter((p) => p.rounds > 1).length) / recent.length) : null, done, total, pct: pctDone(done, total) };
}
