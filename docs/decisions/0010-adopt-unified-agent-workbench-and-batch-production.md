# ADR 0010：采用统一 Agent 工作台与批量词条生产

- 状态：已接受；统一工作台、独立词条生产入口和任务 Sheet 的信息架构已由 ADR 0019 取代，其批次聚合与逐词隔离边界继续有效
- 日期：2026-08-25

## 背景

阶段 B2 已实现 Mock-backed Generation Run、Job、Worker、Draft Revision，以及词本、Track 和独立的 Generation Scheme/Profile 管理页面。后续复核发现，已实现控制面把运营人员真正使用的一套生成方法拆成了“方案”和“规则套组”两个一级对象，又把来源、考试方向和独立运行控制台绑定到该模型。这个划分与实际运营目标不一致，也使配置和逐词生成都需要在多个菜单之间切换。

运营人员真正需要管理的是一套可复现的完整生成方案：它包含内容目标、数量与题型分配、阅读原文要求、分析要求、受控 Task/Repair Prompt、输出 Schema、校验门槛和执行限制。运营人员还需要一次选择多个词条，用同一方案和一次性指令发起离线生产；只有失败、质量异常或定向修改时，才进入单词级精修。

Chat 只是内部运营工作台的交互外壳。它不会扩大 Agent 权限，也不会把模型能力开放给小程序、H5 或正式 Client API。

## 决策

### 统一信息架构

- 管理端只保留一个生成相关一级入口“Agent 工作台”。页面内切换“方案设计”和“词条生产”，不再为生成方案、规则套组、生成记录或 Prompt 分别建立一级菜单。
- “词条生产”默认进入“批量生产”；“单词精修”从批次结果、失败记录、搜索或词条详情钻取进入，不要求运营人员逐词重复发起对话。
- Run、Job、Worker、Provider Call、token、费用、失败和重试仍是必要事实，但集中在工作台内的任务中心和详情钻取中，不单独承担一级导航。

### 方案是唯一一级生成配置

- `GenerationScheme` 是运营人员选择和版本化的完整生成方法；`GenerationSchemeVersion` 原子保存结构化规则、受控 Prompt 引用或正文版本、输出 Schema、校验门槛和执行限制。
- `GenerationProfile` 不再作为运行时身份或独立管理对象。现有 Profile 字段迁入 Scheme Version；若未来需要“创建模板”，模板只能帮助初始化草稿，不能进入 Run 快照或形成第二套激活状态。
- 方案不关联词条来源，也不以 TOEFL、IELTS 等考试方向作为合法性或组合维度。来源追溯属于词条或受审核上下文；学习场景、难度和内容风格是普通方案规则，不得表述为真题、官方范例或机构背书。
- System Policy 继续是代码资产。Chat 和数据库只能治理受版本控制的 Task/Repair Prompt 与结构化方案草稿，不能修改 System Policy。

### Chat + Agent 是受约束的操作编译器

- 方案对话把自然语言要求编译为可审查的结构化差异；只有运营人员显式应用后才写入方案草稿。Agent 不能激活、回滚或绕过固定评测。
- 词条对话把批量或单词级要求编译为 `Batch Generation Brief` 或 `Revision Instruction`。Agent 不能处置警告、提交审核、批准 Revision、激活 Release 或执行任意 SQL、Web 搜索和通用工具调用。
- 每次提案保存工作对象、输入摘要、结构化结果、Schema 版本、操作者确认和审计事实。自由文本对话不能直接成为生产配置或生产内容。

### 批量生产与单词隔离

- 批量选择使用表格或大尺寸选择器，因为该任务需要筛选、比较和跨页选择；这不意味着方案本身回退为表格配置。
- 一次批量操作先冻结选词快照、方案版本、一次性指令、跳过规则和预检结果，再由运营人员确认创建 `GenerationBatch`。
- 一个 Batch 为每个符合条件的词条创建独立 `GenerationRun`；每个 Run 拥有自己的 Job、Call、校验、失败和 Draft Revision。不得把多个词条塞入一个不可隔离的大 Prompt。
- 批次允许部分成功。失败词条可以单独重试或进入单词精修，成功词条和历史 Run 不被回滚或覆盖。
- 任务中心先展示批次进度和结果分布，再允许钻取到词条 Run、Job、Provider Call 和技术信息。取消、重试和费用事实继续遵守 ADR 0009 与现有 Worker 边界。

### 数据重建边界

- 当前环境仍处于生产发布前，用户已明确授权保留管理员账号数据并清空其他业务表数据。被否决的生成领域模型不继续通过大量增量 `ALTER` 维持。
- 实现阶段允许为非管理员业务域建立一次干净重建：保留 Better Auth 管理员账号和必要身份凭证，清空内容、生成、审核、任务和相关审计业务数据，重新生成规范 Drizzle Schema 与版本化 SQL migration。
- 重建脚本必须显式列出保留表和重建表，默认拒绝范围不明的执行；必须在真实 PostgreSQL 演练并验证管理员仍可登录。该授权不适用于未来已经承载正式内容的生产数据库。

## 后果

- 现有独立 `/admin/generation-schemes`、`/admin/generation-profiles` 和未合并的 `/admin/generation-runs` 形态属于待替换控制面，不能作为后续实现依据。
- 已合入的 Scheme/Profile/Track 数据模型需要在干净重建中收敛；未合入的 run-console worktree 只能选择性复用取消、重试、查询和 Worker 测试等底层能力，不能整体合并。
- 需要新增批次事实、选词快照、结构化 Agent 提案和统一工作台 Service/DTO；仍使用 PostgreSQL Job 和独立 Worker，不引入 Redis 或重型 Agent 框架。
- ADR 0004 的“显式 TypeScript 工作流优先”和 ADR 0009 的 Provider、Prompt、预算及 Client 边界继续有效。本 ADR 纠正管理端信息架构、方案聚合和批量生产语义，不代表真实 Provider、Release 或 Client 能力已经实现。
- 后续 [ADR 0011](0011-adopt-ai-sdk-runtime-and-aicss-visual-language.md) 已选择 Vercel AI SDK 作为轻量 Agent/流式协议基础，并以固定 AICSS 源码作为视觉参考；PostgreSQL 领域事实、人工批准和独立 Worker 边界不变，PocketFlow 暂缓。
