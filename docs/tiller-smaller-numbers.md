# Tiller 做减法：前后数字（REQ-594）

改之前是提交 `3d9d25f`（12-22），改之后是 `0fb2dfe`（12-23，旧核心已删）。

| | 之前 | 之后 |
| --- | --- | --- |
| 代码行数 | 62,960 | 33,275 |
| 告警种类 | 63 | 10 |
| 卡的状态 | 9 步，另有 7 种“谁拿着” | 6 个状态 |

行数目标约 2 万行，**还没达到**。

## 重放 12-22

2026-12-23 在合并前的 `req-594-4` 上跑的。

- **状态**（12-19 05:00Z 到 12-23 07:05Z）：387 张卡，0 张不一样。
- **告警**（12-22 13:20Z 到 12-23 03:37Z）：亮 16 次，推到手机 2 次。逐条对照 git、GitHub 和代理记录，没有一条能确定是误报；`REQ-475`（03:19）存疑：它指的是旧 Tiller 留下的一个没结束的工人记录。

重放工具不在代码树里（旧核心一起删掉了），在提交 `c1c39ce`。跑法：

```sh
git restore --source=c1c39ce -- packages/factory/src/beside tools/truth
pnpm exec node --import tsx packages/factory/src/beside/cli.ts --old 旧记录目录 --into 空目录 \
  --repo acme/webapp=路径 --repo acme/webapp-mobile=路径 --repo acme/agent-board=路径 --repo local/tiller=路径 \
  --from 2026-12-22T13:20:00Z --to 2026-12-23T03:37:00Z --evidence tools/truth/data/cards.jsonl --shown 空目录/shown.jsonl --alerts
# 状态：同一条命令去掉 --alerts，时间换成 2026-12-19T05:00:00Z 到 2026-12-23T07:05:00Z，然后
pnpm exec node --import tsx tools/truth/src/cli.ts --shown 空目录/shown.jsonl
```

和删掉前的版本相比只改了告警重放：给 `repos` 补了 `aliases`；代理干活时每十分钟记一条它的输出（真实运行时 Tiller 读代理记录；不喂这个，重放会多出十几条“不知道它还在不在干”）。

## 数法

**行数。** `pnpm size 3d9d25f` 和 `pnpm size 0fb2dfe` 的 total：`packages/*/src` 里的 ts、tsx、css、sh、js、mjs，不含测试。之后的 33,275 = 33,049 加上工具不数的两个 SQL 文件 226 行（状态规则在里面）。之前没有 SQL 文件。`pnpm size` 的分项是按旧目录分的，新的 `packages/factory` 大多落在最后一项，所以分项不能前后对比，只看总数。

**告警种类。** 之前：`packages/ui/src/alerts/labels.ts` 的 `LABEL` 表，每种告警一条。之后：`packages/factory/src/alerts/alarms.ts` 返回的 10 个。

**状态。** 之前：主产线（`packages/templates/src/index.ts` 的 `board-route` / `web`）上卡能停的步骤：登记、可派、在做、PR · CI、合并到 dev、测试构建、测试房、验收、完成。同一条线还有 5 个发版步骤，卡不停在上面。另外每张卡有一个“谁拿着”：AI 在做、等时间、排队、搁置、等你、等外面的人、没人管。四条线合起来，卡能停的步骤有 17 种。

之后：`packages/factory/src/contract/states.ts`：待开工、在做、待合并、待验收、待发版、完成。“已放弃”不在看板上。状态旁边另有 13 种说明标签（同一文件的 `LABELS`）。
