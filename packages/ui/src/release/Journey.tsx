// The release on the page (REQ-570): the banner while one is under way, failed or just landed, and the release drawer:
// how many accepted cards wait at the gate and since when, which are held back, each step's state, the last landing.
// Every number and state is the daemon's `release_journey`; this file words them.
import { useState } from 'react';
import type { CockpitView, FlowLine, ReleaseJourney } from '../views.ts';
import { Gauge, type Zone } from '../hud.tsx';
import { Readout, shown } from '../readout/Readout.tsx';
import { known, ticketTitle, took } from '../format.ts';
import { Blockers, Days, GateBatches, Merges, RunStages } from './Release.tsx';
import { STAGE_WORD } from './words.ts';

type T = (zh: string) => string;
type Stage = ReleaseJourney['stages'][number];

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hhmm(iso)}`;
};
/** A long wait: hours under two days, then days. */
export const waitedFor = (iso: string, now: number, t: T): string => {
  const h = Math.max(0, (now - Date.parse(iso)) / 3_600_000);
  return h < 48 ? `${Math.round(h)} ${t('小时')}` : `${Math.round(h / 24)} ${t('天')}`;
};
const sha7 = (s: string) => s.slice(0, 7);
/** A landing stays in the banner this long. */
const FRESH_MS = 3_600_000;

export type ReleaseNow = { kind: 'running' | 'failed' | 'unknown' | 'done'; stage?: Stage; key: string };
/** What the banner says, or nothing: the step a release is at, where it stopped, or that it landed within the hour. */
export function releaseNow(j: ReleaseJourney | undefined, now: number): ReleaseNow | undefined {
  if (!j) return undefined;
  for (const kind of ['failed', 'running', 'unknown'] as const) {
    const s = j.stages.find((x) => x.state === kind && x.source !== 'gate');
    if (s) return { kind, stage: s, key: `${kind}:${s.id}:${s.run ?? j.sha ?? ''}` };
  }
  return j.landed && now - Date.parse(j.landed.at) < FRESH_MS ? { kind: 'done', key: `done:${j.landed.sha}` } : undefined;
}

const HIDE = 'tiller-release-hidden';
const hiddenKey = (): string | null => {
  try {
    return localStorage.getItem(HIDE);
  } catch {
    return null;
  }
};
const HEAD: Record<ReleaseNow['kind'], string> = { running: '发版中', failed: '发版失败', unknown: '发版不知道到哪了', done: '已上生产' };

/** Shown while a release is under way, when it stopped, and for an hour after it landed; hidden per release and state. */
export function ReleaseBanner({ t, now, ck, line, open }: { t: T; now: number; ck?: CockpitView; line?: FlowLine | null; open: () => void }) {
  const [hidden, setHidden] = useState(hiddenKey);
  const j = ck?.release_journey;
  const r = releaseNow(j, now);
  if (!j || !r || hidden === r.key) return null;
  const name = (s: Stage) => t(line?.stations.find((x) => x.id === s.id)?.name ?? s.id);
  const sha = r.kind === 'done' ? j.landed?.sha : j.pull && r.stage?.source === 'base' ? undefined : j.sha;
  const hide = () => {
    try {
      localStorage.setItem(HIDE, r.key);
    } catch {
      // a browser that keeps nothing: hidden until the page is loaded again
    }
    setHidden(r.key);
  };
  return (
    <div className={`panel relban ${r.kind}`} id="relban" data-testid="release-banner" data-kind={r.kind} data-step={r.stage?.id}>
      <button type="button" className="relban-h" onClick={open}>
        <i />
        <b>{`${t(HEAD[r.kind])}${r.stage ? ` · ${name(r.stage)}` : ''}`}</b>
        {sha ? <code>{sha7(sha)}</code> : r.stage?.run ? <code>{r.stage.run.replace(/^.*#/, '#')}</code> : null}
        {r.stage?.at ? <span>{r.kind === 'running' ? took(Math.max(0, Math.round((now - Date.parse(r.stage.at)) / 1000)), t) : hhmm(r.stage.at)}</span> : null}
        {r.kind === 'done' && j.landed ? <span>{`${hhmm(j.landed.at)} · ${j.landed.cards.length} ${t('张卡')}`}</span> : null}
      </button>
      <ol>
        {j.stages
          .filter((s) => s.source !== 'gate')
          .map((s) => (
            <li key={s.id} className={r.kind === 'done' ? 'done' : s.state} data-step={s.id} data-state={s.state}>
              {name(s)}
            </li>
          ))}
      </ol>
      <button type="button" className="relban-x" data-testid="release-banner-hide" aria-label={t('隐藏')} onClick={hide}>
        ×
      </button>
    </div>
  );
}

const SHOWN = 12;
function Cards({ rows, t, open, dot, extra }: { rows: { key: string; title: string; since?: string }[]; t: T; open: (key: string) => void; dot: string; extra?: (r: { key: string; title: string; since?: string }) => string }) {
  const [all, setAll] = useState(false);
  return (
    <ul className="dlist">
      {(all ? rows : rows.slice(0, SHOWN)).map((b) => (
        <li key={b.key}>
          <button type="button" data-item={b.key} onClick={() => open(b.key)}>
            <i className={dot} />
            <b>{b.key}</b>
            <span>{ticketTitle(b.title)}</span>
            <em>{extra?.(b) ?? ''}</em>
          </button>
        </li>
      ))}
      {rows.length > SHOWN ? (
        <li>
          <button type="button" className="dmore" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t('收起') : `+${rows.length - SHOWN}`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

const DAY = 86_400_000;
/** The release drawer: gauges, steps, the cards that wait, the ones held back, the gate's batches and the last run. */
export function ReleaseDrawer({ t, now, ck, line, panel, open, record }: { t: T; now: number; ck: CockpitView; line?: FlowLine; panel?: string; open: (key: string) => void; /** Opens the release that is held back. */ record?: () => void }) {
  const j = ck.release_journey as ReleaseJourney;
  const gate = j.gate ?? { waiting: j.batch.filter((b) => b.verified).length, held: j.batch.filter((b) => !b.verified).length };
  const auto = j.versions?.auto ? j.versions : undefined;
  const name = (id: string) => (auto && j.stages.find((x) => x.id === id)?.source === 'gate' ? t('自动进 {branch}').replace('{branch}', auto.names.main) : t(line?.stations.find((x) => x.id === id)?.name ?? id));
  const waits = j.batch.filter((b) => b.verified).sort((a, b) => ((a.since ?? '') < (b.since ?? '') ? -1 : 1));
  const held = j.batch.filter((b) => !b.verified);
  // one list per frame of the drawing, each as long as its number (REQ-725)
  const web = waits.filter((b) => b.phone !== 'only');
  const phone = waits.filter((b) => b.phone);
  // each step's number on the drawing opens this drawer: the cards it counts are a list here (REQ-646)
  const on = j.stages.filter((s) => s.source !== 'gate' && s.source !== 'env' && s.count);
  // the banner says how many the last landing brought; the day's list holds more when there was another before it
  const brought = j.landed && now - Date.parse(j.landed.at) < FRESH_MS && j.landed.cards.length !== (j.shipped?.length ?? 0) ? j.landed.cards : [];
  const days = (iso: string) => Math.max(0, (now - Date.parse(iso)) / DAY);
  const wait = 'since' in gate && gate.since ? days(gate.since) : undefined;
  const last = j.landed ? days(j.landed.at) : undefined;
  const commits = ck.release?.commits ?? ({ unknown: 'no_data_yet' } as const);
  const ahead = shown(commits, { fmt: String, t, now });
  const top = (n: number | undefined, least: number) => Math.max(least, Math.ceil(((n ?? 0) * 1.25) / 10) * 10);
  const dayText = (d: number | undefined) => (d === undefined ? '—' : d < 1 ? `${Math.round(d * 24)} ${t('小时')}` : `${d.toFixed(1)} ${t('天')}`);
  const DAYS: Zone[] = [[0, 3, 'ok'], [3, 7, 'warn'], [7, 14, 'bad']];
  const run = j.deploy;
  return (
    <>
      <div className="reldials" data-testid="release-dials">
        <Gauge at={gate.waiting} max={top(gate.waiting, 20)} text={String(gate.waiting)} label={t(auto ? '待上线' : '待放行')} sub={t('张卡')} zones={[[0, top(gate.waiting, 20), 'info']]} />
        <Gauge at={wait === undefined ? (gate.waiting ? undefined : 0) : Math.min(wait, 14)} max={14} text={gate.waiting ? dayText(wait) : '0'} label={t('最久等了')} sub={'since' in gate && gate.since ? day(gate.since) : ''} zones={DAYS} unknown={gate.waiting > 0 && wait === undefined} />
        <Gauge at={known(commits) ? commits.v : undefined} max={top(known(commits) ? commits.v : 0, 20)} text={ahead.text} label={t('未进 main')} sub={t('个提交')} zones={[[0, top(known(commits) ? commits.v : 0, 20), 'info']]} unknown={!known(commits)} />
        <Gauge at={last === undefined ? undefined : Math.min(last, 14)} max={14} text={dayText(last)} label={t('距上次上线')} sub={j.landed ? day(j.landed.at) : ''} zones={DAYS} unknown={last === undefined} />
      </div>
      {auto?.production_at ? <div className="dsub" data-testid="release-daily">{t('验过的改动自动进 {branch}，每天 {time} 上生产').replace('{branch}', auto.names.main).replace('{time}', auto.production_at)}</div> : null}
      <Blockers gate={ck.release_pipeline?.gate} t={t} open={open} />
      {record ? (
        <button type="button" className="btn" data-testid="release-record" onClick={record}>
          {t('看这次发版')}
        </button>
      ) : null}
      <ul className="dsteps journey" data-testid="release-steps">
        {j.stages.map((s) => (
          <li key={s.id} className={s.state} data-stage={s.id} data-state={s.state}>
            <i />
            {name(s.id)}
            {s.count ? <em>{s.count}</em> : null}
            <small>{[s.at ? day(s.at) : '', s.run ? s.run.replace(/^.*(#|:run:)/, (_, x: string) => (x === '#' ? '#' : 'run ')) : ''].filter(Boolean).join(' · ')}</small>
            <b>{t(STAGE_WORD[s.state])}</b>
          </li>
        ))}
      </ul>
      <div className="dnums">
        <div className={`dn${j.production && !j.production.up ? ' hot' : ''}`}>
          <b>{j.production ? sha7(j.production.sha) : <Readout r={{ unknown: 'not_connected' }} fmt={String} t={t} now={now} />}</b>
          <span>{j.production && !j.production.up ? `${t('生产')} · ${t('没有应答')}` : t('生产在跑')}</span>
        </div>
        <div className="dn">
          <b>{j.landed ? j.landed.cards.length : '—'}</b>
          <span>{t('上次带上')}</span>
        </div>
        <div className={`dn${run?.state === 'failed' ? ' hot' : ''}`}>
          <b>{run ? (run.ended ? took((Date.parse(run.ended) - Date.parse(run.at)) / 1000, t) : t('进行中')) : '—'}</b>
          <span>{t('部署用时')}</span>
        </div>
        <div className={`dn${j.rolled_back ? ' hot' : ''}`}>
          <b>{j.rolled_back ? sha7(j.rolled_back.sha) : '—'}</b>
          <span>{t('退回旧版')}</span>
        </div>
      </div>
      {web.length ? (
        <>
          <div className="dsub" data-testid="release-waiting">{`${t(auto ? '已验收，等上生产' : '已验收，等放行')} · ${web.length}`}</div>
          <Cards rows={web} t={t} open={open} dot="ok" extra={(r) => (r.since ? waitedFor(r.since, now, t) : '')} />
        </>
      ) : null}
      {phone.length ? (
        <>
          <div className="dsub" data-testid="release-phone">{`${t('手机待放行')} · ${phone.length}`}</div>
          <Cards rows={phone} t={t} open={open} dot="ok" extra={(r) => (r.since ? waitedFor(r.since, now, t) : '')} />
        </>
      ) : null}
      {on.map((s) => {
        const rows = j.batch.filter((b) => b.verified && b.step === s.id);
        return (
          <div key={s.id}>
            <div className="dsub" data-testid="release-step" data-step={s.id}>{`${name(s.id)} · ${rows.length}`}</div>
            <Cards rows={rows} t={t} open={open} dot="ok" />
          </div>
        );
      })}
      {brought.length ? (
        <>
          <div className="dsub" data-testid="release-brought">{`${t('这次带上')} · ${brought.length}`}</div>
          <Cards rows={brought.map((key) => ({ key, title: j.shipped?.find((c) => c.key === key)?.title ?? '' }))} t={t} open={open} dot="ok" />
        </>
      ) : null}
      {held.length ? (
        <>
          <div className="dsub" data-testid="release-held">{`${t('扣住：在测试站，还没验收')} · ${held.length}`}</div>
          <Cards rows={held} t={t} open={open} dot="todo" extra={() => t('待验收')} />
        </>
      ) : null}
      {j.shipped?.length ? (
        <>
          <div className="dsub" data-testid="release-shipped">{`${t('一天内上了生产')} · ${j.shipped.length}`}</div>
          <Cards rows={j.shipped} t={t} open={open} dot="ok" />
        </>
      ) : null}
      {j.outside.length ? (
        <>
          <div className="dsub">{`${t('框外：已合并，不在测试构建里')} · ${j.outside.length}`}</div>
          <Cards rows={j.outside} t={t} open={open} dot="out" />
        </>
      ) : null}
      {ck.release_pipeline?.gate ? (
        <>
          <div className="dsub">{t(auto ? '能进 {branch} 的批次' : '放行门').replace('{branch}', auto?.names.main ?? '')}</div>
          <GateBatches batches={ck.release_pipeline.gate.batches} pick={ck.release_pipeline.gate.pick?.sha} t={t} open={open} />
        </>
      ) : null}
      {ck.release_pipeline?.runs[0] ? <RunStages run={ck.release_pipeline.runs[0]} t={t} /> : null}
      {ck.release_pipeline?.days ? <Days days={ck.release_pipeline.days} t={t} /> : null}
      {ck.release_pipeline?.merges?.length ? <Merges merges={ck.release_pipeline.merges} t={t} /> : null}
      {panel ? (
        <div className="dsub">
          <a href={panel} target="_blank" rel="noreferrer" data-testid="release-panel">
            {t('打开发版面板')}
          </a>
        </div>
      ) : null}
    </>
  );
}
