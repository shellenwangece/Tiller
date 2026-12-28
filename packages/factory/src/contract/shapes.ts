// What the pages read today, by name. The shapes themselves are in packages/protocol/src/views.ts and phone-view.ts
// and are frozen for the rework: today's pages run on the new parts unchanged. Here stands who fills each one.
import type * as V from '@tiller/protocol/views';
import type { RoView } from '@tiller/protocol/phone-view';
import type { PartName } from './ports.ts';

export { isUnknown, type Readout } from '@tiller/protocol';

type C = V.CockpitView;
type CockpitKey = keyof C & string;

/** The views of the stream. `cockpit` is too large for one owner, so its fields are filled one by one as `cockpit.<field>`. */
export type Shapes = {
  meta: V.MetaView; flow: V.FlowView; sessions: V.SessionsView; cost: V.CostView & V.CostSummary; health: V.HealthView; services: V.ServicesView; machines: V.MachinesView;
  gateway: V.GatewayView; decisions: V.DecisionsView; agents: V.AgentsView; patterns: V.PatternsView; talk: V.TalkView; rulings: V.RulingsView; check: V.CheckView; links: V.LinksView; ro: RoView;
} & { [K in CockpitKey as `cockpit.${K}`]-?: C[K] };

/** Which part fills a view, and which page folders of packages/ui/src read it. */
export const FILLED_BY: { [K in keyof Shapes]: { part: PartName; pages: string } } = {
  meta: { part: 'front', pages: 'App, hud, newwork' },
  flow: { part: 'state', pages: 'App (drawing), lists, search' },
  sessions: { part: 'work', pages: 'App (drawing, console)' },
  agents: { part: 'work', pages: 'agents, rail, ticket' },
  patterns: { part: 'work', pages: 'none: the command line reads it; the same numbers go with a playbook proposal' },
  cost: { part: 'outside', pages: 'App (console)' },
  health: { part: 'outside', pages: 'App (drawing, console), rail' },
  services: { part: 'outside', pages: 'services, rail' },
  machines: { part: 'outside', pages: 'App (drawing, console), rail' },
  gateway: { part: 'outside', pages: 'App (console)' },
  decisions: { part: 'front', pages: 'decisions, release, ticket' },
  talk: { part: 'front', pages: 'talk, hud' },
  rulings: { part: 'front', pages: 'rulings' },
  check: { part: 'state', pages: 'check' },
  links: { part: 'state', pages: 'links' },
  ro: { part: 'front', pages: 'readonly (the phone)' },
  'cockpit.items': { part: 'state', pages: 'App (drawing), rail' },
  'cockpit.lines': { part: 'state', pages: 'rail' },
  'cockpit.stations': { part: 'state', pages: 'App, factory' },
  'cockpit.line_signs': { part: 'state', pages: 'App (drawing)' },
  'cockpit.group_counts': { part: 'state', pages: 'App' },
  'cockpit.line_station_counts': { part: 'state', pages: 'App (drawing)' },
  'cockpit.step_sources': { part: 'state', pages: 'App (drawing), factory' },
  'cockpit.lists': { part: 'state', pages: 'lists, search' },
  'cockpit.goals': { part: 'state', pages: 'goals, rail, efficiency' },
  'cockpit.alerts': { part: 'state', pages: 'alerts, hud, rail' },
  'cockpit.waits': { part: 'state', pages: 'waits' },
  'cockpit.nobody': { part: 'state', pages: 'App, hud' },
  'cockpit.p0_open': { part: 'state', pages: 'App, hud' },
  'cockpit.in_progress': { part: 'state', pages: 'hud' },
  'cockpit.done_today': { part: 'state', pages: 'hud' },
  'cockpit.done_yesterday': { part: 'state', pages: 'hud' },
  'cockpit.lead_time_median_min': { part: 'state', pages: 'hud, rail' },
  'cockpit.first_time_right_pct': { part: 'state', pages: 'hud, rail' },
  'cockpit.metrics': { part: 'state', pages: 'efficiency, demo, rail' },
  'cockpit.dispatch': { part: 'work', pages: 'dispatch, hud, App (drawing)' },
  'cockpit.needs_you': { part: 'front', pages: 'decisions, hud, rail, lists' },
  'cockpit.runners': { part: 'outside', pages: 'App (drawing, console)' },
  'cockpit.hosts': { part: 'outside', pages: 'App (drawing)' },
  'cockpit.places': { part: 'outside', pages: 'App (drawing)' },
  'cockpit.ci': { part: 'outside', pages: 'App (console)' },
  'cockpit.tokens': { part: 'outside', pages: 'App (console), rail' },
  'cockpit.overhead_pct': { part: 'outside', pages: 'App (console)' },
  'cockpit.overhead': { part: 'outside', pages: 'rail' },
  'cockpit.trend30': { part: 'outside', pages: 'rail' },
  'cockpit.spend': { part: 'outside', pages: 'rail' },
  'cockpit.quota': { part: 'outside', pages: 'App (console), rail, readonly' },
  'cockpit.release': { part: 'outside', pages: 'App, release' },
  'cockpit.release_journey': { part: 'outside', pages: 'release, factory, App (drawing)' },
  'cockpit.release_pipeline': { part: 'outside', pages: 'release, alerts' },
  'cockpit.e2e': { part: 'outside', pages: 'e2e' },
};

