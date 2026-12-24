// What a phone or a second screen shows of the factory (REQ-275, REQ-537, REQ-550). One column with four tabs at 390 px, all
// of it on a desk screen. Nothing here can write: a button only shows more. Numbers are the daemon's; the page words them.
import type { ReactNode } from 'react';
import { LABEL } from '../alerts/labels.ts';
import { splitWords, ticketTitle } from '../format.ts';
import { Mark } from '../mark.tsx';
import { Versions } from '../release/Versions.tsx';
import { STAGE_WORD } from '../release/words.ts';
import { SIDE_BY_SIDE } from '../stream.ts';
import { Control, Runners, Safety, Trends } from './Control.tsx';
import { Records, Targets, Today } from './Done.tsx';
import { Goals } from './Goals.tsx';
import { Fold, Panel, Row, Time, type T } from './parts.tsx';
import type { RoItem, RoNeed, RoView } from './view.ts';
import { Patrol, Running } from './Work.tsx';
import { HOLDER_WORD, NEED_WORD, span, stationName, waitsWords } from './words.ts';

const RUN: Record<string, string> = { check: 'CI', deploy: '测试部署', e2e: 'E2E' };
const REST = ['queued', 'step', 'stuck', 'parked', 'backlog', 'none'];

function Need({ n, at, t }: { n: RoNeed; at: string; t: T }) {
  const waited = span(n.since, at, t);
  const label = n.alert ? LABEL[n.alert.code] : undefined;
  const title = n.alert ? `${t(label?.[0] ?? n.alert.code)}${n.alert.on ? ` · ${n.alert.on}` : ''}` : n.release ? `${n.release.changes} ${t('处改动等你放行到生产')}` : ticketTitle(n.title ?? '');
  const ask = n.alert ? (label ? t(label[1]) : '') : n.ask;
  const inside = (
    <>
      <header>
        <b>{n.key ?? (n.alert ? t('告警') : t('放行'))}</b>
        <span>{n.key ? t(NEED_WORD[n.kind] ?? '等你') : ''}</span>
        <small>{waited ? `${t('已等')} ${waited}` : ''}</small>
      </header>
      {ask && n.key ? <h3>{title}</h3> : null}
      <p>{ask && n.key ? ask : title}</p>
      {ask && !n.key ? <h3>{ask}</h3> : null}
      {n.options ? <h3>{n.options.join(' / ')}</h3> : null}
    </>
  );
  return n.key ? (
    <button className="ro-need" data-need={n.key} data-open={`card:${n.key}`}>
      {inside}
    </button>
  ) : (
    <div className="ro-need">{inside}</div>
  );
}

function waits(i: RoItem, at: string, t: T): ReactNode {
  const w = i.waits;
  if (!w) return null;
  const word = waitsWords(w, t);
  const late = w.at !== undefined && w.at < at;
  return (
    <>
      {word}
      {w.at ? (
        <em className={late ? 'late' : ''}>
          {late ? t('该查了') : t('到')} <Time iso={w.at} />
        </em>
      ) : null}
    </>
  );
}

function Lines({ v, t }: { v: RoView; t: T }) {
  return v.lines.map((l) => {
    const rows = v.items.filter((i) => i.line === l.id);
    // the station of the finished ones counts work that is over
    const steps = l.stations.filter((s) => s.id !== 'done');
    return (
      <div key={l.id} className={`ro-line ${rows.length ? '' : 'empty'}`} data-line={l.id}>
        <h3>
          {t(l.name)}
          <b>{l.cards.length}</b>
        </h3>
        <div className="ro-belt">
          {steps.map((s) => {
            const here = rows.filter((i) => i.station === s.id);
            // the release: how many accepted cards wait at the gate, and a step that runs, failed or is not known
            const lit = l.id === v.main && s.release ? (s.release === 'gate' ? (s.count ? 'gate' : '') : ['running', 'failed', 'unknown'].includes(s.state ?? '') ? (s.state as string) : '') : '';
            if (lit)
              return (
                <button key={s.id} className={`rel ${lit}`} data-station={s.id} data-open={`station:${l.id}/${s.id}`}>
                  {t(s.name)}
                  {s.count ? <b>{s.count}</b> : null}
                </button>
              );
            const you = here.some((i) => i.holder === 'you' || i.holder === 'outside');
            const ai = here.some((i) => i.holder === 'ai');
            return here.length ? (
              <button key={s.id} className={you ? 'you' : ai ? 'ai' : ''} data-station={s.id} data-open={`station:${l.id}/${s.id}`}>
                {t(s.name)}
                <b>{here.length}</b>
              </button>
            ) : (
              <i key={s.id} data-station={s.id} />
            );
          })}
        </div>
      </div>
    );
  });
}

