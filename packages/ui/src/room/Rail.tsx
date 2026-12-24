// The right rail: the trends, health, who does what, CI, quota, output and what is connected.
import type { ReactNode } from 'react';
import type { Readout as R } from '@tiller/protocol';
import { hatOf, stateText, stepText } from '../agents/Agents.tsx';
import { big, fixed, gb, known, pct, shortModel, since, usd } from '../format.ts';
import { Ring, Sparkline } from '../hud.tsx';
import { quotaNote, quotaRows, quotaTitle } from '../quota.ts';
import { RailOutput } from '../rail/Output.tsx';
import type { Shown } from '../readout/Readout.tsx';
import type { AgentRow, CockpitView, HealthView, MachinesView } from '../views.ts';
import { unreadWord } from './jobs.ts';
import { NODE_MISSING, NO_SOURCE, ROW_LABEL, type Room } from './room.tsx';

const Head = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="h">
    <span>{title}</span>
    {children}
  </div>
);

type Tile = { label: string; r: Shown; points: number[]; tone?: 'm' | 'o'; fmt: (x: number) => string };
/** Live series get a full tile; readouts with no source fill the last row of tiles, the rest collapse into one slim strip. */
function Trends({ room }: { room: Room }) {
  const { t, ck, sessions, machines, local, live, sh } = room;
  const none = sessions ? NO_SOURCE : undefined;
  const tok = ck?.tokens;
  const ovr = ck?.overhead;
  const trend = (label: string, key: keyof MachinesView['trends'], r: R<number> | undefined, fmt: Tile['fmt'], tone?: 'm' | 'o'): Tile => ({ label: t(label), r: sh(local ? r : machines ? NODE_MISSING : undefined, fmt, { fresh: 'S10' }), points: (machines?.trends[key] ?? []).map((x) => x.v), fmt, ...(tone ? { tone } : {}) });
  // coordination overhead: coordinator-session spend no item owns, in dollars and tokens, with the last 7 days drawn
  const coord = (): Tile => {
    if (!ovr) return { label: t('编排开销'), r: sh(ck?.overhead_pct ?? none, pct), points: ck?.trend30?.overhead ?? [], tone: 'o', fmt: pct };
    const tokens = known(ovr.tokens_today) ? ` · ${big(ovr.tokens_today.v)}` : '';
    const r = sh(ovr.usd_today, (v) => `${usd(v)}${tokens}`);
    if (!known(ovr.usd_today) && ovr.usd_today.fix) r.note = t(ovr.usd_today.fix.label);
    return { label: `${t('编排开销')} · ${t('7 天')}`, r, points: ovr.days7.map((d) => d.usd), tone: 'o', fmt: usd };
  };
  const tiles: Tile[] = [
    trend('CPU 负载', 'load1', local?.load1, fixed(1)),
    trend('可用内存', 'mem_avail_gb', local?.mem_avail_gb, gb, 'm'),
    trend('磁盘等待', 'iowait_pct', local?.iowait_pct, pct, 'o'),
    { label: t('活着的会话'), r: sh(sessions && known(sessions.running) ? { v: live.length, at: sessions.running.at } : sessions?.running, String), points: ck?.trend30?.live ?? [], fmt: String },
    { label: t('输出速度'), r: sh(tok?.out_per_s ?? none, big, { fresh: 'S10' }), points: (tok?.series ?? []).map((x) => x.v), tone: 'm', fmt: big },
    coord(),
  ];
  const lit = tiles.filter((x) => x.r.form !== 'unknown');
  const unk = tiles.filter((x) => x.r.form === 'unknown');
  const fill = lit.length ? (3 - (lit.length % 3)) % 3 : 0;
  const drawn = [...lit, ...unk.slice(0, fill)];
  const off = unk.slice(fill);
  const today = (k: 'input' | 'output' | 'cache_read'): R<number> | undefined => (tok ? (known(tok.today) ? { v: tok.today.v[k], at: tok.today.at } : tok.today) : none);
  const rows: [string, R<number> | undefined][] = [['输入/s', tok?.in_per_s ?? none], ['缓存读/s', tok?.cache_read_per_s ?? none], ['Codex/s', tok?.codex_per_s ?? none], ['今天输出', today('output')], ['今天输入', today('input')], ['今天缓存读', today('cache_read')]];
  return (
    <>
      {drawn.length ? (
        <div className={`sparks n${drawn.length}`}>
          {drawn.map((x) => (
            <Sparkline key={x.label} label={x.label} r={x.r} points={x.points} tone={x.tone} range={x.points.length > 1 ? [x.fmt(Math.min(...x.points)), x.fmt(Math.max(...x.points))] : undefined} noData={t('无数据')} />
          ))}
        </div>
      ) : null}
      {off.length ? (
        <div className="off-strip" title={off.map((x) => `${x.label}: ${x.r.note}`).join('\n')}>
          <i />
          <span>{t('未接上')}</span>
          <b>{off.map((x) => x.label).join(' · ')}</b>
        </div>
      ) : null}
      <div className="ro">
        {rows.map(([label, r]) => (
          <div key={label}>
            <span>{t(label)}</span>
            {room.ro(r, big)}
          </div>
        ))}
      </div>
    </>
  );
}

