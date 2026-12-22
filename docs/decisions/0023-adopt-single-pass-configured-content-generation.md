# ADR 0023：采用配置驱动的单次完整内容生成与真实 Provider Worker

- 状态：已接受
- 日期：2026-09-04

> 2026-09-11：本文 `anchor reading + transfer contexts + questions` 的具体内容形态已由 [ADR 0025](0025-separate-card-reading-from-question-contexts.md) 收窄为独立词卡阅读与逐题语境；单次完整生成、Prompt Pack、Provider Adapter 和逐词 Run/Job 等其余决定继续有效。

> 2026-10-22：[ADR 0081](0081-drain-workers-and-recover-interrupted-generation.md) 补充 Worker 优雅停机及进程中断恢复。仅对明确由 Worker 中断产生的未知调用允许在冻结限制内自动重发；其余未知调用继续阻断自动重复执行。

## 背景

ADR 0018/0021/0022 已确立 Content Operations Agent、不可变 Approved Scheme、统一 Prompt Pack、显式内容模型选择和可扩展 Generation Recipe，但既有 Worker 仍把 `vocabulary-training.v1` 拆为 lexical 与 exercise 两次模型调用，并在代码中保留了大段执行提示和 Mock-only 限制。这使词义与练习处在两个模型会话中，增加调用时间和前后不一致风险；同时，管理端 Prompt Pack 并不是内容执行 Prompt 的真正唯一来源。

此前的离线脚本证明：当单次请求拥有完整角色边界、输入事实、内容结构、质量检查和输出契约时，一个模型调用可以生成一个词条的完整候选。该脚本的 IELTS 文案不能进入平台配置，但其“完整 Prompt 结构”可以抽象成与考试方向无关的通用生成规则。系统尚未上线，因此本次允许清空开发业务数据并重置尚未发布的执行契约版本。

## 决策

### 1. Prompt Pack 是可编辑执行 Prompt 的唯一事实来源

代码只持有 Platform Core Policy、Content Domain Policy、工具和 Schema 等不可被管理端覆盖的硬边界。Agent 配置中的不可变 Prompt Pack 以 operation map 同时管理 Interaction 与内容执行 Task/Repair Prompt；`vocabulary-training.v1` 使用唯一执行 operation：

```text
execution.recipe.vocabulary-training.generate
```

代码 seed JSON 只用于首次初始化 Prompt Pack Version，不是运行时 fallback。Conversation、Approved Scheme 和 Execution Snapshot 必须冻结实际 Prompt 版本、模板、正文或渲染结果及 hash；配置缺失、变量未知或 hash 不一致时拒绝执行，不能退回代码内隐藏 Prompt。

通用执行 Prompt 固定描述输入优先级、内容组成、跨字段一致性、自检、原创和结构化输出要求。IELTS、TOEFL、校园、商务等方向只能来自 confirmed Facts 和 Approved Scheme；未确认时不能由 seed Prompt 或 Worker 默认添加。未来新增其他内容类型时，由新的 Recipe operation、Strategy、Compiler、Schema 和 Handler 扩展，不复制 Agent 平台内核。

### 2. 一个词条对应一个 Run/Job，正常只调用一次模型

`vocabulary-training.v1` 的每个 Selection 成员物化为一个独立 Generation Run 和一个 PostgreSQL Job。Run 只有一个 `content` Stage，正常执行一次 `content_generate`，要求 Provider 返回完整 `generated-content.v1`：

```text
lexical
+ anchor reading and translation
+ transfer contexts
+ exact question blueprint
+ answers and evidence
+ bilingual prompts
+ per-option analysis and distractor comparison
```

模型输出经严格 Zod Schema、题型数量、阅读范围、引用、唯一答案、解析覆盖、版权和安全守卫校验；全部通过后，服务端才编译 `content-package.v2` 并原子创建 Draft Revision。任何部分失败都不保存半成品 Revision。

如果错误全部可修复且 Approved Scheme 配有 Repair Prompt，同一 Run 最多执行一次 `content_repair`。Repair 请求同时携带原始渲染 Task Prompt、冻结输入、由冻结模板渲染的修正指令、原候选和确定性错误，并记录实际 hash；它必须返回完整替换包，而不是只返回差异字段。业务校验失败不会触发 Job 自动重试；超时、限流和暂时不可用等标记为 retryable 的 Provider/基础设施错误才按 Job 的有限次数和退避重新执行。由于无法确认超时请求是否已在供应商侧计费，存在 `unknown` Call 的 Run 不自动重复调用，交由任务中心人工重新发起。

### 3. Worker 使用受控并发而不是批量 Prompt

