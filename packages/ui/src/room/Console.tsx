// The control room: every dial in its group, the services and one card per machine.
import { Children, isValidElement, type ReactNode } from 'react';
import type { Readout as R } from '@tiller/protocol';
import { ago, big, fixed, gb, known, pct, since, splitWords, usd } from '../format.ts';
import { Gauge, LevelBar, type Zone } from '../hud.tsx';
import { unreadWord } from './jobs.ts';
import { allHeavy } from './bays.ts';
import { quotaNote, quotaRows, quotaTitle } from '../quota.ts';
import type { Shown } from '../readout/Readout.tsx';
import type { Fresh } from '../readout/readout.ts';
import { ServicesGroup } from '../services/Services.tsx';
import type { CockpitView, MachineCard } from '../views.ts';
import { machineTone, NODE_MISSING, NO_SOURCE, type Room } from './room.tsx';

/** The colour bands of a dial, each from the end of the one before: bands('ok', 70, 'warn', 90). */
function bands(...xs: (Zone[2] | number)[]): Zone[] {
  const out: Zone[] = [];
  for (let i = 0; i < xs.length; i += 2) out.push([out.at(-1)?.[1] ?? 0, xs[i + 1] as number, xs[i] as Zone[2]]);
  return out;
}
const LEFT = bands('bad', 10, 'warn', 25, 'ok', 100);

/** The scale end of a dial whose range has no natural top: the next 1, 2, 5 step at or over the reading (drawing only). */
function scaleTop(v: number | undefined, floor: number): number {
  if (v === undefined || !(v > floor)) return floor;
  const e = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].map((k) => k * e).find((x) => x >= v) ?? 10 * e) as number;
}
/** A reading with no source at all (not connected, not supported, out of view) cannot get one by waiting: its dial is left out, not drawn empty. */
const gone = (r: R<unknown> | undefined): boolean => !!r && 'unknown' in r && ['not_connected', 'not_supported', 'out_of_view'].includes(r.unknown);
/** A feed that failed with a reason stays on screen as 'not connected' with the reason; one that was never set up drops out. */
const failing = (r: R<unknown> | undefined) => (r && 'unknown' in r && r.fix ? undefined : r);

type Dial = { max?: number; zones: Zone[]; sub?: string; title?: string; /** Leaves the dial out when this reading has no source. */ raw?: R<unknown> };
/** A dial from a readout: unknown draws a dim face with a dash and the reason as its one short line. */
function dial(s: Shown, label: string, { raw, sub, title, ...o }: Dial) {
  if (gone(raw)) return null;
  const unk = s.form === 'unknown';
  return <Gauge key={label} unknown={unk} at={s.at} text={unk ? '—' : s.text} label={label} title={(!unk && title) || s.title || undefined} {...o} sub={unk ? s.note : (sub ?? s.note)} />;
}

