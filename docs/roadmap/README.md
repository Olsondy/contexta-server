# 阶段路线图

| 阶段与计划 | 状态与阅读用途 |
| --- | --- |
| [A：工程骨架](stage-a-foundation.md) | 已交付，保留阶段成果和交接摘要 |
| [B1：管理员与内容基线](stage-b1-admin-access-and-content-schema.md) | 已交付，保留阶段成果和历史验证摘要 |
| [B2：内容生成与后续交付](stage-b2-content-generation-agent.md) | 当前活动路线图，维护完成度、待验收项、证据链接与下一步 |
| [MVP 后能力](post-mvp-capabilities.md) | 已确定的后续能力方向，尚未排期；不作为 B2 验收项 |

当前待办从 B2 读取，A、B1 的历史交接项不再独立排期。已完成的单项功能可以验收并归档，不表示整个 B2 或生产能力已经验收。

尚未排期的后续能力集中记录在“MVP 后能力”；进入实施时，在 GitHub Issue 中形成具体范围与验收标准，影响长期边界的设计再写独立 ADR。路线图只保留目标、阶段和状态，不复制实现规格。

技术实现见[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)和[服务端架构](../architecture/server.md)，决策演进见 [ADRs](../decisions/)。新任务执行过程和验收证据按[工单约定](../agents/issue-tracker.md)保存在 GitHub Issues 和关联 PR；历史 `.scratch/` 记录已归档到 [contexta-resources `archive/server/scratch/`](https://github.com/Olsondy/contexta-resources/tree/main/archive/server/scratch)，路线图只链接对应结果。

文档更新职责统一遵循 [AGENTS.md](../../AGENTS.md#documentation-ownership)。
