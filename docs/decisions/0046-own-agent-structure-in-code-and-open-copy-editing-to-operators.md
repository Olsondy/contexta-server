# ADR 0046：Agent 结构归代码所有，运营直接编辑并即时生效文案

- 状态：已接受；Requirement Group 文案由 2026-10-21 修订移除
- 日期：2026-09-25
- 修订：2026-10-21，二选一 Requirement Group 的名称、提问语与选项名不再属于文案作用域，也不再由代码定义：它们只作为背景说明随澄清策略发给模型，运营人员看不到，却以输入框出现造成困惑。路径未定时的追问与路径冲突提示改为由各选项成员 Fact 的显示名按固定句式拼出，配置页在相关 Fact 的名称处预览该句。已冻结的配置快照仍可读取这三个字段且 hash 不变；已保存文案中的 `requirementGroups` 段被静默忽略。下文“Recipe 澄清文案”中关于 Requirement Group 名称与提问语的表述由此修订取代。见 [#87](https://github.com/Olsondy/contexta-server/issues/87)。

## 背景

ADR 0018、0021 与 0022 把内容运营 Agent 的 Profile、Capability Set、Clarification Strategy 和 Prompt Pack 定义为四类独立不可变版本，经“草稿 → 组件校验 → 候选组合 → 固定评测 → 原子激活”后才影响新 Conversation。实施后暴露出以下事实：

- **结构字段不可配置却暴露为可编辑。** Capability Set 的 `mode`、`outcomePolicy` 必须与代码 manifest 完全一致；`schemaVersion`、`domainKey`、`intentKey`、`recipeKey`、Fact `consumers`、题型 `keys`、变量白名单、输入输出 Schema 版本和 `kind`/`stage` 都由代码决定。管理端修改这些字段只会导致校验失败。
- **同一事实多处声明。** 工具白名单分布在 Profile `allowedTools`、Intent `allowedToolKeys`、manifest 与代码 Policy，运行时取交集；Fact `valueType` 必须与 `validation.type` 重复；顺序与依赖同时由 `sortOrder`、`askAfter`、`contextFactIds` 表达。
- **组件以 UUID 串联。** 修改一个 Fact 候选需要新建 Strategy、校验、复制 UUID、改写 Capability Set JSON、再校验、选择组合并评测激活。
- **“固定评测”只是确定性校验。** `evaluateAgentComposition` 只检查 Schema、引用完整性和 operation 覆盖，不执行模型评测，与组件校验重复。
- **实际变更绕过了管理端。** 方向澄清与学习优先级调整都通过修改代码种子并运行 `agent:upgrade-directions`、`agent:activate-current-prompt` 脚本交付。
- **可读性差。** 四个配置以原始 JSON 编辑，Prompt 模板被转义为单行字符串，校验错误无法定位字段。运营人员无法理解，开发人员也需要逐字段核对。

追溯与会话稳定性并不依赖配置侧的组件生命周期：Approved Scheme 已冻结执行 Prompt 正文与 hash，Worker 只消费执行快照。

产品方向同时得到澄清：Edition Loom 是**内容生成垂直领域**的平台，不是通用 Agent IDE。当前只交付单词训练内容；后续可能接入销售话术、企业 SOP 培训等内容类型。它们共用“澄清 → 方案 → 批量生成 → Draft → 人工审核 → 发布”生产线，差异在内容规格。结构差异（Facts 如何被消费、产出 Schema、校验、编译和落地）本质上需要代码；而文案类内容应当让开发人员、管理员和运营人员都能看懂，并且修改后无需发版即可生效。

## 决策

### 1. 单个内容运营 Agent，按 Generation Recipe 扩展内容类型

- 继续只有一个 Content Operations Agent。新增内容类型（如 `sales-script.v1`、`sop-training.v1`）是在代码中新增并注册一个 Generation Recipe，**不新建 Agent**，也不复制 Conversation、Provider/模型治理、任务中心或消息 UI。本条沿用 ADR 0022 第 10 节，并明确 Recipe 就是“内容类型”的扩展单位。
- 平台不提供可视化工作流、任意 Schema、动态代码或 Agent IDE 式编排。
- 多个 Recipe 可以并行注册。`content.generate` Objective 在澄清开始前确定所用 Recipe：模型给出候选，澄清卡明确展示“本次按某内容类型处理”，运营人员可以更改；只注册一个 Recipe 时直接选定。一个 Objective 只绑定一个 Recipe，只加载该 Recipe 的工具、Facts 与 Prompt。
- Agent Profile 只描述统一的助手身份；各 Recipe 的语气与交互准则属于该 Recipe 的文案，在 Recipe 选定后附加。

### 2. 三层边界

| 层 | 内容 | 维护者 | 生效方式 |
| --- | --- | --- | --- |
| Platform Kernel | Conversation/Objective、澄清运行时、配置冻结、Scheme/Batch/Run/Worker、Provider Adapter、审核审计、轨迹 | 开发 | 应用发布 |
| Recipe 代码定义 | Intent 与 Outcome 注册、工具白名单、Fact 结构（ID、类型、硬性取值上限、依赖、consumer）、Requirement Group 结构、Prompt operation 与变量白名单、输入输出 Schema、校验器、Scheme Compiler、Workflow、Draft 落地及审核/发布适配、默认文案 | 开发 | 应用发布 |
| 文案配置（Copy） | 代码定义声明为可编辑的文本与受限参数 | 运营、发布者、管理员 | 保存即生效，只影响新 Conversation |

- 现有 Capability Set 的全部内容与 Clarification Strategy 的结构部分回到代码 manifest，不再作为数据库版本。
- Platform Core Policy 与 Domain Policy 继续是代码资产（ADR 0018、0021），文案配置不能修改或覆盖。
- 平台内核不得引用具体 Recipe 的字段（ADR 0022 第 1 节继续有效）。

### 3. 可编辑文案的范围

每个 Recipe 的代码定义显式声明可编辑字段，未声明的一律不可编辑。首期可编辑范围为：

- **Agent 身份**：角色名、业务目标、交互准则、身份说明片段。
- **Recipe 澄清文案**：Fact 名称与说明、Requirement Group 名称与提问语、候选建议提示语（`suggestPrompt`）、静态候选的展示名与说明，以及在代码硬性上下限内收窄的取值范围（例如阅读词数范围、最大单词数）。静态候选的取值（如 `B1`、`morphology.v1`）由代码消费，运营人员只能启用或停用代码已注册的候选，不能新增取值。
- **Prompt 模板**：各 operation 的 Task/Repair 模板正文。变量只能使用代码声明的白名单，界面以标签展示变量，不可编辑白名单。
- **Recipe 可调参数**：如词汇训练的 TTS 槽位选择、口音要求与自动生成默认值。

不可编辑的结构字段只在“技术详情”中只读展示，默认折叠。管理端以表单和多行文本编辑，不提供原始 JSON 编辑入口。

### 4. 版本模型：按作用域整份版本化，保存即生效

- 文案按作用域独立版本化：一个 Agent 身份作用域，加上每个已注册 Recipe 各一个作用域。修改某个 Recipe 的文案不会为其他 Recipe 生成新版本。
- 保存时执行 Zod 校验和变量白名单检查，通过即写入一条不可变版本（含内容 hash、基于的上一版本、操作人、时间），并**立即成为该作用域的当前版本**。取消草稿、组件校验状态、候选组合和“固定评测”步骤。
- 并发保存使用“期望当前版本”做乐观校验。有冲突时拒绝保存并提示对方已更新，不自动合并。
- 回滚是把历史版本另存为一个新版本。历史版本不改写、不删除。
- 保存前提供与当前版本的差异对比，以及 Prompt 渲染预览（用样例变量展示最终发送给模型的文本）。使用真实模型试跑属于后续可选能力，不作为生效前置条件。

### 5. 冻结与追溯

- Conversation 创建时，把代码定义与各作用域当前文案合并为一份**解析后配置快照**，连同所引用的文案版本、代码定义版本与 hash 一起冻结到 Conversation。之后该 Conversation 的所有 Turn、Objective 澄清、Scheme 编译与批准都只读取这份快照，不再按版本 ID 回查配置表。原因是代码结构会随发版变化：只冻结版本引用，旧会话会在新代码下与旧文案组合出从未存在过的配置。
- 之后的文案保存只影响新 Conversation。新代码不再支持某份快照的 Schema 版本时，该 Conversation 只读展示，不静默迁移。
- Approved Scheme、执行快照和 Worker 行为不变：继续冻结实际 Prompt 正文、版本、hash 与 Schema，Worker 不读取当前文案。
- Provider Call 与 Run 的追溯字段从“Profile/Capability Set/Strategy/Prompt Pack 版本”改为“文案版本 + 代码定义版本与 hash”。

### 6. 代码升级与已有文案的兼容

- 文案按代码定义中的稳定键（Fact ID、operation key 等）存储，不保存结构。
- 发版后如果代码新增了可编辑字段，当前版本缺少的键回退到代码默认文案；代码删除的字段在文案中被忽略，并在配置页提示。
- 当前文案与新代码不兼容时（例如模板引用了已移出白名单的变量、取值范围超出新的硬性上限），运行时对该字段使用代码默认值，配置页标记为“需要处理”。不允许因不兼容文案阻断新 Conversation，也不静默改写运营人员已保存的版本。
- 修改代码默认文案**不会**覆盖运营人员已保存的版本；只在某个作用域没有任何版本时，才以代码默认文案初始化 v1。`agent:upgrade-directions`、`agent:activate-current-prompt` 这类升级脚本不再需要，结构变更随应用发布直接生效。

### 7. 权限与审计

- 新增权限声明 `agentCopy: ['read', 'write']`，`editor`、`publisher`、`admin` 均授予读写。文案保存即生效，不设二级审批。
- 模型服务、Provider 密钥与 TTS Provider 治理继续使用 `generationConfig`，仍只允许 `admin` 写入（ADR 0014、0015、0021 不变）。
- 权限检查统一通过带 `recipeKey` 参数的 Service 函数完成，为后续按 Recipe 细化权限预留入口；首期不实现 Recipe 级授权，也不得描述为已实现。
- 每次保存与回滚写审计日志，记录作用域、前后版本、hash 和变更字段摘要，不记录完整 Prompt 正文以外的敏感信息。
- 开放编辑的安全边界由以下机制共同保证：代码 Policy 不可编辑、输出必须通过版本化 Schema 与安全校验、Agent 只产出 Draft、所有内容经人工审核后才能发布（ADR 0016）。

### 8. 下游内容模型暂不通用化

- Word、Wordbook、Revision、Release 与 Client API 继续属于单词训练 Recipe。每个 Recipe 通过代码适配器提供 Draft 落地、审核展示与发布方式；新内容类型按需要建立自己的业务表或投影。
- 第二个 Recipe 真实接入并运行后，再评估哪些下游能力值得抽取为公共部分，并另行记录 ADR。

### 9. 迁移

- 系统尚未上线，唯一数据库是本机 PostgreSQL。按 ADR 0045 的做法直接重写领域迁移基线：删除 `agent_profile_versions`、`agent_capability_set_versions`、`agent_clarification_strategy_versions` 与 `agent_configurations`，新增按作用域存储的文案版本表，Conversation 增加解析后配置快照，并移除所有指向已删除表的外键与追溯列。新基线不保留任何兼容旧 Agent 组件的列或增量脚本。
- 本地数据库重建只保留用户数据与环境配置：管理员身份（`admin_*`，限流记录除外）、学习者身份（`learner_*`），以及模型服务与语音服务配置（LLM Provider、模型、价格目录、连接检查，TTS Provider、音色与连接检查，含已加密的 API Key）。基础词条、来源、词本、Revision、生成、对话、Agent 配置与 Prompt 版本、Release、学习事实、TTS 任务与音频、审计等业务数据全部清理。重建前必须完成备份，并在新库中逐表核对保留数据的行数与内容摘要。
- 学习事实引用的 Word、Wordbook 与 Release 会被清理，因此学习事实一并清理，不保留悬空引用。
- 旧的 `agent-configuration-snapshot.v3` 不再保留，也不提供只读兼容。

## 与既有决策的关系

- 取代 ADR 0018 中 Profile、Clarification Strategy 与 Interaction Prompt 独立版本化、`draft → active → inactive` 组件生命周期、完整候选组合固定评测与原子切换的结论。Facts、Suggestion、确定性 Compiler、不可变 Approved Scheme、执行快照和代码 Policy 继续有效。
- 取代 ADR 0021 中“以整个 Prompt Pack 为最小版本单位、经草稿/校验/评测/激活治理”的结论，以及 Task/Repair Prompt 仅 `admin` 可写的限制。“Prompt 只在 Agent 配置入口管理、模型服务不管理 Prompt”与“System Policy 只能随代码发布修改”继续有效。
- 取代 ADR 0022 第 2 节“Agent = Profile Version + Capability Set Version + Prompt Pack Version”、第 4 节 Capability Set 作为数据库版本，以及第 11 节 Agent 配置页的组件分层。第 1、3、5–10 节的内核与领域边界、Intent/Recipe/Tool/Outcome 语义、Conversation 冻结和 Recipe 扩展方式继续有效。
- ADR 0016 的内部运营、Draft-only、人工审核与 Wordbook Release 边界不变。
- 本 ADR 接受后需同步 `AGENTS.md` 中 Agent and Provider Guardrails 的 Prompt 治理与模型服务权限条款、`CONTEXT.md` 中 Agent/Profile/Capability Set/Clarification Strategy/Prompt Pack 的术语，以及[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)中的配置说明。

## 拒绝的替代方案

- **保留现有四组件版本化，只把 JSON 换成表单**：能改善可读性，但 UUID 串联、组合评测和结构字段误暴露仍在，且与“保存即生效”的目标冲突。
- **所有配置放进代码，通过 Git 管理**：追溯最简单，但运营人员改一句文案也要开发发版，不符合产品要求。
- **根据 Zod Schema 自动生成通用配置表单**：`superRefine`、判别联合与跨字段引用无法映射成可理解的表单，而且会继续暴露结构字段。
- **每种内容类型一个 Agent**：会复制会话、Provider、任务与权限基础设施（ADR 0022 已拒绝）。
- **运营编辑、管理员审批后生效**：增加流程成本。人工内容审核、代码 Policy 与输出校验已经构成安全兜底，文案变更不需要再加一道审批。
- **立即通用化 Word/Wordbook/Release 等下游模型**：目前只有一种内容类型，没有依据判断正确的抽象。

## 后果

- 配置页退化为按作用域组织的表单、版本历史与差异对比；运营人员可以直接调整文案并在新对话中看到效果。
- 结构变更只能通过代码评审与发布完成，不再有“数据库里的结构版本”与代码不一致的状态。
- 由于取消了生效前的评测门槛，劣质 Prompt 可能直接影响新生成的 Draft。依靠人工审核、差异对比、渲染预览、审计与一键回滚控制影响范围。
- 新增内容类型仍需开发 Recipe 代码与必要的业务存储，但不涉及 Agent、会话或配置基础设施。
- 需要一次预上线迁移，并重写 Agent 配置 Service、配置页、Conversation 冻结与追溯字段，以及相关测试。
