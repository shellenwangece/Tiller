// The phone's copy holds nothing private: the projection copies named fields only, and planted secrets do not come out.
import { describe, expect, test } from 'vitest';
import { CUSTOMER_TITLE, roView, type Known } from './phone.ts';
import { publicText } from './public-text.ts';

const views = {
  meta: { factory: { id: 'f1', name: 'shop' }, machine: 'this-pc', connected: { repos: [{ id: 'me/secret-repo', bases: ['main'] }] } },
  flow: {
    in_progress: 2,
    done_today: { v: 4, at: 'x' },
    lines: [{ id: 'web', name: 'Web', stations: [{ id: 'ready', name: 'Ready' }, { id: 'done', name: 'Done' }] }],
    items: {
      A1: { key: 'A1', title: 'Quote print', text: 'RAW-TEXT', stage: { station: 'ready', since: 'x' }, holder: 'ai', done: false, dropped: false, draft: false },
      A2: { key: 'A2', title: 'Old', stage: { station: 'done' }, holder: 'none', done: true, dropped: false, draft: false },
    },
  },
  cockpit: { lines: [{ id: 'web', cards: ['A1', 'A2'] }], line_station_counts: { web: { ready: 1, done: 1 } },items: { A1: { line: 'web', station: 'ready', holder: 'ai' } }, goals: { rows: [{ key: 'G1', title: 'Faster', done_when: 'every quote in a minute', archived: false }, { key: 'G2', title: 'Gone', done_when: 'secret criterion', archived: true }] }, waits: { count: 3 } },
  decisions: { open: [{ id: 'd', title: 'Release', evidence: [{ text: 'RAW-EVIDENCE' }] }] },
  agents: { tally: { running: 1 }, rows: [{ title: 'x', machine: 'this-pc' }] },
  health: { rows: [{ key: 'k', label: 'Backups', status: 'ok' }, { key: 'cert:h', label: 'has its own row', status: 'ok' }], envs: [{ name: 'prod', label: 'https://internal.example' }] },
  services: { services: [{ id: 's', label: 'Mail', status: 'warn', rows: [{ text: 'balance 12.00' }] }] },
};

// Everything private a free text can hold. The same planted text stands in every text field of every view the projection
// reads; what comes out may hold none of it.
const PRIVATE = {
  key: `ghp_${'a1B2'.repeat(9)}`,
  password: 'hunter2hunter2',
  home: '/home/someone/repo/secret-plan.md',
  windows: 'C:\\Users\\someone\\notes',
  folder: 'docs/operations/runbook.md',
  link: 'https://hc-ping.example/9f1c-token-part?t=abc',
  mail: 'someone@example.com',
  ip: '203.0.113.7',
  phone: '416-555-0188',
  vin: '1HGCM82633A004352',
  session: '0e5ab0eb-b64a-4116-bb84-78ee1a234c37',
  agent: 'a574297e4fb652780',
};
const PLANTED = `${PRIVATE.key} password=${PRIVATE.password} ${PRIVATE.home} ${PRIVATE.windows} ${PRIVATE.folder} ${PRIVATE.link} ${PRIVATE.mail} ${PRIVATE.ip} ${PRIVATE.phone} ${PRIVATE.vin} ${PRIVATE.session} ${PRIVATE.agent}`;
const LEFT = [PRIVATE.key, PRIVATE.password, '/home/', 'someone', 'secret-plan', 'docs/operations', '9f1c-token-part', PRIVATE.ip, PRIVATE.phone, PRIVATE.vin, '0e5ab0eb', PRIVATE.agent];
const AT = '2026-12-18T12:00:00.000Z';

