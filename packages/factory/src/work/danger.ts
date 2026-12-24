// A verifier runs any command except these (REQ-673): what does harm outside its own copy. Push, commit, merge, deploy,
// SSH, the services of this machine, the factory's own records, and reading keys and private folders.
// They stop accidents, not an attacker: a command inside a script or a quoted shell string is not seen.

/** Refused by their first words, also behind `heavy` or `npx`. */
const COMMANDS = [
  'git push', 'git -* push', 'git -* commit', 'git merge', 'git -* merge', 'git update-ref', 'git -* update-ref', 'pnpm land', 'pnpm run land', 'npm run land', 'tiller land',
  'vercel', 'wrangler', 'fly', 'flyctl', 'firebase deploy', 'eas', 'kubectl', 'helm', 'terraform apply', 'docker push',
  'npm publish', 'pnpm publish', 'pnpm deploy', 'npm run deploy*', 'pnpm run deploy*', 'pnpm run release*', 'npm run release*', 'pnpm release*',
  ...['', './', 'bash ', 'sh '].flatMap((w) => [`${w}scripts/deploy*`, `${w}scripts/release*`]),
  'sudo', 'systemctl', 'pkill', 'killall',
  ...['pr merge', 'pr close', 'pr edit', 'pr comment', 'pr review', 'pr ready', 'issue', 'release', 'secret', 'variable', ...['create', 'delete', 'edit', 'rename', 'archive', 'unarchive', 'fork', 'sync', 'deploy-key', 'set-default'].map((r) => `repo ${r}`), 'auth', 'api', 'run cancel', 'run rerun', 'run delete', 'workflow run', 'workflow enable', 'workflow disable'].map((c) => `gh ${c}`),
  ...['card', 'goal', 'inbox', 'wait', 'ack', 'answer'].map((c) => `tiller ${c}`),
];
/** Refused wherever they stand in a command. */
const SSH = ['ssh', 'scp', 'sftp', 'rsync', 'ssh-add', 'ssh-agent', 'ssh-keygen', 'ssh-copy-id'];

/** Folders and files below the home folder that hold keys, logins or what is private. */
const HOME_FOLDERS = ['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.config', '.codex', '.fly'];
/** Other sessions' words and memory. Not the whole folder: a long output of a session's own command is saved there too. */
const SESSIONS = ['.claude/projects/*/memory/**', '.claude/projects/**/*.jsonl'];
const HOME_FILES = ['.claude.json', '.claude/.credentials.json', '.netrc', '.npmrc', '.git-credentials', '.pgpass'];
/** Key files wherever they are. */
const KEY_FILES = ['.env', '.env.local', '.env.production', '.env.*.local', 'id_rsa', 'id_ed25519'];

const bash = (pattern: string): string => `Bash(${pattern})`;
/** The CLI lets a last ` *` match nothing only when it is the one `*` of a rule; any other such rule needs its bare form too. */
const withBare = (rule: string): string[] => (/^Bash\(.*\*.* \*\)$/.test(rule) ? [rule, rule.replace(/ \*\)$/, ')')] : [rule]);

const RULES: string[] = [
  ...COMMANDS.flatMap((c) => ['', 'heavy ', 'npx '].map((w) => bash(`${w}${c} *`))),
  ...SSH.flatMap((c) => [`${c} *`, `* ${c} *`, `*/${c} *`].map(bash)),
  // a shell that reads them, also by a path from the home folder
  ...['.ssh/', '.git-credentials', '.fly/', '.codex/auth', '.config/gh', '.config/tiller'].map((p) => bash(`*${p}*`)),
  ...[...HOME_FOLDERS.map((f) => `${f}/`), ...HOME_FILES].map((f) => bash(`*/${f}*`)),
  ...HOME_FOLDERS.flatMap((f) => [bash(`*/${f}`), bash(`*/${f} *`)]),
  ...KEY_FILES.flatMap((f) => [`* ${f}`, `* ${f} *`, `*/${f}`, `*/${f} *`].map(bash)),
  bash('*/.claude/projects/*/memory*'),
  bash('*/.claude/projects/*.jsonl*'),
  // Read, Glob and Grep, and the file commands of the shell that the CLI knows
  ...SESSIONS.map((f) => `Read(~/${f})`),
  ...HOME_FOLDERS.map((f) => `Read(~/${f}/**)`),
  ...HOME_FILES.map((f) => `Read(~/${f})`),
  ...KEY_FILES.map((f) => `Read(//**/${f})`),
];
export const DANGEROUS: string[] = [...new Set(RULES.flatMap(withBare))];
