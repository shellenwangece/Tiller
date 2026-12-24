// What an answer does to its card, by rule and by no model (REQ-699). Who asks says beforehand what each choice leads to
// (`card ask --then 'go|drop'`). A choice clicked as it stands is carried out; everything else (words of the person's own,
// a choice with no rule, a drop that is refused) stays a row of the inbox, for somebody to decide.
import type { Data } from '../contract/events.ts';
import type { Answer, Caller, Log } from '../contract/ports.ts';
import { ANSWER_ROW, inboxRows } from './rows.ts';

export const THEN = ['go', 'drop', '-'] as const;

export async function settleAnswers(log: Log, drop: (b: Record<string, unknown>, who: Caller) => Answer | Promise<Answer>): Promise<void> {
  for (const row of inboxRows(log).filter((r) => r.kind === 'answer')) {    const ref = row.id.slice(ANSWER_ROW.length);
    const q = log.latest('question', { ref })?.data as Data<'question'> | undefined;
    const said = log.events('answer', { ref }).filter((a) => a.data.outcome === 'answer').at(-1)?.data.text;
    const then = (q?.about.then as string[] | undefined)?.[q?.options.indexOf(said ?? '') ?? -1];
    const card = String(row.item);
    // without a Verify line no worker can start: going on takes somebody who writes one
    if (then === 'go' && !log.one('SELECT verify FROM card WHERE card = ?', card)?.verify) continue;
    if (then === 'drop') {
      const r = await drop({ item: card, reason: `the answer to its question: ${said}`, request: row.id }, { by: 'tiller', from: 'cli' });
      if (r.status !== 200) continue;
    } else if (then !== 'go') continue;
    log.append({ kind: 'message', card, ref: `done-${row.id}`, data: { by: 'tiller', kind: 'done', text: then === 'go' ? 'goes on, by the rule of the question' : 'dropped, by the rule of the question', answers: row.id }, src: `settled:${row.id}` });
  }
}
