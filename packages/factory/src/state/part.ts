// The part `state`: what the pages draw of the cards, the goals and the alerts.
import { Alerts } from '../alerts/round.ts';
import type { Kind } from '../contract/events.ts';
import type { Answer, Env, Part } from '../contract/ports.ts';
import { memberOf, projectFinder } from '../contract/projects.ts';
import { pushDoer } from '../effects/push.ts';
import { Cards, cardViews, MOVES } from './cards.ts';
import { Check, CHECK_EVERY_MS } from './check.ts';
import { goalsView } from './goals.ts';
import { idleNow } from './decide.ts';
import { linkCommand, linksView } from './links-page.ts';
import { dailyReport, metricsView } from './metrics.ts';

const no = (status: number, error: string): Answer => ({ status, body: { error } });
export function makeState(env: Env): Part {
  const { log, clock } = env;
  const cards = new Cards(env);
  const alerts = new Alerts(env);
  const check = new Check(env, cards);

  /** Is what an alert is about of this project? Machines and Tiller itself are of all of them. */
  const about = (project: string, of: Cards): ((on: { kind: string; ref: string }) => boolean) => {
    const member = memberOf(env.settings, project);
    const find = projectFinder(log, env.settings);
    return ({ kind, ref }) => {
      if (kind === 'machine' || kind === 'daemon') return true;
      if (kind === 'item') return find(ref) === project;
      if (kind === 'goal') return of.ofGoal(ref, [...of.places.values()].filter((p) => p.goal === ref).length);
      if (kind === 'pr' || kind === 'branch') return member.has(ref.split(/[#:]/)[0] as string);
      if (kind === 'env') return ref === 'test-site' || ref === 'staging' ? member.test_site : ref === 'production' ? member.production : member.first;
      return member.first;
    };
  };
  /** The alerts of all, or of one project: the counts and the lamps are of those that are shown. */
  const alertsOf = (of: Cards, project?: string) => alerts.view(project === undefined ? undefined : about(project, of));
  /** The check against the sources, of one project: its cards, and the sources of its repositories. */
  function checkOf(project: string): ReturnType<Check['view']> {
    const member = memberOf(env.settings, project);
    const find = projectFinder(log, env.settings);
    const v = check.view();
    const source = (id: string): boolean => {
      const repo = /^(?:github|runs|runners|local|schedule|branches):(.+)$/.exec(id)?.[1];
      return repo ? member.has(repo) : /^(site|cert|service):|^monitors$/.test(id) ? member.first : true;
    };
    return { ...v, ...(v.cards ? { cards: v.cards.filter((c) => find(c.card) === project) } : {}), sources: v.sources.filter((s) => source(s.id)) };
  }
  function accuracyOf(project: string): ReturnType<Check['accuracy']> {
    const find = projectFinder(log, env.settings);
    return check.accuracy((card) => find(card) === project);
  }

  function metrics(of: Cards, project?: string) {
    const a = alertsOf(of, project);
    const late = a.patrol.last_tick ? a.alerts.filter((x) => x.state === 'overdue').map((x) => ({ id: x.id, code: x.code, ref: x.on.ref, owner: x.owner, since: x.unacked_since ?? x.raised_at })) : undefined;
    return metricsView(of, late);
  }
  /** The views that are drawn of cards, of all or of one project. */
  const drawn = (of: Cards, project?: string) => ({ ...cardViews(of), 'cockpit.goals': () => goalsView(of), 'cockpit.metrics': () => metrics(of, project) });

  const views = {
    ...drawn(cards),
    'cockpit.alerts': () => alerts.view(),
    'cockpit.accuracy': () => check.accuracy(), check: () => check.view(),
    links: () => linksView(log, clock.now(), env.settings.timezone),
  };
  const reads: Record<string, readonly Kind[]> = { ...Object.fromEntries(Object.keys(views).map((k) => [k, MOVES])), 'cockpit.goals': [...MOVES, 'session', 'usage'], 'cockpit.alerts': ['alert', 'question', 'answer'], 'cockpit.metrics': ['lease', 'lease_end', 'verdict', 'pull', 'arrived', 'run', 'alert', 'turn', 'setting'], 'cockpit.waits': [...MOVES, 'run'], 'cockpit.step_sources': ['build', 'setting'], 'cockpit.accuracy': ['reading'], check: ['reading'], links: ['card', 'field', 'pull', 'branch', 'link', 'excluded', 'link_check', 'session', 'usage', 'lease'] };
  // asked again with nothing new and in the same minute, a view is the one of before
  const kept = new Map<string, { key: string; v: unknown }>();
  const seen = new Map<string, number>();
  log.onChange((kinds) => Object.entries(reads).forEach(([k, on]) => void (on.some((x) => kinds.has(x)) && seen.set(k, (seen.get(k) ?? 0) + 1))));
  const keep = (name: string, make: () => unknown) => () => {
    const key = `${seen.get(name) ?? 0} ${clock.now().slice(0, 16)}`;
    const had = kept.get(name);
    if (had?.key === key) return had.v;
    const v = make();
    kept.set(name, { key, v });
    return v;
  };
  // one set of views per project, made when a page of it is first asked for
  const projects = new Map<string, Part['views']>();
  const of = (project: string): Part['views'] => {
    const had = projects.get(project);
    if (had) return had;
    const own = new Cards(env, { project, whole: cards });
    const made: Part['views'] = { ...drawn(own, project), 'cockpit.alerts': () => alertsOf(own, project), 'cockpit.accuracy': () => accuracyOf(project), check: () => checkOf(project) };
    projects.set(project, made);
    return made;
  };
  return {
    name: 'state',
    views: Object.fromEntries(Object.entries(views).map(([k, make]) => [k, k === 'cockpit.alerts' || k === 'check' ? make : keep(k, make)])) as typeof views,
    of,
    reads,
    commands: {
      link: (b, who) => linkCommand(log, b, who), 'alerts/ack': (b, who) => alerts.ack(b, who),
      'report/daily': (b) => {
        const r = dailyReport(typeof b.project === 'string' && b.project ? new Cards(env, { project: b.project, whole: cards }) : cards, String(b.date ?? cards.day(clock.now())));
        return r ? { status: 200, body: r } : no(422, 'date is one of the last 14 days, YYYY-MM-DD');
      },
    },
    doers: { 'phone.push': pushDoer(process.env.TILLER_NTFY_URL) },
    rounds: [
      // on what its evidence is read from; while something is lit or heard, also for the times it has
      { name: 'alerts', every_ms: 60_000, limit_ms: 5 * 60_000, on:['message', 'answer', 'self', 'pull', 'run', 'build', 'arrived', 'lease_end', 'verdict', 'wait', 'wait_end'], next: () => alerts.due(), run: () => alerts.round() },
      // the dispatcher writes this after each of its rounds (work/dispatch.ts); this one is for when it hangs. Not on a lease
      // event: at that moment nobody could have started yet
      { name: 'idle', every_ms: 60_000, limit_ms: 5 * 60_000, run:() => void log.appendIfNew({ kind: 'reading', ref: 'idle', data: { ok: true, value: { ...idleNow(env) } } }) },
      { name: 'states', every_ms: 10 * 60_000, limit_ms: 5 * 60_000, run: () => check.states() },
      // asks the sources one after the other, many of them
      { name: 'check', every_ms: CHECK_EVERY_MS, limit_ms: 30 * 60_000, run:() => check.round() },
    ],
  };
}
