// The control room of the read-only page: dials of benches, runners, quotas and machines, the service lamps, every runner by
// name, the ages of certificates and backups, and the curves.
import { big, splitWords } from '../format.ts';
import { Gauge, LevelBar, Sparkline, type Zone } from '../hud.tsx';
import { quotaLabel, quotaNote } from '../quota.ts';
import { unreadWord } from '../room/jobs.ts';
import { Panel, Time, type T } from './parts.tsx';
import type { RoMachine, RoView } from './view.ts';
import { shortNames } from './words.ts';

const HOT: Zone[] = [[0, 80, 'ok'], [80, 90, 'warn'], [90, 100, 'bad']];
const LEFT: Zone[] = [[0, 10, 'bad'], [10, 25, 'warn'], [25, 100, 'ok']];

function Machine({ m, t }: { m: RoMachine; t: T }) {
  const dial = (x: number | null, label: string, zones: Zone[]) => <Gauge at={x ?? undefined} unknown={x === null} text={x === null ? '—' : `${Math.round(x)}%`} label={label} zones={zones} />;
  const dead = m.cpu === null && m.mem === null;
  return (
    <div className={`ro-mc ${m.fresh === 'stale' || dead ? 'off' : ''}`}>
      <h3>
        <i />
        {m.name}
        {dead ? <small>{t('没有读数')}</small> : null}
      </h3>
      {dead ? null : (
        <>
          <div className="ro-dials">
            {dial(m.cpu, 'CPU', HOT)}
            {dial(m.mem, t('内存'), HOT)}
            {m.io === null ? null : dial(m.io, t('磁盘等待'), [[0, 30, 'ok'], [30, 40, 'warn'], [40, 100, 'bad']])}
            {m.heavy ? <Gauge at={m.heavy.used} max={Math.max(1, m.heavy.total)} text={`${m.heavy.used} / ${m.heavy.total}`} label={t('heavy 槽')} zones={[[0, Math.max(1, m.heavy.total), 'info']]} /> : null}
          </div>
          {m.disks.filter((d) => d.pct !== null).map((d) => (
            <div key={d.name} className="ro-disk">
              <span>{d.name}</span>
              <LevelBar pct={d.pct ?? undefined} />
              <span>
                {Math.round(d.pct ?? 0)}%{d.free === null ? '' : ` · ${t('剩')} ${Math.round(d.free)} GB`}
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function Lamps({ rows }: { rows: { label: string; status: string }[] }) {
  return (
    <div className="ro-lamps" data-testid="ro-lamps">
      {rows.map((l) => (
        <span key={l.label} className={l.status}>
          <i />
          {l.label}
        </span>
      ))}
    </div>
  );
}

export function Control({ v, t }: { v: RoView; t: T }) {
  const known = v.quota.filter((q) => q.left !== null);
  const dark = v.quota.filter((q) => q.left === null);
  const { online, busy } = v.runners;
  const { agents_running: ai, benches } = v.counts;
  return (
    <Panel id="control" name={t('控制室')}>
      <div className="ro-dials">
        {ai === null || benches === null ? null : <Gauge at={ai} max={Math.max(1, benches)} text={`${ai} / ${benches}`} label={t('AI 在干活')} zones={[[0, Math.max(1, benches), 'info']]} {...(v.split ? { sub: splitWords(v.split, t).join(' · ') } : {})} />}
        {busy === null || online === null ? null : <Gauge at={busy} max={Math.max(1, online)} text={`${busy} / ${online}`} label={t('runner 在忙')} zones={[[0, Math.max(1, online), 'info']]} />}
        {known.map((q) => (
          <Gauge key={q.id} at={q.left ?? undefined} text={`${q.left}%`} label={`${quotaLabel(q.id, q.model, t)} ${t('剩')}`} zones={LEFT} {...(q.at ? { sub: quotaNote({ ...q, at: q.at }, Date.parse(v.at), t) } : {})} />
        ))}
      </div>
      {dark.length ? <p className="ro-dark">{`${dark.map((q) => quotaLabel(q.id, q.model, t)).join(' · ')}: ${t('没有读数')}`}</p> : null}
      {v.machines.map((m) => (
        <Machine key={m.name} m={m} t={t} />
      ))}
      {v.lamps.length ? <Lamps rows={[...v.lamps].sort((a, b) => Number(a.status === 'ok') - Number(b.status === 'ok'))} /> : null}
    </Panel>
  );
}

export function Runners({ v, t }: { v: RoView; t: T }) {
  const rows = v.runners.rows;
  if (!rows.length) return null;
  const short = shortNames(rows.map((r) => r.name));
  const lost = rows.find((r) => r.unread)?.unread;
  return (
    <Panel id="runners" name={t('跑机')} n={rows.length} note={lost ? unreadWord(t, lost) : `${t('在忙')} ${rows.filter((r) => r.busy).length} · ${t('在线')} ${rows.filter((r) => r.online).length}`}>
      <div className="ro-runners">
        {rows.map((r) => (
          <span key={r.name} className={r.unread || !r.online ? 'off' : r.busy ? 'busy' : 'idle'}>
            <i />
            <b>{short(r.name)}</b>
            <small>{t(r.unread ? '读不到 GitHub' : !r.online ? '离线' : r.busy ? '在忙' : '空闲')}</small>
          </span>
        ))}
      </div>
    </Panel>
  );
}

const ENV: Record<string, string> = { production: '生产', staging: '测试站' };
/** Hours after which a backup is late, days before which a certificate asks for a look: the same lines as on the cockpit. */
const LATE_H = 26;
const SOON_D = 21;

/** Newest backups and the days left on certificates. */
export function Safety({ v, t }: { v: RoView; t: T }) {
  const certs = v.certs.filter((c) => c.days !== null);
  if (!certs.length && !v.backups.length) return null;
  const hours = (at: string) => Math.max(0, (Date.parse(v.at) - Date.parse(at)) / 3.6e6);
  const age = (h: number) => (h < 1 ? `${Math.round(h * 60)} ${t('分钟前')}` : h < 48 ? `${Math.round(h)} ${t('小时前')}` : `${Math.round(h / 24)} ${t('天前')}`);
  const name = (b: RoView['backups'][number]) => (b.env ? `${t(ENV[b.env] ?? b.env)}${/db/i.test(b.name) ? t('数据库') : ''}` : /config/i.test(b.name) ? t('服务器配置') : t(b.name));
  return (
    <Panel id="safety" name={t('备份和证书')}>
      {[...v.backups].sort((a, b) => Number(!!b.env) - Number(!!a.env)).map((b) => (
        <div key={b.name} className={`ro-env ${b.ok === false ? 'error' : b.at && hours(b.at) > LATE_H ? 'late' : b.at ? 'ok' : ''}`}>
          <i />
          <b>{name(b)}</b>
          <span>{b.at ? age(hours(b.at)) : t('没有读数')}</span>
          <small>{b.at ? <Time iso={b.at} /> : null}</small>
        </div>
      ))}
      {certs.map((c) => (
        <div key={c.env} className={`ro-env ${(c.days as number) < 7 ? 'error' : (c.days as number) < SOON_D ? 'late' : 'ok'}`}>
          <i />
          <b>{`${t(ENV[c.env] ?? c.env)}${t('证书')}`}</b>
          <span>{`${t('还有')} ${c.days} ${t('天')}`}</span>
          <small />
        </div>
      ))}
    </Panel>
  );
}

const CURVE: Record<string, [name: string, tone: '' | 'm' | 'o', text: (x: number) => string]> = {
  ai: ['同时在干活的 AI', '', (x) => String(x)],
  load: ['电脑负载', 'o', (x) => x.toFixed(1)],
  mem: ['可用内存', 'm', (x) => `${Math.round(x)} GB`],
  io: ['磁盘等待', 'o', (x) => `${Math.round(x)}%`],
  tokens: ['AI 输出 / 分', '', big],
};

export function Trends({ v, t }: { v: RoView; t: T }) {
  const rows = v.trends.flatMap((x) => (CURVE[x.id] ? [{ x, c: CURVE[x.id] as (typeof CURVE)[string] }] : []));
  if (!rows.length) return null;
  return (
    <Panel id="trends" name={t('趋势')}>
      <div className="ro-curves">
        {rows.map(({ x, c: [name, tone, text] }) => (
          <div key={x.id} data-curve={x.id}>
            <Sparkline label={t(name)} tone={tone} points={x.points} r={{ text: text(x.points[x.points.length - 1] as number), note: '', title: '', form: 'value' }} />
            <small>
              {x.from ? <Time iso={x.from} /> : null}
              <span>{`${text(Math.min(...x.points))} – ${text(Math.max(...x.points))}`}</span>
              {x.to ? <Time iso={x.to} /> : null}
            </small>
          </div>
        ))}
      </div>
    </Panel>
  );
}