function Release({ v, t }: { v: RoView; t: T }) {
  const r = v.release;
  if (!r.envs.length && !r.runs.length && !r.steps.length) return null;
  return (
    <Panel id="release" name={t('上线')} note={r.ahead === null ? null : `${t('测试站领先生产')} ${r.ahead} ${t('个提交')}`}>
      {r.gate ? (
        <button className={`ro-env ro-gate${r.gate.waiting ? '' : ' zero'}`} data-testid="ro-gate" data-open={`station:${v.main}/${v.lines.find((l) => l.id === v.main)?.stations.find((s) => s.release === 'gate')?.id ?? 'gate'}`}>
          <i />
          <b>{t('待放行')}</b>
          <span>{r.gate.waiting}</span>
          <small>{[r.gate.since ? `${t('最久等了')} ${span(r.gate.since, v.at, t)}` : '', r.gate.held ? `${t('扣住')} ${r.gate.held}` : ''].filter(Boolean).join(' · ')}</small>
        </button>
      ) : null}
      {r.steps.length ? (
        <ol className="ro-release" data-testid="ro-steps">
          {r.steps.map((s) => (
            <li key={s.id} className={s.state} data-step={s.id} data-state={s.state}>
              <i />
              <span>{`${(v.lines.find((l) => l.id === v.main)?.stations.findIndex((x) => x.id === s.id) ?? -1) + 1} ${t(s.name)}`}</span>
              <b>{t(STAGE_WORD[s.state as keyof typeof STAGE_WORD] ?? s.state)}</b>
            </li>
          ))}
        </ol>
      ) : null}
      {r.landed ? (
        <div className="ro-env ok">
          <i />
          <b>{t('上次上线')}</b>
          <span>{r.landed.version}</span>
          <small>
            <Time iso={r.landed.at} /> · {r.landed.cards} {t('张卡')}
          </small>
        </div>
      ) : null}
      {r.envs.map((e) => (
        <div key={e.name} className={`ro-env ${e.status}`}>
          <i />
          <b>{t(e.label === 'production' ? '生产' : e.label)}</b>
          <span>{e.version ?? '—'}</span>
          <small>{e.ms === null ? '—' : `${Math.round(e.ms)} ms`}</small>
        </div>
      ))}
      {r.runs.map((x) => (
        <div key={x.id} className={`ro-env ${x.ok ? 'ok' : 'error'}`}>
          <i />
          <b>{t(RUN[x.id] ?? x.id)}</b>
          <span>{x.ok ? t('通过') : t('没通过')}</span>
          <small>
            <Time iso={x.at} />
          </small>
        </div>
      ))}
    </Panel>
  );
}

const LEGEND = ['ai', 'machine', 'queued', 'step', 'parked'];
const VIEWS: [string, string][] = [['all', '全景'], ['front', '开发'], ['benches', 'AI 工位'], ['room', '机房'], ['back', '发布']];

