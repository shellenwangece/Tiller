// One rule for one thing (REQ-646): a card has one word in every view. The numbers against their rows are in
// front/numbers.test.ts.
import { CARD_WORD, type Shown } from '@tiller/protocol';
import { expect, test } from 'vitest';
import { whereIs } from '../front/files.ts';
import { roView } from '../front/phone.ts';
import { at, events, factory, settings, WANT } from '../testing/words-factory.ts';
import { ticketView } from '../work/ticket.ts';
import type { ViewDeps } from '../work/views.ts';
import { standsOf } from './buckets.ts';
import { Cards } from './cards.ts';

const sorted = (keys: string[]): string[] => [...keys].sort();

test('the same card has the same word in every view, in any order of arrival', () => {
  for (const order of [events, [...events].reverse()]) {
    const f = factory(order);
    const keys = Object.keys(WANT);
    const word = (k: string): Shown => WANT[k] as Shown;

    const stands = standsOf(new Cards(f.env));
    expect(Object.fromEntries(keys.map((k) => [k, stands.get(k)?.list]))).toEqual(WANT);

    const lists = f.view('cockpit.lists');
    for (const list of Object.keys(CARD_WORD) as Shown[]) {
      expect([list, sorted(lists[list].map((r) => r.key))]).toEqual([list, sorted(keys.filter((k) => word(k) === list))]);
      for (const r of lists[list]) expect(r.holder).toBe(list);
    }

    const flow = f.view('flow');
    for (const k of keys) expect([k, flow.items[k]?.holder]).toEqual([k, word(k)]);
    for (const [k, i] of Object.entries(f.view('cockpit.items'))) expect([k, i.holder]).toEqual([k, word(k)]);
    for (const s of Object.values(f.view('cockpit.stations')?.main ?? {})) for (const i of s.items) expect([i.key, i.holder]).toEqual([i.key, word(i.key)]);
    for (const i of f.view('cockpit.goals')?.rows[0]?.items ?? []) expect([i.key, i.holder]).toEqual([i.key, word(i.key)]);

    // the ticket page's 阶段 and `tiller status CARD`: that word, and no other
    const d = { log: f.log, clock: f.clock, settings, machine: 'm', workers: { output: () => ({ heard: 0, read: () => ({}) }), lost: () => false, refusal: () => undefined }, dispatcher: { room: () => ({ free: 1, ceiling: 2, running: 1, blocks: [] }), next: () => [] } } as unknown as ViewDeps;
    const holders = new Map([...stands].map(([key, b]) => [key, b.list]));
    for (const k of keys) {
      const page = ticketView(d, k);
      expect([k, page?.stage, page?.why?.code]).toEqual([k, CARD_WORD[word(k)].zh, word(k)]);
      for (const lang of ['zh', 'en'] as const) expect(whereIs(f.log, k, lang, holders).text.split('\n')[0]).toBe(`${k}  t ${k} · ${CARD_WORD[word(k)][lang]}`);
    }

    // the phone
    const phone = roView({ flow, cockpit: { items: f.view('cockpit.items'), lists, goals: f.view('cockpit.goals'), stations: f.view('cockpit.stations'), line_station_counts: f.view('cockpit.line_station_counts') } }, at(0));
    for (const k of keys) expect([k, phone.cards[k]?.h]).toEqual([k, word(k)]);
  }
});
