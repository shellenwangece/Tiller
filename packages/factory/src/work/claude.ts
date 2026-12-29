// The command line of a Claude Code session that nobody talks to, the rules it runs under, and what its output says.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { RepoSettings } from '../contract/ports.ts';
import type { Role } from '../state/decide.ts';
import { DANGEROUS } from './danger.ts';

/** A key in the environment would silently take over from the login of the subscription, and its bill: every unit drops these. */
export const CLI_CREDENTIAL_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;

export type { Role };

/** A command may take as long as a full check does; under the limit for a silent worker, so a long check is no dead worker. */
const COMMAND_MS = String(25 * 60_000);
/**
 * A session without a person has no "later": a command in the background or a wake-up would end its turn with the check
 * still running. The last one keeps a hook of the user's from rewriting commands: the rewritten one stands in no allow list.
 */
export const SESSION_ENV = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', BASH_DEFAULT_TIMEOUT_MS: COMMAND_MS, BASH_MAX_TIMEOUT_MS: COMMAND_MS, CAVEMAN_NATIVE_MODE: 'record' };
const NO_LATER = ['ScheduleWakeup', 'CronCreate', 'Monitor'];

/** Refused whatever the lists of the owner allow. A second line of defence, not a sandbox. */
const alwaysDenied = (bases: string[]): string[] => [
  'Bash(gh pr merge *)', 'Bash(gh api *)', 'Bash(gh workflow run *)', 'Bash(git push *--force*)', 'Bash(git push -f *)', 'Bash(git push * -f*)', 'Bash(git push * +*)',
  ...bases.flatMap((b) => [`Bash(git push * ${b})`, `Bash(git push *:${b})`, `Bash(git push *refs/heads/${b})`]),
];
const VERIFIER_NEVER = ['NotebookEdit', 'Bash(git add *)', 'Bash(git commit *)', 'Bash(git push *)', 'Bash(gh pr create *)', 'Bash(tiller verify skip *)'];
/**
 * What every verifier may run, beside the owner's list: take the fix out of its own copy and put it back (the verdict is
 * refused from a changed copy), an emulator of its own, and the nightly tests.
 */
const VERIFIER_OWN = [
  'git status *', 'git revert --no-commit *', 'git revert --quit', 'git restore *', 'git checkout --detach *', 'git clean -fd *',
  'emu up', 'emu down', 'emu adb *', 'emu shot *', 'emu install *', 'gh run list *', 'gh run view *',
].map((c) => `Bash(${c})`);
/** A builder runs what the owner's list names. A verifier runs any command (REQ-673); what is dangerous is denied. */
const rulesOf = (repo: RepoSettings, role: Role): string[] => (role === 'verify' ? [...new Set([...repo.allow.verify, ...VERIFIER_OWN, 'Bash'])] : repo.allow.build);

/** A card about a fault in production carries this label: its workers may read production, through the read-only tool only (user, 2026-12-28). */
export const PROD_FAULT = 'prod-fault';
const READS_PRODUCTION = /debug[ _]prod/;
export const denied = (repo: RepoSettings, role: Role): string[] => [...alwaysDenied([...new Set([repo.base, 'main', 'dev'])]), ...(role === 'verify' ? [...VERIFIER_NEVER, ...DANGEROUS, ...(repo.deny ?? [])] : [])];

