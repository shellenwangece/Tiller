// The switch between projects (REQ-659): up to four stand side by side, more are one drop-down list, on the desk and the phone.
import { describe, expect, test } from 'vitest';
import type { RoView } from '../readonly/view.ts';
import { desk, phone } from '../testing/pages.tsx';

const rows = (n: number, here?: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, here: i + 1 === here, yours: i === 1 ? 3 : 0 }));
const top = (n: number, here?: number) => desk({ meta: { factory: { id: 'f1', name: 'P1' }, mode: 'observe', projects: rows(n, here) } }, 0).top();
const ro = (n: number, here?: number) => {
  const empty = { factory: 'P1', at: '2026-12-22T19:00:00.000Z', projects: rows(n, here), counts: {}, needs: [], alerts: [], workers: [], main: '', lines: [], items: [], backlog: [], cards: {}, goals: [], groups: [], done: [], trends: [], days: [], release: { ahead: null, envs: [], runs: [], ci_running: null, steps: [] }, quota: [], runners: { online: null, busy: null, total: 0, rows: [] }, certs: [], backups: [], machines: [], targets: [], lamps: [], records: { streak: 0, clean_run: 0, total: 0, next: 1, steps: [], avg: null, rank: null }, patrol: { stopped: false } };
  return phone(empty as unknown as RoView);
};
const part = (html: string, id: string) => new RegExp(`<(nav|div)[^>]*data-testid="${id}".*?</\\1>`).exec(html)?.[0] ?? '';

describe('project switch', () => {
  test.each([2, 4])('%i projects stand side by side', (n) => {
    const s = part(top(n), 'projects');
    expect(s).not.toContain('<select');
    expect(s.match(/<button/g)).toHaveLength(n + 1);
  });
  test.each([5, 8])('%i projects are a drop-down list with all of them in it', (n) => {
    const s = part(top(n, n), 'projects');
    expect(s).not.toContain('<button');
    expect(s.match(/<option/g)).toHaveLength(n + 1);
    expect(s).toContain(`<option value="P${n}" selected="">P${n}</option>`);
    // what waits in a project that is not shown is still said
    expect(s).toContain('P2 · 等你 3');
    expect(s).toContain('data-testid="project-yours" title="等你 3"');
  });
  test('the phone page, which is one file, names the one project it holds', () => {
    expect(part(ro(2, 1), 'ro-projects').match(/<span/g)).toHaveLength(3);
    const s = part(ro(8, 8), 'ro-projects');
    expect(s.match(/<span/g)).toHaveLength(1);
    expect(s).toContain('<b>P8</b>');
    expect(s).not.toContain('<select');
  });
});
