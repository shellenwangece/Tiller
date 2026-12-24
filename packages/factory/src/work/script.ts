// A card whose clauses are all commands is checked by running them, with no AI. Nobody reads such a command first, so here
// is what may be one: `what it proves: $ COMMAND`, plain words, on the owner's list (`allow.script`), on a card that touches
// no money, permission, migration or page. Everything else goes to a verifier.
import type { Log, RepoSettings } from '../contract/ports.ts';
import { git, type Run } from '../effects/run.ts';
import { clausesOf } from './brief.ts';

const commandOf = (clause: string): string | undefined => /(?:^|[\s:：])\$ +(\S.*)$/.exec(clause)?.[1]?.trim();

/** The words of a plain command, or why it is none: no operator, expansion, redirection, variable or escape. */
function plainWords(cmd: string): string[] | string {
  const out: string[] = [];
  let word: string | undefined;
  let quote = '';
  for (const c of cmd) {
    if (c < ' ' || c === '\u007f') return 'it has a control character';
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === '"' && '$`\\!'.includes(c)) return `"${c}" is for a shell, and none runs it`;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === ' ') {
      if (word !== undefined) out.push(word);
      word = undefined;
    } else if (/[\w@%+=:,./-]/.test(c)) word = (word ?? '') + c;
    else return `"${c}" is for a shell, and none runs it`;
  }
  if (quote) return 'a quote is not closed';
  if (word !== undefined) out.push(word);
  return out.length ? out : 'it is empty';
}

/** Programs that run whatever text they are given, leave the machine or change it: an entry that names one is no list. */
const NEVER = new Set(['sh', 'bash', 'dash', 'zsh', 'env', 'eval', 'xargs', 'nohup', 'setsid', 'sudo', 'su', 'node', 'python', 'python3', 'perl', 'ruby', 'deno', 'bun', 'tsx', 'curl', 'wget', 'ssh', 'scp', 'rsync', 'nc', 'docker', 'podman', 'fly', 'flyctl', 'gh', 'psql', 'systemctl', 'rm', 'dd', 'tiller']);
/** Arguments with which a check passes although it checked nothing. */
const EMPTY_CHECK = /^--(help|version|dry-run|if-present|list|passWithNoTests|pass-with-no-tests|update)(=|$)|^-(h|v|u)$|^(-t|--testNamePattern|--test-name-pattern)(=|$)/;

/** What is wrong with the owner's list; '' when it can be used. */
export function listProblem(allow: string[]): string {
  for (const e of allow) {
    const w = e.split(' ');
    const at = w[0] === 'heavy' ? 1 : 0;
    if (w.length < 2 + at || w.some((x) => !/^(\*|[\w@%+=:,./-]+)$/.test(x))) return `"${e}" is no command of at least two plain words`;
    // `npx *`, `pnpm exec *`, `npm run *`: any program, any script
    const open = w.some((x, i) => {
      const before = w.slice(0, i).filter((y) => !y.startsWith('-'));
      const last = before.at(-1) ?? '';
      return x === '*' && !w[i - 1]?.startsWith('--filter') && (i <= at + 1 || ['npx', 'exec', 'dlx'].includes(last) || (last === 'run' && ['npm', 'pnpm', 'yarn'].includes(before.at(-2) ?? '')));
    });
    if (open) return `"${e}" lets every program or script through`;
    const bad = w.find((x) => NEVER.has(x));
    if (bad) return `"${e}" names ${bad}, which can do anything`;
  }
  return '';
}

const allows = (entry: string, argv: string[]): boolean => {
  const w = entry.split(' ');
  const open = w.at(-1) === '*';
  const fixed = open ? w.slice(0, -1) : w;
  return (open ? argv.length >= fixed.length : argv.length === fixed.length) && fixed.every((x, i) => x === '*' || x === argv[i]);
};

function commandProblem(argv: string[], allow: string[]): string {
  for (const a of argv) {
    if (a.includes('://')) return `"${a}" is an address: a script reaches no other machine`;
    if (/^[/~]|=[/~]|^-\w+\/|(^|[/=])\.\.(\/|$)/.test(a)) return `"${a}" lies outside the checkout`;
    if (EMPTY_CHECK.test(a)) return `with "${a}" it can pass without a check`;
  }
  return allow.some((e) => allows(e, argv)) ? '' : 'it is not on the list (allow.script)';
}