const RULE = /^[A-Za-z_][\w-]*(\([^\n]+\))?$/;
/** Does a rule match one simple command, the way the CLI reads it: `*` is any text; a last ` *` that is the only `*` also matches nothing. */
export function ruleMatches(rule: string, command: string): boolean {
  const m = /^Bash(?:\((.+)\))?$/.exec(rule);
  if (!m) return false;
  if (m[1] === undefined) return true;
  const body = m[1].endsWith(':*') ? `${m[1].slice(0, -2)} *` : m[1];
  const open = body.endsWith(' *') && body.indexOf('*') === body.length - 1;
  const re = (open ? body.slice(0, -2) : body).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${re}${open ? '( .*)?' : ''}$`, 's').test(command);
}
const simple = (line: string): string[] => line.split(/&&|\|\||[;|\n]/).map((c) => c.trim()).filter(Boolean);

/** Why a session cannot do what its brief asks under these rules; '' when it can. */
export function permissionProblem(repo: RepoSettings, role: Role, commands: string[]): string {
  const allow = repo.allow[role];
  const at = `repos[${repo.id}].allow.${role}`;
  if (!allow.length) return `${at} is empty in settings.json`;
  const wrong = allow.find((r) => !RULE.test(r));
  if (wrong) return `${at}: "${wrong}" is not a rule`;
  const wide = allow.find((r) => /^Bash(\([\s*:]*\))?$/.test(r));
  if (wide) return `${at}: "${wide}" lets every command through`;
  const never = role === 'verify' ? allow.find((r) => VERIFIER_NEVER.includes(r.replace(/\(.*/s, ''))) : undefined;
  if (never) return `${at}: "${never}" is not for a verifier, who may change its own copy to prove a check, and commits, pushes and skips nothing`;
  const lacks = (role === 'build' ? ['Read', 'Edit', 'Write'] : ['Read']).find((t) => !allow.some((r) => r === t || r.startsWith(`${t}(`)));
  if (lacks) return `${at} does not name ${lacks}`;
  for (const c of commands.flatMap(simple)) {
    if (!rulesOf(repo, role).some((r) => ruleMatches(r, c))) return `${at} does not cover a command of the brief: ${c}`;
    const no = denied(repo, role).find((r) => ruleMatches(r, c));
    if (no) return `"${no}" denies a command of the brief: ${c}`;
  }
  return '';
}

/**
 * Why a command of a check is not run; '' when it may. `tiller verify pass --run` starts it outside the rules of the CLI,
 * so it is compared here with what a verifier is refused.
 */
export function refusedRun(repo: RepoSettings, command: string): string {
  const rules = denied(repo, 'verify');
  const parts = command.split(/[;|&\n`()]/).map((c) => c.trim().replace(/^((\w+=\S*|env|nohup|nice|timeout \S+)\s+)+/, ''));
  const no = [command, ...parts].find((c) => rules.some((r) => ruleMatches(r, c)));
  return no ? `\`${no}\` is refused to a verifier: no push, merge, deploy, SSH, or reading of keys and private folders. If the clause cannot be checked without it, end with BLOCKED and say so` : '';
}

/** The CLI reads `opus` as an older model than the page says, so only a full name will do. */
export const fullModel = (model: string | undefined): boolean => /^claude-[a-z]+-\d+(-\d+)*$/.test(model ?? '');
/** A run may add the size of its window or a date to the name. */
export const sameModel = (wanted: string, seen: string): boolean => seen.replace(/\[.*\]$/, '').replace(/-\d{8}$/, '') === wanted;

/** The brief comes on the standard input: it may be longer than one argument can be. */
export function claudeArgv(o: { bin: string; repo: RepoSettings; role: Role; model: string; dirs: string[]; worktree: string; session?: string; prodFault?: boolean }): string[] {
  // `//` is the root of the disk in a rule. An Edit rule holds for Write as well
  const own = o.role === 'verify' ? [`Edit(/${o.worktree}/**)`] : [];
  // whatever the user's own settings allow: never the main checkout
  const main = o.role === 'verify' && !o.worktree.startsWith(`${o.repo.path}/`) ? [`Edit(/${o.repo.path}/**)`] : [];
  return [
    o.bin, '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk', '--model', o.model, '--allowedTools', ...rulesOf(o.repo, o.role), ...own, ...(o.prodFault ? ['Bash(scripts/debug prod *)'] : []),
    '--disallowedTools', ...denied(o.repo, o.role).filter((r) => !(o.prodFault && READS_PRODUCTION.test(r))), ...main, ...NO_LATER, '--add-dir', ...o.dirs, ...(o.session ? ['--resume', o.session] : []),
  ];
}