type Tone = '' | 'warn' | 'unk';
const STATE_WORD: Record<string, string> = { ok: '正常', warn: '要看' };
/** The backup lamp: a job's last ping says whether a backup is fresh; the bucket service only says it can be read. */
function backupLamp({ health, services, t, now }: Room): { state: string; title?: string } {
  const worst = (xs: string[]) => (xs.includes('error') ? 'error' : xs.includes('warn') ? 'warn' : xs.every((x) => x === 'unknown') ? 'unknown' : xs.includes('unknown') ? 'warn' : 'ok');
  const bs = (services?.services ?? []).filter((s) => /backup/i.test(`${s.id} ${s.label}`));
  const hb = health?.backups ?? [];
  if (!hb.length) return bs.length ? { state: worst(bs.map((s) => s.status)), title: bs.map((s) => `${s.label}: ${s.status}`).join(' · ') } : { state: 'unknown' };
  const state = worst(hb.map((b) => (!known(b.age_h) ? 'unknown' : (known(b.ok) && !b.ok.v) || b.age_h.v > 48 ? 'error' : b.age_h.v > 26 ? 'warn' : 'ok')));
  const ages = hb.map((b) => `${b.label}: ${known(b.age_h) ? `${Math.round(b.age_h.v)} h` : t('未知')}`);
  const newest = bs.flatMap((s) => s.rows.filter((r) => r.key === 'newest' && r.text && /^\d{4}-/.test(r.text)).map((r) => `${s.label}: ${t('最新文件')} ${since(r.text as string, now, t)}`));
  return { state, title: [...ages, ...newest].join(' · ') };
}

function Site({ e, room: { t, ro, sh } }: { e: HealthView['envs'][number]; room: Room }) {
  const label = t(ROW_LABEL[e.label] ?? e.label);
  const ok = known(e.ok) ? e.ok.v : undefined;
  const lines = [known(e.version) && ro(e.version, (x) => x.slice(0, 7), 'P30'), known(e.failures_15m) && <>{t('探测失败')} {ro(e.failures_15m, String, 'P30')}</>].filter(Boolean);
  return (
    <div className={`site ${ok === undefined ? 'unk' : ok ? '' : 'warn'}`} aria-label={`${label}: ${t(ok === undefined ? '未知' : ok ? '正常' : '出错')}`} title={sh(e.ok, (x) => (x ? 'ok' : 'down'), { fresh: 'P30' }).title || undefined}>
      <h6>
        <i />
        <span>{label}</span>
        <b>{ro(e.p95_ms, (x) => `p95 ${x}ms`, 'P30')}</b>
      </h6>
      {lines.length ? (
        <p>
          {lines[0]}
          {lines.length > 1 ? ' · ' : null}
          {lines[1]}
        </p>
      ) : null}
      <div className="svc">
        {e.lamps.map((l) => (
          <span key={l.name}>
            <i className={l.ok ? '' : 'warn'} />
            {t(l.name)}
          </span>
        ))}
      </div>
    </div>
  );
}

