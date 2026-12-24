// The decisions of the user as they stand, read from the log: the last event of a `D-n` says what it is now, and one
// that any other names in `replaces` is replaced by that one.
import { relatedRulings, type Ruling, type RulingChat } from '@tiller/protocol';
import type { Log } from '../contract/ports.ts';

export function rulingsOf(log: Log): Ruling[] {
  const last = new Map<string, Ruling>();
  const replaced = new Map<string, string>();
  for (const e of log.events('ruling')) {
    last.set(e.ref, { ...e.data, chat: e.data.chat as RulingChat[], id: e.ref });
    for (const old of e.data.replaces) replaced.set(old, e.ref);
  }
  return [...last.values()].map((r) => {
    const by = replaced.get(r.id);
    return by ? { ...r, replaced_by: by } : r;
  });
}

/** What the coordinator has to read before the user is asked: the card's own, every principle, and what is alike. */
export function beforeAsking(log: Log, card: string, text: string): Ruling[] {
  const all = rulingsOf(log);
  const must = all.filter((r) => !r.replaced_by && (r.principle || r.cards.includes(card)));
  return [...new Set([...must, ...relatedRulings(all, text)])];
}
