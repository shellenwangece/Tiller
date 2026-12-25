// Boundary rules of the repository. Pure: takes file text, returns violations.
import { posix } from 'node:path';

export type Violation = { file: string; line: number; rule: string; message: string };

const NETWORK_MODULES = ['https', 'http2', 'net', 'tls', 'dns', 'dgram', 'undici', 'axios', 'node-fetch', 'got', 'ws', 'cross-fetch', 'superagent'];
const NETWORK_GLOBALS = [/\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bnew\s+WebSocket\b/, /\bEventSource\b/];
const DB_MODULES = ['sqlite', 'better-sqlite3', 'sqlite3', 'pg', 'mysql2', 'libsql', '@libsql/client'];
const LLM_MODULES = [/^@anthropic-ai\//, /^openai$/, /^@google\/(genai|generative-ai)/, /^@mistralai\//, /^cohere-ai$/, /^ollama$/, /^@ai-sdk\//, /^langchain/];

/** Files that start processes only to read (git state, the gh login, tool versions, capability probes: one read-only model question in a temp folder; one start of a repository's browser that opens no page; the main check, which reads the repository and works in a copy). Nothing else may. */
const READ_ONLY_PROCESS_FILES = ['packages/factory/src/outside/read.ts'];
/** Command lines that change a repository, a host or a tool. Matched on the argument arrays in code. */
const WRITE_CALLS: [RegExp, string][] = [
  [/\[\s*['"](push|commit|merge|rebase|reset|checkout|switch|cherry-pick|am|revert)['"]\s*,/, 'a git write command'],
  [/['"]worktree['"]\s*,\s*['"](add|remove|move|prune)['"]/, 'a git worktree change'],
  [/['"]branch['"]\s*,\s*['"]-[dDmMcC]['"]/, 'a git branch change'],
  [/['"]pr['"]\s*,\s*['"](create|merge|close|edit|comment|review|reopen)['"]/, 'a gh pull-request write'],
  [/['"]workflow['"]\s*,\s*['"](run|enable|disable)['"]/, 'a gh workflow dispatch'],
  [/['"]run['"]\s*,\s*['"](rerun|cancel|delete)['"]/, 'a gh run rerun or cancel'],
  [/['"]api['"]\s*,\s*['"](-X|--method)['"]/, 'a gh api write'],
];

// Which workspace packages each package may import.
const ALLOWED_DEPS: Record<string, string[]> = {
  protocol: [],
  world: [],
  ui: ['protocol', 'world'],
  factory: ['protocol'],
  upkeep: ['protocol', 'factory'],
};

/** The files of the core that put a part of its own in (REQ-712); the rest of it knows none. */
const COMPOSITION_ROOTS = ['packages/factory/src/makers.ts', 'packages/factory/src/cli.ts'];

/** The server is one package: its folders have the limits. */
const FACTORY_MAY: Record<string, RegExp> = {
  database: /^packages\/factory\/src\/(state\/(log|writer)\.ts$|state\/[\w-]+\.test\.ts$)/,
  network: /^packages\/factory\/src\/(outside|effects)\//,
  // the command line and the sign-in page ask their own server on this machine, nobody else
  own: /^packages\/factory\/src\/(cli|front\/cli-words|front\/login)\.ts$/,
  serve: /^packages\/factory\/src\/front\//,
};
const factoryMay = (what: string, rel: string): boolean => (FACTORY_MAY[what] as RegExp).test(rel);

export function bare(spec: string): string {
  return spec.startsWith('node:') ? spec.slice(5) : spec;
}

export function extractImports(text: string): { spec: string; line: number }[] {
  const out: { spec: string; line: number }[] = [];
  const re = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])([^'"]+)\1/gm;
  for (const m of text.matchAll(re)) {
    const line = text.slice(0, m.index).split('\n').length;
    out.push({ spec: m[2] as string, line });
  }
  return out;
}

function stripComments(text: string): string {
  // keep line count; blank out comments so words in comments are not flagged
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

export type FileInfo = { rel: string; pkg: string; isTest: boolean };

export function classify(rel: string): FileInfo | null {
  const parts = rel.split('/');
  if (parts[0] !== 'packages' || parts.length < 3) return null;
  const pkg = parts[1] as string;
  const isTest = /\.test\.tsx?$/.test(rel) || parts.includes('test') || parts.includes('testing');
  return { rel, pkg, isTest };
}

export function checkFile(rel: string, text: string): Violation[] {
  const v: Violation[] = [];
  const info = classify(rel);
  if (!info) return v;
  const { pkg, isTest } = info;
  const isServer = pkg === 'factory' || pkg === 'upkeep';
  const add = (line: number, rule: string, message: string) => v.push({ file: rel, line, rule, message });
  const code = stripComments(text);
  const lines = code.split('\n');

  for (const { spec, line } of extractImports(text)) {
    const b = bare(spec);

    if (b.startsWith('@tiller/')) {
      const target = b.slice('@tiller/'.length).split('/')[0] as string;
      const allowed = ALLOWED_DEPS[pkg] ?? [];
      if (target !== pkg && !allowed.includes(target)) {
        add(line, 'package-direction', `package "${pkg}" may not import "@tiller/${target}" (allowed: ${allowed.join(', ') || 'none'})`);
      }
    }
    // nor by a path around the package name, types and tests included
    if (pkg === 'factory' && b.startsWith('.') && posix.join(posix.dirname(rel), b).startsWith('packages/ui/')) {
      add(line, 'package-direction', `\`factory\` imports nothing of \`ui\`: "${spec}"; shapes both read are in \`protocol\``);
    }
    if (pkg === 'factory' && !isTest && !COMPOSITION_ROOTS.includes(rel) && b.startsWith('.') && posix.join(posix.dirname(rel), b).startsWith('packages/upkeep/')) {
      add(line, 'package-direction', `the core imports nothing of \`upkeep\` outside ${COMPOSITION_ROOTS.join(' and ')}: "${spec}"`);
    }

    const isNetwork = NETWORK_MODULES.includes(b);
    const isHttpImport = b === 'http';
    if (!factoryMay('network', rel) && !(isServer && isTest) && (isNetwork || (isHttpImport && !factoryMay('serve', rel)))) {
      add(line, 'network-outside-only', `only \`factory/src/outside\` and \`effects\` make outbound calls; "${spec}" is a network module`);
    }

    if (DB_MODULES.includes(b) && !factoryMay('database', rel) && !(pkg === 'factory' && /^\s*import type /.test(lines[line - 1] ?? ''))) {
      add(line, 'log-only-database', `only the log opens a database; "${spec}" is a database module`);
    }

    if (LLM_MODULES.some((r) => r.test(b))) add(line, 'no-model-client', `Tiller calls no model; "${spec}"`);
  }

  // The page's one stream to its own server and its commands to it (same-origin POSTs, from the same file) are the
  // only browser connections. The page on the phone's address (REQ-537) is a file without a server behind it: its
  // script asks for that same file again.
  const uiStream = rel === 'packages/ui/src/stream.ts' || rel === 'packages/ui/src/readonly/phone-client.js';
  if (!factoryMay('network', rel) && !(isServer && isTest)) {
    lines.forEach((l, i) => {
      for (const re of NETWORK_GLOBALS) {
        if (factoryMay('own', rel) && re.source.includes('fetch')) continue;
        if (uiStream && (re.source.includes('EventSource') || re.source.includes('fetch'))) continue;
        if (re.test(l)) add(i + 1, 'network-outside-only', `only \`factory/src/outside\` and \`effects\` make outbound calls: found \`${re.source.replace(/\\b|\\s\*|\\\(|\\s\+/g, '')}\``);
      }
      if (/\bhttp\.(request|get)\s*\(/.test(l)) add(i + 1, 'network-outside-only', 'only `factory/src/outside` and `effects` make outbound calls: http.request/get');
    });
  }

  if (pkg === 'protocol' && !isTest) {
    lines.forEach((l, i) => {
      if (/\bDate\.now\s*\(/.test(l) || /\bnew\s+Date\s*\(\s*\)/.test(l) || /\bperformance\.now\s*\(/.test(l)) {
        add(i + 1, 'protocol-no-clock', '`protocol` takes `now` as an argument; no Date.now() or new Date()');
      }
    });
  }

  // `ui` formats readouts; it never computes a number (contract §1). Arithmetic on a readout value is refused.
  if (pkg === 'ui' && !isTest) {
    lines.forEach((l, i) => {
      const code = l.replace(/\/\/.*$/, '');
      if (/\.v\b\s*[-+*/%](?![=+-])/.test(code) || /[-*/%]\s*\(?\s*[\w.?!\][]*\.v\b/.test(code) || /[^+]\+\s*\(?\s*[\w.?!\][]*\.v\b/.test(code)) {
        add(i + 1, 'ui-no-arithmetic', '`ui` formats readouts and never computes a number: no arithmetic on a readout value (`.v`)');
      }
    });
  }

  // Outside effects go through the effects port only (R12, T-046). Starting processes is allowed in the
  // port's own folders and in a short list of files that only read (git, gh login, tool versions).
  const inPort = /(^|\/)effects(\/|$)/.test(rel.split('/').slice(2).join('/'));
  if (!isTest && !inPort) {
    for (const { spec, line } of extractImports(text)) {
      if (bare(spec) === 'child_process' && !READ_ONLY_PROCESS_FILES.includes(rel)) add(line, 'effects-port-only', `starting a process is an outside effect: use the effects port (packages/factory/src/effects) or add a read-only use to READ_ONLY_PROCESS_FILES; "${spec}"`);
    }
    lines.forEach((l, i) => {
      for (const [re, what] of WRITE_CALLS) if (re.test(l)) add(i + 1, 'effects-port-only', `${what} is an outside effect: only the effects port may do it (R12)`);
      if (/\bmethod\s*:\s*['"](PUT|PATCH|DELETE)['"]/.test(l)) add(i + 1, 'effects-port-only', 'an HTTP write is an outside effect: only the effects port may do it (R12)');
    });
  }

  const total = text.split('\n').length;
  if (total > 400 && !/why-long:/i.test(text.split('\n').slice(0, 8).join('\n'))) {
    add(1, 'file-length', `file has ${total} lines; over 400 needs a comment in the first 8 lines starting with "why-long:"`);
  }
  return v;
}