Worker 通过 `WORKER_CONCURRENCY` 配置同一进程可同时领取的 Job 数，默认 4、最大 32；每个槽位仍使用 PostgreSQL 原子领取和独立锁。Provider 级与 Approved Scheme 级的并发、Token、超时和调用次数上限继续由冻结 Execution Policy 与数据库调用事实强制执行。（2026-12-22 修订：Provider 级并发改为实时读取模型服务的“最大并发”，见[内容生命周期](../architecture/content-lifecycle-and-agent.md)。）

不把多个词条合并为一次大 Prompt。逐词 Job 保留精确失败隔离、取消、重试、计量、Draft 追溯和后续横向扩展能力；吞吐通过多个独立调用并发获得。只有真实压测证明 Provider 批处理能显著改善成本且不损害结构化成功率时，才另行设计批处理协议。

### 4. Worker 接入真实 Provider Adapter

同一个 `GovernedContentGenerationProvider` 支持 `openai-compatible`、`openai-responses`、`anthropic` 和非生产 Mock。它只读取 Execution Snapshot 冻结的 Provider Version、Model Version、协议和参数，并从数据库加载对应不可变版本；停用中央配置不会改写已经创建的 Run。

真实调用使用数据库中的加密 API Key，经部署主密钥解密后仅在内存中传给 Provider SDK。请求采用严格结构化输出，SDK 内部自动重试关闭，超时由冻结参数控制。Provider 原始错误正文、API Key 和密文不得写入页面、日志、Call 错误或审计。

Provider Call 记录实际 Provider/Model、供应商请求 ID、输入/输出/缓存 Token、完成原因和延迟。有匹配价格目录时按 Token 分类记录明确标注的预估费用；缺少价格或供应商未返回必要 Token 分类时费用为未知，不阻断调用，也不作为预算或额度扣减。

### 5. 重置未上线执行契约为 v1

运行输入改为 `generation-input.v1`，Provider 输出为 `generated-content.v1`，Stage 枚举只保留 `content`。数据库 migration 顺序继续递增，但执行数据和 Agent/Provider 配置使用已确认的业务数据清理流程重建，管理员身份保留。迁移在检测到旧业务事实时必须拒绝，除非存在与当前数据库和环境匹配的短期清理授权。

该版本重置只适用于首次生产发布前。上线后 Conversation、Approved Scheme、Execution Snapshot、Run、Provider Call、Revision 和审计事实必须保持历史兼容，不再通过清库重置契约。

## 对既有决策的影响

- 取代 ADR 0022 中 `vocabulary-training.v1` 固定 lexical/exercise 两个 execution operation 的示例和实现记录；operation map、Recipe 边界及其他能力驱动结论继续有效。
- 收窄 ADR 0018 中“一次内容生产可以包含多个 Stage”的当前实现：框架仍允许未来 Recipe 定义自己的 Workflow，但当前词汇短训练采用一个完整 `content` Stage。
- 完成 ADR 0021 的单一 Prompt 管理方向：模型服务不管理 Prompt，执行侧不再保留第二套代码 Prompt。
- 保留 ADR 0017 的交互与执行职责分离、ADR 0014 的使用方显式模型选择、ADR 0020 的成本仅观测不阻断，以及 ADR 0016 的 Draft-only、人工审核和 Client 不调用模型边界。

## 拒绝的替代方案

- **继续 lexical → exercise 两次调用**：可以单独恢复后半段，但上下文被重新序列化、正常耗时和费用翻倍，词义与题目一致性更难保证；当前没有证据证明该收益大于完整单次调用。
- **把 IELTS 脚本 Prompt 原样存入数据库**：会把一个业务方向误当成 Agent 默认能力，并污染未指定考试方向的 Scheme。
- **继续在代码中拼接业务 Task Prompt**：会形成 Prompt Pack 与 Worker 两个事实来源，使管理端激活版本不能真实决定运行行为。
- **一个 Job 批量生成多个词条**：单词级失败、取消、重试、费用和 Draft 追溯都会耦合，结构化输出过大也会降低成功率。
- **让 SDK 或 Provider 自动无限重试**：会绕过 PostgreSQL Job 状态、调用计量、退避、取消和人工控制边界。

## 后果

- 正常逐词生成从两次 Provider Call 降为一次，词义、阅读、题目和解析共享同一模型上下文。
- 单次响应更大，必须配置足够的输出 Token 和超时，并用真实模型评测结构化成功率；失败时 Repair 需要重发完整候选。
- Prompt 配置、Scheme 冻结和实际 Call hash 形成一条可审计链，管理员看到的 Prompt Pack 就是 Worker 使用的业务提示来源。
- Worker 可以通过受控并发提高批量吞吐，同时保留一个词条一个 Run/Job 的恢复和观测粒度。
- 真实 Provider 路径已经具备工程接入能力，但 production 启用仍取决于供应商配置、连接检查、语言质量评测和运营验收，不能仅因 Adapter 存在就宣称正式内容质量已上线。
