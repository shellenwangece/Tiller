// The worker-route demo (REQ-281, card 34): replays the real route of an item the factory finished, one parcel
// walking station to station in a few seconds. The plan is the world package's; the page moves the parcel and says where it is.
import { useEffect, useRef, useState } from 'react';
import { frameAt, planReplay, type ReplayPlan } from '@tiller/world';
import type { DemoRoute, FlowLine } from '../views.ts';
import './demo.css';

type T = (zh: string) => string;
export type DemoState = { route: DemoRoute; plan: ReplayPlan; index: number; station: string; done: boolean };

/** Runs the replay of a route: the state changes at each step; `start` takes the next route, `stop` ends it. */
export function useDemo(routes: DemoRoute[], lines: FlowLine[], multi: boolean) {
  const [run, setRun] = useState<{ route: DemoRoute; plan: ReplayPlan; t0: number }>();
  const [tick, setTick] = useState(0);
  const next = useRef(0);
  useEffect(() => {
    if (!run) return;
    const id = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(id);
  }, [run]);
  const start = () => {
    if (!routes.length) return;
    const route = routes[next.current % routes.length] as DemoRoute;
    next.current++;
    const known = new Set((lines.find((l) => l.id === route.line) ?? lines[0])?.stations.map((s) => s.id) ?? []);
    const plan = planReplay(route.steps, (s) => known.has(s));
    if (plan.frames.length) setRun({ route, plan, t0: Date.now() });
  };
  let state: DemoState | undefined;
  if (run) {
    void tick;
    const f = frameAt(run.plan, Date.now() - run.t0);
    const station = f.frame?.station ?? '';
    state = { route: run.route, plan: run.plan, index: f.index, station: multi ? `${run.route.line}/${station}` : station, done: f.done };
  }
  useEffect(() => {
    if (state?.done) {
      const id = setTimeout(() => setRun(undefined), 1200);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [state?.done]);
  return { state, start, stop: () => setRun(undefined), can: routes.length > 0 };
}

export function DemoButton({ t, can, on, start, stop }: { t: T; can: boolean; on: boolean; start: () => void; stop: () => void }) {
  return (
    <button className={`demo-btn ${on ? 'on' : ''}`} data-testid="demo-btn" disabled={!can && !on} title={can ? '' : t('还没有走完的工单')} onClick={on ? stop : start}>
      {on ? t('停止演示') : t('动画演示')}
    </button>
  );
}

export function DemoCaption({ t, s, label, stop }: { t: T; s: DemoState; label: (station: string) => string; stop: () => void }) {
  const f = s.plan.frames[s.index];
  return (
    <div className="demo-cap" data-testid="demo-caption" data-step={s.index + 1}>
      <b>{s.route.key}</b>
      <span>{s.route.title}</span>
      <em>
        {t('演示第')} {s.index + 1} / {s.plan.frames.length} · {label(f?.station ?? '')}
        {f && f.real_min !== null ? ` · ${t('停了 {n} 分').replace('{n}', String(f.real_min))}` : ''}
      </em>
      <button onClick={stop} aria-label={t('停止演示')}>
        ×
      </button>
    </div>
  );
}
