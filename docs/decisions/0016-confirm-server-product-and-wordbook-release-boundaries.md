# ADR 0016：确认服务端产品基线与按词本发布边界

- 状态：已接受
- 日期：2026-08-29
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

> 2026-09-24：F7 中“当前 Client MVP 仍面向托福与雅思短训练”保留为当时背景，不再定义 Client 产品定位。现行目标是以单词及其语境题目训练为核心，支持多种训练方向；见 Client [ADR 0022](../../../contexta-client/docs/decisions/0022-position-contexta-as-multi-wordbook-context-practice.md)。本 ADR 的服务端 F1–F8 边界继续有效。

## 背景

服务端早期从抽象产品方向逐步扩展出内容生成、审核、方案、批次和 Provider 治理。部分实现规格把为当时流程服务的技术关系提升成了长期业务规则，例如按考试方向组织生成合法性、通过 Wordbook Generation Track 绑定方案，以及把 Active Release 理解为环境级全局单例。这些推导不应继续代替产品确认。

在继续确认内容 Schema、方案细节、批次行为和正式 Client API 前，先冻结服务端不会随局部实现变化的 F1–F8 产品基线。

## 决策

### F1：服务端职责

`contexta-server` 同时承担四类职责：向 Client 提供版本化 REST API、承载内部管理端、运行独立 Worker，并以 PostgreSQL 作为业务事实源。管理端、API 与 Worker 复用同一领域 Service，不拆成彼此重复规则的独立产品。

### F2：管理端使用者

MVP 管理端只面向 Contexta 内部内容运营人员，通过 `editor / publisher / admin` 三类角色执行权限控制，不向普通学习者开放。未来角色或组织模型需要另行确认，不能由“通用平台”方向直接推导。

### F3：内容生产主流程

当前内容主流程为：创建或导入基础词条，离线生成候选 Draft Revision，人工编辑与审核，通过后组装不可变 Release，最后由 Client 读取已发布内容。生成、审核和发布是三个不同动作。

### F4：Client 模型边界

小程序、H5 与正式 Client API 不提供 Prompt、实时生成、运行时 Agent 解释或其他用户触发的模型调用。Client 只读取人工审核并随 Release 冻结的内容。

### F5：Revision 语义

Revision 使用 `draft → in_review → approved`，退回从 `in_review` 返回 `draft`。`approved` 只表示人工审核通过和文本冻结，不表示 Client 已可读取；修改 approved 内容必须创建新的 Draft Revision，不能覆盖历史版本。

### F6：Wordbook 语义

Wordbook 是面向学习组织和发布的词条集合，同一词条可以加入多个 Wordbook。Wordbook 不决定词条能否生成，不绑定 Generation Scheme，也不通过 Wordbook Generation Track 建立生成合法性。

### F7：内容方向与长期平台边界

内容不直接绑定 TOEFL、IELTS 等考试方向。Generation Scheme 负责定义当前内置领域允许的内容标准、生成规则和校验要求；同一词条可以因应用不同方案形成不同 Revision，最终由具体 Wordbook Release 选择采用哪个已批准 Revision。

Contexta 的当前 Client MVP 仍面向托福与雅思短训练；服务端长期可以扩展为内部通用学习内容生成平台，支持单词之外的内容方向。该长期方向不表示当前已经是外部多租户 SaaS，也不授权 MVP 提前开放任意 Schema、任意 Workflow、任意工具或自定义 Agent；这些能力必须结合未来 Client 形态单独确认。

### F8：Release 粒度

Release 属于一个明确的 Wordbook。每个 `(environment, wordbook)` 同一时间最多只有一个 Active Release，不再使用“每个环境全局只有一个 Active Release”的产品规则。

Release 可以只选择当前已经批准且通过发布前检查的 Wordbook 成员子集；计划成员不自动公开，也不要求 Wordbook 的全部计划词条准备完成后才能首次发布。扩充、替换或修正内容必须创建新的不可变 Release；激活与回滚只切换该 Wordbook 在对应环境的 Active Release，不改写历史成员。

## 对既有决策的影响

- ADR 0002 关于 Revision、Job、不可变 Release、Draft-only Agent 和历史回滚的决定继续有效；其后续文档中推导出的环境级全局 Active Release 约束由本 ADR 收窄为 `(environment, wordbook)` 唯一。
- ADR 0010 移除 Wordbook Generation Track 的决定继续有效。Wordbook 可以作为 Release 归属，但不是方案或生成运行的合法性前置。
- ADR 0012 的模块化内容与版本化 Client DTO 边界继续有效；`short-training.v1` 的具体模块、数量和题型仍待后续逐项确认，不由本 ADR 固化。
- ADR 0014 的模型治理决定不属于 F1–F8，本 ADR 不修改方案设计模型与词条生产模型的选择细节。
- 现有 Comet Spec 与本 ADR 冲突时必须重新对齐，不能继续把历史 Spec 当成更高层产品事实。

## 后果

- 正式 Release 的 Schema、Service、唯一索引、API 与迁移必须以 `(environment, wordbook)` 为激活范围，并通过真实 PostgreSQL 验证；当前 `/admin/releases` 仍是占位页，不得描述为已经实现。
- Client 读取和训练会话未来必须同时识别 Wordbook 与其 Active Release；正式 DTO、路径和会话冻结细节仍在 Release/API change 中确认。
- 当前产品文档、架构、Roadmap 和 Agent 规则必须把 F1–F8 作为后续 Shape 的上层约束；未确认的细节保持未决定，不得由实现便利反向补成业务规则。