function Uptime({ health, t, sh }: Room) {
  const up = sh(health?.uptime, (u) => `${u.pct.toFixed(3)}%`, { fresh: 'P900' });
  const u = health && known(health.uptime) ? health.uptime.v : undefined;
  const days = u?.days ?? [];
  return (
    <div className="up">
      <span>{t('在线率 30 天')}</span>
      {u && days.length === 0 ? (
        // no per-day series: one bar filled to the measured percentage (never invented day cells)
        <div className="days whole" title={`${u.pct.toFixed(3)}%`}>
          <i style={{ width: `${Math.max(0, Math.min(100, u.pct))}%` }} />
        </div>
      ) : (
        <div className="days">
          {Array.from({ length: 30 }, (_, i) => {
            const d = days[days.length - 30 + i];
            return <i key={i} className={d === undefined ? 'unk' : d < 99 ? 'bad' : ''} />;
          })}
        </div>
      )}
      <b className={`rd ${up.form}`} title={up.title || undefined}>
        {up.text}
      </b>
    </div>
  );
}

function Health({ room }: { room: Room }) {
  const { t, now, ck, meta, health, machines, gateway, ro, sh, as } = room;
  // the page of a project leaves out what the project does not have
  const first = meta?.scope?.first ?? true;
  const github = meta?.scope?.github ?? true;
  const lamp = (label: string, tone: Tone, value: ReactNode, title?: string) => (
    <div key={label} className={`lamp ${tone}`} title={title}>
      <i />
      <span>{t(label)}</span>
      {value}
    </div>
  );
  const word = (state: string) => <b>{state === 'unknown' ? <span className="rd unknown">{t('未知')}</span> : t(STATE_WORD[state] ?? '出错')}</b>;
  const toneOf = (state: string): Tone => (state === 'ok' ? '' : state === 'unknown' ? 'unk' : 'warn');
  const above = (r: R<number> | undefined, than = 0) => !!r && known(r) && r.v > than;
  /** A lamp from a gateway reading. */
  const read = (label: string, s: Shown) => lamp(label, s.form === 'unknown' ? 'unk' : '', <b className={`rd ${s.form}`}>{s.text}</b>, s.title || undefined);
  /** A lamp from the last run of a kind: its conclusion and how long ago. */
  const all = ck?.ci ? ([['dev 的 CI', ck.ci.last.check], ['E2E 全量', ck.ci.last.e2e], ['部署', ck.ci.last.deploy]] as const) : [];
  // of a project: only what ran, and its checks are not all of a branch `dev`
  const runs = meta?.scope ? all.filter(([, run]) => run).map(([label, run]) => [label === 'dev 的 CI' && !meta.scope?.test_site ? 'CI' : label, run] as const) : all;
  const runLamp = ([label, run]: (typeof runs)[number]) => {
    const ok = run?.conclusion === 'success';
    const open = label === 'E2E 全量' ? () => room.go({ drawer: { k: 'e2e' } }) : undefined;
    return (
      <div key={label} className={`lamp ${!run ? 'unk' : ok ? '' : 'warn'}${open ? ' click' : ''}`} {...(open ? { role: 'button', tabIndex: 0, 'data-testid': 'e2e-lamp', onClick: open, onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && open() } : {})} title={run && `${run.workflow} · ${run.branch} · ${since(run.at, now, t)}`}>
        <i />
        <span>{t(label)}</span>
        <b>{run ? t(ok ? '成功' : run.conclusion === 'failure' ? '失败' : run.conclusion) : ro({ unknown: 'no_data_yet' }, String)}</b>
      </div>
    );
  };
  const bk = backupLamp(room);
  const total = ck?.runners?.total ?? 0;
  const offline = !!ck?.runners && total > 0 && known(ck.runners.online) && ck.runners.online.v < total;
  const online = machines?.machines.filter((m) => m.freshness !== 'stale').length;
  const lost = ck?.runners?.rows.find((r) => r.unread)?.unread;
  // what the page shows as warn: the daemon's attention names plus the lamps coloured amber here
  const asked = health?.attention.names ?? [];
  const amber: [string, boolean][] = [['CI 机器在线', offline], ...runs.map(([label, run]): [string, boolean] => [label, !!run && run.conclusion !== 'success']), ['CI 今天失败', above(ck?.ci?.failed_today)], ['测试站领先生产', above(ck?.release?.commits)], ['备份', bk.state === 'warn' || bk.state === 'error']];
  const names = [...asked.map((n) => t(ROW_LABEL[n] ?? n)), ...amber.filter(([label, on]) => on && !asked.includes(t(label))).map(([label]) => t(label))];
  return (
    <>
      <Head title={t('健康')}>
        <small className={names.length ? 'warn' : ''} title={names.join(', ')}>
          {!health ? '' : names.length ? `${names.length} ${t('项要看')}: ${names.slice(0, 2).join(', ')}${names.length > 2 ? ' …' : ''}` : t('全部正常')}
        </small>
      </Head>
      <div className="sites">
        {(health?.envs ?? []).map((e) => (
          <Site key={e.name} e={e} room={room} />
        ))}
        {first && health && health.envs.length === 0 ? (
          <div className="site none">
            <h6>
              <i />
              <span>{t('站点')}</span>
              <b>{ro({ unknown: 'not_connected', fix: { label: '加一个健康地址' } }, String)}</b>
            </h6>
          </div>
        ) : null}
      </div>
      {first ? <Uptime {...room} /> : null}
      <div className="lamps2">
        {(health?.rows ?? []).map((r) => lamp(ROW_LABEL[r.label] ?? r.label, toneOf(r.status), word(r.status)))}
        {lamp('机器在线', online ? '' : 'unk', <b>{ro(machines?.machines.length === 0 ? NODE_MISSING : online === 0 ? { unknown: 'stale' } : as(online), (n) => `${n} / ${machines?.machines.length ?? 0}`)}</b>)}
        {ck?.runners && total ? lamp('CI 机器在线', offline || lost ? 'warn' : '', <b>{lost ? unreadWord(t, lost) : ro(ck.runners.online, (n) => `${n} / ${total}`)}</b>) : null}
        {runs.map(runLamp)}
        {ck?.ci ? lamp('CI 今天失败', above(ck.ci.failed_today) ? 'warn' : '', <b>{ro(ck.ci.failed_today, (n) => (ck.ci && known(ck.ci.runs_today) ? `${n} / ${ck.ci.runs_today.v}` : String(n)))}</b>) : null}
        {ck?.release ? lamp('测试站领先生产', above(ck.release.commits) ? 'warn' : '', <b>{ro(ck.release.commits, (n) => `${n} ${t('个提交')}`)}</b>) : null}
        {github ? read('GitHub 额度', sh(gateway?.remote, (v) => `${v.remaining}`, { fresh: 'P120' })) : null}
        {first ? lamp('备份', toneOf(bk.state), word(bk.state), bk.title) : null}
        {first ? lamp('证书', 'unk', word('unknown'), t('还没有来源')) : null}
        {github ? read('网关命中', sh(gateway?.cache_hit_rate, (v) => pct(v * 100), { fresh: 'P120' })) : null}
      </div>
    </>
  );
}

