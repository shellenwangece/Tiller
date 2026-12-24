// The top bar: what the factory did, who works, what it costs, what waits for the person; and the strip of stages under it.
import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import type { Readout as R } from '@tiller/protocol';
import { owner } from '../alerts/labels.ts';
import { checkTile, lateSources } from '../check/check.ts';
import { known, splitWords } from '../format.ts';
import { hhmm } from '../kit.tsx';
import { Mark } from '../mark.tsx';
import { command, openProject, SIDE_BY_SIDE } from '../stream.ts';
import { NO_SOURCE, type Open, type Room } from './room.tsx';

/** What the open-P0 tile opens: the card itself when there is one (`card` would name a decision, not a card), else the list. */
export function p0Target(open: { key: string }[]): Open {
  const [only, second] = open;
  return only && !second ? { ticket: only.key } : { list: 'p0' };
}

/** Keeps the header's tiles from overlapping: while they do not fit, the lowest-priority tile is hidden (never clipped). */
function useFitKpis() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const tiles = [...el.querySelectorAll<HTMLElement>('.kpi')];
      for (const x of tiles) x.removeAttribute('data-hide');
      for (const x of tiles.sort((a, b) => Number(a.dataset.prio) - Number(b.dataset.prio))) {
        if (el.scrollWidth <= el.clientWidth + 1) break;
        x.setAttribute('data-hide', '1');
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const mo = new MutationObserver(fit);
    mo.observe(el, { subtree: true, childList: true, characterData: true });
    document.fonts?.ready.then(fit).catch(() => undefined);
    return () => (ro.disconnect(), mo.disconnect());
  }, []);
  return ref;
}

/** A number of the bar; with `go` it is a button and its label ends in ›. The tile with the lowest `prio` goes first when they do not fit. */
function Kpi({ label, prio, go, id, cls = '', title, children }: { label: string; prio: number; go?: () => void; id?: string; cls?: string; title?: string; children: ReactNode }) {
  const Tag = go ? 'button' : 'div';
  return (
    <Tag className={`kpi ${cls}`} data-testid={id} data-prio={prio} onClick={go} title={title || undefined}>
      <span>{go ? `${label} ›` : label}</span>
      <b>{children}</b>
    </Tag>
  );
}

function switchLang(from: string) {
  const to = from === 'en' ? 'zh' : 'en';
  localStorage.setItem('tiller.lang', to);
  // `tiller status` speaks the page's language; the page changes whether the daemon heard it or not
  command('/api/lang', { lang: to }).catch(() => undefined);
  const q = new URLSearchParams(location.search);
  q.set('lang', to);
  location.search = q.toString();
}

function Alarms({ t, ck, go }: Room) {
  const a = ck?.alerts;
  if (!a) return null;
  /** The alert to name on the pill: the longest without an owner, else the coordinator's next one to go to the person. */
  const held = a.oldest_unacked ?? a.next_assigned;
  const due = held && hhmm(held.due.slice(0, 24));
  const title = [`${t('未确认告警')} ${a.unacked}`, a.assigned && `${t('归协调员')} ${a.assigned}`, `${t('已知晓')} ${a.acked}`, held && `${t('负责人')} ${owner(held.owner, t)} · ${t('时限')} ${due}`, a.patrol.stopped && t('巡逻已停')].filter(Boolean).join(' · ');
  return (
    <button className={`alertpill ${a.unacked ? '' : a.acked ? 'blue' : 'zero'} ${a.patrol.stopped ? 'stopped' : ''}`} data-testid="alert-pill" data-stopped={a.patrol.stopped ? '1' : '0'} title={title} onClick={() => go({ alerts: true })}>
      <span>{t('告警')}</span>
      <i>{a.unacked}</i>
      {a.assigned ? <i className="c" data-testid="alert-assigned">{a.assigned}</i> : null}
      {held ? <em data-testid="alert-owner">{`${owner(held.owner, t)} ${due}`}</em> : null}
      <i className="b">{a.acked}</i>
      {a.patrol.stopped ? <i className="w">!</i> : null}
    </button>
  );
}

function Yours({ t, lang, queue, go, ro }: Room) {
  const open = () => go({ queue: 'open' });
  if (!queue)
    return (
      <div className="youpill unknown">
        <i>?</i>
        {ro(undefined, String)}
      </div>
    );
  const n = queue.length;
  return (
    <div className={`youpill ${n ? '' : 'zero'}`} data-testid="youpill" role="button" tabIndex={0} onClick={open} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())}>
      <i>{n || '✓'}</i>
      <span>{n ? (lang === 'en' && n === 1 ? 'needs you' : t('件事等你')) : t('没有事等你')}</span>
    </div>
  );
}