/** What the pages and the command line send. The part answers with the status and body of today; `ask`: `GET`, else `POST`. */
export const COMMANDS: Record<string, { part: PartName; ask?: true; stores: string }> = {
  'talk/post': { part: 'front', stores: 'message' }, 'talk/seen': { part: 'front', stores: 'message_seen' },
  'decisions/resolve': { part: 'front', stores: 'answer; also dropped or sent_back' }, 'decisions/close_gap': { part: 'front', stores: 'effect run.repeat' },
  'decisions/accept_change': { part: 'front', stores: 'answer' }, 'decisions/clean_candidate': { part: 'front', stores: 'card' },
  'alerts/ack': { part: 'state', stores: 'alert given' }, 'inbox/read': { part: 'front', stores: 'message_seen' }, inbox: { part: 'front', ask: true, stores: '' }, 'project/plan': { part: 'front', ask: true, stores: '' },
  'release/start': { part: 'outside', stores: 'release' }, lang: { part: 'front', stores: 'setting' },
  'drive/new_item': { part: 'front', stores: 'card, field' }, 'drive/edit_item': { part: 'front', stores: 'field' }, 'drive/reopen_item': { part: 'front', stores: 'sent_back' },
  'drive/drop_item': { part: 'front', stores: 'dropped' }, 'drive/done_when': { part: 'front', stores: 'field verify' }, 'drive/wait': { part: 'front', stores: 'wait, wait_end' },
  'drive/goal_new': { part: 'front', stores: 'card, field' }, 'drive/goal_order': { part: 'front', stores: 'field rank' },
  'drive/goal_reopen': { part: 'front', stores: 'field archived' }, 'drive/goal_drop': { part: 'front', stores: 'field archived' }, 'drive/goal_group': { part: 'front', stores: 'field group' }, 'drive/goal_change': { part: 'front', stores: 'field done_when' }, 'drive/coordinator_model': { part: 'front', stores: 'setting' },
  'drive/ask_user': { part: 'front', stores: 'question' }, 'drive/withdraw_question': { part: 'front', stores: 'answer' }, 'drive/record_answer': { part: 'front', stores: 'answer' },
  'drive/ruling_add': { part: 'front', stores: 'ruling' }, 'drive/ruling_link': { part: 'front', stores: 'ruling' },
  'drive/mode': { part: 'work', stores: 'setting' }, 'drive/login': { part: 'work', stores: 'setting' }, 'drive/ceiling': { part: 'work', stores: 'setting' }, 'drive/follow_up': { part: 'work', stores: 'told' },
  'drive/cancel': { part: 'work', stores: 'effect agent.stop' }, 'drive/redo': { part: 'work', stores: 'sent_back' }, 'drive/confirm_stopped': { part: 'work', stores: 'lease_end' },
  'drive/pattern': { part: 'work', stores: 'setting' }, 'drive/playbook_edit': { part: 'work', stores: 'question' }, 'drive/take': { part: 'work', stores: 'lease person' }, grant: { part: 'front', stores: 'setting' },
  'drive/goal_first': { part: 'front', stores: 'field rank' }, 'drive/retry_item': { part: 'front', stores: 'field retry' }, 'inbox/done': { part: 'front', stores: 'message done' }, 'inbox/reply': { part: 'front', stores: 'message reply' }, where: { part: 'front', ask: true, stores: '' },
  drive: { part: 'work', ask: true, stores: '' }, 'verify/script': { part: 'work', stores: 'verdict' }, 'verify/skip': { part: 'work', stores: 'verdict' },
  'verify/check': { part: 'work', stores: '' }, 'verify/outlook': { part: 'work', stores: '' }, 'verify/pass': { part: 'work', stores: 'verdict' },
  link: { part: 'state', stores: 'link, excluded, link_check' }, ticket: { part: 'work', ask: true, stores: '' },
};