/** Who does what: rows with a task first, then the others, equal ones as one row with a count. */
function Crew({ room: { t, now, ck, agents, live, go } }: { room: Room }) {
  const rows = agents?.rows ?? [];
  const plain = new Map<string, { row: AgentRow; n: number }>();
  for (const row of rows.filter((x) => !x.item)) {
    const k = `${row.tool_label}|${row.model ?? ''}|${row.machine}|${row.state}`;
    const g = plain.get(k);
    plain.set(k, { row: g && (row.last_progress ?? '') <= (g.row.last_progress ?? '') ? g.row : row, n: (g?.n ?? 0) + 1 });
  }
  const crew = [...rows.filter((r) => r.item).map((row) => ({ row, n: 1 })), ...plain.values()];
  const byModel = (agents?.models ?? []).filter((x) => x.running).map((x) => `${x.model ? shortModel(x.model) : t('未知模型')} ×${x.running}`).join(' · ');
  const tone = (r: AgentRow) => (r.state === 'running' ? 'run' : r.state === 'stalled' || r.state === 'lost' || r.frozen ? 'bad' : r.state === 'waiting_you' ? 'warn' : 'idle');
  return (
    <>
      <Head title={t('每个 AI 在做什么')}>
        <small className="by-model" data-testid="rail-models" title={byModel}>
          {crew.length || live.length ? byModel : t('还没有会话')}
        </small>
        <button className="back" data-testid="rail-agents" onClick={() => go({ agents: true })}>
          {t('全部')} ›
        </button>
      </Head>
      <div className="crew">
        {crew.slice(0, 5).map(({ row: r, n }) => {
          const step = stepText(t, r);
          const at = r.item ? ck?.items[r.item]?.since : undefined;
          return (
            <button className="cr dw5" key={r.session ?? r.attempt ?? r.item ?? `${r.tool_label}${r.machine}${r.state}`} onClick={() => r.item && go({ ticket: r.item })}>
              <span className={`hat ${hatOf(r.tool)}${r.item ? '' : ' dr'}`} title={r.tool_label} />
              <b title={`${r.item ?? r.tool_label} ${r.title ?? ''}`.trim()}>
                {r.item ?? r.tool_label}
                {n > 1 ? <em>×{n}</em> : null}
                <small>{r.title ?? (n === 1 ? r.label : undefined) ?? [shortModel(r.model ?? r.tool), r.machine].filter(Boolean).join(' · ')}</small>
              </b>
              <span className={`st-${tone(r)}`} title={step === '—' ? undefined : step}>
                {stateText(t, r)}
              </span>
              <time>{r.last_progress ? since(r.last_progress, now, t) : ''}</time>
              <em className="dw" title={t('在这一步的时间')}>
                {at ? since(at, now, t) : ''}
              </em>
            </button>
          );
        })}
      </div>
    </>
  );
}

