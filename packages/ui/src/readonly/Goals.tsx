// Goals and goal groups of the read-only page: how far each is; a tap shows its cards.
import { LevelBar, Ring } from '../hud.tsx';
import { All, Panel, type T } from './parts.tsx';
import type { RoGoal, RoGroup, RoView } from './view.ts';

function Group({ g, live, t }: { g: RoGroup; live: number; t: T }) {
  return (
    <button className="ro-group" data-open={`group:${g.name}`}>
      <Ring frac={g.pct === null ? undefined : g.pct / 100} text={g.pct === null ? '—' : String(g.pct)} unit="%" tone="ok" />
      <span>
        <b>{g.name}</b>
        <small>
          {`${t('目标列表')} ${live}`}
          <em>{`${t('卡')} ${g.done}/${g.total}`}</em>
          {g.working ? <em className="ai">{`${t('在做')} ${g.working}`}</em> : null}
          {g.waiting ? <em className="you">{`${t('等人')} ${g.waiting}`}</em> : null}
        </small>
      </span>
    </button>
  );
}

function Goal({ g, t }: { g: RoGoal; t: T }) {
  return (
    <button className="ro-goal" data-goal={g.key} data-open={`goal:${g.key}`}>
      <p>
        <b>{g.key}</b>
        {g.title}
      </p>
      <LevelBar pct={g.pct ?? undefined} tone={g.pct === null ? 'unk' : 'ok'} />
      <small>
        <span>
          {g.done}/{g.total}
          {g.pct === null ? '' : ` · ${g.pct}%`}
        </span>
        {g.ai ? <span className="ai">{`${t('AI 在做')} ${g.ai}`}</span> : null}
        {g.you ? <span className="you">{`${t('等你')} ${g.you}`}</span> : null}
        {g.pct === 100 ? <span className="end">{t('一直开着')}</span> : g.eta ? <span className="end">{`${t('预计日期')} ${g.eta.slice(5)}`}</span> : null}
      </small>
    </button>
  );
}

export function Goals({ v, t }: { v: RoView; t: T }) {
  const live = v.goals.filter((g) => !g.over);
  const over = v.goals.length - live.length;
  const open = new Set(live.map((g) => g.key));
  const groups = v.groups.map((g) => ({ g, live: g.goals.filter((k) => open.has(k)).length })).filter((x) => x.live);
  return (
    <>
      {groups.length ? (
        <Panel id="groups" name={t('目标组')} n={groups.length}>
          {groups.map((x) => (
            <Group key={x.g.name} {...x} t={t} />
          ))}
        </Panel>
      ) : null}
      <Panel id="goals" name={t('目标列表')} n={live.length}>
        {live.map((g) => (
          <Goal key={g.key} g={g} t={t} />
        ))}
        {over ? <All open="goals" name={t('已完成 {n} 个').replace('{n}', String(over))} /> : null}
      </Panel>
    </>
  );
}
