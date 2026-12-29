// Small files beside the log for programs outside Tiller, in the shape they had before: the hooks of the coordinator's
// session, the scripts that merge, deploy the test site and gate a release, and the commands that must answer at once also
// while this process is busy or gone. Read only for them; nothing is read back.
import { join } from 'node:path';
import { CARD_WORD, cardWhere, type CardFace, type Shown } from '@tiller/protocol';
import { STEP_NAMES, type CardRow, type State } from '../contract/states.ts';
import type { Log, Settings } from '../contract/ports.ts';
import type { Shapes } from '../contract/shapes.ts';
import { byHand, type Board } from '../state/decide.ts';
import { field, listOf } from './cards.ts';
import { writeWhole } from './home.ts';
import { INBOX_FILE, inboxRows, type InboxFile, type InboxRow } from './rows.ts';
import { SNAPSHOT_FILE, STATUS_FILE, type GateFile, type StatusFile, type StatusRow } from './snapshots.ts';

export type FileDeps = { log: Log; settings: Settings; now: () => string; dir: string; factory: string; look: <K extends keyof Shapes>(key: K) => Shapes[K]; /** Each card's word, as the pages have it: the list it stands in. */ holders: () => Map<string, Shown>; mode: () => string; ceiling: () => number; /** Who may start (state/decide.ts). */ board: () => Board; /** The rows of the inbox file: not those a turn of the coordinator takes. */ forSession?: (rows: InboxRow[]) => InboxRow[] };

export class Files {
  constructor(private readonly d: FileDeps) {}

