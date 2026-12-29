// One drawer pattern for every thing in the factory (station, line sign, runner host, machine, heavy bays, the
// release journey): a title, a row of numbers, then a list. The numbers are the daemon's; this file formats them.
import type { AgentsView, CockpitView, FlowLine, Holder, MachineCard, MachinesView, SessionRow, StationStats } from '../views.ts';
import { agentName, stateText, stepText } from '../agents/Agents.tsx';
import { fxWords, ranFor, unreadWord, waitedFor , NO_AI, NO_CARD } from '../room/jobs.ts';
import { aiOn, ROLE } from '../room/who.ts';
import { FX_COLOR, testSteps } from '@tiller/world';
import { Readout } from '../readout/Readout.tsx';
import { gb, known, pct, since, ticketTitle } from '../format.ts';
import { CARD_WORD } from '@tiller/protocol';
import { HOLDER_COLOR } from '@tiller/world';
import { DispatchBlocks, classText } from '../dispatch/Blocks.tsx';
import { HOLD_WORD, TestRoom } from '../release/Release.tsx';
import { ReleaseDrawer } from '../release/Journey.tsx';
import { E2eSection } from '../e2e/E2e.tsx';
import { waitsText } from '../lists/waits.ts';
import { allHeavy } from '../room/bays.ts';

type T = (zh: string) => string;

/** `also`: the other lines whose station of this id the number counts too (the yard at the end of the release road). */
export type DrawerOf = { k: 'station'; line: string; id: string; also?: string[] } | { k: 'line'; id: string } | { k: 'rack'; host: string } | { k: 'machine'; id: string } | { k: 'heavy' } | { k: 'release' } | { k: 'e2e' } | { k: 'worker'; id: string };

/** A card's words (legend, drawers, lists): the one table, `CARD_WORD`. */
export const HOLDER_WORD = Object.fromEntries(Object.entries(CARD_WORD).map(([k, w]) => [k, w.zh])) as Record<Holder, string>;
/** The lamps of an open card that has been begun. */
export const HOLDERS: Holder[] = ['ai', 'machine', 'queued', 'ci', 'deploy', 'step', 'stuck', 'parked', 'you', 'outside', 'none'];

const mins = (m: number | null, t: T) => (m === null ? '–' : m >= 1440 ? `${(m / 1440).toFixed(1)} ${t('天')}` : m >= 90 ? `${(m / 60).toFixed(1)} ${t('小时')}` : `${m} ${t('分')}`);

function Num({ label, children, hot }: { label: string; children: React.ReactNode; hot?: boolean }) {
  return (
    <div className={`dn${hot ? ' hot' : ''}`}>
      <b>{children}</b>
      <span>{label}</span>
    </div>
  );
}

