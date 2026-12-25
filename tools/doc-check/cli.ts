// Every file and command the documents name exists in the code, and words of the old design stay out (REQ-715).
// Part of `pnpm lint`. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';

const root = join(import.meta.dirname, '../..');
const read = (file: string): string => readFileSync(join(root, file), 'utf8');
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => f && existsSync(join(root, f)));

/** Dated records of what was measured, cut or changed: they name what was there then. */
const RECORDS = /^(CHANGELOG\.md|docs\/(baseline|overhead|alerts-accuracy|tiller-smaller-numbers|ui-prune-review|req-714-cut-list)\.md|docs\/req-\d+\/.*)$/;
const STALE = /facts\.db|sources\.json|drive\.permissions|verify_command|env_add|settle_ms|coordinator model|coordinator's turns|\bno (UI|drive mode)\b|没有 ?(UI|drive 模式)/i;
/** Named by the documents, and part of another repository or of the reader's own computer. */
const ELSEWHERE = new Set(['scripts/prepush.sh', 'pr_automerge.py', 'factory.html', 'factory3d.js', 'audit-inbox-oneshot.sh', 'tokenlib.py', 'design.md', 'OTHER.md', 'me@w1.example', 'page.html', '.git/tiller-land/runs.jsonl','CLAUDE.md', 'settings.local.json', '.claude/settings.local.json', 'package.json']);

const names = new Set(tracked.map((f) => basename(f)));
const source = tracked.filter((f) => /^(packages|tools|scripts|\.github)\/.*\.(ts|tsx|mjs|js|sql|py|sh|yml|json)$|^scripts\/[^.]+$/.test(f) && !f.startsWith('tools/doc-check/')).map(read).join('\n');
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A file the program makes while it runs is named in the source as text. */
const written = (name: string): boolean => new RegExp(`['"\`/]${escaped(name)}['"\`]`).test(source);

const scripts = Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts);
const PNPM_OWN = ['i', 'install', 'exec'];
const words = read('packages/factory/src/front/cli-words.ts') + read('packages/factory/src/cli.ts');
/** The command of `tiller` and all the text of its entries, where its sub-commands stand. */
const commands = new Map<string, string>();
for (const part of words.split(/^(?= {2}'?[a-z][a-z-]*'?: )/m)) {
  const name = /^ {2}'?([a-z][a-z-]*)'?: [[{]/.exec(part)?.[1];
  if (name) commands.set(name, `${commands.get(name) ?? ''}${part}`);
}

const wrong: string[] = [];
for (const doc of tracked.filter((f) => f.endsWith('.md') && !RECORDS.test(f))) {
  const text = read(doc);
  const there = (ref: string): boolean => {
    const bases = [dirname(doc), '.', 'packages/factory', 'packages/factory/src', 'packages/ui/src', 'tools/drill'];
    if (bases.some((b) => existsSync(join(root, normalize(join(b, ref)))))) return true;
    if (tracked.some((f) => f.endsWith(`/${ref}`))) return true;
    return !ref.includes('/') && (names.has(ref) || written(ref));
  };
  const say = (line: number, what: string): void => void wrong.push(`${doc}:${line}: ${what}`);
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    const old = STALE.exec(line)?.[0];
    if (old) say(i + 1, `"${old}" is of the old design`);
    if (line.trimStart().startsWith('```')) return void (fenced = !fenced);
    for (const [, link] of line.matchAll(/\]\(([^)#\s]+)[^)]*\)|(?:src|href)="([^"#]+)"/g)) {
      if (link && !/^[a-z]+:/.test(link) && !there(link)) say(i + 1, `no file ${link}`);
    }
    for (const code of fenced ? [line.replace(/(^|\s)#.*/, '')] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string)) {
      // a path or a file name, without a placeholder or a pattern in it
      for (const word of code.split(/[\s=]+/)) {
        const ref = word.replace(/(:\d+)?[.,:;]*$/, '');
        // or a folder of this repository, named from its root
        if (!/^\.?[\w@-][\w./@-]*\.(ts|tsx|md|json|jsonl|sh|py|sql|db|yml|yaml|png|svg|conf|example|css|mjs|js|html)$|^(packages|tools|docs)\/[\w./@-]*$/.test(ref)) continue;
        if (!ELSEWHERE.has(ref) && !there(ref)) say(i + 1, `no file ${ref}`);
      }
      for (const [, name] of code.matchAll(/(?:^|&& )\s*(?:[A-Z_]+=\S+ )*(scripts\/[\w./-]+)/g)) if (!ELSEWHERE.has(name as string) && !there(name as string)) say(i + 1, `no file ${name}`);
      for (const [, name] of code.matchAll(/(?:^|&& )\s*(?:heavy )?pnpm (?!tiller\b)([a-z][\w:-]*)/g)) if (!scripts.includes(name as string) && !PNPM_OWN.includes(name as string)) say(i + 1, `no script pnpm ${name}`);
      for (const [, name, sub] of code.matchAll(/(?:^|&& )\s*(?:[A-Z_]+=\S+ )*(?:pnpm |scripts\/)?tiller ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g)) {
        const entry = commands.get(name as string);
        if (entry === undefined) say(i + 1, `no command tiller ${name}`);
        else if (sub && !new RegExp(`(^|[^\\w-])${sub}($|[^\\w-])`).test(entry)) say(i + 1, `no command tiller ${name} ${sub}`);
      }
    }
  });
}
if (wrong.length) {
  console.error(wrong.join('\n'));
  process.exit(1);
}
