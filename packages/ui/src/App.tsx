// The cockpit: one screen (top bar, strip, plant, rail, control room) bound to one stream, and the one thing that is open
// over it. Everything shown comes from the daemon's views; the page lays it out and words it, and computes no number
// (contract §1): lists are filtered for display only. Every number goes through the readout component (T-021): value, value
// with its age, or unknown with the reason and the step that fixes it. T-054: a readout of the c34 mockup that no view
// carries is drawn in its place as unknown ("未知 · 未接上"), never as a sample number.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ONE_REPO_ONE_MACHINE } from '@tiller/world';
import { Agents } from './agents/Agents.tsx';
import { Alerts } from './alerts/Alerts.tsx';
import { Focus, Queue } from './decisions/Decisions.tsx';
import { DemoButton, DemoCaption, useDemo } from './demo/Demo.tsx';
import { EmptyBenches } from './dispatch/Why.tsx';
import { Efficiency } from './efficiency/Efficiency.tsx';
import { Drawer } from './factory/Drawer.tsx';
import { Goals } from './goals/Goals.tsx';
import { makeT, type Lang } from './i18n.ts';
import { ListNav } from './lists/ListNav.tsx';
import { Lists } from './lists/Lists.tsx';
import { NewWork } from './newwork/NewWork.tsx';
import { Patterns } from './patterns/Patterns.tsx';
import { ReleaseBanner, releaseNow } from './release/Journey.tsx';
import { VersionsDesk } from './release/VersionsDesk.tsx';
import { Report } from './report/Report.tsx';
import { Console } from './room/Console.tsx';
import { Plant, useLayout } from './room/Plant.tsx';
import { Rail } from './room/Rail.tsx';
import { lineLabel, roomOf, type Open } from './room/room.tsx';
import { Strip, TopBar } from './room/Top.tsx';
import { Search } from './search/Search.tsx';
import { Rulings } from './rulings/Rulings.tsx';
import { openStream, type StreamState } from './stream.ts';
import { Talk, TalkBanner } from './talk/Talk.tsx';
import { Ticket } from './ticket/Ticket.tsx';
import { VIEWS, type RulingsView } from './views.ts';
import { Waits } from './waits/Waits.tsx';