/** The switch between all projects and one of them: buttons, or a list once there are too many for the bar. */
function Projects({ t, rows }: { t: Room['t']; rows: NonNullable<NonNullable<Room['meta']>['projects']> }) {
  const here = rows.find((x) => x.here)?.name ?? '';
  const badge = (n: number) => (
    <i data-testid="project-yours" title={`${t('等你')} ${n}`}>
      {n}
    </i>
  );
  if (rows.length > SIDE_BY_SIDE) {
    // a closed list shows one name: what waits in the others is one number beside it
    const elsewhere = rows.reduce((n, x) => n + (x.here ? 0 : x.yours), 0);
    return (
      <div className="projlist" data-testid="projects">
        <select aria-label={t('项目')} value={here} onChange={(e) => openProject(e.target.value)}>
          <option value="">{t('全部')}</option>
          {rows.map((x) => (
            <option key={x.name} value={x.name}>
              {!x.here && x.yours ? `${x.name} · ${t('等你')} ${x.yours}` : x.name}
            </option>
          ))}
        </select>
        {elsewhere ? badge(elsewhere) : null}
      </div>
    );
  }
  return (
    <nav className="tabs projs" aria-label={t('项目')} data-testid="projects">
      <button className={here ? '' : 'on'} aria-current={!here} onClick={() => here && openProject()}>
        <b>{t('全部')}</b>
      </button>
      {rows.map((x) => (
        <button key={x.name} className={x.here ? 'on' : ''} aria-current={x.here} title={x.name} onClick={() => !x.here && openProject(x.name)}>
          <b>{x.name}</b>
          {!x.here && x.yours ? badge(x.yours) : null}
        </button>
      ))}
    </nav>
  );
}