describe('roView', () => {
  const v = roView(views, AT);
  test('counts, lines, open cards, goals and lamps', () => {
    expect(v.counts).toMatchObject({ in_progress: 2, done_today: 4, waiting_for_you: 1, agents_running: 0, ai_cards: 1 });
    expect(v.lines).toEqual([{ id: 'web', name: 'Web', cards: ['A1', 'A2'], stations: [{ id: 'ready', name: 'Ready', count: 1, kind: '' }, { id: 'done', name: 'Done', count: 1, kind: '' }] }]);
    expect(v.items).toEqual([{ key: 'A1', title: 'Quote print', line: 'web', station: 'ready', holder: 'ai' }]);
    expect(v.goals).toMatchObject([{ key: 'G1', title: 'Faster', when: 'every quote in a minute' }]);
    expect(v.lamps).toEqual([{ label: 'Backups', status: 'ok' }, { label: 'Mail', status: 'warn' }]);
  });
  test('nothing else leaves', () => {
    const s = JSON.stringify(v);
    for (const bad of ['RAW-TEXT', 'RAW-EVIDENCE', 'secret criterion', 'secret-repo', 'this-pc', 'internal.example', '12.00']) expect(s).not.toContain(bad);
  });
  test('missing views are unknown, not zero', () => {
    expect(Object.values(roView({}, 'x').counts).every((n) => n === null)).toBe(true);
  });

  const full = {
    ...views,
    flow: {
      lines: [{ id: 'web', name: PLANTED, stations: [{ id: 'ready', name: PLANTED, kind: 'ready' }, { id: 'do', name: 'Do', kind: 'work' }] }],
      items: { A1: { key: 'A1', title: PLANTED, text: PLANTED, links: { branch: PLANTED, pr: 5, sessions: [PLANTED] }, timeline: [{ at: AT, station: 'do' }], entered: { first_work: AT } }, A9: { key: 'A9', title: PLANTED, done: true, entered: { done: AT, first_work: AT }, timeline: [{ at: AT, station: 'do' }] }, C9: { key: 'C9', title: 'brakes failed on my car', done: true, entered: { done: AT } } },
    },
    cockpit: {
      items: { A1: { line: 'web', station: 'ready', holder: 'you', title: PLANTED, since: AT }, A2: { line: 'web', station: 'ready', holder: 'machine', title: PLANTED, since: AT, waits: { hand: PLANTED } }, C1: { line: 'web', station: 'ready', holder: 'you', title: 'brakes failed on my car', since: AT } },
      needs_you: [
        { id: 'item:A1', kind: 'you', item: 'A1', title: PLANTED, since: AT },
        { id: 'item:C1', kind: 'you', item: 'C1', title: 'brakes failed on my car', since: AT },
        { id: 'ask:A2:q', kind: 'decision', item: 'A2', title: PLANTED, since: AT },
        { id: 'al', kind: 'decision', title: PLANTED, since: AT },
        { id: 'rel', kind: 'decision', title: 'production', since: AT },
      ],
      alerts: { unacked: 1, acked: 1, assigned: 1, alerts: [
        { code: 'stale-worktrees', on: { kind: 'worktree', ref: `me/repo:${PRIVATE.home}` }, sev: 'warn', state: 'lit', raised_at: AT, text: PLANTED, ack: { note: PLANTED } },
        { code: 'agent-stale', on: { kind: 'session', ref: PRIVATE.session }, sev: 'err', state: 'lit', raised_at: AT, text: PLANTED },
        { code: 'pr-no-ci', on: { kind: 'pr', ref: 'me/secret-repo#6' }, sev: 'warn', state: 'acked', raised_at: AT, text: PLANTED },
      ] },
      goals: { rows: [{ key: 'G1', title: PLANTED, group: PLANTED, done_when: PLANTED, done: 1, total: 2, pct: 50, items: [{ key: 'A1', title: PLANTED }, { key: 'A9', title: PLANTED }] }], groups: [{ name: PLANTED, goals: [{ key: 'G1', title: PLANTED }], done: 1, total: 2, pct: 50, working: 0, waiting: 0 }] },
      tokens: { series: [{ t: AT, v: 1, note: PLANTED }, { t: AT, v: 2 }] },
      metrics: { done_log: [{ key: 'A9', title: PLANTED, at: AT }] },
      runners: { rows: [{ name: PLANTED, host: PLANTED, online: true }], total: 1 },
      ci: { last: { check: { workflow: PLANTED, branch: PLANTED, conclusion: 'success', at: AT } } },
    },
    decisions: { open: [
      { id: 'ask:A2:q', kind: 'answer', subject: 'item:A2', title: PLANTED, question: `Zed Motors ${PLANTED}`, options: [PLANTED], evidence: [{ text: PLANTED }] },
      { id: 'al', kind: 'only_you', subject: `alert:agent-stale@session:${PRIVATE.session}:x`, title: PLANTED, question: PLANTED },
      { id: 'rel', kind: 'release', subject: 'release:production', title: 'production', target: { env: PLANTED, url: PLANTED }, scope: { changes: [{ title: PLANTED }, { title: PLANTED }] } },
    ] },
    agents: { tally: { running: 1 }, rows: [{ state: 'running', label: PLANTED, session: PRIVATE.session, attempt: PRIVATE.agent, machine: PLANTED, model: 'm', step: { stage: PLANTED, progress: PLANTED } }] },
    health: { rows: [{ key: 'k', label: PLANTED, status: 'ok' }], envs: [{ name: 'staging', label: PLANTED, ok: { v: true }, version: { v: 'b'.repeat(40) }, cert_days: { v: 9 } }], backups: [{ target: PLANTED, label: PLANTED, age_h: { v: 3, at: AT }, ok: { v: true } }] },
    services: { services: [{ label: PLANTED, status: 'warn', rows: [{ text: PLANTED }, { kind: 'check', label: `backup ${PLANTED}`, value: { v: 2, at: AT }, text: PLANTED, status: 'ok' }] }] },
    machines: { machines: [{ name: PLANTED, freshness: 'fresh', cpu_pct: { v: 5 }, disks: [{ mount: '/mnt/d', used_pct: { v: 90 } }, { mount: PRIVATE.home, used_pct: { v: 1 } }], unreachable: { reason: PLANTED } }] },
  };
  const known: Known = new Map([
    ['A1', { verify: `做完时 → prints ${PLANTED}`, priority: PLANTED, labels: [PLANTED] }],
    ['C1', { verify: 'the customer wrote this', reporter: 'Zed Motors' }],
    ['C9', { reporter: 'Zed Motors' }],
  ]);
  const w = roView(full, AT, known);
  test('planted text in every field: no secret, path, address, id, contact or vehicle number comes out', () => {
    const s = JSON.stringify(w);
    for (const bad of [...LEFT, 'Zed Motors', 'brakes failed', 'the customer wrote this', 'secret-repo', '/mnt']) expect(s, bad).not.toContain(bad);
    expect(s).not.toContain('b'.repeat(8));
  });
  test('a card behind a tap: what makes it done, its goal and times; a customer\'s card shows no words', () => {
    expect(w.cards.A1).toMatchObject({ s: 'ready', h: 'you', g: 'G1', b: AT, q: [5], w: [['do', AT]] });
    expect(w.cards.A1?.v?.[0]).toMatch(/^prints /);
    expect(w.cards.A1).not.toHaveProperty('p');
    expect(w.cards.C1).toEqual({ t: CUSTOMER_TITLE, l: 'web', s: 'ready', h: 'you' });
    expect(w.cards.C9).toMatchObject({ t: CUSTOMER_TITLE, h: 'done' });
    expect(w.goals[0]?.cards).toEqual(['A1', 'A9']);
    expect(w.groups).toMatchObject([{ goals: ['G1'], done: 1, total: 2, pct: 50 }]);
    expect(w.runners.rows).toHaveLength(1);
    expect(w.certs).toEqual([{ env: 'staging', days: 9 }]);
    expect(w.backups.map((b) => [b.at, b.ok])).toEqual([['2026-12-18T09:00:00.000Z', true], ['2026-12-18T10:00:00.000Z', true]]);
  });
  test('the question comes with its card, and of a customer\'s card no word', () => {
    const [a1, c1, a2, al, rel] = w.needs;
    expect(a1).not.toHaveProperty('ask');
    expect(c1).toEqual({ kind: 'you', key: 'C1', title: CUSTOMER_TITLE, since: AT });
    expect(a2?.ask).toMatch(/^客户 /);
    expect(a2?.options).toHaveLength(1);
    expect(al?.alert).toEqual({ code: 'agent-stale', on: '' });
    expect(rel?.release?.changes).toBe(2);
  });
  test('an alert names a card, a machine or a pull request; a disk its letter', () => {
    expect(w.alerts.map((a) => a.on)).toEqual(['', '', '#6']);
    expect(w.machines[0]?.disks).toEqual([{ name: 'D:', pct: 90, free: null }]);
  });
  test('words that are no path stay', () => {
    for (const s of ['iOS/Android 都要', 'CPU/IO 12/22', '1a2b3c4 已合并', '约 53,400 行、25 MB', 'PR · CI']) expect(publicText(s, 99)).toBe(s);
    expect(publicText('看 specs/shop/board.spec.ts', 99)).toBe('看 board.spec.ts');
    expect(publicText('不再写 /tmp，也不写 /home', 99)).toBe('不再写 [路径]，也不写 [路径]');
    expect(publicText('一二三四五', 3)).toBe('一二…');
  });
});