/** The page clock, for "N 分钟前" text only. Ticks every 10 s while visible. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => !document.hidden && setNow(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function App({ lang }: { lang: Lang }) {
  const [{ views, connected }, setS] = useState<StreamState>({ views: {}, connected: false, rev: 0 });
  useEffect(() => openStream([...VIEWS], setS), []);
  const now = useClock();
  return <Cockpit lang={lang} views={views} connected={connected} now={now} />;
}

/** The cockpit for a set of views (the stream or a test gives them). */
export function Cockpit({ lang, views, connected, now }: { lang: Lang; views: StreamState['views']; connected: boolean; now: number }) {
  const t = useMemo(() => makeT(lang), [lang]);
  const [at, setAt] = useState<Open>({});
  // 等你 is the queue wherever it is pressed: its number is the queue's
  const go = (o: Open = {}) => setAt(o.list === 'you' ? { queue: 'open' } : o);
  const close = () => go();
  const ticket = (item: string) => go({ ticket: item });
  const room = roomOf(views, { t, now, lang, connected, go });
  const { ck, flow, meta, decisions, machines, agents, talk, lines, queue } = room;
  const factory = meta?.factory;

  const [view, setView] = useState('all');
  // a release that starts (or is under way when the page opens) brings its part of the plant into view, once
  const journey = ck?.release_journey;
  const releasing = releaseNow(journey, now)?.kind === 'running' ? (journey?.pull?.ref ?? journey?.sha ?? undefined) : undefined;
  const followed = useRef(false);
  useEffect(() => {
    if (!releasing || followed.current) return;
    followed.current = true;
    setView('back');
  }, [releasing]);
  const layout = useLayout(room);
  const demo = useDemo(ck?.metrics?.routes ?? [], lines, layout !== ONE_REPO_ONE_MACHINE);
  const demoStation = (id: string) => {
    const st = [...lines.filter((l) => l.id === demo.state?.route.line), ...(flow?.line ? [flow.line] : [])].flatMap((l) => l.stations).find((x) => x.id === id);
    return t(st?.name ?? st?.group ?? id);
  };
  const [said, setSaid] = useState<string>();
  useEffect(() => {
    if (!said) return;
    const id = setTimeout(() => setSaid(undefined), 4000);
    return () => clearTimeout(id);
  }, [said]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAt({ search: true });
      } else if (e.key === 'Escape') setAt({});
    };
    // a click on the plant or its shade (not on a panel or control) closes whatever is open; a station click then opens its own drawer
    const click = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (el?.id !== 'scrim' && el?.closest('#ov, .drawer, .panel, button, input, select, textarea, a, .toast, [data-testid]')) return;
      if (el?.closest('#stage')) setAt({});
    };
    addEventListener('keydown', key);
    addEventListener('click', click, true);
    return () => (removeEventListener('keydown', key), removeEventListener('click', click, true));
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = `Tiller · ${factory?.name ?? t('工厂')}`;
  }, [lang, factory?.name, t]);

  const id = factory?.id ?? '';
  const name = factory?.name ?? '';
  const toQueue = () => go({ queue: 'open' });
  const every = { t, now, close };
  const heldRelease = decisions?.held?.find((d) => d.kind === 'release')?.id;
  return (
    <div id="stage" className={connected ? '' : 'offline'}>
      <Plant room={room} layout={layout} view={view} demo={demo.state} />
      <TopBar room={room} sheet={!!at.sheet} />
      {Object.keys(at).length && !at.sheet ? <div id="scrim" data-testid="scrim" /> : null}
      {at.drawer ? <Drawer {...every} of={at.drawer} ck={ck} lines={lines} machines={machines} live={room.live} lineName={(l) => lineLabel(l, room)} agents={agents} releasePanel={meta?.release_panel} openTicket={ticket} {...(heldRelease ? { openRecord: () => go({ card: heldRelease }) } : {})} /> : null}
      <div id="bar2">
        <div className="panel views" id="views">
          {layout.views?.map((v) => (
            <button key={v.id} className={view === v.id ? 'on' : ''} data-view={v.id} onClick={() => setView(v.id)}>
              {t(v.label)}
            </button>
          ))}
          <DemoButton t={t} can={demo.can} on={!!demo.state} start={demo.start} stop={demo.stop} />
          {journey?.versions ? (
            <button type="button" className={at.versions ? 'on' : ''} data-testid="versions-open" onClick={() => go(at.versions ? {} : { versions: true })}>
              {t('版本线')}
            </button>
          ) : null}
        </div>
        <Strip {...room} />
        <ReleaseBanner t={t} now={now} ck={ck} line={flow?.line} open={() => go({ drawer: { k: 'release' } })} />
        <EmptyBenches t={t} ck={ck} open={() => go({ efficiency: true })} />
      </div>
      <Rail room={room} />
      {at.versions && journey?.versions ? <VersionsDesk v={journey.versions} t={t} open={ticket} close={close} /> : null}
      <Console room={room} />
      {at.queue && <Queue {...every} lang={lang} v={decisions} queue={queue} factory={name} tab={at.queue ?? 'open'} setTab={(q) => go({ queue: q })} open={(card) => go({ card })} openItem={ticket} />}
      {at.agents && <Agents {...every} v={agents} mode={meta?.mode ?? 'observe'} open={(item) => go({ ticket: item, from: 'agents' })} openPatterns={() => go({ patterns: true })} />}
      {at.alerts && <Alerts {...every} v={ck?.alerts} ck={ck} open={ticket} />}
      <TalkBanner t={t} v={talk} open={() => go({ talk: true })} />
      {at.talk && <Talk t={t} v={talk} factory={id} close={close} />}
      {demo.state ? <DemoCaption t={t} s={demo.state} label={demoStation} stop={demo.stop} /> : null}
      {at.efficiency && <Efficiency t={t} ck={ck} close={close} openReport={() => go({ report: true })} />}
      {at.report && <Report t={t} factory={id} days={(ck?.metrics?.throughput ?? []).map((d) => d.day)} close={close} back={() => go({ efficiency: true })} />}
      {at.waits && <Waits {...every} v={ck?.waits} machine={ck?.lists?.machine} open={ticket} />}
      {at.patterns && <Patterns t={t} v={room.patterns} back={() => go({ agents: true })} close={close} />}
      {at.ticket ? <Ticket {...every} factory={id} item={at.ticket} rev={agents} decisions={decisions?.open ?? []} goals={ck?.goals.rows ?? []} back={at.from ? () => go({ agents: true }) : undefined} /> : null}
      {at.rulings && <Rulings t={t} v={views.rulings as RulingsView | undefined} open={ticket} close={close} />}
      {at.search && <Search t={t} flow={flow} ck={ck} go={(to) => go('screen' in to ? (to.screen === 'goals' ? { sheet: 'goals' } : { [to.screen]: true }) : 'goal' in to ? { sheet: 'goals', goal: to.goal } : to)} close={close} />}
      <ListNav t={t} ck={ck} yours={queue?.length} onYours={toQueue} active={at.list} open={(list) => go({ list })} />
      {at.list ? <Lists t={t} ck={ck} yours={queue?.length} list={at.list} setList={(list) => go({ list })} open={ticket} close={close} /> : null}
      {at.sheet && (
        <section className="panel on" id="sheet" data-testid="sheet-goals">
          <div id="sheet-body">
            <Goals t={t} factory={id} lines={lines} now={now} ck={ck} free={meta?.drive?.free_slots} goal={at.goal} setGoal={(goal) => go({ sheet: 'goals', goal })} openTicket={ticket} />
          </div>
        </section>
      )}
      {at.nw && <NewWork t={t} meta={meta} close={(m) => (close(), m && setSaid(m))} />}
      <div className={`toast ${said ? 'on' : ''}`} data-testid="toast">
        {said}
      </div>
      {at.card ? <Focus {...every} pipeline={ck?.release_pipeline} v={decisions} factory={name} station={(s) => t(flow?.line?.stations.find((x) => x.id === s)?.group ?? s)} id={at.card} open={(card) => go({ card })} deferred={() => go({ queue: 'deferred' })} /> : null}
    </div>
  );
}
