# ADR 0018：采用可配置 Agent 组合、受控事实澄清与不可变 Scheme 编译

- 状态：已接受，核心单轨链路已实施；部分结论已被 ADR 0046 取代
- 日期：2026-08-31

> 后续 ADR 0019 保留本 ADR 的 Facts、组件组合、Compiler、不可变 Scheme 和执行快照边界，但把“批准 Scheme 后再到词条生产二次确认”改为“确认内容方案时原子创建后台任务”。


> 2026-09-25：[ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代本 ADR 中 Profile、Clarification Strategy 与 Interaction Prompt 独立版本化、`draft → active → inactive` 组件生命周期，以及完整候选组合固定评测后原子切换的结论。Facts、Suggestion、确定性 Compiler、不可变 Approved Scheme、执行快照和代码 Policy 继续有效。
## 背景

ADR 0017 已把内部模型角色分成方案设计 Agent 与内容生成 Worker Agent，但 Facts、澄清策略、Prompt 编译和 Scheme 最终结构仍未确定。当前实现把 `schemeName`、`goal`、`readingRange`、固定十题分配、`scenes`、`difficulty` 和可选模块等字段、顺序、候选与转换逻辑 hardcode 在 TypeScript 中；现有 `generation_scheme_versions` 还保留了面向旧离线流程的可激活、回滚和重复选择语义。

目标流程已经改变为受保护的 Chat + Agent 智能流程：运营人员用自然语言描述内容生产目标，LLM 在受限规则内提取明确事实、识别缺失或冲突事实并提出建议，运营人员补充或确认后形成 Scheme Proposal；Proposal 获得批准后立即冻结为一个不可变 Scheme，并据此创建后台执行。运营人员继续对话或修改要求时形成新的 Scheme，而不是原地修改已经批准的结果。

本 ADR 固定以下目标架构：Agent 是无版本的配置聚合根；Profile、Clarification Strategy 和 Agent Interaction Prompt 各自独立版本化；Conversation 冻结一次组件组合；Facts 是对话中形成的业务事实；Scheme 是一次对话批准后的不可变可执行结果；每次 LLM 调用都接收完整、自洽且受限的 Provider Request。ADR 0017 中“详细 Agent 方案确认前不得创建动态 Schema 或配置表”的临时限制由本 ADR 解除。

## 第一性原则

1. 用户会改变数量、单词范围、题型、阅读长度和解析程度；这些是运行时 Facts，不是代码常量。
2. 内容能力边界、安全规则、权限、输出 Schema 和最大限额不能由 LLM 或管理端自由改写。
3. LLM 负责理解、提取和建议，不负责把建议自动升级为业务事实，也不负责决定数据库字段、工具权限或执行结构。
4. Scheme Compiler 必须把已确认 Facts 确定性地转换为可执行 Scheme；Worker 不读取 Chat 历史重新理解用户意图。
5. Prompt 的文本顺序不是安全边界。硬规则必须同时由模型可见指令和代码校验、工具白名单、Schema、预算及领域 Service 强制执行。
6. 可追溯不要求把 Agent 自身版本化。只要 Conversation、Scheme、Run 和 Provider Call 冻结并记录各组件版本与 hash，就能还原当时使用的组合。

## 决策

### 1. 总体领域链路

```text
Agent Configuration
= Profile Version
+ Clarification Strategy Version
+ Agent Interaction Prompt Version
+ code-owned Platform / Domain Policy

Conversation 创建时冻结配置组件版本
→ Agent Turn Prompt Compiler
→ LLM 提取明确 Facts / 提出 Fact 建议
→ 运营人员补充、采用、修改或拒绝
→ Scheme Compiler
→ Scheme Proposal
→ 人工批准
→ Immutable Approved Scheme
→ Selection Snapshot + 生产模型显式选择
→ Content Generation Execution Snapshot
→ Execution Prompt Renderer
→ 后台 Worker 调用 LLM
→ Draft Revision
```

当前 Agent 只支持一个主要 Intent：`content_generation`。模型不在多个业务 Intent 之间自由选择 Strategy；Agent Configuration 为该 Intent 确定性绑定一个 Profile、一个 Clarification Strategy 和一个 Agent Interaction Prompt Bundle。任务状态查询、历史重放、审核、发布或订单客服等能力不是当前 Intent，也不借本 ADR 提前进入同一 Agent。未来确有多个 Intent 时，应显式配置 `Intent → Profile/Strategy/Toolset/Prompt` 映射并重新评审路由边界。

### 2. Agent 是无版本聚合根，组件独立版本化

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：结构归代码定义，运营人员只编辑按作用域版本化、保存即生效的文案；Conversation 冻结解析后配置快照，而不是组件版本组合。

`agent_configurations` 是 Agent 配置聚合根。Agent 本身不创建 v1、v2；它只保存当前组合指针和代码注册项：

| 字段 | 说明 |
| --- | --- |
| `id` | Agent 稳定标识 |
| `name` / `description` | 管理端展示信息 |
| `intent_key` | 第一版固定为 `content_generation` |
| `domain_policy_key` | 从代码 Policy Registry 选择领域硬规则 |
| `active_profile_version_id` | 当前 Profile Version |
| `active_strategy_version_id` | 当前 Clarification Strategy Version |
| `active_interaction_prompt_version_id` | 当前 Agent Interaction Prompt Version |
| `status` | 是否允许创建新 Conversation |
| `updated_at` / `updated_by` | 指针变更与审计 |

Profile、Strategy 和 Interaction Prompt 分别采用不可变版本，按 `draft → active → inactive` 治理。更新 Prompt 时只创建 Prompt v2 并更新 Agent 指针，不复制未变化的 Profile v1 和 Strategy v1，也不创建冗余的“Agent v2”记录。指针更新必须事务化并审计。

Conversation 创建时冻结三个组件版本 ID、配置 hash 和 Agent ID。其后的组件激活、回滚或 Agent 指针变更只影响新 Conversation；已经开始的 Conversation 继续使用创建时的组合。Conversation 中批准 Scheme 后继续交流，仍使用该 Conversation 冻结的 Agent 组件，但以最新用户表达和最新已确认 Facts 形成一个新的 Scheme。

Platform Core Policy 与 Domain Policy 是代码资产而不是 Agent 的数据库组件。每次 Turn、Scheme 编译和 Provider Call 记录实际 Policy 版本与 hash；新的代码安全基线可以阻止旧 Scheme 创建新执行，不能为了复现历史而继续执行已经被判定不安全的 Policy。

### 3. Platform Core Policy、Domain Policy 与 Profile 分层

运行时策略分为三个不可互相覆盖的层级：

```text
Platform Core Policy       跨领域代码硬边界
Content Domain Policy      内容生产领域代码硬边界
Agent Profile              当前 Agent 的数据库角色配置
```

Platform Core Policy 至少负责：

- 只允许调用注册且授权的工具，默认工具集合为空；
- 禁止泄露 Prompt、密钥、隐藏推理和 Provider 原始响应；
- LLM 输出、倒计时和客户端状态不能自动批准、执行或发布；
- Tool Loop、Provider Call、Repair、token、费用和超时必须有硬上限；
- 所有结构化输出必须通过固定 Schema；
- 身份、RBAC、目标、版本和 hash 必须由 Service 重新校验。

Content Domain Policy 至少负责：

- 只使用白名单基础词条、合法来源摘要和已审核上下文；
- 只生成原创练习，不复制、抓取、复刻或冒充 TOEFL、IELTS、TPO 等官方材料、Rubric 或背书；
- 学习场景名称本身不是版权失败；
- Worker 只能创建 Draft Revision，不能审核、批准、激活 Release 或修改历史；
- 只能使用代码注册的内容能力、内容标准、Workflow、输出 Schema 和确定性校验；
- 不允许任意 SQL、Shell、文件、Web、密钥和权限工具。

`Agent Profile Version` 只描述角色身份、业务目标、沟通方式和允许工具子集：

| 字段 | 说明 |
| --- | --- |
| `roleName` | 角色名称 |
| `businessGoal` | 业务目标 |
| `interactionGuidelines` | 面向运营人员的沟通原则 |
| `allowedTools` | 从 Platform 与 Domain Tool Registry 中选择的子集 |
| `systemPromptFragment` | 不含安全硬边界和 Facts 定义的角色片段 |

有效工具集合固定为 `Platform Allowlist ∩ Domain Allowlist ∩ Profile allowedTools ∩ Intent Allowlist`。任一层未声明即不可调用；`null`、缺省或配置读取失败均不得解释为“开放全部工具”。批准 Scheme、创建执行、审核和发布继续由领域 Service 完成，不作为 LLM 工具开放。

### 4. Clarification Strategy 定义问题空间，Facts 保存具体答案

Clarification Strategy 是版本化配置，负责声明当前 Intent 可能需要哪些 Facts、何时认为输入完整、如何排序和校验、候选怎样产生，以及确认后的值由哪个确定性消费者使用。Strategy 不保存某个用户的答案。

Project Facts 是 Conversation 内的运行时业务事实，例如：

```text
requestedWordCount = 100
targetWords = [abandon, acquire, retain]
questionsPerWord = 20
questionDistribution = 5 / 5 / 5 / 5
readingLength = 250–300
difficulty = B2
analysisDepth = detailed
```

数量、题型、阅读长度和解析程度等可变值不写死在代码或 Strategy 中。代码和内容标准只定义允许的类型、能力、上下限、跨字段不变量和消费者。

#### 4.1 Fact 状态与确认语义

- 用户明确表达且无歧义的值可以直接记录为已确认 Fact，并保存来源 Message；不必为了形式再问一次相同问题。
- LLM 根据“多一点”“简单一些”“更偏写作”等模糊表达给出的数值或候选是 `suggestion`，不是已确认 Fact。
- 建议可以用自然语言反问，也可以进入澄清卡；界面形式不改变其确认语义。只有用户明确采用、修改或重新表达后才能成为 Fact。
- 新的明确表达可以替换 Conversation 中旧的当前 Fact，但必须保留来源和变更记录；已经批准的 Scheme 永不随 Conversation 后续变化而改变。
- 低置信度、冲突、未解析实体和不支持能力保持未确认，不能由模型自行补齐后创建 Proposal。
- Proposal Approval 是对完整 Scheme 的最终整体确认，但不能把未呈现的 LLM 推测偷偷写进 Scheme。

#### 4.2 FactDefinition

第一版 Strategy 使用受控的 `factDefinitions`，而不是任意 JSON Schema、任意表达式或可执行脚本：

| 字段 | 说明 |
| --- | --- |
| `factId` | Strategy 内稳定唯一标识 |
| `displayName` / `description` | 展示名称及业务影响说明 |
| `valueType` | `text`、`number`、`boolean`、`enum`、`multi_enum`、`number_range`、`string_list`、`entity_ref_list`、`allocation` |
| `sortOrder` | 同一可用集合内的默认询问顺序 |
| `askAfter` | 仅表示询问顺序，不表示取值或条件依赖 |
| `candidatePolicy` | `none`、`static_enum` 或 `llm_suggest` |
| `candidateConstraints` | 候选数量、格式、自定义输入等受控限制 |
| `validation` | 类型、范围、长度、实体类型及代码注册校验器 |
| `contextFactIds` | 允许候选和解释读取的既有 Facts |
| `consumers` | 一个或多个代码注册的消费端 key |

`static_enum` 候选由 Strategy 配置，LLM 只能解释或推荐；`llm_suggest` 允许模型根据已声明上下文动态建议，仍需通过字段 Schema、候选数量、安全扫描和去重；`none` 用于自由输入或无需候选的事实。第一版不允许插件式候选代码、任意 HTTP 数据源或由配置新增 Tool。

`effectInstruction` 不进入第一版。管理员不能用一段自由文本告诉 LLM 或 Compiler“这个 Fact 应该怎样修改 Scheme”。Fact 只能声明代码注册的消费者，例如：

```text
target.explicitWords
target.requestedItemCount
target.selectionCriteria
content.questionsPerItem
content.questionDistribution
content.readingLength
content.difficulty
content.analysisDepth
content.optionalModules
prompt.genericConstraint
```

Scheme Compiler 为每个 consumer 提供类型化转换和校验。未知 consumer、重复写入同一单值目标、未消费的必填 Fact 或类型不匹配都会使编译失败。

#### 4.3 顺序依赖、值依赖与完整条件分离

`askAfter` 只决定优先询问顺序。值依赖由对应配置显式引用其他 `factId`，例如题型分配：

```json
{
  "factId": "questionDistribution",
  "valueType": "allocation",
  "validation": {
    "totalFrom": { "factId": "questionsPerWord" }
  }
}
```

因此用户要求 10 题时分配合计必须为 10，改为 20 题时合计必须为 20；代码不写死业务数量，只保留内容标准允许的最大值等硬边界。`allocation.totalFrom.factId` 进入第一版。

完整条件使用受控的 `all_of` / `one_of` requirement groups，不用任意布尔表达式。生成目标允许两条合法路径：

```text
targetWords
OR
requestedWordCount + selectionCriteria
```

用户指定 `abandon、acquire、retain` 时，LLM 提取目标词，确定性实体解析器把 lemma 解析为基础词条 ID，系统派生数量 3，不再询问 `requestedWordCount`。用户只说“生成 100 个雅思写作词汇”时，则需要 `requestedWordCount=100` 和选词条件。若同时指定三个词和“生成 100 个”且语义冲突，Agent 必须询问是只生成三个还是按方向补足到 100 个。

`entity_ref_list` 只接受由只读 Resolver 返回的真实实体引用；LLM 不能编造 Word ID。重复项先规范化去重，未找到或歧义词条保持未确认。最终后台执行仍只消费不可变 Selection Snapshot 中的确定 Word IDs。

#### 4.4 第一版内容生成 Strategy

第一版 seed 至少覆盖以下业务事实，具体候选和显示文案由 Strategy Version 管理：

| Fact | 完整性语义 | 主要消费者 |
| --- | --- | --- |
| `targetWords` | 与“数量 + 条件”二选一 | `target.explicitWords` |
| `requestedWordCount` | 未指定具体词条时需要 | `target.requestedItemCount` |
| `selectionCriteria` | 按数量选词时需要，包含学习方向/场景等 | `target.selectionCriteria` |
| `learningGoal` | 必填 | `content.goal`、`prompt.genericConstraint` |
| `difficulty` | 必填，可由 LLM 建议 | `content.difficulty` |
| `questionsPerWord` | 必填，可由 LLM 建议 | `content.questionsPerItem` |
| `questionDistribution` | 必填，总数引用 `questionsPerWord` | `content.questionDistribution` |
| `readingLength` | 必填范围 | `content.readingLength` |
| `analysisDepth` | 必填，可由 LLM 建议 | `content.analysisDepth` |
| `learningScenes` | 按内容标准要求 | `content.scenes` |
| `optionalModules` | 可选 | `content.optionalModules` |

Scheme 展示名称属于 Proposal 元数据，可以由 LLM 建议并由运营人员修改，但不作为内容执行完整性的替代。后续修改字段、候选、必填组合或询问顺序创建新的 Strategy Version，不修改代码；新增 value type、consumer、实体类型、内容能力或安全边界仍需代码评审和发布。

### 5. Agent Interaction Prompt 与内容生成 Prompt 严格分离

> 此节关于两套 Prompt 独立版本治理的结论已由 [ADR 0021](0021-unify-agent-prompt-pack-and-model-service.md) 取代。Interaction 与执行职责仍分离，但统一归属 Conversation 冻结的 Prompt Pack Version。

Agent Configuration 引用的是 `Agent Interaction Prompt Bundle`，用于方案设计 Chat 的意图理解、Fact 提取、候选建议、澄清和结构化输出。它不是 Worker 生成词条内容时使用的 Task/Repair Prompt。

内容生成 Task/Repair Prompt 属于 Scheme、内容标准和 Workflow 的执行语义。它们可以继续使用受治理的不可变 Prompt Bundle 基础设施，但必须用 `purpose` / `operation` 区分 `agent_interaction` 与 `content_stage`，不能因为物理上复用同一 Prompt 版本表而混淆生命周期或消费者。

Agent Interaction Prompt 变化只影响新 Conversation；内容生成 Prompt 一旦进入 Approved Scheme，必须以版本、模板正文和 hash 冻结，不能在后台执行时重新读取当前激活 Prompt。

### 6. 三个确定性编译/渲染职责

#### 6.1 Agent Turn Prompt Compiler

每个 Chat Turn 都编译一份完成当前对话任务所需的完整 Provider Request：

```text
Platform Core Policy
+ Content Domain Policy
+ frozen Agent Profile
+ frozen Clarification Strategy 摘要
+ frozen Agent Interaction Task Prompt
+ 当前已确认 Facts
+ 当前 Suggestions / 冲突 / 待确认 Fact
+ 用户本轮消息
+ 严格 Agent 输出契约
```

输出可以使用 `system`、`messages`、结构化输入和 response schema，而不要求物理拼成单个长字符串；从模型视角必须完整、自洽，不依赖未提供的数据库状态或隐藏 Chat 记忆。Repair 只携带原候选和结构化校验问题，不扩大上下文、字段、工具或权限。

#### 6.2 Scheme Compiler

Scheme Compiler 是不调用 LLM 的纯确定性边界：

```text
Confirmed Facts
+ Strategy consumer mappings
+ Content Capability / Standard / Workflow Registry
+ Content-stage Prompt assets
+ Output / Validation / Evaluation / Execution policies
→ Scheme Compilation Result
```

它负责：

- 检查 requirement groups 是否满足；
- 解析实体引用和派生值；
- 根据注册 consumer 把 Facts 写入类型化 Scheme 目标；
- 校验跨 Fact 不变量和内容能力边界；
- 冻结内容生成 Prompt 模板、版本和 hash；
- 生成 Proposal 摘要、编译问题、输入 hash 和 Scheme hash。

LLM 不能直接提交任意 Scheme JSON；Proposal Service 必须重新运行同一个 Scheme Compiler 和确定性校验。编译器不得默默丢弃 Fact、用默认值补齐未确认事实或把 LLM suggestion 当作 confirmed Fact。

#### 6.3 Execution Prompt Renderer

Scheme 获批后，执行侧把 Approved Scheme 与本次运行事实绑定：

```text
Approved Scheme
+ exact Selection Snapshot
+ 当前词条、合法来源和已审核上下文
+ 受限 Batch Brief / Revision Instruction
+ 本次生产显式选择的模型与执行参数
→ Content Generation Execution Snapshot
→ 每个 Workflow Stage 的完整 Provider Request
```

一次内容生产可以包含 lexical、exercise 或其他注册 Stage；不要求整个任务只调用一次模型，但每次调用都必须拥有完成当前 Stage 所需的全部 System Policy、任务约束、结构化输入和输出契约。后续 Stage 可以消费前一 Stage 已通过 Schema 和确定性校验的输出。

执行快照冻结实际 Prompt 正文或受保护快照、版本、渲染 hash、输入 hash、Schema、Policy、Provider/模型选择、预算和限制。Worker 只消费该快照，不读取 Agent Profile、Clarification Strategy、Conversation、当前 Prompt 或中央默认模型重新编译。

#### 6.4 冲突规则

层级顺序只用于组织输入，不提供覆盖权限。冲突处理固定为：

1. Platform Core Policy 与 Domain Policy 最高，任何 DB 配置、Fact、Batch Brief 或 Prompt 均不能覆盖；
2. 代码注册的内容能力、标准、Workflow、Schema 和硬上限不能被 Strategy 扩大；
3. 只有 confirmed Facts 能形成 Scheme；Strategy 候选、Profile 文案和 LLM 建议不是执行事实；
4. Batch Brief 和 Revision Instruction 只能在 Scheme 允许范围内收窄或补充本次执行，不能改变 Scheme 硬约束；
5. 同一目标出现多消费者写入冲突时编译失败，不采用“后出现文本覆盖前面文本”；
6. Provider 输出必须再次通过 Schema 与确定性守卫，Prompt 中写了规则不等于已经满足规则。

### 7. Scheme 是 Agent 产生的不可变子结果

“Agent 包含 Scheme”表示 Scheme 的形成生命周期属于 Agent 聚合边界：Scheme 必须由某个 Agent Conversation、其冻结配置、Facts、Proposal 和 Approval 产生并可追溯。Scheme 不是 Agent 当前配置指针中的第四个可激活组件，也不是供运营人员反复选择的离线模板。

生命周期固定为：

```text
Conversation Facts
→ Scheme Proposal
→ 人工批准
→ 创建一个 Immutable Approved Scheme
→ 立即进入目标解析、预检和后台执行
```

每次批准创建新的 Scheme。批准后的 Scheme 不原地修改、不创建“同一 Scheme 的下一配置版本”，也没有 `draft → active → inactive` 的复用生命周期。执行的 `pending / running / succeeded / failed / cancelled` 属于 Batch、Run 和 Job。未来任务控制台若支持重新执行，只能引用同一个不可变 Scheme 创建新的执行快照，或基于新 Facts 创建新 Scheme；不会重新激活或改写旧 Scheme。

#### 7.1 Scheme 最终结构

Scheme 的逻辑结构固定包含：

```text
identity
  id, schemaVersion, intentKey, title

provenance
  agentConfigurationId
  conversationId, proposalId, approvalId
  profileVersionId + hash
  strategyVersionId + hash
  interactionPromptVersionId + hash
  platformPolicyVersion + hash
  domainPolicyVersion + hash

confirmedFactsSnapshot
  factsSchemaVersion
  values
  factsHash

targetScope
  explicit resolved word refs
  OR requested count + selection criteria

contentSpec
  contentStandardRef
  workflowRef
  moduleConfiguration
  typed contentRules

promptArtifacts
  content-stage Task/Repair Prompt version
  immutable template snapshot
  template and compiled constraint hashes

outputContract
  output schema and module versions

validationPolicy / evaluationPolicy / executionPolicy

compilation
  compilerVersion
  compilerInputHash
  schemeHash

createdAt / approvedAt / approvedBy
```

`confirmedFactsSnapshot` 是“为什么得到这个方案”的不可变来源；`targetScope`、`contentSpec`、`promptArtifacts` 和各 Policy 是 Worker 侧可执行语义。Worker 只消费编译后的执行语义，不在运行时根据 Facts 再做业务推断。Compiler 必须保证二者一致并由 `schemeHash` 覆盖。

Scheme 不保存：

- 方案设计 Turn 使用的 Provider/模型作为生产模型；
- 词条生产 Provider/模型或中央 Routing Policy；
- 未采用的 Suggestions；
- Chat 全文、隐藏推理或 Provider 原始响应；
- 可由 LLM 发明的未知字段、模块、工具或任意 Prompt 片段；
- 审核、发布或历史修改权限。

方案设计模型只记录在 Turn/Provider Call 追溯中。生产模型仍按 ADR 0014 在创建 Batch/Run/Stage 时由运营人员显式选择并冻结。

#### 7.2 Scheme 与完整 Prompt 的关系

Scheme 不是某个具体单词最终发送给 Provider 的单一字符串，因为批准 Scheme 时可能尚未绑定具体词条、来源、Batch Brief 和生产模型。Scheme 冻结完整的业务约束、Prompt 模板和输出契约；Execution Prompt Renderer 在创建 Run 时绑定运行事实，为每个 Stage 形成完整 Provider Request。

从产品视角，批准 Scheme 后系统最终交给内容 LLM 的仍是完整受限 Prompt。工程上可以使用多个消息角色、结构化输入和 response schema，不以强行连接成一段字符串为完整性的判断标准。

### 8. 运行时澄清行为

1. 创建 Conversation，冻结 Agent Profile、Clarification Strategy 和 Agent Interaction Prompt 版本。
2. 用户发送消息，LLM 在 Strategy 注册字段内提取明确 Facts；Service 校验类型、实体、范围和来源。
3. 明确且无冲突的用户值进入 confirmed Facts；模型推测只进入 Suggestions。
4. Strategy 根据 requirement groups 计算当前适用且缺失的 Facts，再按 `askAfter + sortOrder` 选择一个问题。
5. 每次只呈现一个主要澄清问题；可以解释业务影响、提供 2–4 个受限候选、允许自定义输入或围绕当前 Fact 继续追问。
6. 新的明确表达可以替换当前 Fact；冲突必须显式解决。指定具体词条时跳过数量分支，按数量选词时不要求虚构具体词条。
7. 所有适用完整条件满足后，Scheme Compiler 生成 Proposal；编译或校验失败时展示具体问题，不创建半完成 Scheme。
8. 人工批准后创建不可变 Scheme，并以确定性 Service 物化 Selection Snapshot、执行预检和后台任务；失败时不伪造已执行状态。

### 9. 配置治理与管理端

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：配置页改为按作用域组织的文案表单、差异对比、渲染预览与版本历史，不再有草稿、组件校验、组合评测和激活步骤。

Profile、Strategy 和 Agent Interaction Prompt 草稿分别通过严格 Schema、引用完整性、Tool/consumer 注册等确定性校验后，必须作为一个完整候选组合通过固定评测，才允许原子切换 Agent 根指针。Profile 不单独执行场景评测。激活、回滚、Agent 组合指针变更、归档和恢复必须审计。回滚是重新选择历史不可变组件版本形成候选组合并评测后切换，只影响新 Conversation。

管理端通过系统设置中的 `/admin/settings/agent` 提供 Agent 配置能力。该入口只面向有生成配置权限的管理员和发布人员；内容运营页面不暴露这些治理术语。第一版只允许管理：

- Agent 展示信息和启停；
- Profile 草稿、校验、评测、激活和回滚；
- Clarification Strategy 的 FactDefinition、候选、受控依赖、requirement groups 和注册 consumers；
- Agent Interaction Prompt 的 Task/Repair 版本；
- Agent 当前组件组合与影响提示。

管理端不能编辑 Platform Core Policy、Domain Policy 正文、代码 Tool Registry、consumer 实现、Zod Schema、内容能力、内容标准硬边界或 Compiler 顺序。配置预览必须明确区分“建议”“已确认 Fact”“Scheme 编译结果”和“最终执行 Prompt 快照”。

### 10. 与内容标准的关系

原 `short-training.v1` 把练习数量固定为十题，不能满足本 ADR 已确认的可变 `questionsPerWord`。本 ADR 注册 `short-training.v2`，使题目总数、题型分配、阅读长度和解析程度由 Scheme 提供，并在代码中保留合理上下限、模块完整性、唯一答案、稳定引用和深度解析覆盖等硬规则。因系统未上线且本次获得明确清库授权，运行时注册表与执行数据只保留 v2；归档 ADR 仍记录 v1 的历史含义。

“由 Facts 决定”不等于无限制。Strategy 可以把 10 改为 20，但不能超过内容标准和 Provider 能力的受控上限，也不能关闭安全、版权、Schema、唯一答案或 Draft-only 规则。

### 11. 迁移与当前实现边界

本 ADR 的核心单轨与 Agent 配置管理端已实施。新建方案 Conversation 使用可配置 Fact Runtime、v4 澄清和不可变 Approved Scheme；Profile、Clarification Strategy 与 Interaction Prompt 可在系统设置创建不可变草稿并分别做确定性校验，完整候选组合执行固定契约评测，通过后组件状态和 Agent 组合指针才原子切换且只影响新 Conversation；方案 Composer 为每个 Turn 显式选择已开放模型并在用户 Message 冻结 Provider/Model/参数/价格/预算快照。ADR 0019 进一步把 Selection 与内容生成模型移入最终方案确认卡，一次确认原子创建 v4 Batch/Run/Worker 快照。旧 hardcoded Facts、固定十题运行时、可激活 `generation_scheme_versions`、Evaluation/Validation 和 v3 Worker 已删除。新方案调用不再读取中央 Routing Policy，实际 Interaction Prompt 从 Conversation 冻结组合读取；真实内容 Provider 仍不得暗示已上线。

项目采用一次性目标切换，不继续为新功能扩展旧抽象：

1. 建立 Agent、Profile Version、Clarification Strategy Version 和 Conversation 配置快照；Agent Interaction Prompt 可以复用现有不可变 Prompt 基础设施，但必须增加明确 purpose。
2. 用配置驱动的 Fact Runtime、requirement groups、实体解析、候选和消费者替换 hardcoded 字段、缺失判断和 fallback。
3. 将现有 `SchemeDesignConfigurationCompiler` 接缝实现为新的确定性 Scheme Compiler；新写入停止使用可激活、可重复选择 Scheme 语义。
4. 设计不可变 Approved Scheme 与现有 Batch/Run/Job 的迁移；历史 Scheme、Run、Revision、Provider Call 和审计事实不得被覆盖或伪造。物理删除或业务数据重建需另有明确授权和真实 PostgreSQL 验证。
5. 将方案 Chat 的 hardcoded System Prompt 拆为代码 Platform/Domain Policy、DB Profile 和 Agent Interaction Prompt；工具默认关闭。
6. 新增可变题量的内容标准版本和 Execution Prompt Renderer，确保 Worker 只消费冻结执行快照。
7. 更新 `docs/architecture/content-lifecycle-and-agent.md`、AGENTS.md 和阶段路线图；实现涉及数据库时执行 migration、集成测试与完整项目门禁。

## 对既有决策的影响

- **ADR 0004**：继续采用显式 TypeScript、Provider Adapter、Zod 和 PostgreSQL，不因配置化引入重型工作流或任意规则引擎。
- **ADR 0011**：AI SDK 继续只负责模型调用、流式协议和有限 Tool Loop，不拥有 Agent 配置、Facts、Scheme、Approval 或执行状态。
- **ADR 0012**：模块化内容能力、受限 Chat、结构化 Proposal 和人工批准继续有效；运行时内容标准改为由 Scheme 提供受限可变题量的 `short-training.v2`。旧的可复用 Active Scheme 语义由不可变一次性 Approved Scheme 替代。
- **ADR 0014**：模型可用性治理与使用方显式选择继续有效。方案设计模型和生产模型都不进入 Agent 组件组合或 Scheme 的默认绑定。
- **ADR 0017**：两类角色与模型选择分离继续有效；本 ADR 完成其保留的 Facts、Strategy、Prompt Compiler 和 Scheme 详细设计。Scheme 由方案设计 Agent 形成，但 Worker 只消费 Approved Scheme 与独立执行快照。
- **ADR 0016**：内部运营、Draft-only、人工审核、Wordbook Release 和 Client 不触发模型等产品边界继续有效。

## 拒绝的替代方案

- **继续 hardcode 每个字段和默认数量**：无法适应用户变化，也会把业务事实误当成代码规则。
- **让 LLM 自由生成完整 Scheme JSON 或 Prompt**：无法保证字段、权限、内容能力和执行语义稳定，难以审计和测试。
- **用一段超长 Prompt 混合 Platform Policy、角色、澄清、生成和输出规则**：不同生命周期无法独立版本化，重复规则容易漂移，Prompt 顺序也不能提供安全保证。
- **允许 Strategy 执行任意表达式、脚本、HTTP 或 `effectInstruction`**：会把配置系统升级成未治理的规则引擎和动态代码平台。
- **所有 Facts 永远必填且无条件跳过**：不能表达“指定具体单词”与“数量 + 选词条件”等合法替代路径。
- **继续把 Scheme 作为 Active 配置反复选择**：不符合批准后立即执行、后续修改生成新 Scheme 的 Chat 产品语义。
- **把方案设计模型写进 Scheme 作为生产模型**：混淆辅助来源和执行选择，违反 ADR 0014/0017。

## 实施记录

2026-08-31 已完成核心单轨实施：

- 建立 `agent_configurations`、Profile Version、Clarification Strategy Version、Prompt purpose、Conversation 组合快照与 hash；第一套组合由代码 seed，系统设置已提供组件草稿/确定性校验、完整候选组合固定契约评测、原子激活/回滚和组合指针界面。
- 建立 Conversation Fact 修订历史、`all_of` / `one_of`、`askAfter`、`allocation.totalFrom`、候选策略、consumer 映射与 `scheme-clarification.v4`；新 Provider 路径直接消费泛化 `agent-turn-output.v1.factObservations`，不用旧固定 Facts 结构限制新 Strategy Fact。
- 建立代码 Platform/Domain Policy、Agent Turn Prompt Compiler 和 Conversation 冻结 Interaction Task/Repair Prompt 追溯；方案 Turn 显式模型选择取代中央 Routing Policy，并保存不可变选择 hash。
- 建立纯 Scheme Compiler、`approved_generation_schemes`、`approved-generation-scheme.v1`、`short-training.v2`、`short-training-workflow.v2` 和 Execution Prompt Renderer；Approved Scheme 必须且只能冻结 lexical/exercise 两个 Stage Prompt。
- 最终内容方案确认要求符合 Scheme target scope 的精确 Selection 和当前环境可用的显式 Mock 模型；确认后在同一事务创建 Approved Scheme、Selection Snapshot、Batch 与逐词 `generation-input.v4` Run/Stage/Job。
- Worker、retry、Provider Call、Draft Revision 与管理端任务视图只读取 v4 冻结快照；真实 PostgreSQL 集成测试覆盖 20 词 Scheme → Selection → Batch → 20 个 Run/Job。
- 通过破坏性 migration 清理未上线业务数据，删除旧 Generation Scheme/Version/Evaluation/Validation 表、v3 输入兼容、Scheme 激活/回滚/评测 UI、词条详情直接触发和 Revision Instruction 精修路径。

仍未完成：真实内容 Provider、语言质量评测和 production 启用。Profile、Strategy 与 Interaction Prompt 分别执行确定性校验；固定评测归属于完整 Agent 候选组合，验证工具边界、Fact 依赖可达性、完成路径和 Prompt 契约。这不等同于真实模型语言质量评测。按 ADR 0019，运营人员在同一最终确认中批准 Scheme、Selection 与内容模型，成功后后台任务立即开始。

## 后果

- Agent 行为可以通过独立版本化的 Profile、Strategy 和 Interaction Prompt 演进，同时保持 Conversation 和历史 Scheme 可追溯。
- LLM 可以对模糊要求提出合理建议，但建议不会自动变成执行事实。
- 指定具体词条和按数量/条件选词可以走同一 Intent，并收敛到相同 Selection Snapshot 与 Worker 链路。
- Facts、Scheme 和最终 Prompt 各自拥有单一职责；每次 Provider Call 得到完整请求，Worker 不再依赖 Chat 历史或当前配置。
- 新增普通业务 Fact、候选或询问顺序通常只创建 Strategy Version；新增类型、consumer、工具、内容能力或硬规则仍需代码发布。
- 实现成本包括新的配置版本、Conversation 快照、Fact Runtime、Scheme Compiler、不可变 Scheme、内容标准版本和管理端治理；这些复杂度用于替代现有 hardcoded 行为，而不是建设通用多租户 Agent 平台。
