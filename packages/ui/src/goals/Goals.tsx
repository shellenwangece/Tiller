// The 目标 page (card 21): goals in order with progress, holder chips, what is in work, the reorder
// arrows (or drag); a goal opens to its items; tabs for active goals, groups and unassigned work; a new goal. What is done or
// archived is behind one closed line at the end of the list (REQ-587). Every number is the daemon's (`ck.goals`).
import { useEffect, useState } from 'react';
import { HOLDER_COLOR } from '@tiller/world';
import { HOLDERS, HOLDER_WORD } from '../factory/Drawer.tsx';
import { usd } from '../format.ts';
import { Btn, useSend, vars, type T } from '../kit.tsx';
import type { CockpitView, FlowLine, GoalItem, GoalRow, GoalTrend } from '../views.ts';
import { DoneLine, Groups } from './groups.tsx';
import './goals.css';

type Send = (cmd: string, body: Record<string, unknown>) => Promise<boolean>;
const dwell = (iso: string | undefined, now: number) => {
  if (!iso) return '—';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return m < 90 ? `${m}m` : m < 36 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const cycle = (m: number | null) => (m === null ? '—' : m >= 2880 ? `${(m / 1440).toFixed(1)} d` : m >= 120 ? `${(m / 60).toFixed(1)} h` : `${m} m`);
const holderWord = (i: GoalItem, t: T) => t(HOLDER_WORD[i.holder]);
/** Accepted: nothing of it is open any more. */
const accepted = (i: GoalItem) => i.holder === 'done' || i.holder === 'release';
const pctText = (n: number | null) => (n === null ? '—' : `${n}%`);

/** The bar of one goal, a step per station of its line: each fills by the share of items past it; a count marks where open items stand. */
function Stages({ g, lines, t }: { g: GoalRow; lines: FlowLine[]; t: T }) {
  const ids = g.items.map((i) => i.line).filter(Boolean);
  const top = [...new Set(ids)].sort((a, b) => ids.filter((x) => x === b).length - ids.filter((x) => x === a).length)[0];
  const line = lines.find((l) => l.id === top) ?? lines[0];
  if (!line) return null;
  const mine = g.items.filter((i) => !i.line || i.line === line.id);
  const idx = (i: GoalItem) => (accepted(i) ?line.stations.length : Math.max(0, line.stations.findIndex((s) => s.id === i.station)));
  return (
    <div className="gl-stg" data-testid={`stages-${g.key}`}>
      {line.stations.map((st, k) => {
        const here = mine.filter((i) => idx(i) === k).length;
        const past = mine.filter((i) => idx(i) > k).length;
        return (
          <i key={st.id} className={here ? 'here' : ''} style={vars({ '--p': mine.length ? past / mine.length : 0 })} title={`${t(st.name ?? st.group ?? st.id)}${here ? ` · ${here}` : ''}`}>
            {here ? <b>{here}</b> : null}
          </i>
        );
      })}
    </div>
  );
}

/** The items of an opened row, with where they stand, who holds them and for how long. */
function Items({ g, lines, now, t, open }: { g: GoalRow; lines: FlowLine[]; now: number; t: T; open: (k: string) => void }) {
  const place = (i: GoalItem) => {
    const st = (lines.find((l) => l.id === i.line) ?? lines[0])?.stations.find((s) => s.id === i.station);
    return t(accepted(i) ? HOLDER_WORD[i.holder] : (st?.name ?? st?.group ?? i.station));
  };
  return (
    <div className="gl-xi" data-testid={`items-${g.key}`} onClick={(e) => e.stopPropagation()}>
      {g.items.map((it) => (
        <button key={it.key} data-item={it.key} onClick={() => open(it.key)}>
          <b>{it.key}</b>
          <span>{it.title}</span>
          <small>{place(it)}</small>
          <small className="hd" style={vars({ '--c': HOLDER_COLOR[it.holder] })}>
            <i />
            {holderWord(it, t)}
          </small>
          <small>{accepted(it) ? '' : dwell(it.since, now)}</small>
        </button>
      ))}
    </div>
  );
}

/** Right column: overall progress, completions of the last 7 days, cycle time and rework share. */
function Trend({ v, t }: { v: GoalTrend; t: T }) {
  const max = Math.max(1, ...v.days.map((d) => d.n));
  const at = v.days.map((d, i) => ({ ...d, x: (i * 220) / 6 + 6, y: 58 - (d.n / max) * 48 }));
  const line = at.map((d) => `${d.x},${d.y}`).join(' ');
  const cell = (label: string, id: string, text: string) => (
    <div>
      <em>{t(label)}</em>
      <strong data-testid={id}>{text}</strong>
    </div>
  );
  return (
    <aside className="gl-aside" data-testid="goal-trend">
      <div className="gl-lv">
        <span className="ring" style={vars({ '--p': `${v.pct ?? 0}%` })}>
          <b>{pctText(v.pct)}</b>
        </span>
        <div>
          <em>{t('整体进度')}</em>
          <strong>{`${v.done}/${v.total}`}</strong>
        </div>
      </div>
      <div className="gl-tr">
        <em>{t('近 7 天完成')}</em>
        <strong data-testid="trend-total">{v.week}</strong>
        <svg viewBox="0 0 232 66" role="img" aria-label={t('近 7 天完成')}>
          <polyline points={`6,58 ${line} 226,58`} className="fill" />
          <polyline points={line} className="line" />
          {at.map((d) => (
            <circle key={d.day} cx={d.x} cy={d.y} r="2.6">
              <title>{`${d.day}: ${d.n}`}</title>
            </circle>
          ))}
        </svg>
        <div className="ax">
          <span>{v.days[0]?.day.slice(5)}</span>
          <span>{v.days[6]?.day.slice(5)}</span>
        </div>
      </div>
      <div className="gl-tt">
        {cell('周期', 'trend-cycle', cycle(v.cycle_min))}
        {cell('返工率', 'trend-rework', pctText(v.rework_pct))}
      </div>
    </aside>
  );
}

/** Items as plain rows: of an opened goal, or of no goal at all. */
const Cards = ({ items, none, open, t, id }: { items: GoalItem[]; none: string; open: (key: string) => void; t: T; id?: string }) => (
  <div className="gl-items" data-testid={id}>
    {items.map((it) => (
      <button key={it.key} data-item={it.key} onClick={() => open(it.key)}>
        <b>{it.key}</b>
        <span>{it.title}</span>
        <small>{holderWord(it, t)}</small>
        <small>{it.priority ?? ''}</small>
      </button>
    ))}
    {items.length ? null : <div className="gl-none">{t(none)}</div>}
  </div>
);

type RowProps = { g: GoalRow; i: number; last: boolean; open: boolean; toggle: () => void; t: T; now: number; lines: FlowLine[]; send: Send; drag: (key?: string) => void; drop: () => void; move: (key: string, to: number) => void; openGoal: (key: string) => void; openTicket: (key: string) => void };
function Row({ g, i, last, open, toggle, t, now, lines, send, drag, drop, move, openGoal, openTicket }: RowProps) {
  const [over, setOver] = useState(false);
  const live = g.status === 'active';
  const left = g.total - g.done;
  const working = Math.min(g.in_work.length, left);
  const share = (n: number) => ({ width: `${g.total ? (100 * n) / g.total : 0}%` });
  const end = live ? g.eta : g.done_on;
  const still = (e: React.MouseEvent) => e.stopPropagation();
  const step = (dir: 'up' | 'down', off: boolean) => (
    <button data-testid={`${dir}-${g.key}`} disabled={off} aria-label={t(dir === 'up' ? '上移' : '下移')} onClick={() => move(g.key, dir === 'up' ? i - 1 : i + 1)}>
      {dir === 'up' ? '▲' : '▼'}
    </button>
  );
  const chip = (key: string, color: string, text: string, n: number, id?: string) => (
    <span key={key} data-testid={id} title={id ? undefined : text} style={vars({ '--c': color })}>
      <i />
      {text} {n}
    </span>
  );
  const note = (cls: string, label: string, text: string | undefined) =>
    text ? (
      <div className={cls}>
        <em>{t(label)}</em>
        {text}
      </div>
    ) : null;
  return (
    <div className={`gl-row${open ? ' xp' : ''}${over ? ' over' : ''}${live ? '' : ' done'}`} data-goal={g.key} draggable={live} onDragStart={() => drag(g.key)} onDragOver={(e) => (e.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDragEnd={() => drag()} onDrop={() => (setOver(false), drop())} onClick={toggle}>
      <div className="gl-head">
        <span className="gl-n">{live ? i + 1 : '✓'}</span>
        <span className="gl-key">{g.key}</span>
        {g.group ? <span className="gl-gtag">{g.group}</span> : null}
        {live && g.pct === 100 ? <span className="gl-gtag">{t('一直开着')}</span> : null}
        <span className={`gl-ai${g.in_work.length ? ' on' : ''}`}>
          <i />
          {g.in_work.length ? `${t('AI 在做')} ${g.in_work.length}` : t('AI 没在做')}
        </span>
        <div className="gl-mv" onClick={still}>
          {live ? step('up', i === 0) : null}
          {live ? step('down', last) : null}
        </div>
      </div>
      <div className="gl-t" onClick={(e) => (still(e), openGoal(g.key))}>
        <b>{g.title}</b>
      </div>
      <div className="gl-bar" data-testid={`pct-${g.key}`} title={`${t('完成')} ${g.done} · ${t('AI 在做')} ${working} · ${t('条没做完')} ${left - working}`}>
        <i>
          <u style={share(g.done)} />
          <s style={share(working)} />
        </i>
        <span>{pctText(g.pct)}</span>
      </div>
      <Stages g={g} lines={lines} t={t} />
      <div className="gl-sub">
        <span>
          {t('完成')} <b>{`${g.done}/${g.total}`}</b>
        </span>
        <span>
          <b>{left}</b> {t('条没做完')}
        </span>
        {g.usd === undefined ? null : (
          <span className="sp" data-testid={`spend-${g.key}`}>
            {t('花费')} <b>{usd(g.usd)}</b>
          </span>
        )}
        {end ? (
          <span data-testid={`eta-${g.key}`}>
            {t(live ? '预计完成' : '完成于')} <b>{live ? end : end.slice(0, 10)}</b>
          </span>
        ) : null}
      </div>
      <div className="gl-chips">
        {[...HOLDERS, 'backlog' as const].map((h) => (g.chips[h] ? chip(h, HOLDER_COLOR[h], t(HOLDER_WORD[h]), g.chips[h]) : null))}
        {g.to_release ? chip('rel', '#a487ff', t('待放行'), g.to_release, `rel-${g.key}`) : null}
        {g.dispatchable ? <span className="can">{`${g.dispatchable} ${t('件可开工')}`}</span> : null}
      </div>
      {note('gl-dw', '做到什么算完成', g.done_when)}
      {note('gl-now', '正在做', g.in_work.map((w) => w.key).join(' · '))}
      {open ? <Items g={g} lines={lines} now={now} t={t} open={openTicket} /> : null}
      {live ? null : (
        <div className="gl-foot" onClick={still}>
          <Btn id={`reopen-${g.key}`} onClick={() => void send('goal_reopen', { goal: g.key })}>
            {t('重开')}
          </Btn>
        </div>
      )}
    </div>
  );
}

function Detail({ g, t, send, back, open }: { g: GoalRow; t: T; send: Send; back: () => void; open: (key: string) => void }) {
  const [typed, setTyped] = useState<string>();
  const group = g.group ?? '';
  return (
    <div className="gl-d" data-testid="goal-detail">
      <button className="back" onClick={back}>
        ‹ {t('目标列表')}
      </button>
      <h3>{`${g.key} ${g.title}`}</h3>
      {g.done_when ? <div className="gl-dw">{g.done_when}</div> : null}
      <div className="gl-grp">
        <span>{t('目标组')}</span>
        <input data-testid="goal-group" placeholder={t('例如：客户会议')} value={typed ?? group} onChange={(e) => setTyped(e.target.value)} />
        <Btn id="goal-group-set" disabled={(typed ?? group) === group} onClick={() => void send('goal_group', { goal: g.key, group: typed ?? '' }).then((ok) => ok && setTyped(undefined))}>
          {t('保存')}
        </Btn>
      </div>
      <Cards items={g.items} none="还没有工单" open={open} t={t} />
    </div>
  );
}

const TABS = [['active', '在做'], ['groups', '目标组'], ['none', '未归目标']] as const;
/** `first`: the tab it opens on and the goals whose items show. */
type Props = { t: T; factory: string; lines: FlowLine[]; now: number; ck: CockpitView | undefined; free: number | null | undefined; goal: string | undefined; setGoal: (g?: string) => void; openTicket: (key: string) => void; first?: { tab?: (typeof TABS)[number][0]; opened?: string[] } };
export function Goals({ t, factory, lines, now, ck, free, goal, setGoal, openTicket, first }: Props) {
  const rows = ck?.goals.rows ?? [];
  const [tab, setTab] = useState<(typeof TABS)[number][0]>(first?.tab ?? 'active');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ title: '', done_when: '' });
  const [drag, setDrag] = useState<string>();
  const [opened, setOpened] = useState<string[]>(first?.opened ?? []);
  const [showDone, setShowDone] = useState(false);
  const { said, send: post } = useSend(factory, t);
  const send: Send = (cmd, body) => post(`drive/${cmd}`, body);
  // a new order shows at once: the view with it takes seconds on a large factory, and a page that shows nothing gets dragged
  // again. It is held until the view says the same, or a while after the daemon took it (somebody else moved one too).
  const [want, setWant] = useState<{ keys: string[]; taken: boolean }>();
  const served = rows.filter((g) => g.status === 'active');
  const place = (g: GoalRow) => (want ? (want.keys.indexOf(g.key) + 1 || want.keys.length + 1) : 0);
  const active = [...served].sort((a, b) => place(a) - place(b));
  const there = want !== undefined && served.map((g) => g.key).join() === want.keys.join();
  useEffect(() => {
    if (!want?.taken) return;
    if (there) return setWant(undefined);
    const timer = setTimeout(() => setWant(undefined), 30_000);
    return () => clearTimeout(timer);
  }, [want, there]);
  const done = rows.filter((g) => g.status !== 'active' && g.total > 0).sort((a, b) => ((a.done_on ?? '') < (b.done_on ?? '') ? 1 : -1));
  const un = ck?.goals.unassigned;
  const count = { active: active.length, groups: ck?.goals.groups?.length ?? 0, none: un?.total ?? 0 };
  const move = (key: string, to: number) => {
    const keys = active.map((g) => g.key).filter((k) => k !== key);
    keys.splice(Math.max(0, to), 0, key);
    const mine = { keys, taken: false };
    setWant(mine);
    void send('goal_order', { order: [...keys, ...rows.filter((g) => g.status !== 'active').map((g) => g.key)] }).then((ok) => setWant((w) => (w !== mine ? w : ok ? { keys, taken: true } : undefined)));
  };
  const row = (g: GoalRow, i: number) => (
    <Row key={g.key} g={g} i={i} last={i === active.length - 1} open={opened.includes(g.key)} toggle={() => setOpened((o) => (o.includes(g.key) ? o.filter((k) => k !== g.key) : [...o, g.key]))} t={t} now={now} lines={lines} send={send} drag={setDrag} drop={() => drag && drag !== g.key && move(drag, i)} move={move} openGoal={setGoal} openTicket={openTicket} />
  );
  const stat = (label: string, n: number | null | undefined, title?: string, id?: string) => (
    <span title={title && t(title)}>
      {t(label)}
      <b data-testid={id}>{n ?? '—'}</b>
    </span>
  );
  const detail = rows.find((g) => g.key === goal);
  return (
    <>
      <div className="gl-top">
        <h2>{t('目标列表')}</h2>
        <div className="gl-tabs">
          {TABS.map(([id, word]) => (
            <button key={id} className={tab === id ? 'on' : ''} data-testid={`gtab-${id}`} onClick={() => (setTab(id), setGoal())}>
              {t(word)}
              <b>{count[id]}</b>
            </button>
          ))}
        </div>
        <span className="gl-bench" data-testid="goal-stats">
          {stat('空闲 AI 位', free)}
          {stat('可开工合计', ck?.goals.dispatchable?.all, '所有在做的目标里能马上开工的卡', 'dispatchable-total')}
        </span>
        <Btn go id="goal-new" onClick={() => setAdding(!adding)}>
          + {t('新目标')}
        </Btn>
      </div>
      {adding ? (
        <div className="gl-new">
          <input data-testid="goal-title" autoFocus placeholder={t('目标名称')} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <textarea data-testid="goal-dw" rows={2} placeholder={t('做到什么算完成')} value={draft.done_when} onChange={(e) => setDraft({ ...draft, done_when: e.target.value })} />
          <div>
            <Btn go id="goal-create" disabled={!draft.title.trim()} onClick={() => void send('goal_new', { ...draft, request: `${Date.now()}` }).then((ok) => ok && (setAdding(false), setDraft({ title: '', done_when: '' })))}>
              {t('建立')}
            </Btn>
            <Btn onClick={() => setAdding(false)}>{t('算了')}</Btn>
          </div>
        </div>
      ) : null}
      {said ? <div className="fx-fail" ref={(el) => el?.scrollIntoView({ block: 'nearest' })}>{said}</div> : null}
      {detail ? (
        <Detail key={detail.key} g={detail} t={t} send={send} back={() => setGoal()} open={openTicket} />
      ) : tab === 'groups' ? (
        <Groups t={t} groups={ck?.goals.groups ?? []} openGoal={(k) => (setTab('active'), setGoal(k))} />
      ) : tab === 'none' ? (
        <>
          {/* no goal card counts these: with them the goals add up to the top bar's cards (REQ-617) */}
          <div className="gl-none" data-testid="unassigned-ai">{`${t('AI 在做')} ${un?.items.filter((i) => i.holder === 'ai').length ?? 0}`}</div>
          <Cards id="goal-unassigned" items={un?.items ?? []} none="没有" open={openTicket} t={t} />
        </>
      ) : (
        <div className="gl-cols">
          <div className="gl-list" data-testid="goal-list">
            {active.map(row)}
            {active.length === 0 ? <div className="gl-none">{t('没有')}</div> : null}
            {done.length ? <DoneLine id="goals-done" n={done.length} open={showDone} set={setShowDone} t={t} /> : null}
            {showDone ? done.map(row) : null}
          </div>
          {ck?.goals.trend ? <Trend v={ck.goals.trend} t={t} /> : null}
        </div>
      )}
    </>
  );
}
