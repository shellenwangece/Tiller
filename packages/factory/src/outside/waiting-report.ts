// The share of tokens that workers and verifiers spend on waiting and looking again, by kind of command (REQ-677).
// `npm run waiting -- [--since ISO] [--until ISO]`. A session counts by its first call, so `--since` of a merge gives the
// workers started after it. It reads transcripts and prints numbers and kinds only; no model is asked.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { waitKind, weigh, type Use } from './waiting.ts';

const args = process.argv.slice(2);
const option = (name: string): number | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : Date.parse(args[i + 1] ?? '');
};
const since = option('--since') ?? 0;
const until = option('--until') ?? Number.POSITIVE_INFINITY;
const root = join(homedir(), '.claude/projects');

type Row = { type?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Use; content?: unknown } };
type Sum = { sessions: number; total: number; calls: number; kinds: Map<string, { n: number; calls: number }> };
const sums = new Map<string, Sum>();

/** An agent a session launched: its role from the words it was launched with, as tokenlib.py reads them. */
function agentRole(file: string): string {
  let d = '';
  try {
    const meta = JSON.parse(readFileSync(file.replace(/jsonl$/, 'meta.json'), 'utf8')) as { description?: string; agentType?: string };
    d = String(meta.description ?? meta.agentType ?? '').toLowerCase();
  } catch {
    // no words: a worker
  }
  return /verif|accept|验收/.test(d) ? 'agent verifiers' : d.includes('review') ? 'agent reviewers' : 'agent workers';
}

for (const name of readdirSync(root, { recursive: true }) as string[]) {
  if (!name.endsWith('.jsonl') || name.includes('-drill-')) continue; // a drill's sessions are no work
  const agent = /\/subagents\/.*agent-[^/]*$/.test(name);
  // a session Tiller started stands in the folder of its worktree; any other session is a person's or a coordinator's
  if (!agent && !/^[^/]*(tiller-worktrees|factories-\w+-worktrees)/.test(name)) continue;
  const file = join(root, name);
  if (statSync(file).mtimeMs < since) continue;
  const calls = new Map<string, { use: Use; kind?: string | undefined; tool: boolean }>();
  let start: number | undefined;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"type":"assistant"')) continue;
    let d: Row;
    try {
      d = JSON.parse(line) as Row;
    } catch {
      continue; // half-written last line
    }
    const m = d.message;
    if (d.type !== 'assistant' || !m?.id || !m.usage || m.model?.startsWith('<')) continue;
    start ??= Date.parse(d.timestamp ?? '');
    const c = calls.get(m.id) ?? { use: m.usage, tool: false };
    c.use = m.usage;
    const tool = Array.isArray(m.content) ? (m.content as { type?: string; name?: string; input?: unknown }[]).find((b) => b.type === 'tool_use') : undefined;
    if (tool && !c.tool) Object.assign(c, { tool: true, kind: waitKind(tool.name ?? '', tool.input) });
    calls.set(m.id, c);
  }
  if (start === undefined || start < since || start >= until) continue;
  const role = agent ? agentRole(file) : /worktrees--verify-/.test(name) ? 'Tiller verifiers' : 'Tiller workers';
  for (const group of agent ? [role, 'all agents'] : [role]) add(group, calls.values());
}

function add(group: string, calls: Iterable<{ use: Use; kind?: string | undefined }>): void {
  const s = sums.get(group) ?? { sessions: 0, total: 0, calls: 0, kinds: new Map() };
  sums.set(group, s);
  s.sessions++;
  for (const c of calls) {
    const w = weigh(c.use);
    s.total += w;
    s.calls++;
    if (!c.kind) continue;
    const k = s.kinds.get(c.kind) ?? { n: 0, calls: 0 };
    s.kinds.set(c.kind, { n: k.n + w, calls: k.calls + 1 });
  }
}

const share = (n: number, of: number): string => `${of ? ((100 * n) / of).toFixed(1) : '-'}%`;
for (const [role, s] of [...sums].sort()) {
  const waiting = [...s.kinds.values()].reduce((n, k) => n + k.n, 0);
  console.log(`${role}: ${s.sessions} sessions, ${s.calls} calls, ${(s.total / 1e6).toFixed(2)}M, waiting ${share(waiting, s.total)}`);
  for (const [kind, k] of [...s.kinds].sort((a, b) => b[1].n - a[1].n)) console.log(`  ${kind}\t${share(k.n, s.total)}\t${k.calls} calls`);
}
if (!sums.size) console.log('no session of a worker or verifier in this time');
