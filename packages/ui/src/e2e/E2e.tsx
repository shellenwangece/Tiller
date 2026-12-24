// The nightly E2E on the CI/E2E drawer (REQ-280, parity card 18): the last nightly read per suite, one row per open
// nightly item with where its fix stands, and the morning start. Every number is the daemon's `e2e` view.
import type { E2eFix, E2eRow, E2eView } from '../views.ts';
import { since } from '../format.ts';

type T = (zh: string) => string;

export const KIND_WORD = { fail: '测试失败', flaky: '不稳定', crash: '套件崩溃' } as const;
export const FIX_WORD: Record<E2eFix, string> = { working: 'AI 在修', in_review: '修复在评审', asked: '今早已派', would_start: '会派（影子）', queued: '等派', held: '还开不了工', waiting_you: '等你' };
const SUITE_WORD = { e2e: 'E2E', db: 'test:db' } as const;

/** What an E2E row says first: the spec name (the file, without the runner path), or the suite for a crash. */
export const e2eTitle = (r: E2eRow, t: T) => (r.kind === 'crash' ? `${SUITE_WORD[r.suite]} · ${t(KIND_WORD.crash)}` : r.test.replace(/^.*\//, ''));

export function E2eSection({ view, t, now, open }: { view: E2eView | undefined; t: T; now: number; open: (key: string) => void }) {
  if (!view) return <div className="dnone">{t('还没有夜间结果')}</div>;
  return (
    <div className="e2e" data-testid="e2e-section">
      <div className="dnums">
        {view.last.map((l) => (
          <div key={l.suite} className={`dn${l.crashed || l.failed ? ' hot' : ''}`} data-testid={`e2e-last-${l.suite}`} title={`${l.branch} ${l.sha}`}>
            <b>{l.crashed ? t('崩溃') : `${l.counts ? l.counts.passed : '–'} / ${l.failed}${l.flaky ? ` / ${l.flaky}` : ''}`}</b>
            <span>
              {SUITE_WORD[l.suite]} · {since(l.finished, now, t)}
            </span>
          </div>
        ))}
        {view.morning ? (
          <div className="dn" data-testid="e2e-morning" data-effects={view.morning.effects}>
            <b>{view.morning.count}</b>
            <span>
              {t('今早要修')} · {view.morning.day}
              {view.morning.effects === 'shadow' ? ` · ${t('影子')}` : ''}
            </span>
          </div>
        ) : null}
      </div>
      <ul className="dlist e2e-items" data-testid="e2e-items">
        {view.items.map((r) => (
          <li key={r.item}>
            <button data-item={r.item} data-kind={r.kind} data-fix={r.fix} onClick={() => open(r.item)} title={r.note}>
              <i className={`k-${r.kind}`} />
              <b>{r.item}</b>
              <span>{e2eTitle(r, t)}</span>
              <em>
                {t(KIND_WORD[r.kind])}
                {r.nights > 1 ? ` · ${r.nights} ${t('晚')}` : ''}
              </em>
              <small data-fix={r.fix}>{t(FIX_WORD[r.fix])}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
