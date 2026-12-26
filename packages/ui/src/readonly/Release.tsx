// The release panel of the read-only page: what waits, the steps, the environments and the last runs.
import { STAGE_WORD } from '../release/words.ts';
import { Panel, Time, type T } from './parts.tsx';
import type { RoView } from './view.ts';
import { placeWord, span } from './words.ts';

const RUN: Record<string, string> = { check: 'CI', deploy: '测试部署', e2e: 'E2E' };

export function Release({ v, t }: { v: RoView; t: T }) {
  const r = v.release;
  if (!r.envs.length && !r.runs.length && !r.steps.length) return null;
  // accepted changes merge and deploy by themselves: what waits is on its way, not waiting for a person
  const auto = v.versions?.auto ? v.versions : undefined;
  return (
    <Panel id="release" name={t('上线')} note={r.ahead === null ? null : `${t('测试站领先生产')} ${r.ahead} ${t('个提交')}`}>
      {r.gate ? (
        <button className={`ro-env ro-gate${r.gate.waiting && !auto ? '' : ' zero'}`} data-testid="ro-gate" data-open={`station:${v.main}/${v.lines.find((l) => l.id === v.main)?.stations.find((s) => s.release === 'gate')?.id ?? 'gate'}`}>
          <i />
          <b>{t(auto ? '待上线' : '待放行')}</b>
          <span>{r.gate.web?.waiting ?? r.gate.waiting}</span>
          <small>{[r.gate.since ? `${t('最久等了')} ${span(r.gate.since, v.at, t)}` : '', r.gate.held ? `${t('扣住')} ${r.gate.held}` : ''].filter(Boolean).join(' · ')}</small>
        </button>
      ) : null}
      {auto?.production_at ? (
        <p className="ro-none" data-testid="ro-daily">
          {t('验过的改动自动进 {branch}，每天 {time} 上生产').replace('{branch}', auto.names.main).replace('{time}', auto.production_at)}
        </p>
      ) : null}
      {r.steps.length ? (
        <ol className="ro-release" data-testid="ro-steps">
          {r.steps.map((s) => (
            <li key={s.id} className={s.state} data-step={s.id} data-state={s.state}>
              <i />
              <span>{`${(v.lines.find((l) => l.id === v.main)?.stations.findIndex((x) => x.id === s.id) ?? -1) + 1} ${placeWord(v, v.main, s.id, t)}`}</span>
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
