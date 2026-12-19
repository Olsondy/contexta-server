# ADR 0012：采用模块化内容标准与受限真实 Chat Agent

- 状态：已接受，基线已实现
- 日期：2026-08-27

> 2026-09-11：本文“恰好一个 `anchor-reading.v1`”被实现为“所有练习题共享主阅读”的具体内容形态已由 [ADR 0025](0025-separate-card-reading-from-question-contexts.md) 取代；模块化内容标准、Revision 投影和版本化 Client DTO 等其余决定继续有效。

## 背景

阶段 B2 当前实现以 `content-package.v1` 为根输出契约，把 `generation-input.v3`、`lexical-output.v1`、`exercise-output.v1`、警告和生成元数据封装为一个不可变生成包，并把词义、例句、阅读、题目和选项逐字段投影到 Revision 关系表。这条链路证明了 Mock Provider、Worker、有限 Repair、Draft Revision、审核和追溯边界，但也把第一版短训练形态写入了多个层次：

- `lexical-output.v1` 固定每个词义两条例句；
- `exercise-output.v1` 固定一个主阅读，只支持单选和判断两种题型；
- Scheme 可以表达的例句数、主阅读数和分析开关超出了实际输出契约能力；
- Worker 固定执行 `lexical → exercise` 两阶段；
- Repository 必须把关系投影重新组装为与原始生成包完全相等的对象；
- Client 原型需要的中文题干、逐项解析、核心分析和最强迷惑项对比没有完整服务端结构；
- 方案设计仍使用固定问题集和确定性答案映射，不能从自然语言提取已有事实、动态追问缺失内容或对无关输入友好兜底。

继续向 `content-package.v1`、关系表和固定问卷横向增加字段，会使内容能力、内容标准、生成方案、生成流程、Revision 投影和 Client 展示契约继续相互绑定。项目仍处于真实内容发布前，用户已授权保留管理员账号并清空其他业务数据，因此应在真实内容 Provider 和 Prompt Shape 前纠正该边界。

## 决策

### 分离六个内部概念

内部架构按以下职责分离，管理端仍只向运营人员呈现一级“方案”：

```text
内容能力
→ 内容标准
→ 生成方案
→ 生成流程
→ Revision / Release
→ Client Experience DTO
```

- **内容能力**是最小的可生成、可校验、可审核内容模块；
- **内容标准**规定一份完整内容需要哪些模块、数量、依赖和跨模块规则；
- **生成方案**选择一个内容标准，并为各模块保存运营规则、受控 Prompt、校验和执行限制；
- **生成流程**根据内容标准和模块依赖执行有限节点，不拥有审核或发布权限；
- **Revision / Release**继续承担人工编辑、审核、冻结、发布和历史追溯；
- **Client Experience DTO**是版本化的公开读取契约，不暴露内部模块存储、Prompt、Provider、Run、token 或费用。

这些是内部工程概念。运营界面默认使用“生成内容”“阅读与练习”“方案建议”“规则检查”等业务语言，模块版本、Schema、Tool、Run、Job 和 Provider 只进入必要的技术详情。

### 采用 `content-package.v2` 模块 Envelope

新 Run 输出为 `content-package.v2`。Package Envelope 包含：

```text
schemaVersion
contentStandardRef
modules[]
warnings[]
generationMetadata
```

每个模块使用统一 Envelope：

```text
moduleKey
moduleType
schemaVersion
position
payload
contentHash
```

- `moduleKey` 在一个 Revision 内稳定且唯一；
- `moduleType + schemaVersion` 必须来自代码注册表；
- `payload` 必须先通过对应的严格 Zod Schema，未知字段一律拒绝；
- `contentHash` 覆盖规范化模块内容；
- 模块通过稳定的 `senseKey`、`contextKey`、`questionKey` 和 `optionKey` 引用其他模块，不复制被引用实体；
- 任意 JSON、EAV `field_name/value`、数据库热更新 Schema 和由 LLM 临时发明模块均禁止。

`content-package.v1` 在迁移完成前只允许历史读取或显式兼容；新 Run 不再扩展或写入 v1。若干净重建确认没有需要保留的业务历史，可以直接废止 v1 业务读取，但归档文档和 migration 历史继续保留。

### 建立内容模块注册表

第一套模块化短训练至少注册：

```text
lexical.v1
pronunciation.v1
related-vocabulary.v1
anchor-reading.v1
practice-set.v1
deep-analysis.v1
morphology.v1
memory-strategy.v1
```

`grammar-breakdown.v1` 保留为后续能力，不在没有字段、校验、审核和 Client 契约时伪装成已实现模块。

每个模块定义独立提供：

- 严格 Zod Schema；
- 人类可读的能力描述与配置字段；
- 模块级确定性校验；
- 可选关系投影器；
- 依赖与稳定引用声明；
- 管理端审核 DTO 映射；
- Client DTO 映射只在正式 Client 契约实现时提供。

通用 Package、Revision、Run、Job 和 Release Service 只面向模块 Envelope 与注册接口，不按模块字段扩散中心化条件分支。

