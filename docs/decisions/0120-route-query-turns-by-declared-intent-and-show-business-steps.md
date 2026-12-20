# ADR 0120：由模型声明本轮意图回答查询，处理过程按业务步骤展示

- 状态：已接受
- 日期：2026-12-20
- 关联：[ADR 0022](0022-evolve-to-capability-driven-content-operations-agent.md)（查询意图）、[ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md)（结构由代码持有）、[ADR 0053](0053-connect-operational-traceability-and-present-agent-decisions.md)（轨迹与决策呈现）、[ADR 0066](0066-freeze-agent-configuration-per-objective.md)（按 Objective 冻结配置）

## 背景

内容运营助手注册了词本查询、内容统计与任务查询，但真实模型的每一轮都被当作内容生成处理：

- `agent-turn-output.v1` 没有意图字段，解析时一律记为 `content_generate`。服务端的查询分支只有 Mock 能进入，运营问“现在有几个词本”时，助手只会继续追问生成要求。
- `get_wordbook_summary` 只能定位一本词本：列出全部时最多给 5 个候选，没有总数；任务查询只看最近一批。
- 处理过程展示的是工具名和固定文案（“读取已确认的信息 → 当前还没有已确认的方案”，后者因读取了不存在的字段而一直显示）。理解消息、记录要求、判断下一步这些主要工作不是工具调用，界面上看不到。

## 决策

### 1. 模型声明本轮意图

`agent-turn-output.v1` 增加可选字段 `intent`：`content.generate`、`wordbook.inspect`、`content.stats`、`task.inspect`、`other`。缺省等同 `content.generate`，旧输出照常解析。输出契约和提示词只在冻结配置包含 `list_wordbooks` 时要求填写，ADR 0066 之前冻结的 Objective 保持原契约。

查询意图沿用既有查询分支：开启独立的查询 Objective，暂停正在澄清的生成 Objective，不记录 Fact，不追加澄清卡。

- 模型确实调用了该意图的查询工具时，回复采用模型依据工具结果写出的正文；查询结果卡片由服务端从最近一次查询结果确定性生成。
- 模型声明查询却没有调用工具时，服务端执行该意图的兜底工具，回复只用确定性文案，丢弃没有依据的模型正文。

### 2. 查询工具

| 工具 | 作用 |
| --- | --- |
| `list_wordbooks` | 新增。按名称、学习用途、归档状态（默认未归档）、免费/付费、是否已发布筛选；返回总数、已发布数、按用途汇总和前 30 本的词数、各内容状态数量、线上版本 |
| `get_wordbook_summary` | 改为基于词本列表数据，补充各内容状态数量、线上版本、免费/付费；多个匹配时返回总数和前 10 个候选 |
| `list_tasks` | 新增。最近的生成批次与总数，可按状态（`attention`/`pending`/`running`/`succeeded`）或方案名称筛选 |

三者都只读，复用现有 Service 与权限校验。结果卡片 `agent-query-result.v1` 增加 `entity_list` 变体，列表行链接到词本详情或任务中心。按词本或用途的内容统计由 `list_wordbooks` 的逐本状态与用途汇总提供，`get_content_statistics` 保持全库口径。

### 3. 理解要求作为第一步

新增无副作用工具 `understand_request`（`summary` 一两句复述，`points` 至多 8 条要点），提示词要求每轮先调用。它让运营在模型继续工作前就看到助手的理解，理解错了可以停止并补充。代价是每轮多一次工具往返。

### 4. 处理过程按业务步骤展示

参考 Hestia 设计过程：每一步是“做了什么、结果是什么”，步骤文案由服务端从工具结果和 Service 决定生成，模型不直接写步骤。

- 公开步骤：理解要求、查询词本、统计内容状态、查询任务，以及生成轮由 Service 追加的“记录要求”（本轮确认与建议的要求，建议附模型理由）和“下一步”（待确认的问题、推荐词表或方案）。
- 读取内容标准、内容能力、方案上下文，以及模型自行调用的方案校验与提交，只留在轨迹，不进入处理过程；历史轮次中已持久化的这些记录同样不再显示。
- 活动结构增加 `points`（至多 12 条要点），持久化、流式事件与界面共用 `agentActivityShape`。服务端步骤使用活动键 `record_requirements`、`next_step`，不属于模型工具白名单。
- 界面默认收起；运行中标题为“思考中 · 当前步骤 · 步数”，结束后为“处理过程 · N 步 · 用时”。“轨迹”标签页继续承担调用明细。

## 影响

- 默认 Agent 定义的工具白名单变化，新 Objective 冻结新配置；进行中的旧 Objective 不受影响，直到其结束。
- 真实模型是否稳定先调用 `understand_request`、是否正确声明意图，需要在本地用真实模型验收；不满足时模型会走兜底查询或缺少理解步骤，不会写入错误数据。
- 未引入新的数据表或迁移。
