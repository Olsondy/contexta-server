# ADR 0031：近七日统计按账户唯一新学单词计算

- 状态：已接受
- 日期：2026-09-13
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

> 时区修订（2026-10-14）：固定上海自然日由 [ADR 0064](0064-build-operational-overview-from-existing-business-facts.md) 改为服务端运行环境的系统时区；旧日期投影需迁移，既有奖励及其他业务规则保持不变。

## 背景

ADR 0028 为避免不同学习方向互相冒充完成，将 Word Completion 与近七日活动都按 Wordbook 隔离。Client 的“我的”页面实际要表达个人最近新增的单词，而不是当前词本的训练次数。若每天只在各自日期或词本内去重，同一个 Word 在多个词本或多天重复完成会让七日日桶之和大于跨窗口唯一总数，使用户认为系统重复计算已经学过的单词。

## 决策

- Wordbook 自身的完成进度、Needs Review 和 Training Session 继续按 ADR 0028 隔离；在另一个 Wordbook 完成同一个 Word，不会自动完成当前 Wordbook 的题组。
- 新增账户级 Unique Learned Word 投影：一个 Learner Account 对一个稳定 `wordId` 最多形成一次该事实，其 `firstCompletedAt` 取所有 Wordbook Completion 中最早的首次完成时间。
- “我的”页面近七日统计按 `Asia/Shanghai` 的今天及前六个自然日查询 Unique Learned Word，只把全账户第一次完成落入窗口的 Word 计入对应日桶。跨词本再次完成、跨日重练、Review 和 Revision 换版均不重复计数。
- `GET /api/v1/me/statistics?window=7d` 是账户级查询，不接收 `wordbookId`。响应的七个日桶之和必须等于窗口总数。
- P0 响应与界面不提供托福、雅思或其他 Wordbook 来源拆分；唯一 Word 的首次来源不是本统计需要表达的事实，Client 也不得聚合各词本活动自行计算全局数据。

## 后果

- “我的”页面统计表达最近七天新增完整学完的不同单词，不表示训练次数、复习次数或任何单个 Wordbook 的进度。
- 统计继续只出现在“我的”页面，但与当前词本进度使用相邻的独立区块。主文案使用“新学 N 个词”；有记录摘要使用“N 天有新学记录”；空状态说明“每个单词第一次完整学完后，会记录在这里”。
- Learning Facts 需要从既有 Word Completion 派生或维护账户级去重投影，并保证事件重建、时区日界线和跨词本并发下仍只有一个首次完成事实。
- Client 的当前词本进度继续使用 Wordbook 范围事实；Client 远端与 H5 本地实现都必须将近七日统计改为相同的账户唯一 Word 口径。
