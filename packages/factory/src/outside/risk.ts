// Which changed files need a write-time review before the merge: migrations, money, and who may do, see or delete something.
// By path and by changed line, never by label. The rules are those of the old board's `pr_risk.py` (REQ-473).
export type Changed = { filename: string; previous_filename?: string; status?: string; sha?: string; patch?: string; changes?: number };
export type Risk = 'migration' | 'permission' | 'money' | 'permission line' | 'diff not shown';

const GLOBS: Partial<Record<Risk, string[]>> = {
  migration: ['**/migrations/**', '**/*.sql', '**/*.prisma'],
  permission: ['**/permissions/**', '**/policies/**', '**/rbac/**', '**/*permission*', 'src/proxy.ts', 'src/features/admin/Actions/**', 'src/features/admin/Lib/**', 'src/features/team/Actions/**', 'src/features/team/Lib/**'],
  money: ['**/billing/**', '**/payments/**', '**/invoices/**', 'src/lib/money-data/**', 'src/lib/payment-providers/**'],
};
/** Folders alone do not know single files: a .ts file under src/ counts when one word of its path is here. */
const WORDS: Partial<Record<Risk, ReadonlySet<string>>> = {
  permission: new Set('permission permissions role roles access tenancy tenant scope guard auth session sessions reauth owned may delete'.split(' ')),
  money: new Set('money payment payments refund refunds tax taxes taxable invoice invoices billing price prices priced discount fee charged stripe paypal paystack vipps payout retotal total totals'.split(' ')),
};
/** Tests and documents decide nothing at run time. */
const HARMLESS = /^(src\/__tests__|e2e|docs)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
/** A changed line that says who may do or see something, whatever the file is called. */
const PERMISSION_LINE =
  /\b(requiredPermissions|requireMoney|requireTechnician|accountLevel|isSuperAdmin|isAdmin|isOwner|hidesMoney|hidesProfit)\b|\bPermission(Action|Subject)\.|\b(withAuth|withApiAuth|withSuperAdmin|outsideWorkshopScope|hasPermission|hasAllPermissions|isOwnerOnlyDelete|seesMoney|seesProfit|membershipSeesMoney|maySeeMoney|mayAccess|mayRead\w*|mayWriteUpload|mayUploadVia)\s*[(<]|\brole\s*[!=]==?\s*['"]/;
/** No file of it is in what the test site runs: tests, documents, the workflows of CI and the notes at the root. */
const OFF_SITE = /^(\.github\/|[^/]*\.md$)/;
export const offSite = (paths: string[]): boolean => paths.length > 0 && paths.every((p) => HARMLESS.test(p) || OFF_SITE.test(p));
const NOT_CODE = /^(\/\/|\*( |\/|$)|import[ {*])/;

const glob = (g: string): RegExp => new RegExp(`^${g.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*\/|\*\*|\*/g, (m) => (m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : '[^/]*'))}$`);
const RULES = Object.entries(GLOBS).map(([kind, list]) => [kind as Risk, list.map(glob)] as const);
const words = (path: string): string[] => (path.replace(/\.[a-z]+$/, '').match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).map((w) => w.toLowerCase());

function byPath(path: string): Risk[] {
  if (HARMLESS.test(path)) return [];
  const out = RULES.filter(([, res]) => res.some((r) => r.test(path))).map(([kind]) => kind);
  if (path.startsWith('src/') && path.endsWith('.ts')) for (const [kind, set] of Object.entries(WORDS)) if (words(path.slice(4)).some((w) => set.has(w))) out.push(kind as Risk);
  return out;
}

function byLine(f: Changed): Risk[] {
  if (!/^src\/.*\.tsx?$/.test(f.filename) || HARMLESS.test(f.filename)) return [];
  const lines = (f.patch ?? '').split('\n').filter((l) => l[0] === '+' || l[0] === '-').map((l) => l.slice(1).trim());
  // GitHub leaves out or cuts a large diff
  if (lines.length !== (f.changes ?? 0)) return ['diff not shown'];
  return lines.some((l) => PERMISSION_LINE.test(l) && !NOT_CODE.test(l)) ? ['permission line'] : [];
}

/** Empty: nothing in it needs a review. A renamed file counts under its old name too. */
export const risksOf = (files: Changed[]): Risk[] => [...new Set(files.flatMap((f) => [...byPath(f.filename), ...(f.previous_filename ? byPath(f.previous_filename) : []), ...byLine(f)]))].sort();
