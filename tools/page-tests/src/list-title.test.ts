// The desktop's work list in a real browser (REQ-713): the columns leave a card's title its room, and a long title is
// read whole, as on the phone and in `tiller status CARD`. Skipped on a machine whose browser does not start.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { afterAll, expect, test } from 'vitest';
import { at, events, factory } from '../../../packages/factory/src/testing/words-factory.ts';
import { desk } from '../../../packages/ui/src/testing/pages.tsx';

const css = ['style/c34.css', 'style/instruments.css', 'talk/talk.css', 'lists/lists.css']
  .map((f) => readFileSync(new URL(`../../../packages/ui/src/${f}`, import.meta.url), 'utf8'))
  .join('\n');
const long = 'The quote sheet prints a second page with nothing on it when the customer name is longer than one line';

const browser = await chromium.launch().catch(() => undefined);
afterAll(() => browser?.close());

test.skipIf(!browser).each([1280, 1920])('at %i px wide the work list shows a long title whole', async (width) => {
  const f = factory([...events, [-500, { kind: 'field', card: 'A-1', ref: 'title', data: { value: long, by: 'person' } }]]);
  const views = { flow: f.view('flow'), cockpit: { lines: f.view('cockpit.lines'), lists: f.view('cockpit.lists') } };
  const page = await browser!.newPage({ viewport: { width, height: 800 } });
  await page.setContent(`<!doctype html><html lang="zh"><style>${css}</style><body>${desk(views, Date.parse(at(0))).list('all')}</body></html>`);

  const cell = await page.locator('[data-item="A-1"] > span').evaluate((e) => ({ text: e.textContent, width: e.clientWidth, cut: e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight }));
  expect(cell.text).toBe(long);
  expect(cell.cut).toBe(false);
  // 160 px is what the title had before the line and station got their column
  expect(cell.width).toBeGreaterThanOrEqual(160);
  const panel = await page.locator('#ov').boundingBox();
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(width);
  await page.close();
});