describe('who works on what (REQ-551)', () => {
  const at = (h: number) => `2026-12-18T${String(h).padStart(2, '0')}:00:00.000Z`;
  const card = (key: string, holder: Record<string, unknown>, h: number) => [key, { key, title: `card ${key}`, line: 'web', holder, timeline: [{ at: at(h), station: 'do' }], entered: { first_work: at(1) } }] as const;
  const flow = {
    lines: [{ id: 'web', stations: [{ id: 'do', kind: 'work' }] }],
    items: Object.fromEntries([card('A-1', { kind: 'ai', attempt: 'legacy:aaa' }, 8), card('A-2', { kind: 'ai', session: 'claude-code:lead/aaa' }, 9), card('A-3', { kind: 'ai' }, 7), card('A-4', { kind: 'ai' }, 6), card('A-5', { kind: 'machine' }, 5)]),
  };
  const row = (id: string, x: Record<string, unknown>) => ({ session: `claude-code:lead/${id}`, state: 'running', role: 'worker', started: at(2), ...x });
  const rows = [
    row('aaa', { label: 'fix the till', item: 'A-1' }),
    row('bbb', { label: 'Accept A-5, 3 on the test site', item: 'A-5' }),
    row('ccc', { label: 'Look at A-4 again' }),
    row('ddd', { label: 'read the logs' }),
    row('eee', { label: 'gone quiet', state: 'lost' }),
    { session: 'claude-code:lead', state: 'running', role: 'coordinator', started: at(1) },
  ];
  const items = Object.fromEntries(Object.entries(flow.items).map(([k, i]) => [k, { line: 'web', station: 'do', holder: i.holder.kind }]));
  const v = roView({ flow, cockpit: { items }, agents: { rows } }, at(12));
  test('cards in AI hands and AIs at work are two numbers, and the coordinator is in neither', () => {
    expect([v.counts.ai_cards, v.counts.agents_running, v.workers.filter((x) => x.lead).length]).toEqual([4, 4, 1]);
  });
  test('two cards of one AI stand together; a session named in English shows its card; time is the card\'s', () => {
    expect(v.workers.map((x) => [x.cards.join(' '), x.title ?? '', x.since])).toEqual([['A-1 A-2', '', at(8)], ['A-3', '', at(7)], ['A-4', '', at(6)], ['', 'read the logs', at(2)], ['', '', at(1)]]);
  });
});

