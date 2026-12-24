// Cards that could start if somebody said when they are done: they must not lie there unseen beside a free place. Each comes with
// a line made by rule from its title and text, marked as a draft: a person confirms it or writes a better one.
import type { Log } from '../contract/ports.ts';

type Basis = 'fix' | 'test' | 'docs' | 'cleanup' | 'feature';
export type NeedsLine = { item: string; title: string; since: string; draft: string; basis: Basis; policy: 'draft'; is_draft: true };

const RULES: [Basis, RegExp, string][] = [
  ['fix', /\b(fix|bug|crash|error|broken|fails?|failing|regression|hotfix)\b|修|错误|崩溃/i, 'the failure no longer happens, a test covers it and checks are green.'],
  ['test', /\b(tests?|spec|coverage)\b|测试/i, 'the new tests run and pass in CI.'],
  ['docs', /\b(docs?|readme|guide|changelog)\b|文档/i, 'the page reads correctly and its links work.'],
  ['cleanup', /\b(refactor|clean ?up|rename|remove|delete|dead code)\b|重构|清理/i, 'behaviour is unchanged and all checks are green.'],
];

/** The cards that lack nothing but this line, the oldest first. One without a text is a note. */
export function needsLine(log: Log): NeedsLine[] {
  const field = (name: string): string => `coalesce((SELECT value FROM field WHERE card = c.card AND name = '${name}'), '')`;
  return log.all(`SELECT c.card, c.created, ${field('title')} AS title, ${field('text')} AS text FROM card c JOIN label n ON n.card = c.card AND n.label = 'no_verify'
    WHERE trim(${field('text')}) <> '' AND NOT EXISTS (SELECT 1 FROM label l WHERE l.card = c.card AND l.label <> 'no_verify') ORDER BY c.created, c.card`).map((c) => {
    const [title, text] = [String(c.title), String(c.text)];
    const [basis, , line] = RULES.find(([, re]) => re.test(`${title}\n${text}`)) ?? ['feature' as const, null, 'works as described, a verifier can see it work and checks are green.'];
    // the line may be stored as it stands: nothing in a title may cut it in two or read as a command to run
    const name = title.replace(/[;；$`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'The card';
    return { item: String(c.card), title, since: String(c.created), draft: `${name}: ${line}`, basis, policy: 'draft', is_draft: true };
  });
}
