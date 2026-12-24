/** The clauses of a Verify line: one per line or `;`. */
export const splitVerify = (text: string): string[] => text.split(/[\n;；]+/).map((c) => c.trim()).filter(Boolean);

// a count, or "some": 7, 七, 几, 数, 若干
const N = '\\s*(?:\\d+|[一两二三四五六七八九十]+|几|数|若干)\\s*';
const EN = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|a few|a couple of|several|a|an)[ -]';
const DAYS = `${N}(?:个)?(?:天|周|星期|个?月)`;
const CALENDAR = [
  // "一周后再量", "三天后没有告警"; a clause that only says what happens after so long ("3 天后自动归档") is taken
  `${DAYS}(?:之)?后[，,]?\\s*(?:再|量|看|查|验|确认|复查|对比|检查|统计|评估|没有|无|仍|还)`,
  `(?<!超)过${DAYS}(?:再|后)`,
  `(?:明天|后天|明晚|今晚|今夜|明早|下周|下个星期)(?:的)?(?:夜间|定时|每晚|再)`,
  `\\b(?:tomorrow|tonight)(?:'s)? (?:night|nightly|scheduled)\\b`,
  `\\bwait(?:s|ing)? (?:for )?${EN}(?:more )?(?:nights?|days?|weeks?|months?)\\b`,
  `\\b${EN}(?:consecutive|successive) (?:(?:nightly|scheduled) runs?|nights?|days?|weeks?)\\b`,
  `\\b${EN}(?:days?|weeks?|months?) (?:later|from now)\\b`,
  `连续${N}(?:个)?(?:晚|天|周|夜|小时|星期|夜间)`,
  `连续${N}个?(?:定时|每晚)`,
  `夜间连续`,
  `(?:跑|运行|用|观察|试用|试运行|等)(?:满|稳)?\\s*${N}(?:个)?(?:晚|天|周|小时|星期|个月)(?!内)`,
  `(?:用|跑|等|试)?满(?:${N})?(?:个)?(?:天|周|星期|个月)`,
  `(?:合并|上线|发版|发布|部署|切换)(?:后|满)\\s*${N}(?:个)?(?:天|周|小时)`,
  `(?:合并|上线|发版|发布|部署|切换)\\s*${N}(?:个)?(?:天|周|小时)后`,
  `下一?(?:次|个)(?:夜间|定时)`,
  `\\bnext (?:nightly|scheduled)\\b`,
  `\\b${EN}(?:nightly runs?|nights?|days?|weeks?) in a row\\b`,
  `\\b(?:after|for) ${EN}(?:nightly runs|nights|days|weeks|hours)\\b`,
  `\\bruns? for ${EN}(?:nights?|days?|weeks?|hours?)\\b`,
].map((p) => new RegExp(p, 'i'));

/** The words with which a clause waits for days to pass, or undefined. What says it does not wait is left out first. */
export function calendarWait(text: string): string | undefined {
  const said = text.replace(/[（(](?:代替|不等|不真等|replaces|instead of)[^）)]*[）)]/gi, '').replace(/不(?:用|真)?等[^,，。；;\n]*/g, '');
  for (const rule of CALENDAR) {
    const hit = rule.exec(said);
    if (hit) return hit[0];
  }
  return undefined;
}
