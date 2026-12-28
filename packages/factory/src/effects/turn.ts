// One turn of the coordinator: a fresh session of Claude Code, in a unit of its own like every worker. The user's own
// session is never resumed or written to.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asWake } from './model-gate.ts';
import { run } from './run.ts';
import { endOf, pathOf, systemd, type Units } from './units.ts';

/** `settings.json` → `front.coordinator`. Command, model, folder and tool list have no default: they are the owner's decision. */
export type CoordinatorSettings = {
  enabled?: boolean;
  command?: string;
  model?: string;
  /** What may be chosen on the page. */
  models?: string[];
  cwd?: string;
  permissions?: { allow: string[]; deny?: string[] };
  /** Files with the standing rules: the summary names them, the turn reads the one it needs. */
  rules?: string[];
  batch_minutes?: number;
  max_per_hour?: number;
  max_per_day?: number;
  max_minutes?: number;
};
/** Refused whatever the owner's list allows. */
const NEVER = ['Bash(gh pr merge *)', 'Bash(gh api *)', 'Bash(gh workflow run *)', 'Bash(git push *--force*)', 'Bash(git push -f *)', 'Bash(git push * -f*)', 'Bash(git push * +*)', 'ScheduleWakeup', 'CronCreate', 'Monitor'];
const KEEP_MS = 14 * 86_400_000;
type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number };
export type TurnEnd = { how: 'ended' | 'gone' | 'failed' | 'no_answer'; read: number; cached: number; written: number };

export class Turns {
  constructor(private readonly dir: string, private readonly tillerHome: string, private readonly units: Units = systemd(run)) {}

  /** What is missing or wrong in the settings, by name. */
  problem(c: CoordinatorSettings, model: string): string | undefined {
    for (const k of ['command', 'cwd'] as const) if (!c[k]?.trim()) return `coordinator.${k} is not set in settings.json`;
    if (!model.trim()) return 'coordinator.model is empty in settings.json';
    if (!existsSync(c.cwd as string)) return `coordinator.cwd does not exist: ${c.cwd}`;
    const allow = c.permissions?.allow ?? [];
    if (!allow.length) return 'coordinator.permissions.allow is empty in settings.json';
    return allow.some((r) => /^Bash(\([\s*:]*\))?$/.test(r)) ? 'coordinator.permissions.allow lets every command through' : undefined;
  }
  private file(turn: string, end: string): string {
    return join(this.dir, `${turn}.${end}`);
  }
  async start(turn: string, c: CoordinatorSettings, model: string, brief: string): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const n of readdirSync(this.dir)) if (/^turn-\d+\./.test(n) && statSync(join(this.dir, n)).mtimeMs < Date.now() - KEEP_MS) rmSync(join(this.dir, n), { force: true });
    writeFileSync(this.file(turn, 'in'), brief, { mode: 0o600 });
    const p = c.permissions as NonNullable<CoordinatorSettings['permissions']>;
    const argv = [c.command as string, '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk', '--model', model, '--allowedTools', ...p.allow, '--disallowedTools', ...(p.deny ?? []), ...NEVER];
    const env = { PATH: pathOf(), TILLER_HOME: this.tillerHome, TILLER_NODE: process.execPath, CAVEMAN_NATIVE_MODE: 'record', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };
    const unit = `tiller-${turn}`;
    await asWake(unit, () => this.units.start({ unit, cwd: c.cwd as string, argv, env, env_file: this.file(turn, 'env'), stdin: this.file(turn, 'in'), out: this.file(turn, 'out'), err: this.file(turn, 'err'), exit: this.file(turn, 'exit') }));
  }
  alive(turn: string): Promise<'yes' | 'no' | 'unknown'> {
    return this.units.alive(`tiller-${turn}`);
  }
  stop(turn: string): Promise<void> {
    return this.units.stop(`tiller-${turn}`);
  }
  /** How it ended and what its calls read, from the tool's own output. */
  end(turn: string): TurnEnd {
    const sum = { read: 0, cached: 0, written: 0 };
    const seen = new Map<string, Usage>();
    const out = existsSync(this.file(turn, 'out')) ? readFileSync(this.file(turn, 'out'), 'utf8') : '';
    for (const l of out.split('\n')) {
      if (!l.includes('"usage"')) continue;
      try {
        const m = JSON.parse(l) as { type?: string; message?: { id?: string; usage?: Usage } };
        if (m.type === 'assistant' && m.message?.id && m.message.usage) seen.set(m.message.id, m.message.usage);
      } catch {
        // half a line: the process was stopped while it wrote
      }
    }
    for (const u of seen.values()) {
      sum.read += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      sum.cached += u.cache_read_input_tokens ?? 0;
      sum.written += u.output_tokens ?? 0;
    }
    const e = endOf(this.file(turn, 'exit'));
    return { how: !e ? 'gone' : sum.read === 0 ? 'no_answer' : e.how === 'exited' && e.code === '0' ? 'ended' : 'failed', ...sum };
  }
}