### 注册第一套内容标准 `short-training.v1`

`short-training.v1` 是第一套显式注册的内容标准，不沿用不存在的 `short-training.v0/v1` 历史。它要求：

```text
lexical.v1                 必须，恰好一个
pronunciation.v1           必须，恰好一个
related-vocabulary.v1      必须，恰好一个
anchor-reading.v1          必须，第一版恰好一个
practice-set.v1            必须，恰好一个且包含十道题
deep-analysis.v1           必须，恰好一个并覆盖全部题目
morphology.v1              可选，最多一个
memory-strategy.v1         可选，最多一个
```

标准级校验至少覆盖：

- 必须模块、模块数量和允许版本；
- 题目总数、题型分配和位置连续性；
- 词义、阅读、题目和选项稳定引用；
- 每道题唯一且可验证的答案；
- 中文题干、选项内容、逐项解析、证据和核心分析完整性；
- 最强迷惑项必须存在、属于对应题目且不能是正确项；
- 阅读证据能在引用语境中定位；
- 目标词、原创、版权、官方背书、提示注入和越权决策守卫；
- 方案启用的可选模块必须存在，未启用模块不得伪装为标准必需事实。

后续给短训练增加必须模块或改变强制规则时创建新的内容标准版本；新增模块自身的字段只升级模块版本，不机械升级无关模块或 Package Envelope。

### Scheme 按内容标准和模块配置版本化

Generation Scheme Version 原子保存：

- `contentStandardRef`；
- `moduleConfiguration`；
- 受控 Task/Repair Prompt 和不可变版本快照；
- 模块/标准校验策略；
- 固定评测策略；
- Provider 路由和执行限制。

模块配置只接受注册能力公开的业务字段。运营人员可以启停标准允许的可选模块，但不能创建未知字段、未知题型、未知模块或修改 System Policy。运行时冻结完整 Scheme Version、内容标准版本、模块版本、Prompt 和路由快照。

### 使用显式 Workflow Registry 编排模块生成

第一版仍使用普通 TypeScript、Provider Adapter、Zod 和 PostgreSQL Job，不引入 PocketFlow、LangGraph 或第二套持久化状态机。`short-training.v1` 工作流按依赖执行有限节点，例如：

```text
lexical
→ reading-assets
→ practice-set
→ deep-analysis
→ optional-modules
→ package/standard validation
→ Draft Revision
```

一个 Provider Call 可以生产一个或多个紧密相关模块，但每个模块必须独立通过注册 Schema。Workflow 节点、Stage、Call 和恢复事实必须可追溯；任一必须模块或跨模块校验失败时不保存部分 Draft。出现复杂可复用分支、人工暂停节点或显式 TypeScript 已难以观察的真实证据后，再按 ADR 0004/0011 评估工作流框架。

### 分离生成证据、Revision 内容与关系投影

PostgreSQL 采用三层职责：

1. `generated_content_packages` 保存 Provider 输出经 Worker 组装的不可变生成证据、版本、hash、警告和生成元数据；
2. `revision_content_modules` 保存人工可编辑、可审核、可发布的 Revision 模块内容，是正式内容事实；
3. 词义、例句、语境、题组、题目和选项等关系表是查询、约束、审核和 API 组装投影，可以由 Revision Modules 确定性重建。

模块写入、关系投影和 Draft Revision 创建必须在同一数据库事务完成。人工修改也必须经过模块 Service：更新模块、重新校验跨模块引用、更新 hash 并重建受影响投影，禁止页面或 Repository 单独修改 JSONB 或投影表。

Package 不再要求与人工编辑后的关系投影完全相等。原始生成证据不随人工编辑改变；修改 approved 内容仍创建新 Draft Revision。

### Client 读取使用版本化业务 DTO

正式 Client API 不直接返回内部模块数组或关系表行。读取链路为：

```text
Active Release
→ Release Item
→ approved Word Revision
→ Revision Modules / 关系投影
→ Experience Assembler
→ 版本化 Client DTO
```

Client 新内容随新版 Client 开发和发布，因此不建立可以渲染未知任意模块的通用 UI。新 Client DTO 可以使用新模块，但旧 DTO 和旧客户端兼容策略必须在正式 Release/API Shape 中确认。当前本 ADR 只固定服务端分层，不宣称 Release 或正式 Client 内容 API 已实现。

### 真实 LLM 只接入管理端 Chat Agent

本轮选择真实 Chat Agent + Mock 内容生成：

- 真实 LLM 只用于受保护管理端的方案自然语言理解、业务范围判断、已有事实提取、动态澄清、友好 Fallback 和受限 Tool Calling；
- 词条 lexical/reading/practice/analysis 内容继续由确定性 Mock Provider 生成，不据此宣称真实出题质量；
- 真实内容生成 Provider、Prompt Shape、固定评测、价格和预算继续作为后续独立验收范围；
- production 启用 Chat Provider 前仍必须完成供应商、模型、数据处理、密钥、限额和错误策略配置，不允许复用内容生成 Mock 开关伪装真实能力。

