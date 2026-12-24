// What a Tiller whose effects are withheld (a copy, or one beside the old Tiller) may run on this machine: the commands that
// only look. Every part gets this `run` in place of the real one, so a caller that forgets to ask the mode still cannot stop a
// process, change a repository or reach another machine. What is refused ends like a command that cannot start.
import type { Run } from './run.ts';

const GIT = new Set(['rev-list', 'rev-parse', 'status', 'log', 'diff', 'cat-file', 'merge-base', 'for-each-ref']);

function reads(command: string, args: string[], env: Record<string, string> | undefined): boolean {
  // `nice -n 19 git …`
  if (command === 'nice' && args[0] === '-n') return reads(args[2] ?? '', args.slice(3), env);
  if (command === 'systemctl') return args[0] === '--user' && args[1] === 'show';
  if (command === 'docker') return args[0] === 'ps' || args[0] === 'inspect' || (args[0] === 'system' && args[1] === 'df');
  if (command !== 'git') return false;
  let i = 0;
  while (args[i] === '-C' || args[i] === '-c') i += 2;
  const sub = args[i] ?? '';
  // it writes the trees it makes: only into a folder of its own, never into the repository
  if (sub === 'merge-tree') return env?.GIT_OBJECT_DIRECTORY !== undefined;
  return GIT.has(sub) || (sub === 'worktree' && args[i + 1] === 'list');
}

export const lookOnly = (run: Run): Run => (command, args, o = {}) =>
  reads(command, args, o.env)
    // a `git status` must not rewrite the index of somebody who works there
    ? run(command, args, { ...o, env: { ...(o.env ?? (process.env as Record<string, string>)), GIT_OPTIONAL_LOCKS: '0' } })
    : Promise.resolve({ exit: 126, out: '', err: `the effects are withheld: ${command} is not run` });