describe('records', () => {
  test('best day, days in a row, the fastest card with a pull request and the next mark, by the factory\'s own days', () => {
    // 02:00 UTC is still the evening before in New York
    const done = [['2026-12-15T02:00', 1], ['2026-12-15T15:00', 2], ['2026-12-16T15:00', 3], ['2026-12-16T16:00', 4], ['2026-12-18T15:00', 5]] as const;
    const items = Object.fromEntries(done.map(([t, n]) => [`A-${n}`, { key: `A-${n}`, done: true, links: n === 3 ? { pr: 9 } : {}, rounds: n === 2 ? [{}, {}] : [{}], entered: { done: `${t}:00.000Z`, first_work: '2026-12-15T01:30:00.000Z' }, timeline: [] }]));
    const r = roView({ meta: { timezone: 'America/New_York' }, flow: { items }, cockpit: { done_today: { v: 1 } } }, '2026-12-18T20:00:00.000Z').records;
    expect(r).toMatchObject({ best_day: { day: '2026-12-16', n: 2 }, streak: 1, fastest: { key: 'A-3' }, clean_run: 3, total: 5, next: 10, rank: 2 });
  });
});

test('a CI run id is no phone number; a phone number is', () => {
  expect(publicText('nightly run 51547891754', 100)).toBe('nightly run 51547891754');
  expect(publicText('call 613-555-0199, +1 613 555 0199 or 16135550199', 100)).toBe('call [电话], [电话] or [电话]');
});