Chat Agent 每轮先形成受约束的意图结果，至少区分：

```text
scheme_design
word_production
word_refinement
capability_help
out_of_scope
unsafe_request
unclear
```

它可以保留有效事实、标记不支持或越权部分，并只对缺失、冲突或低置信度事实提问；不展示或保存隐藏推理过程。

澄清不是把固定表单搬进 Chat。对于运营人员不熟悉的字段，Agent 必须先说明该字段对生成结果的实际影响，并在当前 Schema 字段白名单内给出可采用的候选值。候选建议与已确认 facts 分离：模型提出建议不等于运营人员确认；运营人员可以采用、修改或继续追问，Agent 后续 Turn 只携带当前待确认字段、已确认事实和公开建议，不能借追问扩展 Schema 或切换成通用聊天。新建议会替代旧建议，最终仍由结构化确认和完整 Proposal Approval 建立业务事实。

### 提供确定性 Fallback

至少支持：

```text
OUT_OF_SCOPE
UNSUPPORTED_CAPABILITY
PERMISSION_DENIED
AMBIGUOUS_REQUEST
VALIDATION_FAILED
TOOL_UNAVAILABLE
PROVIDER_UNAVAILABLE
```

- 完全无关输入只返回友好能力说明，不调用工具、不创建 Proposal；
- 相关但未注册的模块或题型明确说明当前不支持，并提供注册能力中的可行替代；
- 混合输入保留有效业务事实，拒绝越权或不支持部分；
- Provider、Tool 或流中断不产生半完成 Proposal 或虚假成功，用户原始消息保持可恢复；
- 模型不可用时使用确定性中文模板，不能依赖模型自行完成安全兜底。

### Tool Call 只读取、校验和创建 Proposal

方案设计第一版工具白名单为：

```text
get_content_standard
list_content_capabilities
get_scheme_context
validate_scheme_draft
create_scheme_proposal
```

批量生产和单词精修继续拥有独立、不可互换的模式级白名单。Tool 输入、输出和持久化结果均通过严格 Zod Schema，并由服务器重新检查模式、目标、RBAC 和版本。每轮 Tool Call 有固定上限，禁止无限循环。

Agent 不拥有批准 Revision、激活 Scheme、发布 Release、任意 SQL、Shell、文件、Web、密钥或权限工具。`create_*_proposal` 只创建待确认 Proposal；真正写入 Scheme Draft、Batch 或 Revision Instruction 仍由运营人员点击 Approval Card 后，领域 Service 以 `proposalId + expectedTargetVersion` 重新校验并执行。

### 使用一次干净的业务数据重建

沿用 ADR 0010 已接受的数据授权：保留 Better Auth 管理员账号和必要身份凭证，清空内容、生成、审核、任务与相关业务审计数据。实现使用显式清单和硬保护的一次重建，不继续在错误 v1 模型上堆叠大量修补性 `ALTER`。真实 PostgreSQL 必须验证：

- 保留表未被删除或清空；
- 管理员仍可登录；
- 非管理员业务数据按清单清空；
- 新 Schema 可从授权基线迁移；
- `revision_content_modules` 与投影事务一致；
- migration、reset guard、集成测试和 `db:check` 通过。

## 后果

- 历史 `lexical-output.v1`、`exercise-output.v1` 只作为当前 Mock 节点内部输出，随后被编译为 v2 模块；固定 `content-package.v1`、固定 Scheme 问题集和投影完全相等检查已从新 Run 主链替换，不再作为新能力扩展点；
- Run、Job、Stage、Provider Call、Batch、Selection Snapshot、Conversation、Message、Proposal、Approval、审计、RBAC、Worker 锁/重试/取消和 Draft/Review 生命周期继续复用；
- 新增仅用于审核/展示的可选模块通常只增加模块 Schema、生成/校验实现、审核组件和新版 Client DTO，不修改通用生命周期或核心关系表；需要全局查询、外键、判分或独立生命周期的新事实仍可以增加选择性投影或正式领域表；
- 模块化不是任意 JSON。新增能力仍需要代码评审、Schema、测试、审核展示和 Client 配合；低耦合意味着改动局部化，而不是零代码；
- 长期备考计划如果只是另一套内容生产标准，可以注册新标准和 Workflow；如果包含排期、任务分配、掌握度和进度，它属于独立 Learning Plan 领域，只引用已发布内容，不进入单词 Revision；
- 已实现基线包括：严格模块注册表、`short-training.v1`、`short-training-workflow.v1`、`content-package.v2`、生成 Package/模块/关系投影同事务落库、方案 Chat Provider Adapter、动态澄清、确定性 Fallback、有限 Tool Loop 与显式 Proposal 审批。
- 当前词条内容 Provider 仍为 Mock，`content-package.v2` 由现有两阶段 Mock 输出编译为六个必需模块；真实内容生成质量、Release、正式 Client DTO 与人工编辑后的通用模块反向投影仍未完成，不得借本 ADR 宣称已上线。
