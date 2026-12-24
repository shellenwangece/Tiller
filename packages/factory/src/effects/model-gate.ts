// A model is started for a work task and for nothing else (REQ-699). A builder, a verifier and a review say that they are
// one (`asWork`); everything else that starts a unit or a model's program is refused while it runs, whatever the name it
// got the command from. A wrapper with another name, started as a plain process, is not recognised: only a unit is.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ChildProcess } from 'node:child_process';
import { basename } from 'node:path';

const work = new AsyncLocalStorage<true>();
export const asWork = <T>(start: () => T): T => work.run(true, start);
const inWork = (): boolean => work.getStore() === true;

const asking = new AsyncLocalStorage<true>();
/** `codex app-server` asked for the account's limits only: no model is called. That one command line and no other. */
export const asQuota = <T>(start: () => T): T => asking.run(true, start);
const asksLimits = (file: string, args: readonly string[]): boolean => !!asking.getStore() && basename(file) === 'codex' && args.length === 1 && args[0] === 'app-server';

/** What was refused in this process, the newest last. A test asks for none. */
export const refused: string[] = [];
function refuse(what: string): never {
  refused.push(what);
  if (refused.length > 100) refused.shift();
  throw new Error(`model gate: ${what} is started only for a work task`);
}

/** A unit can run anything under any name, so no unit starts outside a work task. */
export function workOnly(unit: string): void {
  if (!inWork()) refuse(`the unit ${unit}`);
}

const NAMES = 'claude|codex|opencode|gemini|aider|llm';
const IS = new RegExp(`^(?:${NAMES})$`);
/** In the place of a command in a line of shell, not as a word of its arguments. */
const IN_SHELL = new RegExp(`(?:^|[;&|(\\n])\\s*(?:(?:exec|nohup|env|command|timeout\\s+\\S+|\\w+=\\S*)\\s+)*["']?(?:[^\\s"';&|]*/)?(${NAMES})(?=$|[\\s"';&|)])`);

/** The model program a call would start, if any: itself, or behind `env`, `systemd-run`, a shell or `ssh`. */
function modelProgram(file: string, args: readonly string[]): string | undefined {
  const name = basename(file);
  if (IS.test(name)) return name;
  const from = name === 'env' ? args.findIndex((a) => !a.startsWith('-') && !a.includes('=')) : name === 'systemd-run' && args.includes('--') ? args.indexOf('--') + 1 : -1;
  if (from >= 0) return args[from] === undefined ? undefined : modelProgram(args[from], args.slice(from + 1));
  return ['sh', 'bash', 'ssh'].includes(name) ? args.map((a) => IN_SHELL.exec(a)?.[1]).find(Boolean) : undefined;
}

const ENDPOINT = /\/\/(?:api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|openrouter\.ai)\/|\/v1\/(?:messages|chat\/completions|responses)\b/;

type Spawn = (this: ChildProcess, o: { file: string; args?: string[] }) => unknown;
let guarded = false;
/** Every `spawn`, `exec` and `execFile` of this process goes through here, and every `fetch`. Once for a process. */
export function guardModelStarts(): void {
  if (guarded) return;
  guarded = true;
  const proto = ChildProcess.prototype as unknown as { spawn: Spawn };
  const spawn = proto.spawn;
  proto.spawn = function (o) {
    const args = o.args?.slice(1) ?? [];
    const model = inWork() || asksLimits(o.file, args) ? undefined : modelProgram(o.file, args);
    if (model) refuse(model);
    return spawn.call(this, o);
  };
  const real = globalThis.fetch;
  // Tiller calls no model over the network, for work either
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (ENDPOINT.test(url)) refuse(`a call of ${new URL(url).host}`);
    return real(input, init);
  };
}
