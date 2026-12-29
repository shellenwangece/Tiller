// What the commands read from the small files when they answer without the process: may the turn end (`tiller stop-gate`),
// and what is going on (`tiller status`). Pure, and it imports only the table of words, so a hook gets its answer at once.
import { CARD_WORD } from '@tiller/protocol';

export const SNAPSHOT_FILE = 'stop-gate.json';
export const STATUS_FILE = 'status.json';

type Wait = { on?: string; check_at?: string; person?: boolean; unhandled?: boolean };
export type GateFile = {
  v: 1;
  seq: number;
  at: string;
  slots: { /** Starting is not the coordinator's now. */ held: boolean; running: number; ceiling?: number; /** Places somebody may fill now (state/decide.ts). A file of an older Tiller has none. */ free?: number };
  cards: { key: string; startable?: boolean; merged_unaccepted?: { deployed: boolean; verifier_running: boolean }; wait?: Wait; things: string[] }[];
  alerts: { id: string; acked: boolean; acked_until?: string }[];
  types: string[];
};
export type Verdict = { allow: boolean; reasons: { code: 'free-slot-ready' | 'merged-unaccepted' | 'wait-without-condition' | 'unacked-alert'; ref: string; action: string }[] };

/** Does somebody have to act on this wait now? Never when a person outside owes the answer. */
function broken(w: Wait, now: number): boolean {
  if (w.on === 'none' && w.person) return false;
  const at = Date.parse(w.check_at ?? '');
  return !w.on || Number.isNaN(at) || at < now || (w.on === 'none' && w.unhandled === true);
}
export function stopGate(s: GateFile, now: number, ceiling = 10): Verdict {
  const free = s.slots.held ? 0 : (s.slots.free ?? Math.max(0, (s.slots.ceiling ?? ceiling) - s.slots.running));
  const reasons: Verdict['reasons'] = s.cards.filter((c) => c.startable).slice(0, free).map((c) => ({ code: 'free-slot-ready', ref: c.key, action: `dispatch ${c.key}` }));
  for (const c of s.cards) if (c.merged_unaccepted?.deployed && !c.merged_unaccepted.verifier_running) reasons.push({ code: 'merged-unaccepted', ref: c.key, action: `dispatch verifier ${c.key}` });
  for (const c of s.cards) if (c.wait && broken(c.wait, now)) reasons.push({ code: 'wait-without-condition', ref: c.key, action: `set condition or act ${c.key}` });
  for (const a of s.alerts) if (!a.acked || (a.acked_until !== undefined && now > Date.parse(a.acked_until))) reasons.push({ code: 'unacked-alert', ref: a.id, action: `ack alert ${a.id}` });
  return { allow: reasons.length === 0, reasons };
}

export type StatusRow = { key: string; title: string; station: string; since?: string; waits_for?: string; due?: string };
export type StatusFile = {
  v: 1; seq: number; at: string; running: StatusRow[]; you: StatusRow[]; machine: StatusRow[]; queued: number; ci?: number; merge?: number; deploy?: number; ship?: number; step?: number; stuck?: number; parked: number;
  release?: { waiting: number; since: string };
  alerts: { id: string; sev: string; text: string; owner: string; state: string; due: string }[];
};

const two = (n: number): string => String(n).padStart(2, '0');
/** Local time, with the date when it is another day. */
function clockText(iso: string, now: number): string {
  const d = new Date(iso);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? hm : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
}
function span(ms: number, zh: boolean): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const [n, a, b] = s < 60 ? [s, '秒', 's'] : s < 3600 ? [Math.floor(s / 60), '分钟', 'min'] : s < 48 * 3600 ? [Math.floor(s / 3600), '小时', 'h'] : [Math.floor(s / 86400), '天', 'd'];
  return `${n} ${zh ? a : b}`;
}
/** One line of a terminal of at most `max` columns; a Chinese character takes two, and no control character reaches it. */
function short(text: string, max: number): string {
  // oxlint-disable-next-line no-control-regex -- the control characters are what this removes
  const s = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  let w = 0;
  let out = '';
  for (const c of s) {
    w += (c.codePointAt(0) as number) > 0x2e7f ? 2 : 1;
    if (w > max) return `${out}…`;
    out += c;
  }
  return out;
}

export function statusText(s: StatusFile, up: boolean, lang: 'zh' | 'en', now: number): string {
  const zh = lang === 'zh';
  const say = (a: string, b: string): string => (zh ? a : b);
  const word = (k: keyof typeof CARD_WORD): string => CARD_WORD[k][lang];
  const NAMES: Record<string, string> = { alert: say('告警', 'Alert'), release: say('发布', 'Release') };
  const row = (r: StatusRow, waiting: boolean): string => {
    const age = r.since ? span(now - Date.parse(r.since), zh) : '';
    return `  ${[`${NAMES[r.key] ?? r.key}  ${short(r.title, 56)}`, r.station, age && (waiting ? say(`已等 ${age}`, `waiting ${age}`) : say(`已跑 ${age}`, `for ${age}`)), r.waits_for && short(r.waits_for, s.you.includes(r) ? 100 : 40),
      r.due && `${say('承诺', 'due')} ${clockText(r.due, now)}${Date.parse(r.due) < now ? say('（已过）', ' (passed)') : ''}`].filter(Boolean).join(' · ')}`;
  };
  const owner = (o: string): string => ({ user: say('你', 'you'), person: say('你', 'you'), coordinator: say('协调者', 'coordinator'), tiller: 'Tiller' })[o] ?? short(o, 60);
  const part = (name: string, rows: string[]): string[] => [`${name} ${rows.length}`, ...rows];
  return [
    `${up ? say('守护进程在跑', 'daemon runs') : say('守护进程没在跑', 'daemon does not run')} · ${say(`数据 ${clockText(s.at, now)}，${span(now - Date.parse(s.at), zh)}前`, `data of ${clockText(s.at, now)}, ${span(now - Date.parse(s.at), zh)} old`)}`,
    ...part(word('ai'), s.running.map((r) => row(r, false))),
    ...part(word('you'), s.you.map((r) => row(r, true))),
    ...part(word('machine'), s.machine.map((r) => row(r, true))),
    ...part(say('告警', 'Alerts'), s.alerts.map((a) => `  ${short(a.text, 90)} · ${say('负责', 'owner')} ${owner(a.owner)}${a.state === 'acked' ? ` · ${say('期限', 'by')} ${clockText(a.due, now)}` : ''}`)),
    ...(s.release ? [`${word('release')} ${s.release.waiting} · ${say('最久', 'longest')} ${span(now - Date.parse(s.release.since), zh)}`] : []),
    ...((['queued', 'ci', 'merge', 'deploy', 'ship', 'step', 'stuck', 'parked'] as const).flatMap((k) => (s[k] ? [`${word(k)} ${s[k]}`] : []))),
  ].join('\n');
}
