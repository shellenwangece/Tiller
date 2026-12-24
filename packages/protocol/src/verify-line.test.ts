import { describe, expect, test } from 'vitest';
import { calendarWait } from './verify-line.ts';

describe('a Verify line does not wait on the calendar', () => {
  test.each(['连续 7 个夜间运行该用例都不用重试就通过', '影子模式连续 24 小时', '夜间连续 3 晚通过', '合并 48 小时后量实际用量', '试用一天后对比', '在 2.0 上用满一周没有问题', '要新 Tiller 连续跑满 24 小时', '合并后 7 天内告警为 0', '满一周后量', 'The next nightly run: the test passes', 'Seven nightly runs in a row: it passes', 'it runs for 3 days', '等几天', '连续几晚', '观察几天', '一周后再量', '三天后没有告警', '过几天再看', '明天夜间运行通过', 'wait a few days', 'seven consecutive nightly runs pass', 'the count is checked a week later', "tonight's nightly run passes"])('refused: %s', (t) => {
    expect(calendarWait(t)).toBeDefined();
  });
  test.each(['积压超过 2 天告警', '已删目录的进程 1 小时内自动结束', '15 分钟内不部署第二次', '回放过去 7 天，每天出一行', '页面上看得到最近 7 天', '现在连跑 5 次全过（代替“连续 7 个夜间运行”）', '改时间戳现场验，不真等一小时、一天', 'run it 10 times now, no retries', '24 小时后自动发', '卡停 3 天后自动归档', '超过 3 天后告警', '页面显示明天的安排', 'three consecutive runs by hand pass', '连续几次都通过'])('taken: %s', (t) => {
    expect(calendarWait(t)).toBeUndefined();
  });
});
