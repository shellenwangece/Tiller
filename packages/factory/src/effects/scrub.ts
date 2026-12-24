// Secrets out of what an acceptance record keeps (REQ-448; the old tracker's rules, REQ-431). Wider than the store's
// `redactSecrets`, which knows key shapes only: here also values of secret-named variables, `password: x` and long
// random-looking words, because a command's output is text nobody wrote for a log.
const HIDDEN = '[redacted]';

const NAME = '(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|application[_-]?key|credential|cookie|auth[_-]?key)';
const SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<=\bbearer )\s*(?!\$)[^\s"']{6,}|(?<=\bbasic )(?!\$)[A-Za-z0-9+/=]{12,}/gi,
  /(?<=:\/\/)[^\s/:@]+:(?!\$)[^\s/@]+(?=@)/g,
  /\b(?:gh[pousr]_|github_pat_|sk-|rk_|sk_|re_|xox[a-z]-|AKIA|K00\d|tlr_)[A-Za-z0-9_-]{12,}/g,
  /\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]+)?/g,
];
const LABELLED = new RegExp(`(\\b[\\w-]*${NAME}[\\w-]*["']?(?:\\s*[=:]\\s*|\\s+(?=\\S*\\d))["']?)(?![$<\\[])([^\\s"',;&|)]{6,})`, 'gi');
/** A password with a space in it: the words after the first that mix letters and digits are part of it. */
const MORE = '((?:[ \\t]+(?=[!-~]*?[A-Za-z])(?=[!-~]*?\\d)[!-~]+)*)';
/** As said in a Chinese chat: `密码是 x`, `登录密码就是 x`, `我的密码，x`, `密码给你：x`, `密码我改成了 x`, `令牌：x`. */
const SPOKEN = new RegExp(
  `((?:密码|口令|令牌|密钥|验证码|(?:password|token|secret|api[ _-]?key|pw\\b)(?=\\s*[是为：]))(?:一下|给你|给我|告诉|更新|重置|原来|没变|不变|还是|已经|这个|那个|如下|[\\s我你还已给是为就改设置换成做叫了到都也现在新的用:：=＝，,])*["'“「\`]?)(?![$<[:=,"'\`])([!-~]{4,})${MORE}`,
  'gi',
);
/** The same in English: `the password is x`, `set the token to x`. `password: x` is LABELLED's. */
const ENGLISH = new RegExp(`(\\b(?:password|passwd|passcode|pwd|pw|token|secret|api[ _-]?key)\\s+(?:is|was|to|be)\\s+(?:now\\s+)?["'\`]?)(?![$<["'\`])([!-~]{4,})${MORE}`, 'gi');
/** `pw: x`; `pw` is too short to stand among the names above, where it would match inside other words. */
const SHORT = /(\bpw\b["']?\s*[=:：]\s*["'`]?)(?![$<["'`])([!-~]{4,})/gi;
/** The secret said first: `x 是新密码`, `x就是登录密码`. Not `bcrypt 是密码哈希`. */
const BEFORE = /(?<![!-~])([!-~]{4,})(?=\s*(?:是|就是|为)\s*(?:我的|你的|新的?|现在的?|登录的?|后台的?|管理员的?)*\s*(?:密码|口令)(?!哈希|加密|算法|管理|框|字段|重置|强度|策略|规则|库|器|表|功能|页|界面))/g;
/** Words that say something about a password, and are not one. */
const ABOUT = /^(?:required|optional|wrong|correct|empty|missing|expired|invalid|valid|incorrect|hashed|stored|encrypted|saved|reset|changed|visible|hidden|safe|weak|strong|short|long|gone|fine|okay|same|different|there|here|null|none|undefined)[.,;:!?]*$/i;
const LONG = /(?<![\w+=-])[\w+=-]{24,}(?![\w+=-])/g;

/** Names of ways to hash, sign or encrypt with their parameters, and a range of lengths: said after `密码` they tell how, not what. */
const ALGORITHM = '(?:bcrypt|scrypt|argon2(?:id|i|d)?|pbkdf2(?:withhmacsha\\d{1,3})?|md5|sha-?\\d{1,3}|aes(?:-?\\d{3})?(?:-?(?:gcm|cbc))?|hmac(?:-?sha-?\\d{3})?|(?:rs|hs|es|ps)\\d{3}|rsa(?:-?\\d{4})?|ed25519|jwt|oauth2?|totp|base64)';
const SIZE = '\\d{1,7}(?:[kmg]i?b?)?';
const PARAMETER = `(?:(?:cost|rounds?|iterations?|iter|salt|with|keylen|saltlen|[mtpnrv])(?:=${SIZE})?|${SIZE})`;
const METHOD = new RegExp(`(?<![a-z0-9])${ALGORITHM}(?:sync)?(?![a-z0-9])`, 'gi');
const RANGE = /^\d{1,3}[-~]\d{1,3}$/;
/** Made of such names, their parameters and plain words (`crypto.scrypt`, `SHA-256`, `Argon2id(m=64MB)`), one name at least. */
function technical(value: string): boolean {
  const said = value.replace(/[.,;:!?)\]"'`]+$/, '');
  const rest = said.replace(METHOD, ' ');
  const other = new RegExp(`^(?:${PARAMETER}|[a-z]{1,12})$`, 'i');
  return RANGE.test(said) || (rest !== said && rest.split(/[-_./+:,()\s]+/).filter(Boolean).every((p) => other.test(p)));
}
/**
 * Whatever Chinese words stand between: after `密码`, a word that mixes letters and digits is taken for it. The list of
 * verbs above never ends. A card's number and a commit are no secret.
 */