  private labels(): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    for (const l of this.d.log.kept('SELECT card, label, about FROM label')) out.set(String(l.card), (out.get(String(l.card)) ?? new Map<string, string>()).set(String(l.label), String(l.about ?? '')));
    return out;
  }
  private open(): CardRow[] {
    return this.d.log.all(`SELECT * FROM card WHERE state NOT IN ('done', 'dropped')`) as CardRow[];
  }
  private seq(): number {
    return Number(this.d.log.one('SELECT max(seq) AS n FROM event')?.n ?? 0);
  }

  inbox(): void {
    writeWhole(join(this.d.dir, INBOX_FILE), JSON.stringify({ v: 1, seq: this.seq(), at: this.d.now(), factory: this.d.factory, rows: (this.d.forSession ?? ((r) => r))(inboxRows(this.d.log)) } satisfies InboxFile));
  }

  /** What `tiller stop-gate` judges: work that is left and nobody does. While Tiller starts workers itself, starting is not the coordinator's. */
  private gate(): GateFile {
    const { log } = this.d;
    const labels = this.labels();
    const board = this.d.board();
    const hand = new Set(byHand(board).map((n) => n.card));
    // verifications Tiller will get to by itself
    const verifies = new Set(board.next().filter((n) => n.role === 'verify' && !n.refused).map((n) => n.card));
    const own = this.d.mode() === 'drive';
    const waits = new Map(log.all(`SELECT card, until, check_at, person FROM wait WHERE kind = 'wait'`).map((w) => [String(w.card), w]));
    const cards = this.open().flatMap((c): GateFile['cards'] => {
      const l = labels.get(c.card);
      const w = waits.get(c.card);
      const startable = hand.has(c.card);
      const left = c.state === 'to_verify' && !l?.has('needs_test_site') && !l?.has('asked_you') && !l?.has('waits_for_person');
      if (!startable && !left && !w) return [];
      return [{
        key: c.card, ...(startable ? { startable } : {}), ...(left ? { merged_unaccepted: { deployed: true, verifier_running: l?.has('verifying') === true || (own && verifies.has(c.card)) } } : {}),
        ...(w && c.state !== 'to_release' ? { wait: { on: w.person ? 'none' : 'time', ...(w.check_at ?? w.until ? { check_at: String(w.check_at ?? w.until) } : {}), ...(w.person ? { person: true } : {}) } } : {}), things: [`item\u0000${c.card}`],
      }];
    });
    const running = Number(log.one(`SELECT count(*) AS n FROM lease WHERE end_pos IS NULL AND role <> 'person'`)?.n ?? 0);
    const alerts = log.all(`SELECT * FROM (SELECT ref, data ->> 'phase' AS phase, data ->> 'until' AS until, max(pos) AS pos FROM event WHERE kind = 'alert' GROUP BY ref) WHERE phase <> 'cleared'`);
    return { v: 1, seq: this.seq(), at: this.d.now(), slots: { held: own, running, ceiling: this.d.ceiling(), free: board.room().by_hand }, cards, alerts: alerts.map((a) => ({ id: String(a.ref), acked: a.phase === 'given', ...(a.phase === 'given' && a.until ? { acked_until: String(a.until) } : {}) })), types: [] };
  }

  private status(): StatusFile {
    const { log, look } = this.d;
    const labels = this.labels();
    const holders = this.d.holders();
    const rows: { h: Shown; c: CardRow; row: StatusRow }[] = this.open().map((c) => {
      const l = labels.get(c.card);
      const about = l?.get('not_before');
      const lease = log.one('SELECT min(at) AS at FROM lease WHERE card = ? AND end_pos IS NULL', c.card)?.at;
      const note = about !== undefined ? log.one(`SELECT note FROM wait WHERE card = ?`, c.card)?.note : l?.has('needs_test_site') ? 'the test site' : undefined;
      return { h: holders.get(c.card) ?? 'none', c, row: { key: c.card, title: field(log, c.card, 'title') || c.card, station: STEP_NAMES[c.state], ...(lease ? { since: String(lease) } : {}), ...(note ? { waits_for: String(note) } : {}), ...(about ? { due: about } : {}) } };
    });
    const of = (h: Shown): StatusRow[] => rows.filter((r) => r.h === h).map((r) => r.row);
    const byKey = (a: StatusRow, b: StatusRow): number => a.key.localeCompare(b.key, 'en', { numeric: true });
    const asked = new Map(look('decisions').open.map((q) => [q.id, q.question]));
    const accepted = log.all(`SELECT max(v.at) AS at FROM event v JOIN card c ON c.card = v.card WHERE v.kind = 'verdict' AND c.state = 'to_release' GROUP BY v.card`).map((r) => String(r.at)).sort();
    const alerts = log.all(`SELECT * FROM (SELECT ref, at, data ->> 'phase' AS phase, data ->> 'text' AS text, data ->> 'to' AS owner, data ->> 'until' AS until, max(pos) AS pos FROM event WHERE kind = 'alert' GROUP BY ref) WHERE phase <> 'cleared' ORDER BY at`);
    return {
      v: 1, seq: this.seq(), at: this.d.now(), running: of('ai').sort(byKey),
      you: (look('cockpit.needs_you') ?? []).map((q) => ({ ...(rows.find((r) => r.c.card === q.item)?.row ?? { station: '' }), key: q.item ?? q.id.slice(0, q.id.indexOf(':')), title: q.title, since: q.since, ...(asked.get(q.id) ? { waits_for: asked.get(q.id) as string } : {}) })),
      machine: of('machine').sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9', 'en') || byKey(a, b)),
      queued: of('queued').length, ci: of('ci').length, merge: of('merge').length, deploy: of('deploy').length, ship: of('ship').length, step: of('step').length, stuck: of('stuck').length, parked: of('parked').length,...(accepted[0] ? { release: { waiting: accepted.length, since: accepted[0] } } : {}),
      alerts: alerts.map((a) => ({ id: String(a.ref), sev: 'err', text: String(a.text), owner: String(a.owner ?? 'coordinator'), state: a.phase === 'given' ? 'acked' : 'lit', due: String(a.until ?? a.at) })),
    };
  }

  /** Written every minute, changed or not: a reader takes one that is older than five minutes for none. */
  private cards(): unknown {
    const { log, settings } = this.d;
    const holders = this.d.holders();
    const accepted = new Map<string, Set<string>>();
    for (const v of log.all(`SELECT card, data -> 'merges' AS merges FROM event WHERE kind = 'verdict' AND data ->> 'pass' = 1`)) for (const m of listOf(String(v.merges))) accepted.set(String(v.card), (accepted.get(String(v.card)) ?? new Set<string>()).add(m));
    const refs = new Map<string, { ref: string; merge?: string; at: string }[]>();
    for (const p of log.all('SELECT card, ref, merge_sha, at FROM card_pull ORDER BY at')) refs.set(String(p.card), [...(refs.get(String(p.card)) ?? []), { ref: String(p.ref), at: String(p.at), ...(p.merge_sha ? { merge: String(p.merge_sha) } : {}) }]);
    const waiting = new Map(log.all('SELECT card, merge_sha FROM merged WHERE on_test = 0 ORDER BY at').map((m) => [String(m.card), String(m.merge_sha)]));
    const verifying = new Map(log.all(`SELECT card, attempt, at FROM lease WHERE role = 'verify' AND end_pos IS NULL`).map((l) => [String(l.card), l]));
    const fields = new Map<string, Record<string, string>>();
    for (const f of log.all(`SELECT card, name, value FROM field WHERE name IN ('title', 'repo', 'priority', 'deploy') AND value IS NOT NULL`)) fields.set(String(f.card), { ...fields.get(String(f.card)), [String(f.name)]: String(f.value) });
    const before = new Set(log.all(`SELECT DISTINCT card FROM event WHERE kind = 'carried' AND data ->> 'closed' = 1`).map((r) => r.card));
    return (log.all('SELECT * FROM card ORDER BY card') as (CardRow & { closed_before: number })[]).map((c) => {
      const f = fields.get(c.card) ?? {};
      const pulls = refs.get(c.card) ?? [];
      const repo = settings.repos.find((r) => !f.repo || [r.id, ...r.aliases].includes(f.repo));
      const old = before.has(c.card) && c.closed_before === 1;
      const by = c.accepted ? 'verify' : old ? 'old_board' : null;
      const test = f.deploy !== 'none' && (repo ? repo.test_site !== null : true);
      const merge = c.state === 'to_verify' && test ? waiting.get(c.card) : undefined;
      const verifier = verifying.get(c.card);
      const state: Record<State, string> = { to_start: c.verify ? 'ready' : 'backlog', working: 'work', to_merge: 'review', to_verify: merge ? 'merge' : 'accept', to_release: 'done', done: 'done', dropped: 'dropped' };
      return {
        key: c.card, title: (f.title ?? '').slice(0, 120), repo: repo?.id ?? null, priority: f.priority?.trim().toUpperCase() ?? null, state: state[c.state], holder: c.state === 'done' || c.state === 'dropped' ? 'none' : (holders.get(c.card) ?? 'none'),
        prs: [...new Set(pulls.map((p) => p.ref).filter((r) => /#\d+$/.test(r)))].sort(), merges: pulls.flatMap((p) => (p.merge && p.merge.length === 40 ? [{ sha: p.merge, at: p.at, accepted: accepted.get(c.card)?.has(p.merge) === true }] : [])),
        accepted: by !== null, accepted_by: by, old_board_closed: old, needs_test_deploy: test, waits_test_deploy: merge ?? null, verifier: verifier ? { id: String(verifier.attempt), since: String(verifier.at), test_site: test } : null,
      };
    });
  }

  write(): void {
    const { dir } = this.d;
    this.inbox();
    writeWhole(join(dir, SNAPSHOT_FILE), JSON.stringify(this.gate()));
    writeWhole(join(dir, STATUS_FILE), JSON.stringify(this.status()));
  }
  writeCards(): void {
    const { dir, factory, now } = this.d;
    writeWhole(join(dir, 'cards.json'), JSON.stringify({ v: 1, factory, written_at: now(), seq: this.seq(), cards: this.cards() }));
  }
}

// ---- `tiller status CARD | #12 | COMMIT`: is it on the base, on the test site, in production ----

export function whereIs(log: Log, words: string, lang: 'zh' | 'en', faces: ReadonlyMap<string, CardFace> = new Map()): { known: boolean; text: string } {
  const zh = lang === 'zh';
  const s = words.trim();
  const n = /^(?:pr\s*)?(?:[\w.-]+\/[\w.-]+)?#?(\d{1,6})$/i.exec(s)?.[1];
  const card = /^[a-z][a-z0-9]*-\d+$/i.test(s) ? s.toUpperCase() : undefined;
  const pulls = card ? log.all('SELECT * FROM card_pull WHERE card = ? ORDER BY at', card) : n ? log.all(`SELECT * FROM pull WHERE ref LIKE '%#' || ?`, n) : /^[0-9a-f]{7,40}$/i.test(s) ? log.all(`SELECT * FROM pull WHERE merge_sha LIKE ?1 || '%' OR head LIKE ?1 || '%'`, s.toLowerCase()) : [];
  const state = card ? (log.one('SELECT state FROM card WHERE card = ?', card)?.state as State | undefined) : undefined;
  if (!pulls.length && !state) return { known: false, text: zh ? `${s}：没有找到它的卡、PR 或提交` : `${s}: no card, pull request or commit of that name` };
  // `before`: it ran there once, and nothing says that the version there now holds it
  type There = boolean | 'before' | undefined;
  const said = (x: There): string => (x === undefined ? (zh ? '不用' : 'not needed') : x === 'before' ? (zh ? '到过，现在的版本未确认' : 'was there, not known of the version now') : x ? (zh ? '在' : 'yes') : zh ? '不在' : 'no');
  const at = (p: Record<string, unknown>, site: 'test_site' | 'production'): There => {
    const env = log.one(`SELECT ${site} AS env FROM repo WHERE repo = ?`, String(p.repo))?.env;
    if (!env) return undefined;
    const has = (view: 'arrived' | 'runs_now'): boolean => !!(p.merge_sha && log.one(`SELECT 1 AS x FROM ${view} WHERE env = ? AND merge_sha = ?`, env, String(p.merge_sha)));
    // production keeps what was released: only the test site is judged by its version
    return site === 'test_site' && has('arrived') && !has('runs_now') ? 'before' : has('arrived');
  };
  const lines = pulls.map((p) => `  ${p.ref} ${p.merge_sha ? String(p.merge_sha).slice(0, 12) : ''} · ${zh ? `合并：${p.state === 'merged' ? '是' : '没有'}，测试站：${said(at(p, 'test_site'))}，生产：${said(at(p, 'production'))}` : `merged: ${p.state === 'merged' ? 'yes' : 'no'}, test site: ${said(at(p, 'test_site'))}, production: ${said(at(p, 'production'))}`}`);
  const read = log.one(`SELECT max(answered_at) AS at FROM seen`)?.at;
  const face = card ? faces.get(card) : undefined;
  // one word, that of its list; a dropped card stands in none
  const word = face ? CARD_WORD[face.holder][lang] : state === 'dropped' ? (zh ? STEP_NAMES.dropped : state) : undefined;
  const where = face ? [`  ${[face.priority, cardWhere(face)].filter(Boolean).join(' · ')}`] : [];
  return { known: true, text: [`${card ?? s}${card ? `  ${field(log, card, 'title')}` : ''}${word ? ` · ${word}` : ''}`, ...where, ...(lines.length ? lines : [zh ? '  还没有 PR 或提交' : '  no pull request or commit yet']), `${zh ? '数据' : 'data of'} ${read ? String(read) : '?'}`].join('\n') };
}
