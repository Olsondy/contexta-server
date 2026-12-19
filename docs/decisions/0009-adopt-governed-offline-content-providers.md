# ADR 0009：采用受治理的离线内容 Provider

- 状态：已接受
- 日期：2026-08-21

## 背景

Contexta 需要使用 LLM 辅助内部编辑生成原创语境练习候选，并使用 TTS 生成固定音频资产。产品没有面向公众提供实时生成服务的资质准备，也不能让供应商差异、密钥、价格变化或预算失控渗透到内容领域和 Client。

[ADR 0004](0004-defer-agent-framework-selection.md) 已决定第一版使用显式 TypeScript 工作流和 Provider Adapter，但尚未固定公众能力边界、多供应商治理、管理端配置、成本台账和预算阻断。

## 决策

### 产品与调用边界

- LLM 只用于受保护的离线内部编辑生产，只能生成 Draft Revision 候选。
- 小程序、H5 和正式 Client API 不提供 Prompt、实时生成、运行时 Agent 解释或其他用户触发的模型调用。
- Client 只读取经人工审核并随不可变 Release 冻结的内容；模型不可用、预算阻断或内容生成暂停不得影响已发布训练。
- Client 现有相关文案、触发入口和生成类埋点由独立 change 移除，不能把文档决策误述为代码已完成。

### 多供应商治理

- Contexta 定义稳定的 LLM Provider Adapter、Provider Registry 和版本化 Routing Policy；领域 Service 不直接依赖供应商 SDK。
- 路由按内容操作选择 Provider、模型、参数、超时、重试和限额。只有超时、限流、供应商不可用等基础设施错误可以按已激活策略降级。
- Schema、质量、答案、版权或预算失败不得通过切换 Provider 绕过。
- 每个 Generation Run 和 Provider Call 保存实际使用的策略、Provider、模型、System Policy/Task/Repair/Prompt Bundle/Schema 版本、输入与渲染 Prompt 哈希、供应商请求 ID、token、费用口径和延迟。
- 先用 Mock 验证契约，再接入一个通过固定评测的真实 Provider；第二个 Provider 独立验收后才允许跨供应商降级。

### 配置、权限与密钥

- Provider/模型目录、路由、参数、价格目录和预算等非密钥配置使用 PostgreSQL 不可变版本，执行“草稿 → 校验/固定评测 → 激活 → 回滚”。运行中的任务继续使用启动时快照。
- 管理端提供“生成配置”工作区。`admin` 可以编辑、校验、激活/回滚、调整预算和创建临时超额授权；`publisher` 只读全局配置、成本和调用明细；`editor` 只能在有权访问的内容任务中查看对应 Run 摘要。
- Provider 密钥边界已由 [ADR 0015](0015-store-provider-api-keys-encrypted.md) 替代：管理端允许一次性提交，服务端认证加密保存，页面不回显完整 Key。
- 所有配置写入、激活、回滚、预算调整和超额授权必须经过 Service 权限检查并写审计日志。

### Prompt 分层治理

- 硬性 System Policy 是代码内安全资产，固定 Agent 身份、Draft-only、工具白名单、输入边界、版权/非官方规则和越权禁令；只能通过 Pull Request、代码评审、自动测试/固定评测和应用发布修改，管理端与 PostgreSQL 均不能编辑或热更新。
- Task Prompt 与 Repair Prompt 是 Prompt Bundle 中的不可变版本化配置。`admin` 可创建草稿，经模板变量校验、Schema 兼容检查、提示注入测试和固定评测后显式激活，并可回滚到历史已验收版本；`publisher` 只读，`editor` 仅查看关联 Run 的版本摘要。
- Repair Prompt 只消费结构化校验错误与原候选，执行有次数上限的定向修正，不能扩大输入、工具或权限。
- 每个 Run/Call 冻结 System Policy、Task/Repair Prompt、Prompt Bundle 与 Schema 版本和渲染哈希；普通日志、成本列表和错误摘要默认不保存或回显完整渲染 Prompt。

### Token、成本与预算

- 调用台账尽可能区分 input、output、cache 等 token 类别；缺失值记为未知，不能用零代替。
- 供应商返回的账单金额标记为“供应商实报”；否则按调用时冻结的价格目录版本估算并标记为“估算”。调价不得重算历史调用。
- 环境月度预算达到 80% 时告警；达到 100% 时阻止新的 Provider 调用，但不强杀已经发出的调用，也不能通过路由降级绕过。
- 并发调用使用调用前预留与结束后结算。`admin` 可创建带原因、额度或上限和到期时间的临时超额授权；授权及其使用结果必须审计，到期后自动恢复阻断。

### TTS

- TTS 与 Content Generation Agent 分离，只处理 `approved` 且冻结的文本。
- MVP 使用腾讯云预置标准音色离线生成，经人工抽检后固化到 COS 并随 Release 冻结；禁止用户实时 TTS、任意文本合成、声音克隆和可识别自然人仿声。
- TTS 资产保存 Provider、音色、供应商请求 ID、源文本哈希、音频哈希和人工验收记录。
- 实现前必须书面确认所选音色的商业分发权、生成文件标识和适用范围，并核验微信小程序类目与展示要求；Client 标识方式以后续确认结果为准。

## 后果

- 需要新增 Generation Run/Call、策略、价格目录、预算和超额授权等持久化事实，以及对应管理端只读/写入能力。
- Provider 切换不会改变领域 Schema、审核和 Release 边界，但每个真实 Provider 都需要独立契约测试和固定评测。
- 运维仍负责密钥轮换；管理端不是密钥保险库，也不是 Prompt 游乐场。
- System Policy 的修改和回退跟随应用发布；Task/Repair Prompt 可以独立版本化激活与回滚，因此需要分别维护代码评审证据和配置审计证据。
- 当前只有 Mock 联调能力。本 ADR 不表示 Generation Run、成本页面、预算阻断、真实 LLM、腾讯 TTS 或 COS 已经实现。