const RISK_LABELS = new Set(['money', 'permissions', 'permission', 'migration', 'data', 'security', 'ui', 'ux', 'design']);
// a word too many only costs a verifier; a word too few lets a script close a card about money or rights
const RISK_WORDS = [
  /钱|付款|收款|退款|支付|扣款|扣减|结算|结账|金额|余额|工资|薪|加班费|利润|收入|发票|账单|定金|税|价格|报价|费用|\b(money|payments?|invoices?|refunds?|tax(es)?|billing|pric(e|es|ing)|deposits?|payroll|salar(y|ies)|wages?|balances?|settlements?|check-?out|charg(e|es|ed|ing)|profits?|revenue|amounts?|fees?)\b/i,
  /折扣|打折|优惠|总价|总额|总计|合计|小计|押金|订金|预付|提成|佣金|分成|报销|应收|应付|欠款|账款|货款|对账|账务|财务|账户|工时费|手续费|服务费|运费|收费|计费|缴费|费率|汇率|单价|成本|毛利|净利|营业额|营收|奖金|补贴|罚款|赔偿|充值|储值|积分|现金|刷卡|抹零|找零/,
  /\b(discounts?|coupons?|(sub)?totals?|commissions?|payouts?|reimburs\w*|receivables?|payables?|credits?|debits?|debts?|owed?|owing|bonus(es)?|costs?|margins?|cash|surcharges?|penalt(y|ies)|currenc(y|ies)|rounding|quotations?|pay|pays|paid|unpaid)\b/i,
  /权限|角色|登录|密码|管理员|老板|店员|不能删除|访问控制|\b(permissions?|roles?|log-?in|passwords?|auth|authori[sz]ation|rbac|admins?|owners?|access|allowed|forbidden)\b/i,
  // who may do what, said without the word
  /只能|只有|仅限|仅.{0,12}可|无权|越权|授权|禁止|经理|主管|技师|员工|账号|帐号|可见/,
  /\b(managers?|technicians?|mechanics?|staff|employees?|clerks?|cashiers?|supervisors?)\b|\bcan only\b|\bonly\b[^\n]{0,60}\b(can|may)\b/i,
  /迁移|数据库|回填|\b(migrat(e|es|ion|ions)|backfill(s|ed|ing)?|database|schema)\b/i,
  /界面|页面|按钮|样式|布局|弹窗|屏幕|截图|\b(ui|ux|pages?|buttons?|screens?|screenshots?|css|layout|dialogs?)\b/i,
];
/** Files that make a card one of those, whatever it says of itself. */
const RISK_PATHS = [
  /(^|\/)migrations?\/|(^|\/)schema\.prisma$|(^|\/)prisma\/|\.sql$|backfill/i,
  /\.(tsx|jsx|css|scss|less|html|vue|svelte)$|(^|\/)packages\/ui\/|(^|\/)(messages|locales|i18n)\//i,
  /money|payment|invoice|refund|billing|pricing|deposit|ledger|stripe|payroll|salary|wage|balance|settlement|checkout|charge|(^|[/._-])(tax|price)/i,
  /discount|coupon|total|commission|payout|reimburs|receivable|payable|surcharge|bonus|credit|debt|cost|cashier|(^|[/._-])(fees?|cash|pay)([/._-]|$)/i,
  /permission|visibility|guards?[/._-]|authori[sz]ation|rbac|access[-_]?control|polic(y|ies)\/|(^|[/._-])(auth|acl|admin|roles?)([/._-]|$)/i,
  // canDelete.ts; no `i`, so that cancel.ts is not one
  /(^|\/)can[A-Z]\w*\.[cm]?[jt]s$/,
];

export type ScriptClause = { cmd: string; argv: string[] };

/** The commands of a card, or why a verifier has to check it. */
export function scriptClauses(log: Log, card: string, repo: RepoSettings): ScriptClause[] | string {
  if (!repo.allow.script.length) return 'no script may run in this repository';
  const bad = listProblem(repo.allow.script);
  if (bad) return `repos[${repo.id}].allow.script: ${bad}`;
  const field = (name: string): string => String(log.one('SELECT value FROM field WHERE card = ? AND name = ?', card, name)?.value ?? '');
  const clauses = clausesOf(field('verify'));
  if (!clauses.length) return 'it has no clause';
  const out: ScriptClause[] = [];
  for (const [i, c] of clauses.entries()) {
    const cmd = commandOf(c);
    if (!cmd) return `clause ${i + 1} is not written as "what it proves: $ COMMAND"`;
    const argv = plainWords(cmd);
    const why = typeof argv === 'string' ? argv : commandProblem(argv, repo.allow.script);
    if (why || typeof argv === 'string') return `clause ${i + 1}, \`${cmd}\`: ${why}`;
    out.push({ cmd, argv });
  }
  const labels = field('labels').toLowerCase().match(/[\w-]+/g) ?? [];
  const risky = labels.find((l) => RISK_LABELS.has(l));
  if (risky) return `it has the label ${risky}`;
  const words = [field('title'), field('text'), ...clauses.map((c) => c.replace(commandOf(c) ?? '', ''))].join('\n');
  const word = RISK_WORDS.map((re) => re.exec(words)?.[0]).find(Boolean);
  return word ? `it is about "${word}"` : out;
}

export const riskyFile = (file: string): boolean => RISK_PATHS.some((re) => re.test(file));

/** Why the files of its merge need a verifier; '' when they do not. */
export async function mergeProblem(run: Run, repo: RepoSettings, merge: string): Promise<string> {
  const parents = (await git(run, repo.path, 'rev-list', '--parents', '-n', '1', merge)).split(' ').length - 1;
  // a landing may move the base forward by several commits without a merge: git does not say where it began
  if (repo.local && parents < 2) return 'what its merge changed cannot be told';
  const files = (await git(run, repo.path, 'diff', '--name-only', '--no-renames', `${merge}^1`, merge)).split('\n').filter(Boolean);
  if (!files.length) return 'its merge changed no file';
  const hit = files.find(riskyFile);
  return hit ? `its merge touches ${hit}` : '';
}