/** CI usage today, from the runs Tiller saw: runners busy as a ring, runs, failures, the queue and the last check. */
function CiUsage({ ci, runners, room }: { ci: NonNullable<CockpitView['ci']>; runners: CockpitView['runners'] | undefined; room: Room }) {
  const { t, now, sh } = room;
  const total = runners?.total ?? 0;
  const busy = runners && known(runners.busy) ? runners.busy.v : undefined;
  const last = ci.last.check;
  const lost = runners?.rows.find((r) => r.unread)?.unread;
  const cell = (label: string, text: string, form: string, bad: boolean, title?: string) => (
    <div className={bad ? 'bad' : ''} title={title}>
      <b className={form}>{text}</b>
      <span>{t(label)}</span>
    </div>
  );
  // a counter with no reading shows a dash; the reason is in its title
  const count = (label: string, r: R<number>, bad = false) => {
    const x = sh(r, String);
    return cell(label, x.form === 'unknown' ? '—' : x.text, `rd ${x.form}`, bad, x.title || undefined);
  };
  return (
    <>
      <Head title={t('CI 用量')}>
        <small>{t('今天')}</small>
      </Head>
      <div className="ciu">
        {room.meta?.scope && !total ? null : (
          <div className="ciu-ring">
            <Ring frac={busy !== undefined && total ? busy / total : undefined} text={busy === undefined ? '—' : String(busy)} unit={total ? `/${total}` : ''} tone="info" />
            <span>{lost ? unreadWord(t, lost) : t('runner 在忙')}</span>
          </div>
        )}
        <div className="ciu-n">
          {count('次运行', ci.runs_today)}
          {count('失败', ci.failed_today, known(ci.failed_today) && ci.failed_today.v > 0)}
          {count('在跑', ci.running)}
          {cell('上次检查', last ? since(last.at, now, t) : '—', last ? '' : 'rd unknown', !!last && last.conclusion !== 'success', last && `${last.workflow} · ${last.branch}`)}
        </div>
      </div>
    </>
  );
}