/** The frame of the drawing. The browser puts the plant in (client/plant.ts); its buttons only move the look at it. */
function PlantFrame({ v, t }: { v: RoView; t: T }) {
  return (
    <section className="ro-plant" data-panel="plant" data-testid="ro-plant">
      <div className="ro-frame" />
      <nav className="ro-views" aria-label={t('看哪里')}>
        {VIEWS.filter(([id]) => id !== 'back' || v.lines.some((l) => l.stations.some((s) => s.kind === 'gate' || s.release))).map(([id, name]) => (
          <button key={id} data-view={id} aria-pressed={id === 'all'}>
            {t(name)}
          </button>
        ))}
      </nav>
      <div className="ro-zoom">
        <button data-zoom="1.6" aria-label={t('放大')}>
          +
        </button>
        <button data-zoom="0.625" aria-label={t('缩小')}>
          −
        </button>
        <button data-wide="1" aria-label={t('全屏')}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="ro-legend">
        {LEGEND.map((h) => (
          <button key={h} data-open={`holder:${h}`}>
            <i className={h} />
            {t(HOLDER_WORD[h] as string)}
            <b>{v.items.filter((i) => i.holder === h).length}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

const ICON: Record<string, string> = {
  factory: 'M2.5 17V8l5 3V8l5 3V4h4.500V17Z',
  goals: 'M10 3a7 7 0 1 0 7 7M10 6.500a3.500 3.500 0 1 0 3.500 3.500M10 10l6.500-6.500',
  done: 'M3.500 10.500l4 4 9-9',
  room: 'M4.500 15.500a7.500 7.500 0 1 1 11 0M10 11l3.500-4',
};
const TABS: [string, string][] = [['factory', '工厂'], ['goals', '目标列表'], ['done', '完成'], ['room', '控制室']];

/** All projects and each one: buttons, or a list once there are too many. A page that is one file holds one project: nothing to switch. */
function Projects({ rows, live, t }: { rows: NonNullable<RoView['projects']>; live: boolean; t: T }) {
  const here = rows.find((x) => x.here)?.name ?? '';
  if (rows.length > SIDE_BY_SIDE) {
    const elsewhere = rows.reduce((n, x) => n + (x.here ? 0 : x.yours), 0);
    return (
      <nav className="ro-projects" aria-label={t('项目')} data-testid="ro-projects">
        {live ? (
          // the page's script opens the one that is picked
          <select data-project-list aria-label={t('项目')} defaultValue={here}>
            <option value="">{t('全部')}</option>
            {rows.map((x) => (
              <option key={x.name} value={x.name}>
                {!x.here && x.yours ? `${x.name} · ${t('等你')} ${x.yours}` : x.name}
              </option>
            ))}
          </select>
        ) : (
          <span aria-current="true">
            <b>{here || t('全部')}</b>
          </span>
        )}
        {elsewhere ? <i>{elsewhere}</i> : null}
      </nav>
    );
  }
  return (
    <nav className="ro-projects" aria-label={t('项目')} data-testid="ro-projects">
      {[{ name: '', here: !here, yours: 0 }, ...rows].map((x) => {
        const inside = (
          <>
            <b>{x.name || t('全部')}</b>
            {!x.here && x.yours ? <i>{x.yours}</i> : null}
          </>
        );
        return !live || x.here ? (
          <span key={x.name} aria-current={x.here}>
            {inside}
          </span>
        ) : (
          <button key={x.name} data-project={x.name}>
            {inside}
          </button>
        );
      })}
    </nav>
  );
}

/** `live`: fed by a stream, and whether that is up. Without it the page is a file and its own script tells the age. */
export function Board({ v, t, live }: { v: RoView; t: T; live?: boolean }) {
  const c = v.counts;
  const machine = v.items.filter((i) => i.holder === 'machine').sort((a, b) => ((a.waits?.at ?? '9') < (b.waits?.at ?? '9') ? -1 : 1));
  const rest = REST.map((id) => [id, v.items.filter((i) => i.holder === id).length] as const).filter(([, n]) => n);
  const place = (i: RoItem) => t(stationName(v, i.line, i.station));
  const tiles: [id: string, name: string, n: number | null, unit: string, tone: string, sub: string, go: string][] = [
    ['needs', '等你', c.waiting_for_you, '件', c.waiting_for_you ? 'you' : '', '', 'needs'],
    ['running', '在做', c.ai_cards, '张卡', 'ai', c.agents_running === null ? '' : [`${c.agents_running} ${t('个 AI')}`, ...(v.split ? splitWords(v.split, t).slice(1) : [])].join(' · '), 'running'],
    ['machine', '等时间', c.waits, '张卡', '', '', 'waits'],
    ['alerts', '告警未确认',c.alerts_open, '条',c.alerts_open ? 'bad' : '', [c.alerts_assigned ? `${t('归协调员')} ${c.alerts_assigned}` : '', c.alerts_acked ? `${t('已知晓')} ${c.alerts_acked}` : ''].filter(Boolean).join(' · '), 'alerts'],
  ];
  return (
    <main className={`rop ${live === false ? 'offline' : ''}`} data-testid="ro-page" data-at={v.at} data-tab="factory">
      <header className="ro-top">
        <Mark />
        <h1>Tiller</h1>
        <small>{t('只读')}</small>
        <span className="ro-live" data-testid="ro-live">
          <i />
          {live === undefined ? <b data-age="" /> : null}
          <Time iso={v.at} />
        </span>
      </header>
      {v.projects ? <Projects rows={v.projects} live={live !== undefined} t={t} /> : null}
      {live === undefined ? (
        <p className="ro-old" role="status" data-testid="ro-old">
          <b>{t('旧数据')}</b>
          <span>
            {t('停在')} <Time iso={v.at} />
          </span>
          <span data-age="" />
        </p>
      ) : null}
      {v.versions ? (
        <div data-of="factory">
          <Panel id="versions" name={t('版本线')}>
            <Versions v={v.versions} t={t} />
          </Panel>
        </div>
      ) : null}
      <div className="ro-kpis" data-testid="ro-kpis" data-of="factory">
        {tiles.map(([id, name, n, unit, tone, sub, go]) => {
          const inside = (
            <>
              <span>{t(name)}</span>
              <b>
                {n ?? '—'}
                {n === null ? null : <small>{t(unit)}</small>}
              </b>
              <small>{sub}</small>
            </>
          );
          return n ? (
            <button key={id} className={tone} data-kpi={id} data-open={`go:${go}`}>
              {inside}
            </button>
          ) : (
            <div key={id} className={tone} data-kpi={id}>
              {inside}
            </div>
          );
        })}
      </div>
      <div className="ro-cols">
        <div data-of="factory" className="ro-hero">
          {v.lines.length ? <PlantFrame v={v} t={t} /> : null}
        </div>
        <div className="ro-side">
          <div data-of="factory">
            {v.needs.length ? (
              <Panel id="needs" name={t('等你')} n={v.needs.length}>
                {v.needs.map((n, i) => (
                  <Need key={n.key ?? i} n={n} at={v.at} t={t} />
                ))}
              </Panel>
            ) : null}
          </div>
          <div data-of="room">
            <Control v={v} t={t} />
            <Runners v={v} t={t} />
            <Safety v={v} t={t} />
            <Release v={v} t={t} />
          </div>
        </div>
        <div data-of="factory">
          <Running v={v} t={t} />
          <Panel id="waits" name={t('等时间')} n={machine.length}>
            <Fold
              id="machine"
              show={4}
              t={t}
              rows={machine.map((i) => (
                <Row key={i.key} dot="machine" k={i.key} title={ticketTitle(i.title)} open={`card:${i.key}`}>
                  {waits(i, v.at, t) ?? place(i)}
                </Row>
              ))}
            />
            <div className="ro-rest">
              {rest.map(([id, n]) => (
                <button key={id} data-open={`holder:${id}`}>
                  {t(HOLDER_WORD[id] as string)}
                  <b>{n}</b>
                </button>
              ))}
            </div>
          </Panel>
          <Patrol v={v} t={t} />
          <Panel id="lines" name={t('产线')} n={v.lines.length}>
            <Lines v={v} t={t} />
          </Panel>
        </div>
        <div data-of="goals">
          <Goals v={v} t={t} />
        </div>
        <div className="ro-two">
          <div data-of="done">
            <Today v={v} t={t} />
            <Records v={v} t={t} />
            <Targets v={v} t={t} />
          </div>
          <div data-of="room">
            <Trends v={v} t={t} />
          </div>
        </div>
      </div>
      <nav className="ro-tabs" aria-label={t('页面')}>
        {TABS.map(([id, name]) => (
          <button key={id} data-tab-to={id} aria-current={id === 'factory'}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <path d={ICON[id]} fill="none" stroke="currentColor" strokeWidth="1.700" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {t(name)}
          </button>
        ))}
      </nav>
    </main>
  );
}
