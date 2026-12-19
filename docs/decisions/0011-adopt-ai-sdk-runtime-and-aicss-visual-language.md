# ADR 0011：采用 AI SDK 轻量运行层与 AICSS 视觉语言

- 状态：已接受，方案设计与 Mock-backed 批量词条生产流式入口/UI 已实现；本轮批量页面真实浏览器手工矩阵已验收，Playwright E2E 基线尚未建立
- 日期：2026-08-25

## 背景

[ADR 0010](0010-adopt-unified-agent-workbench-and-batch-production.md) 已确定管理端使用统一 Agent 工作台，以受约束 Chat 帮助运营人员设计完整生成方案、批量发起词条生产和处理单词级异常。仅使用普通表单会失去智能化体验，但完全自建模型流式协议、工具循环和 Agent UI 状态也容易重复造轮子并偏离成熟实现。

当前项目已经拥有 PostgreSQL Job、独立 Worker、Provider Adapter、Zod 契约、Revision 审核和审计边界。新的轻量 Agent 层必须复用这些事实，不能建立第二套任务队列、审批状态或供应商治理。

AICSS 提供简洁、聚焦的 Agent 对话视觉语言，但其公开 React 包仍是早期版本，组件包含硬编码模型、Skills、附件、Mock 动画和 Plan 自动批准等演示逻辑，字号、命中区、字体、颜色与静止投影也不符合 Contexta 管理端规范。它适合作为固定源码参考，不适合作为未经适配的生产运行时依赖。

## 决策

### 轻量 Agent 运行层

- 采用 Vercel AI SDK Core 与 UI 协议作为模型调用、流式消息、类型化 Tool/UI Part 和有限工具循环的轻量基础；使用其 `Agent` 契约或 `ToolLoopAgent`，不自行重写通用流式协议。
- AI SDK 只允许出现在 Agent 基础设施、受保护的管理端流式入口和叶子 UI 适配层。领域 Service、PostgreSQL Repository、Worker 状态机和正式 Client API 不依赖 AI SDK 消息对象或供应商 SDK。
- LLM 调用继续通过 Contexta Provider Adapter、路由、Prompt/Policy 版本和计量边界执行。AI SDK 不拥有 Provider 密钥、预算、方案版本、批次、Run、Revision 或审核状态。
- 当前阶段只建立 Mock-backed 的 Agent 交互与协议证明；真实 LLM、真实自然语言质量和生产 Provider 仍需独立设计、固定评测与验收。production 未配置已验收真实 Provider 时不得把 Mock 交互描述为可用的生产生成能力。

### 结构化提案与人工批准

- Agent 工具白名单只允许读取授权上下文、执行确定性校验和生成结构化 Proposal；不得提供任意 SQL、Shell、文件系统、Web 搜索、审核、发布、权限或密钥工具。
- 方案差异、Batch Generation Brief 和 Revision Instruction 必须先通过版本化 Zod Schema 并持久化为不可变 Proposal。Proposal 保存目标、输入摘要、目标版本、内容 hash、状态和审计信息。
- Approval Card 只批准已经持久化的 `proposalId` 与预期目标版本。Service 在事务中重新检查 RBAC、Proposal 状态、hash、目标版本和业务门槛后才应用草稿或创建 Batch。
- 不使用 AICSS 的自动批准行为。方案应用、评测、激活、批次入队、重试、送审、批准和发布都不得由倒计时、模型输出或客户端本地状态自动触发。
- PostgreSQL 是 Chat 会话、消息、Proposal、Batch、Run、Job 和审批结果的唯一业务事实来源；AI SDK UI state 只承担当前流式呈现，刷新后必须从服务端事实重建。

### AICSS 视觉适配

- 以 AICSS 提交 `4556a918fd8c9358d42d2b24a3866301b8ea10a2` 为固定视觉与交互参考，选择性移植 MIT 源码并保留许可证通知；不直接依赖 `@aicss/react`，不运行 AICSS/shadcn CLI，也不依赖需要 Token 的 Pro 组件。
- 建立 Contexta 内部业务组件：`AgentComposer`、`AgentActivity`、`AgentResponse`、`AgentProposalCard` 和 `AgentTaskList`。组件接收 Contexta DTO 和状态，不保留演示数据、定时器进度或硬编码模型/Skills。
- `AgentComposer` 不向运营人员开放任意模型、通用 Skill、附件或 Prompt Enhance；可选能力必须来自当前工作模式允许的受控上下文。
- `AgentActivity` 只展示“正在读取方案”“正在校验批次”等高层执行摘要和工具结果，不展示、保存或伪造模型隐藏推理过程。
- 组件全部改用 Contexta 语义令牌、当时已采纳的仓耳渔阳体/Jaldi/Andika 字体职责、Lucide、可见焦点、非颜色状态、44px 粗指针命中区和 reduced-motion；现行字体与色板职责后由 ADR 0013 替代为 Zinc + Satoshi / 系统中文回退；不得复制 AICSS 的硬编码色值、Inter、过小正文或静止卡片投影。

### 工作流框架边界

- 当前不引入 PocketFlow、LangGraph 或其他图编排框架。AI SDK 负责轻量模型/工具循环，PostgreSQL Worker 负责持久化离线执行，两者之间由 Contexta Service 和不可变事实衔接。
- 保留本地 `AgentOrchestrator`/运行层接口。只有出现多个流程复用节点、复杂条件分支、节点级重试或普通显式流程已难以观察和测试的真实证据时，才单独评估 PocketFlow；不得同时维护两个无明确边界的 Agent 状态机。

## 后果

- [ADR 0004](0004-defer-agent-framework-selection.md) 的“先固定业务契约、暂缓重型框架”仍成立；本 ADR 补充选定轻量运行与 UI 基础，不把 AI SDK 提升为领域事实来源。
- `docs/design/ENGINEERING_RULES.md` 对 AI SDK 的 blanket exclusion 必须收窄为“禁止从上游 Dashboard 模板附带引入”；统一 Agent 工作台可以按本 ADR 使用经隔离的 AI SDK。
- AI Elements 可以作为 AI SDK 状态映射的参考，但不作为第二套视觉系统移植。AICSS 负责视觉参考，Contexta 内部组件负责业务 API 和无障碍收敛。
- 新依赖和第三方源码必须固定版本/提交、登记许可证并接受本仓完整检查；AICSS 上游更新不会自动覆盖 Contexta 组件。
- 这项决策不代表真实 LLM、Provider Router、预算控制面、Release 或正式 Client 生成能力已经上线。
