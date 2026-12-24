// One card, one set of facts (REQ-713): the desktop's list row, the phone's sheet and `tiller status CARD`, of one log.
import { CARD_WORD, type Shown } from '../../../packages/protocol/src/index.ts';
import { expect, test, vi } from 'vitest';
import { Window } from '../../../packages/ui/node_modules/happy-dom/lib/index.js';
import { whereIs } from '../../../packages/factory/src/front/files.ts';
import { roView } from '../../../packages/factory/src/front/phone.ts';
import { Cards, facesOf } from '../../../packages/factory/src/state/cards.ts';
import { at, events, factory, WANT, type At } from '../../../packages/factory/src/testing/words-factory.ts';
import { Sheets } from '../../../packages/ui/src/readonly/client/sheets.ts';
import { desk } from '../../../packages/ui/src/testing/pages.tsx';

// The phone's sheets need a document. The whole file cannot run in a page's environment: there a module's own address is no
// file, and the log finds its tables by it.
const page = new Window();
vi.stubGlobal('window', page);
vi.stubGlobal('document', page.document);
vi.stubGlobal('Node', page.Node);
vi.stubGlobal('history', page.history);
vi.stubGlobal('location', page.location);
vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));

/** A title of its own for each: cards alike by title fold into one row of the list. */
const title = (key: string): string => `${'abcdefghijklmnop'[Number(key.split('-')[1])]} job${key === 'A-1' ? ', with a title far longer than one line of any of the three: every word of it is still shown' : ''}`;
const field = (card: string, ref: string, value: string): At => [-500, { kind: 'field', card, ref, data: { value, by: 'person' } }];
const prioritized: At[] = [...events, ...Object.keys(WANT).flatMap((card) => [field(card, 'priority', 'P1'), field(card, 'title', title(card))])];

test('the desktop, the phone and the command line show the same facts of each card', () => {
  const f = factory(prioritized);
  const flow = f.view('flow');
  const lists = f.view('cockpit.lists');
  const cockpit = { items: f.view('cockpit.items'), lines: f.view('cockpit.lines'), lists, goals: f.view('cockpit.goals'), stations: f.view('cockpit.stations'), line_station_counts: f.view('cockpit.line_station_counts') };
  const phone = roView({ flow, cockpit }, at(0), new Map(Object.keys(WANT).map((k) => [k, { priority: 'P1' }])));
  const faces = facesOf(new Cards(f.env));

  const list = document.createElement('div');
  list.innerHTML = desk({ flow, cockpit },Date.parse(at(0))).list('all');
  const sheets = new Sheets((zh) => zh, () => undefined, () => undefined);
  sheets.data(phone);

  for (const [key, holder] of Object.entries(WANT) as [string, Shown][]) {
    const word = CARD_WORD[holder].zh;
    // accepted cards have their word and no station of their own
    const station = holder === 'release' || holder === 'done' ? undefined : lists.all.find((r) => r.key === key)?.station.replace('before:', '');
    const where = ['Main', station].filter(Boolean).join(' · ');

    const [first, second] = whereIs(f.log, key, 'zh', faces).text.split('\n');
    expect([key, first, second]).toEqual([key, `${key}  ${title(key)} · ${word}`, `  P1 · ${where}`]);

    const row = list.querySelector(`[data-item="${key}"]`);
    const cells = [...(row?.children ?? [])].map((c) => c.textContent);
    expect([key, cells[0], cells[1], cells[2], cells[4]]).toEqual([key, 'P1', key, title(key), where]);
    // the last cell is the word, or why it waits
    if (!lists.all.find((r) => r.key === key)?.waits) expect([key, cells[5]]).toEqual([key, word]);

    sheets.open(`card:${key}`);
    const sheet = document.querySelector('[data-testid="ro-sheet"]') as HTMLElement;
    expect([key, sheet.querySelector('h2')?.textContent]).toEqual([key, `${key}${title(key)}`]);
    expect([key, ...[...sheet.querySelectorAll('.ro-tags em')].map((e) => e.textContent)]).toEqual([key, word, 'P1', where]);
  }
  // the phone's sheets still only show: nothing on them writes or asks
  expect(document.querySelectorAll('[data-testid="ro-sheet"] :is(a, input, form, select, textarea)')).toHaveLength(0);
  sheets.destroy();
});
