// Pure part of the knip gate: turn knip's JSON report into stable keys and compare with the baseline.
type Named = { name: string };
type Issue = { file: string } & Partial<Record<(typeof KINDS)[number], Named[]>>;

const KINDS = ['exports', 'types', 'dependencies', 'devDependencies', 'binaries', 'unlisted', 'unresolved', 'enumMembers', 'duplicates'] as const;

/** One key per finding, without line numbers so moving code does not change the key. */
export function keysOf(report: { issues: (Issue & { files?: unknown[] })[] }): string[] {
  const keys = new Set<string>();
  for (const issue of report.issues) {
    if (Array.isArray(issue.files) && issue.files.length > 0) keys.add(`files|${issue.file}|`);
    for (const kind of KINDS) for (const f of issue[kind] ?? []) keys.add(`${kind}|${issue.file}|${f.name}`);
  }
  return [...keys].sort();
}

export function newFindings(current: string[], baseline: string[]): string[] {
  const known = new Set(baseline);
  return current.filter((k) => !known.has(k));
}

export function fixedFindings(current: string[], baseline: string[]): string[] {
  const now = new Set(current);
  return baseline.filter((k) => !now.has(k));
}
