// What the person answers to a question: the choices it came with, and words of their own. The answer is what they
// picked and what they wrote, nothing added.
import type { Decision } from '../views.ts';

type T = (zh: string) => string;
export type Draft = { pick?: string; txt: string };

/** A question the coordinator put on a card, not one a session asked in its turn. */
export const cardQuestion = (d: Decision): boolean => d.id.startsWith('ask:');
export const answerText = (d: Decision, a: Draft): string => [a.pick && d.options?.includes(a.pick) ? a.pick : '', a.txt.trim()].filter(Boolean).join('\n');

export function AnswerBox({ t, d, a, set, id }: { t: T; d: Decision; a: Draft; set: (a: Draft) => void; id: string }) {
  return (
    <>
      {d.options?.length ? (
        <div className="seg2 col fx-opts" role="group" aria-label={t('选一个')}>
          {d.options.map((o) => (
            <button key={o} className={a.pick === o ? 'on' : ''} aria-pressed={a.pick === o} onClick={() => set(a.pick === o ? { txt: a.txt } : { ...a, pick: o })}>
              {o}
            </button>
          ))}
        </div>
      ) : null}
      <textarea data-testid={id} className="tk-txt" aria-label={t('你的回答')} placeholder={t(d.options?.length ? '补充一句（可不写）' : '你的回答')} value={a.txt} onChange={(e) => set({ ...a, txt: e.target.value })} />
    </>
  );
}
