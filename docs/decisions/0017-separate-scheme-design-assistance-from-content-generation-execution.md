# ADR 0017：分离方案设计辅助与词条内容生成执行

- 状态：已接受；双角色和模型分离继续有效，Scheme 批准后的二次词条生产时序已由 ADR 0019 取代
- 日期：2026-08-29

## 背景

Contexta 当前同时存在受保护的方案 Chat 和离线词条 Worker。早期实现把“方案由模型辅助形成”“方案保存完整生成配置”“Worker 使用模型生成内容”逐步混在同一套 Scheme、Prompt Bundle 与 Routing Snapshot 中，容易产生两个错误推导：方案设计时使用的模型会成为方案的生产模型，以及生成配置中的中央路由应替运营人员决定每次生产使用哪个模型。

F1–F8 已确认 Server 是内部内容生产、审核、发布与 Client API 的统一边界；Client 不触发模型，Agent 只创建 Draft，Wordbook 不绑定方案，内容也不以 TOEFL/IELTS 标签决定生成合法性。ADR 0014 进一步确认模型目录只治理可用性，方案设计与词条生产分别显式选择模型。现在需要在详细 Agent Schema 和可配置策略实现前，先固定两类角色的职责，防止继续沿错误耦合扩展代码。

## 决策

### 两类角色

#### 方案设计 Agent

方案设计 Agent 是面向内部内容运营人员的受约束 Chat 助手，负责：

- 使用运营人员在 Composer 中为当前 Turn 选择的已开放模型理解自然语言；
- 在代码注册的 Facts Schema、工具和内容能力边界内提取已明确事实；
- 只对缺失、冲突或低置信度事实形成澄清建议；
- 在事实完整、规则校验通过后创建等待人工批准的 Scheme Proposal；
- 记录本次辅助调用实际使用的 Provider、模型、Prompt/Policy 版本、token、费用和延迟，作为方案形成过程的追溯事实。

方案设计模型只是本次对话辅助来源，不进入 Scheme 的生产模型语义，不成为词条 Batch、Run 或 Stage 的默认模型。模型文本、Tool Call 或 Proposal 均不能自动应用、激活、审核或发布。

#### 内容生成 Worker Agent

内容生成 Worker Agent 是离线、可恢复的受约束执行流程，负责：

- 消费运营人员已批准的不可变 Scheme Version；
- 消费词条生产环节独立选择并在 Batch/Run/Stage 冻结的生产模型；
- 只读取冻结的词条、来源摘要、已审核上下文、Prompt、Schema、校验、预算和执行限制；
- 按冻结工作流调用 Provider、执行有限 Repair、校验完整内容并创建 Draft Revision。

Worker 不读取方案 Chat 历史来重新解释方案，不查询中央默认模型，不因当前模型目录、Scheme 激活状态或 Prompt 配置变化改写已创建任务，也不批准 Revision 或激活 Release。

### 两类模型选择互相独立

完整过程固定为：

```text
方案设计模型（Turn 选择）
→ 辅助形成 Scheme Proposal
→ 人工批准不可变 Scheme Version

词条生产模型（批次预检选择）
+ Scheme Version
+ Selection Snapshot
→ 冻结 Batch / Run / Stage
→ Worker 执行
→ Draft Revision
```

方案设计调用只记录“由什么模型辅助形成”；词条生产调用只执行本次生产显式冻结的模型。两者可以相同，也可以不同，但不存在继承、默认绑定或隐式同步关系。

### 学习场景与版权风险分离

TOEFL、IELTS、备考等描述可以作为运营人员表达目标学习场景的自然语言，不等于官方来源、考试难度、内容合法性或 Scheme/Wordbook 身份。系统必须继续阻止复制、抓取、复刻、索取或声称拥有官方真题、官方原文、官方 Rubric 和机构背书，但不能仅因文本出现 TOEFL/IELTS 就拒绝方案名称、目标、场景或受控 Prompt。

当前轮次只纠正这一判断边界，不提前确定 `learningContext` 等新字段名称、枚举或持久化方式。

### 为详细 Agent 方案保留边界，不提前固化实现

后续详细设计将围绕以下链路单独确认：

```text
自然语言
→ 受控 Facts
→ 可用策略与缺失字段
→ 人工逐项确认
→ 确定性 Prompt Compiler
→ Scheme Proposal
```

本 ADR 只确认职责与数据流，不确认：

- Facts 的最终字段、枚举与必填关系；
- 策略类型、匹配方式和推荐优先级；
- 策略配置页面允许编辑的字段；
- 策略版本、评测、激活和回滚生命周期；
- Prompt 片段的编译顺序、冲突规则和最终存储结构。

这些内容在真实内容 LLM 与可配置策略实施前提交详细设计并由产品侧确认。当前代码纠偏不得借“预留接口”创建未使用数据库表、任意 JSON Schema、动态 Tool 或第二套工作流状态机。

## 对既有决策的影响

- ADR 0004 的“先固定契约、再决定框架”和 Draft-only 边界继续有效。
- ADR 0011 的 AI SDK 轻量运行层继续只负责模型/工具调用和流式适配，不拥有 Facts、Scheme、Batch、Run 或批准事实。
- ADR 0012 的模块化内容标准、受限 Chat、结构化 Proposal 和人工批准继续有效；其中 Scheme Version 的 Provider 路由语义由 ADR 0014 与本 ADR 收窄，不能再把方案设计模型或中央默认路由当作生产模型。
- ADR 0014 关于模型可用性治理、使用方显式选择和 Worker 执行快照的决定继续有效；本 ADR 补充明确方案设计与内容生成是两个独立角色。
- ADR 0016 的 F1–F8 是本 ADR 的上层产品约束。Wordbook、考试标签和 Client 不进入模型选择或生成合法性判断。

## 后果

- 现有 `SchemeAgentProvider`、方案 Chat 文案和 Service 需要明确收窄为方案设计辅助语义；其输出只能形成 Facts、澄清和 Proposal。
- 方案校验、Prompt 治理、Batch/精修指令中的考试关键词规则需要区分“学习场景”与“复制/官方声明”。
- Scheme Proposal 必须证明不会把 Chat Provider/模型写成生产模型；Turn Trace/Provider Call 继续保存辅助来源。
- Stage Runner 与 Worker 必须只消费 `generation-input` 中冻结的 Prompt 和执行选择，测试应证明不会读取当前 Scheme、Chat 会话或中央默认路由重新解释任务。
- 在详细 Agent 方案确认前，当前轮次不新增 `learningContext`、策略表、动态 Schema 或策略配置页面。

## 第一轮实现结果

- 方案 Chat 的 Provider 契约已明确命名为 `SchemeDesignAgentProvider`，旧名称只保留兼容别名；方案编译增加确定性边界检查，禁止把辅助模型改写为生产路由。
- 方案校验、Prompt 治理和精修入口共用官方材料风险策略；`generation-scheme-rules.v4` 允许 TOEFL/IELTS 学习场景，只阻止复制、索取或冒充官方材料与背书。
- 内容执行输入已明确为冻结的 `ContentGenerationExecutionSnapshot`；Stage Runner 回归测试证明 Provider 请求只来自冻结的生产模型、Prompt 和词条输入，不读取方案对话。
- 代码只建立通用 `SchemeDesignConfigurationCompiler` 接缝，没有新增 Facts 字段、策略匹配、动态 Schema、数据库表或配置页面。
- ADR 0014 的 Composer 与词条生产显式模型选择、Turn/Batch/Run/Stage 完整快照及中央 Routing Policy 迁移仍未实现，不能因本轮边界纠偏而视为完成。