export function Console({ room }: { room: Room }) {
  const { t, now, ck, local, machines, gateway, cost, sessions, services, sh, as } = room;
  const or = <V,>(r: R<V> | undefined): R<V> | undefined => r ?? (sessions ? NO_SOURCE : undefined);
  const mine = <V,>(r: R<V> | undefined): R<V> | undefined => (local ? r : machines ? NODE_MISSING : undefined);
  const is = { fresh: 'S10' as Fresh };
  const polled = { fresh: 'P120' as Fresh };
  // each group is as wide as what it holds, so that every dial gets the same room; a group with no dial is left out
  const group = (label: string, dials: ReactNode, className = '') => {
    const n = Children.toArray(isValidElement<{ children: ReactNode }>(dials) ? dials.props.children : dials).length;
    return n ? (
      <div className={`grp${className}`} style={{ flexGrow: n }}>
        <h5>{t(label)}</h5>
        <div>{dials}</div>
      </div>
    ) : null;
  };
  const END: Record<string, [string, number]> = { FINISHED: ['成功', 100], ERRORED: ['失败', 0], CANCELED: ['已取消', 50], success: ['成功', 100], failure: ['失败', 0] };

  const quota = quotaRows(ck?.quota ?? {}, t).map(({ label, r }) => {
    // Claude is asked every few minutes: its reading ages by the clock. Codex reports only while it runs: its last one stays, and says so.
    const s = sh(r, (v) => pct(v.remaining_pct), { fresh: known(r) && r.v.unused_since ? 'E' : 'P900', draw: (v) => v.remaining_pct });
    const q = known(r) ? { at: r.at, ...r.v } : undefined;
    return dial(s, label, { zones: LEFT, raw: r, ...(q ? { title: quotaTitle(q, now, t), ...(s.form === 'value' ? { sub: quotaNote(q, now, t) } : {}) } : {}) });
  });
  // the page of a project leaves out what the project does not have
  const scope = room.meta?.scope;
  const runsToday = ck?.ci && known(ck.ci.runs_today) ? ck.ci.runs_today.v : undefined;
  const failMax = Math.max(1, runsToday ?? 10);
  const ahead = sh(or(ck?.release?.commits), String);
  const aheadMax = scaleTop(ahead.at, 50);
  const e2e = ck?.ci?.e2e_last;
  const wait = sh(as(ck?.release_journey?.gate?.waiting ?? ck?.lists?.release.length), String);
  const waitMax = scaleTop(wait.at, 20);
  // accepted changes go on by themselves (REQ-649, REQ-650): what waits is no warning
  const auto = !!ck?.release_journey?.versions?.auto;
  const eas = gateway?.eas;
  const built = eas && known(eas) ? eas.v : undefined;
  const spend = sh(cost?.today, usd);
  const spendMax = scaleTop(spend.at, 50);
  const hit = ck ? ck.tokens.cache_hit_pct : gateway?.cache_hit_rate;
  const ceiling = room.meta?.drive?.ceiling;
  const seats = ceiling ?? 4;
  const heavy = allHeavy(machines);
  const slots = heavy && known(heavy) ? heavy.v.total : 8;
  const racks = ck?.runners?.total ?? 0;
  const tok = sh(or(ck?.tokens.out_per_s), big, is);
  const tokMax = scaleTop(tok.at, 200);
  const cores = sh(mine(local?.cores), (c) => `${c} ${t('核')}`, is);
  const coreN = cores.at ?? 8;
  // One card per machine: the machines that push or are polled, and the runner hosts; a name in both is one card.
  const own = [...(machines?.machines ?? [])].sort((a, b) => Number(b.name === machines?.local) - Number(a.name === machines?.local));
  const hosts = ck?.hosts ?? [];
  const cards: HostCardData[] = [...own.map((m) => ({ name: m.name, local: m.name === machines?.local, m, host: hosts.find((h) => h.name === m.name) })), ...hosts.filter((h) => !own.some((m) => m.name === h.name)).map((host) => ({ name: host.name, local: false, host }))];
  return (
    <section className={`panel${services?.services.length ? ' has-svc' : ''}${own.some((m) => m.freshness !== 'stale') ? ' has-live' : ''}`} id="console">
      <div className="chead">
        <b>{t('控制室')}</b>
        <span className="lg">
          {[['ok', '正常'], ['run', '在跑'], ['warn', '要看'], ['bad', '出错'], ['idle', '待命']].flatMap(([k, word]) => [<i key={k} className={k} />, <span key={word}>{t(word as string)}</span>])}
        </span>
        {room.connected ? <em>{t('实时')}</em> : null}
      </div>
      <div className="grow">
        {group('额度剩余', quota, ' quota')}
        {group('流水线 · 质量', (
          <>
            {scope && !ck?.ci ? null : dial(sh(or(ck?.ci?.running), String), t('CI 排队'), { max: 10, zones: bands('ok', 2.5, 'warn', 6, 'bad', 10), sub: runsToday === undefined ? '' : `${t('今天')} ${runsToday} ${t('次')}` })}
            {scope && !ck?.ci ? null : dial(sh(or(ck?.ci?.failed_today), (n) => (runsToday === undefined ? String(n) : `${n} / ${runsToday}`)), t('CI 失败'), { max: failMax, zones: bands('ok', 0.5, 'bad', failMax), sub: t('次') })}
            {scope && !ck?.release ? null : dial(ahead, t('未进 main'), { max: aheadMax, zones: bands('ok', 20, 'warn', 40, 'bad', aheadMax), sub: t('个提交') })}
            {scope && !e2e ? null : dial(sh(or(e2e), (v) => t(END[v.conclusion]?.[0] ?? v.conclusion), { draw: (v) => (v.conclusion === 'success' ? 100 : 0) }), t('E2E 全量'), { zones: bands('bad', 90, 'ok', 100), sub: e2e && known(e2e) ? since(e2e.v.at, now, t) : '' })}
            {dial(sh(or(ck?.first_time_right_pct), pct), t('一次做对'), { zones: bands('bad', 60, 'warn', 80, 'ok', 100), sub: t('30 天') })}
            {scope && !ck?.release ? null : dial(wait, t(auto ? '待上线' : '待放行'), { max: waitMax, zones: bands(wait.at && !auto ? 'warn' : 'info', waitMax), sub: t('项') })}
            {scope && !eas ? null : dial(sh(eas, (v) => t(END[v.status]?.[0] ?? '进行中'), { draw: (v) => END[v.status]?.[1] ?? 50 }), t('EAS 构建'), { raw: failing(eas), zones: bands('bad', 40, 'warn', 90, 'ok', 100), sub: built?.completed_at ? since(built.completed_at, now, t) : (built?.platform ?? '') })}
            {dial(sh(gateway?.remote, (v) => (v.remaining >= 1000 ? `${(v.remaining / 1000).toFixed(1)}k` : String(v.remaining)), { ...polled, draw: (v) => (v.limit ? (100 * v.remaining) / v.limit : 0) }), t('GitHub API'), { raw: failing(gateway?.remote), zones: LEFT, sub: t('本小时剩余') })}
          </>
        ))}
        {group('开销', (
          <>
            {dial(sh(or(ck?.overhead_pct), pct), t('编排开销'), { zones: bands('ok', 70, 'warn', 90, 'bad', 100), raw: ck?.overhead_pct })}
            {dial(spend, t('按 API 价折算'), { raw: cost?.today, max: spendMax, zones: bands('info', spendMax), sub: t('今天') })}
            {dial(ck ? sh(ck.tokens.cache_hit_pct, pct) : sh(gateway?.cache_hit_rate, (v) => pct(v * 100), { ...polled, draw: (v) => v * 100 }), t('缓存命中'), { raw: hit, zones: bands('warn', 50, 'ok', 100), sub: t(ck ? '提示词缓存' : '网关 · 1 小时') })}
          </>
        ))}
        {group('开发机', (
          <>
            {dial(sh(room.atWork, String), t('AI 在干活'), { max: seats, zones: bands('info', seats * 0.8, 'warn', seats), sub: [typeof ceiling === 'number' ? `${t('上限')} ${ceiling}` : '', ...(room.agents?.split ? splitWords(room.agents.split, t) : [])].filter(Boolean).join(' · ') })}
            {dial(sh(mine(heavy ?? { unknown: 'not_supported', fix: { label: 'tiller node --heavy-dir <dir>' } }), (v) => `${v.used} / ${v.total}`, { ...is, draw: (v) => v.used }), t('heavy 槽'), { raw: heavy, zones: bands('info', slots * 0.74, 'warn', slots), max: slots })}
            {scope && !racks ? null : dial(sh(or(ck?.runners?.busy), (v) => `${v} / ${racks}`), t('runner 在忙'), { max: racks || 1, zones: bands('info', (racks || 1) * 0.7, 'warn', racks || 1), sub: ck?.runners && known(ck.runners.online) ? `${t('在线')} ${ck.runners.online.v}` : '' })}
            {dial(sh(mine(local?.load1), fixed(1), is), t('本机负载'), { raw: mine(local?.load1), max: coreN * 1.5, sub: cores.text, zones: bands('ok', coreN * 0.8, 'warn', coreN, 'bad', coreN * 1.5) })}
            {dial(tok, 'tok/s', { raw: ck?.tokens.out_per_s, max: tokMax, zones: bands('info', tokMax), sub: t('AI 输出') })}
          </>
        ))}
      </div>
      {scope && !scope.first ? null : <ServicesGroup v={services} t={t} now={now} />}
      <div className="mrow" id="machines">
        {cards.map((c) => (
          <HostCard key={c.name} c={c} room={room} />
        ))}
        {cards.length === 0 ? (
          <div className="mc dead none">
            <h6>
              <i />
              {t('机器')}
              <small>{t('未接上')}</small>
            </h6>
          </div>
        ) : null}
      </div>
    </section>
  );
}