export type Said = { session?: string; /** The id `codex exec --json` gives its session; kept apart, as it is not one to resume. */ thread?: string; model?: string;/** The words the last turn ended with. */ last?: string; failed?: boolean; /** Commands of its own that still ran then. */ open: string[]; /** Commands its rules refused, each once. */ refused: string[]; calls: number; turns: number };
type Line = { type?: string; subtype?: string; session_id?: string; thread_id?: string; task_id?: string; tool_use_id?: string; item?: { id?: string; type?: string; command?: string }; model?: string; result?: unknown; is_error?: boolean; tasks?: { description?: string }[];message?: { content?: unknown }; permission_denials?: { tool_name?: string; tool_input?: { command?: string } }[] };

/** A command that runs tests or a check. */
const TESTS = /^(?:\w+=\S* )*(?:heavy )?(?:(?:npx |pnpm exec )?(?:vitest|jest|playwright test|pytest|tsc)\b|(?:npm|pnpm|yarn)(?: --filter \S+| run)* (?:test|check|typecheck|gate)\b|(?:\S*\/)?(?:gate|test|accept-run)\.sh\b|(?:cargo|go) test\b)/;
/** A command that waits for CI. */
const CI_WAIT = /^(?:\w+=\S* )*gh (?:run watch|pr checks)\b/;