export function TopBar({ room, sheet }: { room: Room; sheet: boolean }) {
  const { t, now, ck, flow, meta, check, go, ro } = room;
  const drive = meta?.mode === 'drive';
  const ceiling = meta?.drive?.ceiling;
  const kpis = useFitKpis();
  const tile = checkTile(check, now, t);
  const none = flow ? NO_SOURCE : undefined;
  const hot = (r: R<number> | undefined) => (r && known(r) && r.v > 0 ? 'alarm' : '');
  const efficiency = () => go({ efficiency: true });
  const unread = room.talk?.unread;
  const openP0 = () => go(p0Target(ck?.lists?.p0 ?? []));
  // the bar has room for one late source by name; several are a number, and the title names them all
  const late = room.connected ? lateSources(check, now, t) : [t('正在连接')];
  return (
    <header className="panel" id="top">
      <div className="brand">
        <Mark />
        Tiller
      </div>
      <div className="proj">
        {meta?.projects ? (
          <Projects t={t} rows={meta.projects} />
        ) : (
          <b>{meta?.factory.name ?? '…'}</b>
        )}
        <small data-testid="late" title={late.join('\n') || undefined}>{late.length > 1 ? t('{n} 个数据源过期').replace('{n}', String(late.length)) : late[0]}</small>
        {meta?.projects ? null : (
          <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
      <div className={`mode ${drive ? '' : 'observe'}`} data-testid="mode">
        <i />
        <span>{t(drive ? '驾驶' : '观察')}</span>
        {meta?.effects === 'shadow' ? <small style={{ color: 'var(--ink3)', fontWeight: 500 }}>{t('影子')}</small> : null}
      </div>
      <nav className="tabs">
        <button className={sheet ? '' : 'on'} onClick={() => go()}>
          {t('工厂')}
        </button>
        <button className={sheet ? 'on' : ''} data-testid="tab-goals" onClick={() => go({ sheet: 'goals' })}>
          {t('目标列表')}
        </button>
        <button data-testid="tab-rulings" onClick={() => go({ rulings: true })}>
          {t('决定记录')}
        </button>
      </nav>
      <div id="kpis" ref={kpis}>
        <div className="kg" data-g="work" data-label={t('工作')}>
          <Kpi label={t('今天完成')} prio={9}>
            {ro(ck?.done_today ?? flow?.done_today, String)}
            <small>
              {t('昨天')} {ro(ck?.done_yesterday ?? none, String)}
            </small>
          </Kpi>
          <Kpi label={t('交付周期')} prio={2}>
            {ro(ck?.lead_time_median_min ?? flow?.lead_time_median_min, (x) => (x >= 120 ? `${(x / 60).toFixed(1)} ${t('小时')}` : `${x} ${t('分')}`))}
            <small>{t('中位')}</small>
          </Kpi>
          {ck?.nobody ? (
            <Kpi label={t('没人管')} go={() => go({ list: 'none' })} id="kpi-nobody" prio={8} cls={hot(ck.nobody)}>
              {ro(ck.nobody, String)}
            </Kpi>
          ) : null}
          {room.queue ? (
            <Kpi label={t('等你')} go={() => go({ queue: 'open' })} id="kpi-waits" prio={8} cls={room.queue.length > 0 ? 'look' : ''}>
              {room.queue.length}
            </Kpi>
          ) : null}
          {tile ? (
            <Kpi label={t('数据不一致')} go={efficiency} id="kpi-check" prio={tile.bad ? 9 : 5} cls={tile.bad ? 'alarm' : ''} title={tile.title}>
              {tile.n ?? '—'}
              <small>{tile.small}</small>
            </Kpi>
          ) : null}
          <Kpi label={t('未结 P0')} go={openP0} id="kpi-p0" prio={9} cls={hot(ck?.p0_open)}>
            {ro(ck?.p0_open ?? none, String)}
          </Kpi>
        </div>
        <div className="kg" data-g="ai" data-label="AI">
          <Kpi label={t('AI 在干活')} go={() => go({ agents: true })} id="kpi-agents" prio={8}>
            {ro(room.atWork, String)}
            {typeof ceiling === 'number' ? <small>/ {ceiling}</small> : null}
            {room.agents?.split ? <small data-testid="kpi-ai-cards">{`· ${splitWords(room.agents.split, t).join(' · ')}`}</small> : null}
          </Kpi>
          {ck?.metrics ? (
            <Kpi label={t('AI 今天工作')} go={efficiency} id="kpi-ai-hours" prio={7}>
              {ro(ck.metrics.ai_hours.today, String)}
              <small>{t('小时')}</small>
            </Kpi>
          ) : null}
        </div>
      </div>
      <button className="newwork" data-testid="newbtn" onClick={() => go({ nw: true })}>
        <b>+</b>
        <span>{t('新工作')}</span>
      </button>
      <button className="tool" data-testid="talk-open" onClick={() => go({ talk: true })}>
        {t('说话')}
        {unread ? <span className="tk-n" data-testid="talk-unread">{unread}</span> : null}
      </button>
      <button className="tool" data-testid="langbtn" onClick={() => switchLang(room.lang)}>
        {room.lang === 'en' ? '中' : 'EN'}
      </button>
      <Yours {...room} />
      <Alarms {...room} />
      <button className="ask" data-testid="search" onClick={() => go({ search: true })}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="M21 21l-4.3-4.3" />
        </svg>
        <span>{t('搜索')}</span>
        <kbd>Ctrl K</kbd>
      </button>
    </header>
  );
}

/** The stages with their counts. A line with release steps has no strip: the numbered chips on its belts are the strip. */
export function Strip({ t, meta, flow, ck, ro, as }: Room) {
  const stations = flow?.line?.stations ?? [];
  if (ck && stations.some((x) => x.release)) return null;
  const groups = flow?.line?.stage_groups ?? [];
  const counts = ck?.group_counts ?? flow?.group_counts;
  const release = ck?.release && known(ck.release.items) ? ck.release : undefined;
  const gate = (
    <span className="hot" data-testid="strip-release">
      {t('放行')}
      <b>{ro(as(ck?.release_journey?.gate?.waiting ?? ck?.lists?.release.length), String)}</b>
    </span>
  );
  return (
    <div className="panel" id="pipe">
      {flow ? <em>{`${groups.length} ${t('段')}`}</em> : ro(undefined, String)}
      {groups.map((g, i) => (
        <Fragment key={g}>
          {i ? <i>›</i> : null}
          {release && i && i === groups.length - 1 ? (
            <>
              {gate}
              <i>›</i>
            </>
          ) : null}
          <span>
            {t(g)}
            <b>{ro(as(counts?.[g] ?? 0), String)}</b>
          </span>
        </Fragment>
      ))}
      {release && groups.length <= 1 ? (
        <>
          <i>›</i>
          {gate}
        </>
      ) : !release && flow && meta?.scope?.test_site !== false && !stations.some((x) => x.kind === 'deploy') ? (
        <>
          <i>›</i>
          <span className="off">
            {t('测试站')}
            <u>{t('接上后开')}</u>
          </span>
        </>
      ) : null}
    </div>
  );
}
