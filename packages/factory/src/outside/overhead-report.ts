// The overhead of some Claude Code sessions, counted by the code the factory runs, beside the count of before (REQ-669).
// `npm run overhead -- SESSION-ID... [--until ISO] [--sample FILE [--salt WORD]]`. It reads transcripts and writes only the sample; no model
// is asked. `--until` cuts a session that is still growing, so that the numbers can be had again.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Data, EventIn } from '../contract/events.ts';
import { didOf } from './overhead.ts';
import { Usage } from './usage.ts';

const SAMPLE = 50;
const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const sample = option('--sample');
// another salt draws another 50 calls, for a check that did not see the rules being made
const salt = option('--salt') ?? '';
// the same calls without what the rules said, for the one who judges them
const blind = args.includes('--blind') && args.splice(args.indexOf('--blind'), 1).length > 0;
// more rows than the check needs, to look for what the rules get wrong
const rowsWanted = Number(option('--rows') ?? SAMPLE);
const until = option('--until') ?? '~';
const root = join(homedir(), '.claude/projects');
const files = (readdirSync(root, { recursive: true }) as string[]).filter((n) => n.endsWith('.jsonl') && args.some((id) => n.includes(id))).map((n) => join(root, n)).sort();
if (!files.length) throw new Error('usage: npm run overhead -- SESSION-ID... [--sample FILE]');

// the clock of the files, so that a later run reads the same
const now = Math.max(...files.map((f) => statSync(f).mtimeMs)) + 3_600_000;
const home = await mkdtemp(join(tmpdir(), 'overhead-'));
// every Codex rollout is read, and those a call of these sessions started are counted
const codex = join(homedir(), '.codex/sessions');
const usage = new Usage({ home, since: '', whole: true, prefixes: [], tools: ['claude-code', 'codex'], roots: { 'claude-code': root, codex }, now: () => now, only: (p) => files.includes(p) || p.startsWith(codex) });
const read: EventIn[] = [];
for (let quiet = 0; quiet < 4; ) {
  const got = (await usage.read()).filter((e) => (e.kind === 'usage' || e.kind === 'turn_use') && e.src && (e.at as string) < until);
  read.push(...got);
  quiet = got.length ? 0 : quiet + 1;
}
await rm(home, { recursive: true, force: true });
const launched = usage.launched();
const events = read.filter((e) => !String(e.ref).startsWith('codex:') || launched.has(e.ref as string));
console.log(`Codex runs they started\t${new Set(events.map((e) => e.ref).filter((r) => String(r).startsWith('codex:'))).size}`);

const tokens = (u: { input: number; output: number; cache_read: number; cache_create: number }): number => u.input + u.output + u.cache_read + u.cache_create;
const used = events.flatMap((e) => (e.kind === 'usage' ? [{ ref: e.ref as string, n: tokens(e.data as Data<'usage'>) }] : []));
const judged = events.flatMap((e) => (e.kind === 'turn_use' ? [{ ref: e.ref as string, at: e.at as string, d: e.data as Data<'turn_use'> }] : []));
const total = used.reduce((n, u) => n + u.n, 0);
const line = (name: string, n: number, of = total): string => `${name}\t${(n / 1e6).toFixed(2)}M\t${of ? ((100 * n) / of).toFixed(1) : '-'}%`;
// before: all a session used itself, when it ever launched an agent
const bosses = new Set(used.flatMap((u) => (u.ref.includes('/') ? [u.ref.slice(0, u.ref.indexOf('/'))] : [])));
console.log(line('all tokens', total));
console.log(line('before (sessions that launched agents)', used.filter((u) => bosses.has(u.ref)).reduce((n, u) => n + u.n, 0)));
const over = judged.filter((j) => j.d.why);
console.log(line('after (by turn and deed)', over.reduce((n, j) => n + tokens(j.d), 0)));
const reasons = new Map<string, { n: number; calls: number }>();
for (const j of over) {
  const r = reasons.get(j.d.why as string) ?? { n: 0, calls: 0 };
  reasons.set(j.d.why as string, { n: r.n + tokens(j.d), calls: r.calls + j.d.calls });
}
for (const [why, r] of [...reasons].sort((a, b) => b[1].n - a[1].n)) console.log(`${line(`  ${why}`, r.n)}\t${r.calls} calls`);

if (sample) {
  type Row = { uuid?: string; message?: { id?: string; content?: unknown } };
  const did = new Map<string, string[]>();
  const opened = new Map<string, string>();
  for (const f of files) {
    for (const text of readFileSync(f, 'utf8').split('\n')) {
      if (!text) continue;
      const d = JSON.parse(text) as Row & { type?: string };
      const c = d.message?.content;
      if (d.type === 'user' && d.uuid) opened.set(d.uuid, typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: { text?: string }) => x.text ?? '').join(' ') : '');
      if (d.type !== 'assistant' || !d.message?.id) continue;
      const list = did.get(d.message.id) ?? [];
      for (const x of Array.isArray(c) ? (c as { type?: string; name?: string; input?: { command?: string; file_path?: string; description?: string } }[]) : []) {
        if (x.type !== 'tool_use') continue;
        const flags = Object.keys(didOf(x.name ?? '', x.input)).join('+');
        list.push(`${x.name} ${String(x.input?.command ?? x.input?.file_path ?? x.input?.description ?? '').slice(0, 90)}${flags ? ` [${flags}]` : ''}`);
      }
      did.set(d.message.id, list);
    }
  }
  const calls = judged.flatMap((j) => j.d.ids.map((id) => ({ id, ...j })));
  const hash = (s: string): string => createHash('sha256').update(salt + s).digest('hex');
  calls.sort((a, b) => (hash(a.id) < hash(b.id) ? -1 : 1));
  const cell = (s: string): string => s.replace(/\s+/g, ' ').replaceAll('|', '/').trim();
  const rows = calls.slice(0, rowsWanted).map((c, i) => `| ${i + 1} | ${c.ref.slice(c.ref.indexOf(':') + 1).slice(0, 8)}${c.ref.includes('/') ? '/agent' : ''} | ${c.id} | ${c.at.slice(0, 16)} | ${c.d.why ?? '-'} | ${cell((opened.get(c.d.turn) ?? '').slice(0, 70))} | ${cell((did.get(c.id) ?? []).join('; ') || '(text only)')} |`);
  const table = ['| # | session | call | ten minutes (UTC) | reason | turn opened by | did |', '|---|---|---|---|---|---|---|', ...rows];
  // blind: neither the reason nor what led to it
  writeFileSync(sample, [...(blind ? table.map((r) => r.split('|').filter((_, i) => i !== 5 && i !== 6).join('|')) : table), ''].join('\n'));
}
