# ADR 0021：统一 Agent Prompt Pack，并将生成配置收敛为模型服务

- 状态：已接受；部分结论已被 ADR 0046 取代
- 日期：2026-09-01


> 2026-09-25：[ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代本 ADR 中以整个 Prompt Pack 为最小版本单位、经草稿/校验/评测/激活治理的结论，以及 Task/Repair Prompt 仅 `admin` 可写的限制。“Prompt 只在 Agent 配置入口管理、模型服务不管理 Prompt”与“System Policy 只能随代码发布修改”继续有效。
## 背景

ADR 0018 将方案对话 Prompt 与内容执行 Prompt 视为两套独立治理对象。实现因此在“Agent 配置”和“生成配置”同时提供 Prompt 管理，并在 Scheme Proposal 创建时读取当时全局激活的内容阶段 Prompt。

这造成两个问题：其一，Agent 配置并未完整表达最终交给 LLM 的全部指令；其二，Conversation 虽然冻结了 Profile、Strategy 和 Interaction Prompt，尚未确认 Scheme 时仍可能被后台切换的执行 Prompt 改变。对于当前单一内容生成 Intent，这种拆分没有带来可复用能力，反而破坏了会话级语义稳定性。

## 决策

### Agent 根引用一个不可拆分的 Prompt Pack Version

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：Prompt 模板正文属于 Recipe 文案作用域，保存即生效；operation 与变量白名单由代码定义。

无版本 Agent 根的当前组合固定为：

```text
Agent = Profile Version + Clarification Strategy Version + Prompt Pack Version
```

一个 Prompt Pack Version 同时包含：

- 方案对话的 Interaction Task/Repair Prompt；
- 已注册 `lexical`、`exercise` 内容执行阶段的 Task/Repair Prompt；
- 每项 Prompt 对应的变量白名单和输入输出 Schema 引用。

这些 Prompt 可以在运行时用于不同 LLM Call，但配置、校验、组合评测、激活和回滚必须以整个 Pack 为最小版本单位。Platform Core Policy 与 Content Domain Policy 仍是代码资产，不进入可编辑 Pack。

### Conversation 冻结完整 Agent 组合

> 已被 [ADR 0046](0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) 取代：Conversation 冻结代码定义与当前文案合并后的 `agent-resolved-configuration.v1` 快照。

Conversation 创建时冻结 Profile、Strategy、Prompt Pack 及代码 Policy 引用。已有 Conversation 后续 Turn、Scheme 编译和批准必须继续读取该冻结组合；后台激活新 Prompt Pack 只影响新建 Conversation。

Scheme Compiler 从 Conversation 冻结的 Prompt Pack 提取执行阶段 Prompt，连同正文、版本 ID 和 hash 写入不可变 Approved Scheme。它不得查询全局当前 Prompt。Worker 继续只消费 Approved Scheme/Run 中冻结的执行输入。

### Prompt 只在 Agent 配置管理

`/admin/settings/agent` 是所有可编辑 Prompt 的唯一治理入口，提供 Profile、Clarification Strategy 和 Prompt Pack 的不可变草稿、确定性校验、完整组合固定评测与原子切换。

`/admin/settings/generation` 保留路由以避免无意义的 URL 迁移，但产品名称改为“模型服务”，只管理 Provider、API Key、Model ID、环境开放、连接诊断、可选预估单价、调用记录和配置记录。该页面不创建、编辑、校验、评测或激活 Prompt，也不恢复中央 Routing Policy 入口。调用追溯可以只读展示已冻结 Prompt Pack 的版本或 hash。

## 对既有 ADR 的影响

- 本 ADR 取代 ADR 0018 第 5 节“Agent Interaction Prompt 与内容生成 Prompt 严格分离”的生命周期结论。不同调用职责仍然分离，但它们归属同一个 Prompt Pack Version。
- ADR 0018 的 Facts、Strategy、确定性 Compiler、不可变 Approved Scheme 和 Worker 冻结执行边界继续有效。
- ADR 0014 的模型可用性与使用方显式选择分离继续有效；“模型服务”不绑定使用方模型。
- ADR 0020 的 Provider Call Token 与可选预估费用观察继续有效。

## 后果

- 一次 Agent 组合切换能够完整表达对话到执行的 Prompt 语义，历史 Conversation 与 Scheme 可按 Pack 版本追溯。
- 修改任一阶段 Prompt 都会产生一个新的完整 Prompt Pack Version；当前阶段不支持跨 Pack 任意拼装局部 Prompt 版本。
- 数据库保留既有 Prompt Bundle 表作为 Prompt Pack 的物理存储，并增加执行阶段正文；旧 `content_stage` 行不再由新流程创建、选择或在管理端展示。
- 当前仍只有 `content_generation` Intent。未来若出现多个独立 Intent 或可复用执行工作流，应另行决定是为每个 Intent 配置 Prompt Pack，还是引入更细粒度、显式依赖的版本聚合，不提前建设通用 Prompt 平台。