/** Codex runs a command through a shell: `bash -lc '…'`. */
const SHELL = /^(?:\S*\/)?(?:ba|z)?sh -l?c (["']?)([\s\S]*)\1$/;
/** What a command waits on: its own tests, CI, or neither. */
const kindOf = (command: string): 'test' | 'ci' | undefined => {
  const own = SHELL.exec(command)?.[2] ?? command;
  // a verifier's check may run inside its record: `tiller verify pass --run "…"`
  const inner = /\s--run[= ](["'])(.*?)\1/.exec(own)?.[2];
  const parts = [own, inner ?? ''].flatMap(simple);
  return parts.some((x) => TESTS.test(x)) ? 'test' : parts.some((x) => CI_WAIT.test(x)) ? 'ci' : undefined;
};
/** What a command that was sent to the background answers at once. */
const BACKGROUND = /^Command (?:is )?(?:was manually )?(?:running in background|backgrounded by user) with ID: ([\w-]+)/;
const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('') : '');

/** What the output of a run says, read on from where the last look ended. */
export class RunOutput {
  readonly said: Said = { open: [], refused: [], calls: 0, turns: 0 };
  private readonly decoder = new StringDecoder('utf8');
  private at = 0;
  private rest = '';
  /** The calls of tests and of CI waits that still run; for one in the background, the id of its task. */
  private readonly tests = new Map<string, { kind: 'test' | 'ci'; task?: string }>();

  constructor(private readonly file: string) {}

  /** When it last wrote something. */
  get heard(): number {
    return existsSync(this.file) ? statSync(this.file).mtimeMs : 0;
  }

  /** A command of tests still runs (as far as `read` has come). */
  get testing(): boolean {
    return [...this.tests.values()].some((c) => c.kind === 'test');
  }

  /** It waits for CI and runs no test of its own. */
  get waiting(): boolean {
    return this.tests.size > 0 && !this.testing;
  }

  read(): Said {
    // most of the runs asked for have ended, and nothing was written since
    if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) <= this.at) return this.said;
    const fd = openSync(this.file, 'r');
    const buf = Buffer.alloc(1 << 16);
    try {
      for (let n = readSync(fd, buf, 0, buf.length, this.at); n > 0; n = readSync(fd, buf, 0, buf.length, this.at)) {
        this.at += n;
        const lines = (this.rest + this.decoder.write(buf.subarray(0, n))).split('\n');
        this.rest = lines.pop() ?? '';
        for (const l of lines) this.line(l);
      }
    } finally {
      closeSync(fd);
    }
    return this.said;
  }

  private line(raw: string): void {
    let d: Line;
    try {
      d = JSON.parse(raw) as Line;
    } catch {
      return;
    }
    const s = this.said;
    if (d.session_id) s.session ??= d.session_id;
    if (d.type === 'system' && d.subtype === 'init' && d.model) s.model = d.model;
    if (d.type === 'system' && d.subtype === 'background_tasks_changed') s.open = (d.tasks ?? []).map((t) => t.description ?? '?');
    if (d.type === 'assistant' && Array.isArray(d.message?.content)) s.calls += (d.message.content as { type?: string }[]).filter((c) => c.type === 'tool_use').length;
    if (d.type === 'thread.started' && d.thread_id) s.thread ??= d.thread_id;
    this.watchTests(d);
    if (d.type !== 'result') return;
    s.turns++;
    s.failed = d.is_error === true;
    for (const p of d.permission_denials ?? []) {
      const what = (p.tool_input?.command ?? p.tool_name ?? '?').slice(0, 200);
      if (!s.refused.includes(what)) s.refused.push(what);
    }
    if (typeof d.result === 'string') s.last = d.result;
  }

  private watchTests(d: Line): void {
    // Codex (`codex exec --json`): a command is an item that starts and completes
    if (d.item?.type === 'command_execution' && d.item.id) {
      const kind = d.type === 'item.started' ? kindOf(d.item.command ?? '') : undefined;
      if (kind) this.tests.set(d.item.id, { kind });
      if (d.type === 'item.completed') this.tests.delete(d.item.id);
    }
    if (d.type === 'turn.completed' || d.type === 'turn.failed') this.tests.clear();
    // Claude: a task in the background outlives the turn that started it
    if (d.type === 'result') for (const [call, { task }] of this.tests) if (!task) this.tests.delete(call);
    const none = d.subtype === 'background_tasks_changed' && !d.tasks?.length;
    if (none || d.subtype === 'task_notification') {
      for (const [call, { task }] of this.tests) if (task && (none || task === d.task_id || call === d.tool_use_id)) this.tests.delete(call);
    }
    if (!Array.isArray(d.message?.content)) return;
    for (const c of d.message.content as { type?: string; id?: string; tool_use_id?: string; content?: unknown; input?: { command?: string } }[]) {
      if (c.type === 'tool_result' && c.tool_use_id && this.tests.has(c.tool_use_id)) {
        const task = BACKGROUND.exec(textOf(c.content))?.[1];
        const call = this.tests.get(c.tool_use_id);
        if (task && call) call.task = task;
        else this.tests.delete(c.tool_use_id);
      }
      const kind = c.type === 'tool_use' && c.id ? kindOf(c.input?.command ?? '') : undefined;
      if (kind) this.tests.set(c.id as string, { kind });
    }
  }
}

/** The plan is used up or the login is gone: nothing about the card, and the next run would end the same way. */
export const outOfPlan = (s: Said): boolean => s.failed === true && /hit your .*limit|usage limit|limit reached|rate.?limit|overloaded|please run \/login|invalid api key|authentication/i.test(s.last ?? '');
export const blocked = (s: Said): boolean => /^\W*BLOCKED\b/m.test(s.last ?? '') || s.open.length > 0;
/** What a session may run, for its brief: one that does not know tries, is refused, and tries it another way. */
export const mayRun = (repo: RepoSettings, role: Role): string[] => rulesOf(repo, role).flatMap((r) => /^Bash\((.+)\)$/.exec(r)?.[1] ?? []);
/** Said on purpose: the work is done and there is nothing to merge. Never concluded from a pull request that is missing. */
export const noCode = (s: Said): boolean => /^\W*NO CODE\b/m.test(s.last ?? '') && s.open.length === 0;