type HostCardData = { name: string; local: boolean; m?: MachineCard; host?: CockpitView['hosts'][number] | undefined };
const NoBar = ({ label, text = '—' }: { label: string; text?: string }) => (
  <div className="dk unk">
    <span>{label}</span>
    <LevelBar pct={undefined} />
    <span className="rd unknown">{text}</span>
  </div>
);

/** One machine: CPU, memory and disk-wait dials (dim with no sample), its runners as a dial, every disk as a bar. */
function HostCard({ c: { name, local, m, host: h }, room: { t, ro, sh } }: { c: HostCardData; room: Room }) {
  const fresh = m?.fresh ?? 'S10';
  const s = (r: R<number> | undefined) => sh(r ?? NODE_MISSING, pct, { fresh });
  const avail = sh(m?.mem_avail_gb, gb, { fresh });
  const three = [
    { s: s(m?.cpu_pct), label: 'CPU', zones: bands('ok', 80, 'warn', 90, 'bad', 100), sub: '' },
    { s: s(m?.mem_used_pct), label: t('内存'), zones: bands('ok', 80, 'warn', 90, 'bad', 100), sub: avail.form === 'unknown' ? '' : `${avail.text} ${t('可用')}` },
    { s: s(m?.iowait_pct), label: t('磁盘等待'), zones: bands('ok', 30, 'warn', 40, 'bad', 100), sub: '' },
  ];
  const dead = three.every((x) => x.s.form === 'unknown');
  const lost = h?.unread ? unreadWord(t, h.unread) : '';
  const why = m?.unreachable ? `${t('连不上')} · ${m.unreachable.reason}` : lost || t('未接上');
  const age = !m ? '' : m.freshness === 'fresh' ? t('实时') : known(m.age_s) ? ago(m.age_s.v, t) : t('未知');
  const tone = m ? machineTone(m) : h ? (h.unread ? 'warn' : h.online === 0 ?'bad' : h.online < h.runners.length ? 'warn' : '') : '';
  // containers the machine reports (docker ps): one dial for all groups, the ones not running named under the disks
  const cs = m?.freshness === 'stale' ? [] : (m?.containers ?? []).flatMap((x) => (known(x.up) && known(x.total) ? [{ up: x.up.v, total: x.total.v, down: x.down ?? [] }] : []));
  const down = cs.flatMap((x) => x.down);
  const total = cs.reduce((a, x) => a + x.total, 0);
  const up = cs.reduce((a, x) => a + x.up, 0);
  const of = (n: number, all: number, label: string, zones: Zone[], title?: string) => <Gauge at={n} max={Math.max(1, all)} text={`${n} / ${all}`} label={label} zones={zones} title={title} />;
  const used = (d: MachineCard['disks'][number]) => (known(d.used_pct) ? d.used_pct.v : -1);
  return (
    <div className={`mc ${tone}${dead ? ' dead' : ''}${h && h.busy > 0 ? ' run' : ''}`} data-freshness={m?.freshness ?? 'none'} title={dead ? `${name}: ${why}` : undefined}>
      <h6>
        <i />
        {local ? t('这台电脑') : name}
        <small>{m?.freshness === 'stale' ? `${t('过时')} · ${age}` : age}</small>
      </h6>
      <div className={`dl${m ? '' : ' nm'}`}>
        {m ? three.map((x) => <Gauge key={x.label} unknown={x.s.form === 'unknown'} at={x.s.at} text={x.s.form === 'unknown' ? '—' : x.s.text} label={x.label} zones={x.zones} title={x.s.title || undefined} sub={x.sub} />) : null}
        {cs.length ? of(up, total, t('容器'), bands('bad', Math.max(1, total) - 0.5, 'ok', Math.max(1, total)), down.length ? `${t('没在跑')}: ${down.join(', ')}` : undefined) : null}
        {!h ? null : lost ? <Gauge unknown at={undefined} text="—" label={t('runner 在忙')} zones={bands('info', Math.max(1, h.runners.length))} title={lost} sub={t('读不到 GitHub')} /> : of(h.busy, h.runners.length, t('runner 在忙'), bands('info', Math.max(1, h.runners.length)))}
        {m ? null : (
          <div className="bars" title={`${name}: ${why}`}>
            {['CPU', t('内存'), t('磁盘')].map((l) => (
              <NoBar key={l} label={l} />
            ))}
          </div>
        )}
      </div>
      {down.length ? (
        <div className="dk" data-testid="containers-down">
          <span>{t('宕了')}</span>
          <span className="rd bad" title={down.join(', ')}>
            {down.slice(0, 3).join(', ')}
            {down.length > 3 ? ` +${down.length - 3}` : ''}
          </span>
        </div>
      ) : null}
      {[...(m?.disks ?? [])].sort((a, b) => used(b) - used(a)).slice(0, 2).map((d) => {
        const x = sh(d.used_pct, pct, { fresh });
        return (
          <div className="dk" key={d.mount}>
            <span title={d.mount}>{d.mount}</span>
            <LevelBar pct={x.at} />
            {known(d.used_pct) ? (
              <span>
                {ro(d.used_pct, pct, fresh)} · {ro(d.free_gb, gb, fresh)} {t('剩余')}
              </span>
            ) : (
              <span className="rd unknown" title={x.title || undefined}>
                —
              </span>
            )}
          </div>
        );
      })}
      {m && !m.disks.length ? <NoBar label={t('磁盘')} text={dead ? why : t('未知')} /> : null}
    </div>
  );
}
