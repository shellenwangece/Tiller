// Goal groups (REQ-281, card 34, D-U62): the goals of one client meeting rolled up, with a button that copies the
// progress as plain text. The roll-up numbers are the daemon's (`ck.goals.groups`); this only lays them out.
import { useState } from 'react';
import { Btn, vars, type T } from '../kit.tsx';
import type { GoalGroup } from '../views.ts';

/** The progress text of a group, as copied: one line per goal. */
export function progressText(g: GoalGroup, t: T): string {
  const head = `${g.name}: ${g.pct ?? '—'}% (${g.done}/${g.total} ${t('件')})`;
  const mark = (s: GoalGroup['goals'][number]) => (s.status === 'done' ? t('已完成') : s.pct === null ? '—' : `${s.pct}%`);
  return [head, ...g.goals.map((x) => `- ${x.title}: ${mark(x)} (${x.done}/${x.total})`)].join('\n');
}

/** The one closed line behind which finished goals are. */
export function DoneLine({ id, n, open, set, t }: { id: string; n: number; open: boolean; set: (open: boolean) => void; t: T }) {
  return (
    <button className="gl-more" data-testid={id} aria-expanded={open} onClick={() => set(!open)}>
      {t('已完成 {n} 个').replace('{n}', String(n))}
    </button>
  );
}

function Group({ g, t, openGoal }: { g: GoalGroup; t: T; openGoal: (key: string) => void }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const done = g.goals.filter((x) => x.status === 'done');
  const copy = async () => {
    const text = progressText(g, t);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.body.appendChild(document.createElement('textarea'));
      ta.value = text;
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const facts: [string, string | number][] = [['目标', `${g.goals_done}/${g.goals.length}`], ['工单', `${g.done}/${g.total}`], ['在做', g.working], ['等你/等人', g.waiting], ['其他', g.other]];
  return (
    <div className="gg" data-group={g.name}>
      <div className="gg-h">
        <div className="gg-ring" style={vars({ '--p': `${g.pct ?? 0}%` })}>
          <b data-testid={`gpct-${g.name}`}>{g.pct === null ? '—' : `${g.pct}%`}</b>
        </div>
        <div className="gg-s">
          <h3>{g.name}</h3>
          <div>
            {facts.map(([k, v]) => (
              <span key={k}>
                {t(k)} <b>{v}</b>
              </span>
            ))}
          </div>
        </div>
        <Btn go id={`copy-${g.name}`} onClick={() => void copy()}>
          {t(copied ? '已复制' : '复制进度')}
        </Btn>
      </div>
      <div className="gg-goals">
        {[...g.goals.filter((x) => x.status !== 'done'), ...(open ? done : [])].map((x) => (
          <button key={x.key} data-goal={x.key} onClick={() => openGoal(x.key)}>
            <b>{x.key}</b>
            <span>{x.title}</span>
            <i>
              <u style={{ width: `${x.pct ?? 0}%` }} />
            </i>
            <small>{x.status === 'done' ? t('已完成') : `${x.done}/${x.total}`}</small>
          </button>
        ))}
      </div>
      {done.length ? <DoneLine id={`done-${g.name}`} n={done.length} open={open} set={setOpen} t={t} /> : null}
    </div>
  );
}

export function Groups({ t, groups, openGoal }: { t: T; groups: GoalGroup[]; openGoal: (key: string) => void }) {
  const [showDone, setShowDone] = useState(false);
  const over = groups.filter((g) => g.goals_done === g.goals.length);
  const card = (g: GoalGroup) => <Group key={g.name} g={g} t={t} openGoal={openGoal} />;
  if (!groups.length) return <div className="gl-none" data-testid="groups-none">{t('还没有目标组')}</div>;
  return (
    <div className="gg-list" data-testid="group-list">
      {groups.filter((g) => !over.includes(g)).map(card)}
      {over.length ? <DoneLine id="groups-done" n={over.length} open={showDone} set={setShowDone} t={t} /> : null}
      {showDone ? over.map(card) : null}
    </div>
  );
}
