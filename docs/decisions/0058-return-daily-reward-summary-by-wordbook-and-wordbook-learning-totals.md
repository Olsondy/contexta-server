# ADR 0058：按日返回今日奖励汇总与分词本练习记录，并返回词本的开始学习时间与累计答题数

- 状态：已接受
- 日期：2026-10-11
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)与工单 [#70](https://github.com/Olsondy/contexta-server/issues/70)

> 时区修订（2026-10-14）：固定上海自然日由 [ADR 0064](0064-build-operational-overview-from-existing-business-facts.md) 改为服务端运行环境的系统时区；旧日期投影需迁移，既有奖励及其他业务规则保持不变。

## 背景

[Client ADR 0028](../../../contexta-client/docs/decisions/0028-add-today-tab-and-consolidate-daily-goal-entry.md) 新增一级页面“今日”，并在“我的”增加词本详情。两处需要的数据现有契约没有：

- “今日”页要展示当天获得的 XP、当天获得的积分，以及按词本拆分的当天练习。`GET /api/v1/me/rewards` 只有当天题数、目标与是否达标，`GET /api/v1/me/statistics?window=7d` 每天只有答题数、新学单词数与是否达标，两者都不含奖励数额，也不分词本。
- 词本详情要展示该词本的开始学习时间与累计答题数。`GET /api/v1/me/wordbooks` 每个词本只有已学完词数、是否学过与最近学习时间。

`GET /api/v1/me/reward-transactions` 能逐笔查到 XP 与积分，但它是游标分页的明细，不带词本，也不含同日重复处理却未发放奖励的题目。ADR 0050 已确定统计不由 Client 从流水聚合，本 ADR 沿用这一原则。

## 决策

### 今日汇总

- 新增 `GET /api/v1/me/today`，要求有效 Learner Session，返回 `Cache-Control: private, no-store`。响应是当前账户在 Asia/Shanghai 当天的汇总：

  ```json
  {
    "date": "2026-10-11",
    "timezone": "Asia/Shanghai",
    "handledQuestionCount": 12,
    "xpGranted": 102,
    "pointsGranted": 3,
    "wordbooks": [
      {
        "wordbookId": "…",
        "name": "学术阅读词汇",
        "handledQuestionCount": 9,
        "completedWordCount": 2,
        "xpGranted": 74,
        "pointsGranted": 2,
        "lastActivityAt": "2026-10-11T02:42:00.000Z"
      }
    ],
    "requestId": "req_example"
  }
  ```

- 顶层口径：
  - `handledQuestionCount` 与 `GET /api/v1/me/rewards` 的 `daily.handledQuestionCount` 相同：被接受的 `answer`、`reveal` 计入，`skip` 不计，同一账户同一稳定题目同一天只计一次。
  - `xpGranted`、`pointsGranted` 只累计当天**发放**的数额，不扣除当天的积分兑换；幂等重放不重复计入。
- 词本拆分：
  - `wordbooks` 包含当天至少有一个被接受的 `answer` 或 `reveal` 的词本，按 `lastActivityAt` 倒序；当天只有 `skip` 的词本不出现。
  - 每道当天计入的题目只归属一个词本：当天第一次有效处理它时所在的词本。同一题当天又在另一个词本被处理时，不再计入后者的 `handledQuestionCount`，也不产生 XP（同题同日只计一次，ADR 0047）。因此某个词本可以出现在列表中而 `handledQuestionCount` 与 `xpGranted` 为 0；当天在该词本首次完整学完单词时，`pointsGranted` 仍可以大于 0。
  - 各词本的 `handledQuestionCount`、`xpGranted`、`pointsGranted` 之和都等于顶层对应值。
  - `completedWordCount` 只在词本项返回：该词本当天**首次**完整学完的单词数，按该词本当天首次形成的 Word Completion 计，在同一词本重练已学完的单词不再计入。它与该词本积分的发放条件一致（积分只在词本内首次完成时发放）。
  - `lastActivityAt` 为该词本当天最后一次被接受的 `answer` 或 `reveal` 的时间。
  - `name` 是词本当前名称。封面与学习用途不在本接口重复返回，Client 用 `wordbookId` 关联 `GET /api/v1/me/wordbooks`。
- 已归档或没有生效 Release 的词本，只要当天有练习仍照常返回。这类词本可能不在 `GET /api/v1/me/wordbooks` 的结果中（该接口只返回可用词本与已吊销但有学习记录的词本），此时 Client 只用本接口的 `name` 展示，不显示封面。
- 当天没有任何练习时，数值为 0，`wordbooks` 为空数组，不返回 404。
- 每日目标、是否达标仍只由 `GET /api/v1/me/rewards` 返回，本接口不重复。两个接口分别读取，学习者在两次读取之间答题时题数可能暂时不同，Client 以各自返回值展示，不做交叉校验。

### 词本的开始学习时间与累计答题数

- `GET /api/v1/me/wordbooks` 每个词本的 `learning` 增加两个必填字段：
  - `firstLearnedAt`：账户在该词本内第一次被接受的题目事件（`answer`、`reveal` 或 `skip`）的时间；从未学过时为 `null`。事件范围与既有 `lastLearnedAt` 相同，因此两者同时为 `null` 或同时有值，且 `firstLearnedAt` 不晚于 `lastLearnedAt`。
  - `totalHandledQuestionCount`：账户在该词本内累计计入的题目处理次数，口径与每日题数一致——同一题同一天只计一次，不同日期再次练习可以再计，`skip` 不计；题目按上文规则归属到当天第一次处理它的词本。从未学过时为 0。当天的增量等于 `GET /api/v1/me/today` 中该词本的 `handledQuestionCount`。
- 两个字段都覆盖该词本的全部历史 Release，不因内容修订、Release 切换、回滚或吊销归零。

### 完整学完的词本数

- `GET /api/v1/me/wordbooks` 顶层增加必填 `completedWordbookCount`：当前可用、且生效 Release 的全部单词都已完整学完的词本数。它与同一响应中各词本的 `totalWordCount`、`learning.completedWordCount` 由同一份进度得出，等于 `completedWordCount` 不小于 `totalWordCount`（且 `totalWordCount` 大于 0）的可用词本数。
- 它表示当前状态，不是历史成就：词本发布新增单词后尚未学完、被归档或吊销时不再计入，数值可以减少。若将来需要“曾经学完过”的永久记录，需另行保存完成事实。

### 账户累计学完词数

- Client ADR 0028 的练习积累要展示“全部词本累计学完 N 词”。现有契约没有这个数：`GET /api/v1/me/wordbooks` 只有各词本的 `completedWordCount`，`GET /api/v1/me/statistics` 只有近七天。Client 不得把各词本的值相加（ADR 0031），同一单词收录在多个词本时相加会重复计数。
- `GET /api/v1/me/rewards` 增加必填 `learnedWordCount`：账户在任意词本完整学完过的不同单词数，按账户对稳定 `wordId` 去重，与 ADR 0031 的 Unique Learned Word 同一口径。在另一个词本再次学完、重练、内容修订换版都不重复计数；词本归档、吊销或成员移除后不减少。从未学完任何单词时为 0。

### 数据来源

- 以上数据全部在读取时从既有事实派生，不新增表、不新增账本记录，也不改写历史：
  - 题数来自同账户同题同日的计数事实及其首个事件所属 Training Session 的词本；
  - XP 来自以 Learning Event 为来源的发放记录，经 Training Session 关联词本；
  - 积分来自以 Word Completion 为来源的发放记录，经 Word Completion 关联词本；
  - 开始学习时间来自 Learning Event；
  - 账户累计学完词数来自 Word Completion，按单词去重。
- 这些事实自奖励协议实现起即随每个被接受的事件写入，因此不需要回填，也不存在“下限值”一类的近似返回。
- 账户关闭沿用 ADR 0026 的现有处理，不增加新的清理项。

### 契约版本

- `clientApiVersion` 由 `5.1.0` 升到 `5.2.0`：新增一个路径，并在 `GET /api/v1/me/wordbooks` 的 `learning` 与 `GET /api/v1/me/rewards` 增加响应字段；请求、既有字段与 `client-content.v1` 不变，通过兼容性检查。

### 不做的事

- 不提供任意日期或日期区间的分词本汇总；历史按日数据仍只有 `statistics` 的近七天。将来若增加按周、按月等区间的分词本汇总，沿用本 ADR 的口径：题数、XP 与积分按词本计并可相加。
- 顶层不返回当天学完的词数，“今日”页顶部以题数为主，与每日目标同一维度。账户级的学完词数仍只有 `GET /api/v1/me/statistics` 按账户去重的新学单词数（[ADR 0031](0031-count-account-wide-unique-new-words.md)），口径不变。词本项的 `completedWordCount` 是词本维度的事实，不按账户去重：同一单词收录在多个词本时，各词本各计一次，因此 Client 不把各词本的值相加作为当天学完词数，也不与近七天统计互相校验。
- 不返回练习时长、正确率或题型分布。
- 不改变奖励的发放、幂等、每日上限与账本规则（ADR 0047、0050）。

## 后果

- OpenAPI、[学习奖励 Client API 契约](../api/learning-rewards-contract.md)与跨边界 fixture 需要更新并发布，Client 重新锁定后才接入。今日汇总与词本字段在同一次 `5.2.0` 发布中交付。
- Client ADR 0028 中“今日”页第三张卡“今天完整学完的词数”没有对应数据，需要在 Client 侧修订为当天答题总数，使用顶层 `handledQuestionCount`；该值不以每日目标为上限，达标后继续答题仍会增加。词本卡上的“今天在该词本学完的词数”使用词本项的 `completedWordCount`，不变。
- 新增 Route Handler 后同步 `AGENTS.md` 的路由职责说明。
- 目前所有 XP 都来自 Learning Event、所有积分发放都来自 Word Completion，所以词本之和等于顶层值。将来若增加不属于任何词本的发放（例如达标奖励），需要修订本 ADR 的求和约定，以顶层值为准。
- 积分发放记录以 Word Completion 的 ID 为来源。重建账户学习投影会删除并重新生成 Word Completion，使既有积分记录无法再关联到词本；该操作目前没有运行入口，启用前需要先保留原 ID 或改为其他关联方式。
- `GET /api/v1/me/wordbooks` 的两个新字段按账户一次聚合读取；既有的逐词本进度读取保持不变。
- 需要补充的测试：跨自然日边界、同题同日重复处理、幂等重放、当天有兑换扣减、同一题当天在两个词本被处理、同一单词当天在两个词本完成、单词此前已在别的词本学完、当天只有暂放的词本、已归档与已吊销的词本、从未学习的账户。

## 实施边界

服务端实现、契约 `5.2.0` 与 fixture 已随工单 #70 交付。Client 尚未接入：Client ADR 0028 的页面实现、契约锁定、微信真机与跨仓联调另行验收，在此之前不表示功能已上线。