/** Quota left as rings (the same readouts as the control-room dials). No reading: a dim ring and a dash. */
function Quota({ ck, room: { t, now, sh } }: { ck: CockpitView; room: Room }) {
  const rows = quotaRows(ck.quota, t);
  const none = !rows.some(({ r }) => known(r));
  return (
    <>
      <Head title={t('额度剩余')}>
        <small>{none ? t('未接上') : ''}</small>
      </Head>
      {none ? null : (
        <div className="rq">
          {rows.map(({ key, label, r }) => {
            const q = known(r) ? { at: r.at, ...r.v } : undefined;
            const v = q?.remaining_pct;
            return (
              <div key={key} title={q ? `${quotaNote(q, now, t)} · ${quotaTitle(q, now, t)}` : sh(r, String).title}>
                <Ring frac={v === undefined ? undefined : v / 100} text={v === undefined ? '—' : String(Math.round(v))} unit={v === undefined ? '' : '%'} tone={v === undefined ? '' : v < 15 ? 'bad' : v < 35 ? 'warn' : 'ok'} />
                <span>{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function Connected({ room: { t, local, meta, sessions, ro } }: { room: Room }) {
  const chip = (key: string, name: string, value?: ReactNode, title?: string) => (
    <div key={key}>
      <i />
      <b title={title}>{name}</b>
      <span>{value}</span>
    </div>
  );
  const c = meta?.connected;
  return (
    <div className="connw">
      <em>{t('已接上')}</em>
      <div className="conn chips2">
        {local ? chip('local', t('这台电脑'), <>{ro(local.cores, (n) => `${n} ${t('核')}`, 'S10')} · {ro(local.mem_avail_gb, gb, 'S10')}</>) : null}
        {(c?.repos ?? []).map((r) => chip(`r:${r.id}`, r.id, r.bases.join(', '), `${t('仓库')} ${r.id}`))}
        {(c?.probes ?? []).map((p) => chip(`p:${p.env}`, t(ROW_LABEL[p.label] ?? p.label), p.env, `${t('健康地址')} ${p.label}`))}
        {(c?.monitors ?? []).map((m) => chip(`m:${m}`, m, undefined, `${t('监控')} ${m}`))}
        {[...new Set((sessions?.sessions ?? []).map((r) => r.tool))].map((tool) => chip(`t:${tool}`, tool))}
      </div>
    </div>
  );
}

export function Rail({ room }: { room: Room }) {
  const { t, ck } = room;
  return (
    <aside className="panel" id="rail">
      <Head title={t('趋势')}>
        <small>{t('30 分钟前 → 现在')}</small>
      </Head>
      <Trends room={room} />
      <Health room={room} />
      <Crew room={room} />
      {ck?.ci ? <CiUsage ci={ck.ci} runners={ck.runners} room={room} /> : null}
      {ck?.quota ? <Quota ck={ck} room={room} /> : null}
      <RailOutput t={t} ck={ck} />
      <Connected room={room} />
    </aside>
  );
}