const NEAR = /((?:密码|口令|令牌|密钥)[\u4e00-\u9fff \t:：=＝，,]{0,10}["'“「`]?)(?![$<[])(?=[!-~]*[A-Za-z])(?=[!-~]*\d)([!-~]{6,})/g;
const NAMED_THING = /^(?:[A-Z]{2,6}-\d{1,5}|[0-9a-f]{7,40})[.,;:!?)]*$/;
const PLAIN = /^[A-Za-z]+[.,!?]?$/;
/** Words joined by signs, as things are named (`refresh-token`): after `用` that is what is used. */
const NAMED = /^[A-Za-z]+(?:[-_./()]+[A-Za-z]+)*[-_./(),!?]*$/;

/** A long word that mixes cases and digits like a key does. A 40-digit hex word is a commit and stays. */
function randomLooking(word: string): boolean {
  if (/^[0-9a-fA-F]{32,}$/.test(word)) return word.length !== 40;
  const kinds = [...word].filter((c) => /[A-Za-z0-9]/.test(c)).map((c) => (/\d/.test(c) ? 'd' : /[A-Z]/.test(c) ? 'u' : 'l'));
  return kinds.filter((k) => k === 'd').length >= 2 && kinds.includes('u') && kinds.includes('l') && kinds.filter((k, i) => i > 0 && k !== kinds[i - 1]).length >= 8;
}

/** The text with everything that looks like a secret replaced, and how many there were. */
export function scrub(text: string, env: Record<string, string | undefined> = process.env): { text: string; hidden: number } {
  let hidden = 0;
  const hide = () => (hidden++, HIDDEN);
  const values = Object.entries(env).flatMap(([k, v]) => (v && v.length >= 8 && !v.startsWith('/') && new RegExp(NAME, 'i').test(k) ? [v] : [])); // a path (PWD) is no secret
  let out = text;
  for (const v of values.sort((a, b) => b.length - a.length)) out = out.replaceAll(v, hide);
  for (const re of SHAPES) out = out.replace(re, hide);
  const unlessTechnical = (m: string, label: string, value: string) => (technical(value) ? m : `${label}${hide()}`);
  out = out.replace(LABELLED, unlessTechnical);
  // after `用` a plain word says what is used (`令牌用 httpOnly cookie 存`), after a bare `的` what it belongs to
  // (`改密码的 commit`); one with a digit or a sign may be the secret itself
  const tells = (label: string) => /用\s*["'“「`]?$/.test(label) || (label.includes('的') && !/[是为改设换成叫:：=＝]/.test(label));
  out = out.replace(SPOKEN, (m, label: string, value: string) => (NAMED.test(value) && tells(label) ? m : unlessTechnical(m, label, value)));
  // in English a plain word is the secret only when the sentence ends with it: `the token is used by the page`
  out = out.replace(ENGLISH, (m, label: string, value: string, _more: string, at: number, all: string) => (ABOUT.test(value) || (PLAIN.test(value) && /^[ \t]+[A-Za-z]/.test(all.slice(at + label.length + value.length))) ? m : unlessTechnical(m, label, value)));
  out = out.replace(NEAR, (m, label: string, value: string) => (NAMED_THING.test(value) ? m : unlessTechnical(m, label, value)));
  out = out.replace(SHORT, (m, label: string, value: string) => (ABOUT.test(value) ? m : unlessTechnical(m, label, value)));
  out = out.replace(BEFORE, (m) => (technical(m) ? m : hide()));
  out = out.replace(LONG, (w) => (randomLooking(w) ? hide() : w));
  return { text: out, hidden };
}
