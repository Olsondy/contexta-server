# ADR 0022：将单用途内容生成 Agent 演进为能力驱动的内容运营 Agent

- 状态：已接受；部分结论已被 ADR 0046 取代
- 日期：2026-09-03


> 2026-09-25：[ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代本 ADR 第 2 节“Agent = Profile Version + Capability Set Version + Prompt Pack Version”、第 4 节 Capability Set 作为数据库版本，以及第 11 节 Agent 配置页的组件分层。第 1、3、5–10 节继续有效。
## 背景

ADR 0018/0021 已经建立一条可追溯的内容生成链路：无版本 Agent 根组合 Profile、单个 Clarification Strategy 和完整 Prompt Pack，Conversation 冻结组合，LLM 提取或建议 Facts，确定性 Scheme Compiler 生成不可变 Approved Scheme，批准后立即创建后台内容生成任务。

这条链路适合当前的词汇短训练，但实现和管理界面仍把以下内容固化成了 Agent 本身：

- 唯一 Intent 是 `content_generation`；
- Agent 根只引用一个 Clarification Strategy；
- Prompt Pack 固定包含 `interaction`、`lexical` 和 `exercise`；
- Conversation 的唯一目标是形成 Approved Scheme；
- UI 和配置名称直接暴露词条、题型、阅读和解析等词汇训练概念。

因此，新增另一类内容生成业务，例如阅读套题、独立题集或其他内容包时，通用对话运行时也会被迫理解该业务字段；运营人员要求“查询当前词本信息”或“统计词条记录数”时，Agent 也没有受控读取业务事实并直接回答的能力。

目标不是建设可以访问任意数据库、执行任意动作的通用 Agent 平台，而是让同一个内部内容运营 Agent 能够承载多个代码注册、权限受控、结果类型明确的业务能力。词汇短训练应成为一种内容生成 Recipe，而不是 Agent 的身份。

## 决策

### 1. 采用通用 Agent 平台内核与领域 Agent 包

架构分成两个边界明确的层级：

```text
Agent Platform Kernel
  Agent / component version / configuration snapshot
  Conversation / Objective / Message
  Intent resolution / Fact / Suggestion
  Tool activity / Outcome / Proposal / Approval
  Prompt compilation / Provider call / trace
  permission / audit / evaluation

Domain Agent Package
  Profile / Capability Set / Strategies / Prompt Pack
  Intent / Recipe / Tool / Outcome Policy registrations
  Domain Policy / Fact consumers / Compiler / Workflow / Handler
  typed domain entities and repositories
```

平台内核不得引用 `wordCount`、`questionDistribution`、`lexical` 或其他内容业务字段。内容领域的 Approved Scheme、Wordbook、Revision、Selection、Batch 和 Run 继续由内容领域拥有；未来订单客服等 Agent 复用平台内核，但使用独立的领域 Policy、Capability、Tool、Handler 和业务表。

当前只交付 Content Operations Domain Agent，不提前实现多租户、任意 Schema、动态代码或可视化工作流；但核心表、快照、协议和运行时必须允许后续增加新的 `domainKey` 与 Agent 根，不能把内容运营 Agent 写成平台唯一单例。

### 2. Agent 是领域内的稳定配置根

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：Agent 由代码定义加上 `agent` 与各 Recipe 作用域的当前文案解析而成，不再引用组件版本。

保留 Agent 根不版本化的决定，但把当前组合从“单 Intent + 单 Strategy”调整为：

```text
Content Operations Agent
= Profile Version
+ Capability Set Version
+ Prompt Pack Version
+ code-owned Platform / Content Operations Policy
```

- `Profile Version` 定义角色、业务目标、沟通原则和工具权限上限；
- `Capability Set Version` 定义当前开放的 Intent，以及每个 Intent 对 Strategy、Recipe、Tool 和 Outcome Policy 的绑定；
- `Prompt Pack Version` 管理该 Capability Set 使用的全部可编辑 Prompt；
- Platform Policy 与 Content Operations Domain Policy 继续是经过代码评审、测试和发布的硬边界。

Content Operations Agent 属于 Contexta 内部内容运营领域。未来其他领域通过新的 Domain Agent Package 接入同一平台内核，而不是把内容运营 Profile、Facts 或 Tool 扩大成跨领域配置。

### 3. 区分 Intent、Generation Recipe、Tool 与 Outcome

四个概念承担不同职责：

| 概念 | 回答的问题 | 示例 |
| --- | --- | --- |
| Intent | 运营人员现在想完成什么目标 | `content.generate`、`wordbook.inspect`、`content.stats` |
| Generation Recipe | 对内容生成 Intent，具体生成哪类内容、怎样编译和执行 | `vocabulary-training.v1`、未来的 `reading-set.v1` |
| Tool | Agent 为理解或回答当前 Intent 可读取、校验或提出建议的受控能力 | 读取词本摘要、统计词条数量、校验目标范围 |
| Outcome | 当前请求最终允许产生什么结果 | 直接回答、待确认 Action Proposal、Approved Scheme |

`Intent` 不是页面路由，也不是一条用户消息的自由标签。它是代码注册、可授权并由 Capability Set 显式启用的业务目标。

`Generation Recipe` 只服务 `content.generate`。它必须注册自己的输入与输出 Schema、Fact consumer、目标解析器、Workflow、硬性校验和执行 Handler。新增内容方向通常新增 Recipe 及其业务实现，不复制 Agent、Conversation、Fact Runtime、Provider 治理、任务状态机或通用 Chat UI。

`Tool` 不等于数据库访问。Agent 不获得 Repository、SQL、Shell、文件系统、任意 HTTP 或动态工具名；所有工具都通过稳定 DTO、RBAC、环境和资源范围校验后调用领域 Service。

`Scheme` 不再是所有 Agent 请求的统一结果。它仍然是 `content.generate` 经澄清和批准产生的不可变子结果；查询类 Intent 可以直接回答，业务变更类 Intent 必须先形成待确认提案。

### 4. Capability Set 取代 Agent 根上的单一 Strategy

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：Capability Set 的内容回到代码 Recipe 定义，不再作为数据库版本。

`Capability Set Version` 是不可变版本聚合，逻辑上包含一组 `Intent Binding`：

```text
Intent Binding
  intentKey
  mode: query | generation | command
  clarificationStrategyVersionId?
  allowedToolKeys[]
  promptOperationKeys[]
  outcomePolicy
  generationRecipeBindings[]?
```

Capability Set 只能绑定代码注册表中已经存在的 Intent、Recipe、Tool 和 Outcome Policy；管理端可以创建新版本来启停或重新绑定这些能力，但不能只靠数据库配置创造新的 Handler 或业务权限。

对 `content.generate`，每个 `Generation Recipe Binding` 再引用该 Recipe 所需的 Strategy Version、Prompt operation 和代码注册 Recipe key。不同 Recipe 的 Facts 不合并为一个全局大表单。

Strategy 继续只声明问题空间、Fact 依赖、候选策略、完成条件和确定性消费者，不保存用户答案，也不执行表达式、脚本或业务副作用。查询 Intent 如果需要补齐对象引用，例如缺少具体词本，可以绑定一个小型 Strategy；不需要澄清的 Intent 可以不绑定 Strategy。

Profile 的 `allowedTools` 是 Agent 的最大权限集合，Intent Binding 再按当前目标收窄。有效工具集合固定为：

```text
Platform allowlist
∩ Domain allowlist
∩ Profile allowedTools
∩ Intent Binding allowedToolKeys
∩ 当前操作者 RBAC 与资源范围
```

任一层缺省、失效或引用不完整都按拒绝处理，不能解释为开放全部能力。

### 5. Conversation 冻结完整能力图，并承载可暂停恢复的对话目标

Conversation 创建时冻结 Agent ID、Profile Version、Capability Set Version、Prompt Pack Version、被引用的 Strategy Versions、代码 Policy 版本以及完整配置 hash。后台切换配置只影响新 Conversation，既有 Conversation 不在中途获得新 Intent、Recipe、Tool 或 Prompt。

一个 Conversation 可以先后处理多个业务目标。`Conversation Objective`（对话目标）是 Conversation 内一次明确用户目标的运行实例，可以跨多个 Turn 完成，至少记录：

```text
objectiveId
resolvedIntentKey
resolvedRecipeKey?
status: understanding | clarifying | awaiting_confirmation | paused | completed | rejected | failed
confirmedFacts / suggestions
outcomeType / outcomeRef?
```

查询通常在一个 Turn 内完成；内容生成可以跨多个 Turn 收集 Facts；一个已完成的生成目标形成 Approved Scheme 后，Conversation 仍可开始新的 Objective。

与当前 Objective 直接相关的查询可以作为该 Objective 内的 Tool Activity，例如在生成 100 个词条内容前查询目标词本是否有足够成员，不必创建新 Objective。用户明显切换到独立目标时，运行时暂停当前 Objective、创建并处理新 Objective；完成后可以恢复原 Objective。不同 Objective 的 Facts、Suggestions、Proposal 和 Outcome 必须按 `objectiveId` 隔离，不能因位于同一 Conversation 而混合编译。

第一版同一时刻只推进一个前台 Objective，不在一条 Objective 中并行执行多个 Intent。包含多个独立目标的消息由 Agent 说明处理顺序，并建立相互隔离的 Objective。

### 6. LLM 识别候选 Intent，领域运行时确定性选择绑定

每个 Turn 的处理顺序固定为：

```text
用户表达
→ LLM 在冻结 Capability Set 内提出 intent candidate / recipe candidate
→ Service 校验候选是否注册、启用、授权且与当前 Objective 状态兼容
→ 确定性解析唯一 Intent Binding / Recipe Binding
→ 选择对应 Strategy、Tool、Prompt operation 和 Outcome Policy
```

LLM 可以理解自然语言和提出候选，但不能发明 Intent、Recipe、Strategy、Tool 或 Outcome 类型，也不能直接用字符串选择代码 Handler。候选不唯一或置信不足时，Agent 应说明理解差异并提出一个能继续推进的问题；未注册能力应返回当前可做事项和可行替代，而不是只有“输入错误”。

用户表达模糊时，LLM 仍可根据 Strategy 提出 Suggestion。例如用户把“10 题”改成“多一点”，模型可以建议 `20`，但只有用户明确采用或重新给出具体值后才成为 confirmed Fact。Capability Set 的引入不改变 ADR 0018 已确认的 Facts 语义。

### 7. Tool 只提供受控上下文，不让模型直接产生业务副作用

第一版 Agent Tool 按以下能力分类：

- `read`：读取经过权限裁剪的业务摘要或统计；
- `validate`：检查引用、范围、版本、状态或方案完整性；
- `propose`：形成结构化候选提案，但不执行最终业务动作。

读取工具可以在当前 Intent 授权范围内执行，并把最小必要 DTO 提供给模型。例如：

```text
wordbook.inspect
→ get_wordbook_summary(wordbookRef)
→ 直接回答词本名称、成员数量和可用状态

content.stats
→ count_content_records(scope)
→ 直接回答确定性统计结果与统计口径
```

模型输出不得冒充工具结果。直接回答必须能追溯到本次 Tool Activity、输入范围和返回摘要；工具失败时返回明确的不可用或权限结果，不能让模型猜测数据。

会改变业务状态的动作不作为模型可直接调用的 effect tool。命令类 Intent 先生成 `Action Proposal`，展示目标、影响、前置检查和将执行的动作；运营人员明确确认后，由领域 Service 调用代码注册的 Action Handler，并重新检查 RBAC、目标版本、幂等、并发和审计。批准内容、审核 Revision、激活 Release、修改权限或执行后台任务不会因为模型文本或 Tool Call 自动发生。

### 8. Outcome Policy 明确每个 Intent 的完成方式

每个 Intent Binding 只能声明代码支持的 Outcome Policy：

| Outcome Policy | 适用场景 | 完成条件 |
| --- | --- | --- |
| `direct_answer` | 查询词本、内容统计、任务状态 | 授权读取成功，并生成可追溯回答 |
| `approved_scheme` | 内容生成 | Facts 完整、Recipe 编译通过、人工确认 Selection 与模型 |
| `action_proposal` | 未来的业务变更动作 | 提案通过确定性预检，等待人工确认后由 Service 执行 |
| `guidance` | 能力帮助、不支持、无权限或危险请求 | 清楚说明原因、当前能力和可继续方向 |

Clarification、Suggestion 和 Tool Activity 是处理过程，不是最终 Outcome。后台 Job/Run 是批准后的执行事实，不是 LLM 回答，也不等同于 Scheme。

### 9. Prompt Pack 保持统一治理，但改为按 operation 注册

继续采用 ADR 0021 的单一 Prompt 管理入口和整包版本化。Prompt Pack 不再固定为 `interaction + lexical + exercise` 字段，而是包含由 Capability Set 引用的 operation map：

```text
interaction.intent.content.generate
interaction.intent.wordbook.inspect
interaction.intent.content.stats
execution.recipe.vocabulary-training.lexical
execution.recipe.vocabulary-training.exercise
```

每个 Prompt operation 声明 Task/Repair Prompt、变量白名单、输入输出 Schema 和允许的消费者。Prompt Pack Version 必须完整覆盖候选 Capability Set 的全部引用，不能包含未知 operation，也不能跨 Pack 任意拼装局部版本。

Platform Policy、Domain Policy、Tool Schema、Intent/Recipe Registry、Action Handler 和确定性校验继续由代码治理，不进入可编辑 Prompt。最终 Provider Request 仍可以由多条消息、结构化输入和 response schema 组成，但对单次调用必须完整、自洽并可按版本与 hash 追溯。

### 10. 内容生成成为可扩展 Recipe，而不是词条专用 Agent

当前链路迁移为：

```text
Intent: content.generate
Recipe: vocabulary-training.v1
Strategy: vocabulary-training requirements
Prompts: interaction + lexical + exercise operations
Compiler: vocabulary-training Scheme compiler
Workflow: short-training-workflow.v2
Outcome: Approved Scheme → Selection Snapshot → Batch / Run / Job
```

未来增加 `reading-set.v1` 时，应局部增加：

- Recipe 的代码注册定义和严格输入输出 Schema；
- 对应业务表或投影（仅在确有查询、约束或生命周期需要时）；
- Recipe Strategy Version 与 Fact consumers；
- Prompt Pack 中被引用的 interaction / execution operations；
- Scheme compiler、Workflow/Handler、校验、测试和审核展示；
- Capability Set 中的 Recipe Binding。

不应为新 Recipe 复制 Agent 根、Conversation、Provider/模型治理、Tool 调用协议、任务中心或通用消息 UI。新增业务事实仍可能需要代码和数据库变更；“可扩展”表示变化被限制在 Recipe 与所属业务模块，不表示通过后台 JSON 零代码生成未知业务。

### 11. 管理端按运营语言和系统治理职责展示

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：Agent 配置页按作用域展示可编辑文案，结构字段只在“技术详情”中只读展示。

内容运营入口不再把所有对话称为“方案设计”。目标信息架构为：

- 面向运营人员的入口使用“内容运营助手”或最终确认的等价运营名称；
- Conversation 是对话容器，左侧展示进行中的对话和历史对话；
- Approved Scheme、Action Proposal、直接查询结果是对话内不同 Outcome，不把未形成 Scheme 的 Conversation 误称为方案；
- 已批准内容生成继续进入独立任务中心观察和控制；
- 词汇、练习、题型、阅读长度等字段只出现在 `vocabulary-training.v1` Recipe 的要求与结果中，不出现在 Agent 通用说明中。

系统设置中的 Agent 配置按以下层次治理：

```text
Agent 概览与启停
Profile
Capabilities（Intent / Recipe Binding）
Clarification Strategies
Prompt Pack
完整候选组合校验、固定评测与原子切换
```

“模型服务”继续只管理 Provider、模型、密钥、环境开放、连接诊断、调用记录和可选预估价格，不管理 Prompt、Intent、Recipe 或 Tool。

### 12. 第一阶段实施范围

第一阶段只注册能够由当前领域 Service 提供真实、可校验结果的能力：

```text
content.generate
  recipe: vocabulary-training.v1
  outcome: approved_scheme

wordbook.inspect
  outcome: direct_answer

content.stats
  outcome: direct_answer

task.inspect
  outcome: direct_answer
```

`release.activate`、批量审核、任意内容修改和其他写操作只作为未来 Capability 示例；在 Release、权限、确认卡、Action Handler 和审计契约完成前不得注册或在 UI 中暗示已经可用。

项目尚未上线，实施时可以按既有授权清理开发业务数据并一次迁移到新的配置快照和 Prompt Pack Schema；管理员身份和必须保留的基础事实仍不得误删。数据库重建不改变长期设计：进入生产后，历史 Conversation、Conversation Objective、Outcome、Approved Scheme、Run、Provider Call 和审计记录都必须保留其冻结语义。

## 对既有决策的影响

- 本 ADR 取代 ADR 0018 中“当前 Agent 只支持一个主要 Intent”以及 Agent 根直接绑定单个 Strategy 的限制；其 Facts、Suggestion、确定性 Compiler、不可变 Approved Scheme、执行快照和安全边界继续有效。
- 本 ADR 扩展 ADR 0021 的固定 Prompt Pack shape：Prompt 仍统一在 Agent 配置管理并按完整 Pack 版本冻结，但内容改为 Capability 引用的 operation map，不再固定为词汇训练的 `lexical/exercise` 字段。
- ADR 0017 的方案设计与内容 Worker 职责分离继续有效。这里把前者扩展为内容运营 Agent；只有 `content.generate` Intent 会进入 Scheme 与内容 Worker 链路。
- ADR 0012 的模块注册、内容标准、Workflow Registry、严格 Schema 和受限 Tool Loop 继续有效；Generation Recipe 建立在这些代码注册能力之上，不替代它们。
- ADR 0014/0020/0021 的模型服务、使用方显式选择、冻结模型快照、Token 与可选预估费用边界继续有效。
- ADR 0016 的内部运营、Draft-only、人工审核、Wordbook Release 和 Client 不触发模型等产品边界继续有效。

## 拒绝的替代方案

- **为每种内容类型复制一个 Agent**：会重复 Conversation、Provider、任务、权限和 UI 基础设施，并让 Agent 身份与某个内容 Schema 绑定。
- **把所有业务字段放进一个全局 Strategy**：会形成巨大的动态表单，不同 Intent/Recipe 的 Facts 互相污染，完整性判断也无法局部演进。
- **让 LLM 自由选择表、SQL、Repository 或 Handler**：无法建立最小权限、确定性校验、稳定契约和审计边界。
- **所有请求都必须形成 Scheme**：查询和帮助不需要可执行生成方案，会导致领域术语失真和无意义持久化。
- **所有能力都只做直接 Tool Call**：写操作会绕过提案、人工确认、并发检查和审计，模型文本将错误地获得业务权限。
- **立即建设任意 Intent/Workflow 配置平台**：当前只有一个明确内容生成 Recipe 和少量查询能力，没有证据支撑动态代码、任意 Schema 或重型编排框架。

## 后果

- Agent UI 和运行时可以表达“查询、澄清、提案、生成”多种合法交互，不再把未形成 Scheme 的对话视为失败或空方案。
- 新内容方向通过 Recipe 扩展，词汇训练专用字段从通用 Agent 配置中下沉；仍需要代码注册、Schema、测试和必要业务存储。
- Conversation 快照从三个直接组件扩展为完整能力图，组合校验、固定评测、hash 和迁移复杂度上升。
- Intent 识别由 LLM 辅助，但 Capability/Strategy/Tool/Outcome 的选择和所有业务执行仍由确定性运行时控制。
- 查询能力提高运营效率，同时要求严格的最小 DTO、RBAC、范围校验、Tool Activity 和防幻觉追溯。
- 命令能力将来可以加入同一 Agent，但必须先有 Action Proposal、确认、Handler、幂等、并发和审计契约；本 ADR 不把这些尚未实现的动作标记为可用。

## 确认结果

- 当前按领域建设 Agent，同时以可复用平台内核、通用表与领域包边界为后续 Agent 平台扩展打基础。
- Agent 根使用 `Profile + Capability Set + Prompt Pack`，Capability Set 可以引用多个 Strategy。
- 一个 Conversation 可以承载多个相互隔离、可暂停恢复的 Conversation Objective；同一时刻只推进一个前台目标。
- 词汇短训练下沉为 `content.generate / vocabulary-training.v1` Recipe，Scheme 只属于生成类 Intent。
- 读工具可以直接回答；改变业务状态的动作必须先形成 Action Proposal，再由领域 Service 在人工确认后执行。
- 第一阶段实现 `content.generate`、`wordbook.inspect`、`content.stats` 和 `task.inspect` 四类 Intent 能力。
