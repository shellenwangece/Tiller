// Slim left strip (REQ-291, card 12): the lists people reach for most, each with its count; one click opens the
// matching work list from any page. Counts are the daemon's (`ck.lists`).
import { HOLDER_COLOR } from '@tiller/world';
import { HOLDER_WORD } from '../factory/Drawer.tsx';
import { vars, type T } from '../kit.tsx';
import type { CockpitView, ListId } from '../views.ts';
import './lists.css';

const NAV: [ListId, string, string][] = [
  ['you', HOLDER_WORD.you, HOLDER_COLOR.you],
  ['ai', HOLDER_WORD.ai, HOLDER_COLOR.ai],
  ['queued', HOLDER_WORD.queued, HOLDER_COLOR.queued],
  ...(['ci', 'deploy'] as const).map((k): [ListId, string, string] => [k, HOLDER_WORD[k], HOLDER_COLOR[k]]),
  ['step', HOLDER_WORD.step, HOLDER_COLOR.step],
  ['machine', HOLDER_WORD.machine, HOLDER_COLOR.machine],
  ['stuck', HOLDER_WORD.stuck, HOLDER_COLOR.stuck],
  ['backlog', HOLDER_WORD.backlog, HOLDER_COLOR.backlog],
  ['release', HOLDER_WORD.release, HOLDER_COLOR.release],
  ['done', HOLDER_WORD.done, HOLDER_COLOR.done],
];

/** `yours` is the needs-you queue (decisions, items held by you, items waiting on a person): the same number as the header pill. */
export function ListNav({ t, ck, active, yours = 0, onYours, open }: { t: T; ck: CockpitView | undefined; active: ListId | undefined; yours: number | undefined; onYours: () => void; open: (l: ListId) => void }) {
  return (
    <nav className="ln" data-testid="list-nav" aria-label={t('工单列表')}>
      {NAV.map(([l, word, color]) => {
        const n = l === 'you' ? yours : (ck?.lists?.[l]?.length ?? 0);
        return (
          <button key={l} className={`${active === l ? 'on' : ''}${n === 0 ? ' z' : ''}`} data-nav={l} title={t(word)} onClick={() => (l === 'you' ? onYours() : open(l))} style={vars({ '--c': color })}>
            <i />
            <b>{n}</b>
            <span>{t(word)}</span>
          </button>
        );
      })}
    </nav>
  );
}