export function Drawer(p: { t: T; now: number; of: DrawerOf; ck?: CockpitView; lines: FlowLine[]; machines?: MachinesView; /** The AIs at work, to say which one runs a heavy job. */ live?: SessionRow[]; lineName: (id: string) => string; agents?: AgentsView; releasePanel?: string; close: () => void; openTicket: (key: string) => void; openRecord?: () => void }) {
  const { t, of, ck } = p;
  const lineOf = (id: string) => p.lines.find((l) => l.id === id);
  const held = ck?.release_pipeline?.merge_held ?? {};
  let title = '';
  let body: React.ReactNode = null;
  if (of.k === 'station') {
    const L = lineOf(of.line);
    const st = L?.stations.find((s) => s.id === of.id);
    const own = ck?.stations?.[of.line]?.[of.id];
    // the test station of the drawing also has what waits for its acceptance
    const site = L && testSteps(L.stations);
    const test = site?.test === of.id;
    const more = [...(of.also ?? []).flatMap((l) => ck?.stations?.[l]?.[of.id] ?? []), ...(test ? (site?.desks ?? []).flatMap((d) => ck?.stations?.[of.line]?.[d] ?? []) : [])];
    const s: StationStats | undefined = own && { ...own, count: more.reduce((n, x) => n + x.count, own.count), ai: more.reduce((n, x) => n + x.ai, own.ai), you: more.reduce((n, x) => n + x.you, own.you), items: [...own.items, ...more.flatMap((x) => x.items)] };
    title = `${p.lineName(of.line)} · ${t(test ? '测试站' : (st?.name ?? st?.group ?? of.id))}`;
    body = s ? (
      <>
        <div className="dnums">
          <Num label={t('件')}>{s.count}</Num>
          <Num label={t('AI 在上面')}>{s.ai}</Num>
          <Num label={t('等你')}>{s.you}</Num>
          <Num label={s.bottleneck ? `${t('总等待')} · ${t('最堵')}` : t('总等待')} hot={s.bottleneck}>
            {mins(s.wait_min, t)}
          </Num>
          <Num label={t('中位停留')}>
            <Readout r={s.median_dwell_min} fmt={(v) => mins(Math.round(v), t)} t={t} now={p.now} />
          </Num>
        </div>
        {ck?.dispatch && (st?.kind === 'intake' || st?.kind === 'ready' || st?.kind === 'work') ? <DispatchBlocks t={t} view={ck.dispatch} /> : null}
        {st?.kind === 'review' && ck?.e2e ? <E2eSection view={ck.e2e} t={t} now={p.now} open={p.openTicket} /> : null}
        {ck?.step_sources?.[of.line]?.[of.id]?.setup ? (
          <div className="dsetup" data-testid="drawer-setup">
            {t(ck.step_sources[of.line]?.[of.id]?.setup ?? '')}
          </div>
        ) : null}
        {st?.kind === 'deploy' && ck?.release_pipeline ? <TestRoom site={ck.release_pipeline.test_site} t={t} open={p.openTicket} /> : null}
        <ul className="dlist">
          {[...s.items].sort((a, b) => Number(b.holder === 'you') - Number(a.holder === 'you')).map((it) => (
            <li key={it.key}>
              <button data-item={it.key} className={held[it.key] ? 'heldrow' : undefined} onClick={() => p.openTicket(it.key)}>
                <i style={{ background: HOLDER_COLOR[it.holder] }} />
                <b>{it.key}</b>
                <span>{ticketTitle(it.title)}</span>
                <em data-wait={it.wait?.status} title={it.waits?.hand}>
                  {[t(HOLDER_WORD[it.holder]), it.wait ? '' : waitsText(t, it.waits)].filter(Boolean).join(' · ')}
                  {it.wait ? ` · ${new Date(Date.parse(it.wait.check_at.slice(0, 24))).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}${it.wait.unmet ? ` · ${t('没满足')} ${it.wait.unmet}` : ''}` : ''}
                </em>
                {held[it.key] ? (
                  <u className="held" data-testid="held-reason" title={held[it.key]?.pr}>
                    {`${t('没合并')}：${held[it.key]?.reasons.map((r) => t(HOLD_WORD[r] ?? r)).join(' · ')}`}
                  </u>
                ) : null}
                {it.holder !== 'you' && it.waits?.for !== 'verify' &&it.waits?.for !== 'time' && ck?.dispatch?.items[it.key] && ck.dispatch.items[it.key]?.class !== 'running' ? (
                  <u className={`dclass ${ck.dispatch.items[it.key]?.class}`} data-testid="dispatch-class" data-class={ck.dispatch.items[it.key]?.class}>
                    {classText(ck.dispatch.items[it.key] as NonNullable<CockpitView['dispatch']>['items'][string], t)}
                  </u>
                ) : null}
                <small>{mins(it.age_min, t)}</small>
              </button>
            </li>
          ))}
        </ul>
      </>
    ) : (
      <Readout r={undefined} fmt={String} t={t} now={p.now} />
    );
  } else if (of.k === 'line') {
    const L = lineOf(of.id);
    const sign = ck?.line_signs?.find((x) => x.id === of.id);
    title = p.lineName(of.id);
    body = (
      <>
        <div className="drule">
          <span>{t('规则')}</span>
          <b data-testid="line-rule">{sign?.rule ? t(sign.rule) : t('其余的卡')}</b>
        </div>
        <ul className="dsteps">
          {(L?.stations ?? []).map((s, i) => (
            <li key={s.id}>
              <em>{i + 1}</em>
              {t(s.name ?? s.group ?? s.id)}
              <b>{(ck?.line_station_counts[of.id]?.[s.id] ?? 0) + (ck?.line_station_counts[of.id]?.[`before:${s.id}`] ?? 0)}</b>
            </li>
          ))}
        </ul>
      </>
    );
  } else if (of.k === 'rack' || of.k === 'machine') {
    const name = of.k === 'rack' ? of.host : of.id;
    const host = ck?.hosts.find((h) => h.name === name);
    const m: MachineCard | undefined = p.machines?.machines.find((x) => x.name === name || (of.k === 'machine' && x.name === of.id));
    title = name;
    body = (
      <>
        {host ? (
          <ul className="dlist runners">
            {ck?.runners.rows
              .filter((r) => r.host === name)
              .map((r) => (
                <li key={r.name}>
                  <i style={{ background: r.unread ? FX_COLOR.unread : !r.online ? '#8892a8' : r.busy ? '#2f62e0' : '#35d0a2' }} />
                  <b>{r.name}</b>
                  <em>{r.unread ? unreadWord(t, r.unread) : t(!r.online ? '离线' : r.busy ? '在忙' : '空闲')}</em>
                </li>
              ))}
          </ul>
        ) : null}
        {m ? (
          <>
            <div className="dnums">
              <Num label="CPU">
                <Readout r={m.cpu_pct} fmt={pct} t={t} now={p.now} />
              </Num>
              <Num label={t('内存')}>
                <Readout r={m.mem_used_pct} fmt={pct} t={t} now={p.now} />
              </Num>
              <Num label={t('可用内存')}>
                <Readout r={m.mem_avail_gb} fmt={gb} t={t} now={p.now} />
              </Num>
            </div>
            <ul className="dlist disks" data-testid="drawer-disks">
              {m.disks.map((d) => (
                <li key={d.mount}>
                  <b>{d.mount}</b>
                  <span className="bar">
                    <i style={{ width: known(d.used_pct) ? `${d.used_pct.v}%` : 0, background: known(d.used_pct) && d.used_pct.v >= 90 ? '#e5484d' : known(d.used_pct) && d.used_pct.v >= 75 ? '#f2c94c' : '#35d0a2' }} />
                  </span>
                  <em>
                    <Readout r={d.used_pct} fmt={pct} t={t} now={p.now} />
                  </em>
                  <small>
                    <Readout r={d.free_gb} fmt={gb} t={t} now={p.now} /> {t('空闲')}
                  </small>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="dnone">
            {t('磁盘')} · <Readout r={{ unknown: 'not_connected', fix: { label: 'tiller node' } }} fmt={String} t={t} now={p.now} />
          </div>
        )}
      </>
    );
  } else if (of.k === 'worker') {
    // who this person is, on which card, and how far it got
    const run = p.agents?.rows.find((r) => r.session === of.id);
    const over = run ? undefined : p.agents?.done.find((r) => r.session === of.id);
    const r = run ?? over;
    const at = r?.item ? ck?.items[r.item] : undefined;
    const L = at ? (lineOf(at.line) ?? p.lines[0]) : undefined;
    const step = L?.stations.findIndex((s) => s.id === at?.station.replace(/^before:/, '')) ?? -1;
    const st = L?.stations[step];
    title = r ? `${t(ROLE[r.role ?? 'worker'] ?? r.role ?? '')} · ${agentName(r)}` : t('AI');
    const facts: [string, React.ReactNode][] = r
      ? [
          ['工单', r.item ? `${r.item}${r.title ? ` · ${ticketTitle(r.title)}` : ''}` : t('没挂卡')],
          ['做到哪步', st && at ? `${p.lineName(at.line)} · ${t(st.name ?? st.group ?? st.id)} (${step + 1}/${L?.stations.length})` : '—'],
          ['这一步', run ? stepText(t, run) : over?.stage ? t(over.stage) : '—'],
          ['状态', run ? stateText(t, run) : t('已结束')],
          ['开工', r.started ? since(r.started, p.now, t) : '—'],
          ['最近进展', run?.last_progress ? since(run.last_progress, p.now, t) : over ? since(over.ended, p.now, t) : '—'],
          ['机器', r.machine],
          ['会话', of.id],
          // the tests of a session are read from its output, which Tiller has only of the runs it started
          ...(run && !run.attempt && run.role !== 'coordinator' ? [['跑测试', t('看不到（不是 Tiller 启动的会话）')] as [string, React.ReactNode]] : []),
        ]
      : [];
    body = r ? (
      <>
        <dl className="dfacts" data-testid="worker-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {r.item && !r.item.startsWith('DRAFT-') ? (
          <button className="back" data-item={r.item} onClick={() => p.openTicket(r.item as string)}>
            {t('打开工单')} ›
          </button>
        ) : null}
      </>
    ) : (
      <Readout r={undefined} fmt={String} t={t} now={p.now} />
    );
  } else if (of.k === 'e2e') {
    title = t('CI · E2E');
    body = <E2eSection view={ck?.e2e} t={t} now={p.now} open={p.openTicket} />;
  } else if (of.k === 'heavy') {
    const pool = allHeavy(p.machines);
    const local = p.machines?.machines.find((x) => x.name === p.machines?.local) ?? p.machines?.machines[0];
    title = t('重任务位');
    const jobs = pool && known(pool) ? (pool.v.jobs ?? []) : [];
    const waiting = pool && known(pool) ? (pool.v.waiting ?? []) : [];
    const what = (j: { kind: keyof ReturnType<typeof fxWords>; card?: string; repo?: string }) => [fxWords(t)[j.kind], j.card ?? `${t('卡')}: ${t(j.kind === 'unknown' ? '看不出' : NO_CARD)}`, j.repo].filter(Boolean).join(' · ');
    body = (
      <>
        <div className="dnums">
          <Num label={t('在跑')}>
            <Readout r={pool} fmt={(v) => `${v.used} / ${v.total}`} t={t} now={p.now} />
          </Num>
          <Num label={t('排队')}>{pool && known(pool) && pool.v.queued !== undefined ? pool.v.queued : <Readout r={{ unknown: 'not_supported' }} fmt={String} t={t} now={p.now} />}</Num>
        </div>
        <ul className="dlist" data-testid="drawer-jobs">
          {jobs.map((j) => (
            <li key={j.slot}>
              <button disabled={!j.card} onClick={() => j.card && p.openTicket(j.card)}>
                <i style={{ background: FX_COLOR[j.kind] }} />
                <b>{j.slot}</b>
                <span>{what(j)}</span>
                <em>{`AI: ${aiOn(t, p.live ?? [], local?.name ?? '', j.card) ?? t(NO_AI)}`}</em>
                <small>{ranFor(t, j.since, p.now)}</small>
              </button>
            </li>
          ))}
        </ul>
        {waiting.length ? (
          <>
            <div className="dsub">{t('等重任务位')}</div>
            <ul className="dlist" data-testid="drawer-waiting">
              {waiting.map((j, i) => (
                <li key={i}>
                  <button disabled={!j.card} onClick={() => j.card && p.openTicket(j.card)}>
                    <i style={{ background: FX_COLOR[j.kind] }} />
                    <b>{i + 1}</b>
                    <span>{what(j)}</span>
                    <em>{`AI: ${aiOn(t, p.live ?? [], local?.name ?? '', j.card) ?? t(NO_AI)}`}</em>
                    <small>{waitedFor(t, j.since, p.now)}</small>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </>
    );
  } else {
    title = t('发布');
    body = ck?.release_journey ? <ReleaseDrawer t={t} now={p.now} ck={ck} line={p.lines.find((l) => !l.rule) ?? p.lines[0]} {...(p.releasePanel ? { panel: p.releasePanel } : {})} open={p.openTicket} {...(p.openRecord ? { record: p.openRecord } : {})} /> : null;
  }
  return (
    <aside className="panel drawer" data-testid="drawer" data-of={of.k}>
      <header>
        <b>{title}</b>
        <button className="x" aria-label={t('关闭')} onClick={p.close}>
          ×
        </button>
      </header>
      {body}
    </aside>
  );
}
