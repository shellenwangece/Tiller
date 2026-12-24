// The pages as markup, for a test that draws them of a factory's own views and holds each number against the rows it
// opens. Nothing of the product imports this.
import { ONE_REPO_ONE_MACHINE } from '@tiller/world';
import type { ComponentProps, ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Agents } from '../agents/Agents.tsx';
import { Alerts } from '../alerts/Alerts.tsx';
import { Queue } from '../decisions/Decisions.tsx';
import { Drawer, type DrawerOf } from '../factory/Drawer.tsx';
import { Goals } from '../goals/Goals.tsx';
import { makeT } from '../i18n.ts';
import { ListNav } from '../lists/ListNav.tsx';
import { Lists } from '../lists/Lists.tsx';
import { Board } from '../readonly/Board.tsx';
import type { RoView } from '../readonly/view.ts';
import { VersionsDesk } from '../release/VersionsDesk.tsx';
import { inputOf } from '../room/Plant.tsx';
import { ReleaseBanner } from '../release/Journey.tsx';
import { roomOf } from '../room/room.tsx';
import { TopBar } from '../room/Top.tsx';
import type { ListId } from '../views.ts';
import { Waits } from '../waits/Waits.tsx';

export { accepted, finished, goalRows, holderRows, stationRows } from '../readonly/rows.ts';
export { layoutOf, sceneOf } from '../readonly/scene.ts';

const t = makeT('zh');
const nothing = (): void => undefined;
const html = (x: ReactElement): string => renderToStaticMarkup(x);

/** The desk's pages of these views, as the stream sends them. */
export function desk(views: Record<string, unknown>, now: number) {
  const room = roomOf(views, { t, now, lang: 'zh', connected: true, go: nothing });
  const { ck, queue, lines } = room;
  const every = { t, now, close: nothing };
  const goals = (first?: ComponentProps<typeof Goals>['first'], goal?: string) => html(<Goals t={t} factory="f" lines={lines} now={now} ck={ck} free={1} goal={goal} setGoal={nothing} openTicket={nothing} {...(first ? { first } : {})} />);
  return {
    queueLength: queue?.length,
    top: () => html(<TopBar room={room} sheet={false} />),
    nav: () => html(<ListNav t={t} ck={ck} yours={queue?.length} onYours={nothing} active={undefined} open={nothing} />),
    list: (list: ListId) => html(<Lists t={t} ck={ck} lines={lines} yours={queue?.length} list={list} setList={nothing} open={nothing} close={nothing} />),
    queue: () => html(<Queue {...every} lang="zh" v={room.decisions} {...(queue ? { queue } : {})} factory="f" tab="open" setTab={nothing} open={nothing} />),
    alerts: (first: 'open' | 'assigned' | 'asked' | 'acked') => html(<Alerts {...every} v={ck?.alerts} ck={ck} open={nothing} first={first} />),
    agents: () => html(<Agents {...every} v={room.agents} mode="drive" open={nothing} openPatterns={nothing} />),
    waits: () => html(<Waits {...every} v={ck?.waits} machine={ck?.lists.machine} open={nothing} />),
    goals,
    drawer: (of: DrawerOf) => html(<Drawer {...every} of={of} {...(ck ? { ck } : {})} lines={lines} lineName={(l) => l} openTicket={nothing} />),
    banner: () => html(<ReleaseBanner t={t} now={now} ck={ck} open={nothing} />),
    plant: () => inputOf(room, ONE_REPO_ONE_MACHINE, undefined),
    versions: () => (ck?.release_journey?.versions ? html(<VersionsDesk v={ck.release_journey.versions} t={t} open={nothing} close={nothing} />) : ''),
  };
}

export const phone = (v: RoView): string => html(<Board v={v} t={t} />);
