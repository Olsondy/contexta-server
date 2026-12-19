# 阶段 B1：管理员访问与内容 Schema 基线

> 状态：已完成阶段交付；历史阶段摘要，不作为当前实施清单。
> 阶段记录日期：2026-08-18；整理日期：2026-09-08。

## 阶段目标与交付

建立内部管理员访问、内容管理和人工审核基础。以下按既有阶段记录归纳，具体供应商版本、表结构与页面组合从现行架构和代码读取。

- 管理员身份、登录、Session、初始化与角色权限。
- 内容与审计数据基线，Service 权限检查和审计记录。
- 来源和词条的创建、编辑、查询、归档与恢复。
- Revision 历史、送审、批准、退回和审核队列。
- 管理端基础组件、主题、登录与内容管理页面。
- 早期生成、内容展示和临时发布的 Mock 交互原型；这些原型只属于阶段探索，不证明正式生成或 Release 上线。

## 历史验证记录

既有 B1 记录包含格式与类型检查、单元测试、真实 PostgreSQL 迁移与权限集成测试、Web 构建及迁移检查。手工验证记录包括未登录管理端重定向、管理员登录与 Session、登录后概览和只读数据库角色。

这些是既有阶段结果，本次没有重做历史验证；原命令与详细记录可从 Git 历史追溯。每次提交应执行什么检查由 [AGENTS.md](../../AGENTS.md#development-and-verification)统一规定，不能把历史命令清单当作当前固定门槛。

## 交接

[阶段 B2](stage-b2-content-generation-agent.md)接管持久化内容生成、内容投影以及后续编辑、媒体、Release、学习者身份与 Client API。当前完成度、待验收项和依赖顺序只在 B2 更新，本页不重复维护待办复选框。

早期进程内 Mock 与临时发布记录保留为历史证据，现行内容生成和发布边界从[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)读取。

## 设计与运行入口

- 管理员访问设计：[ADR 0006](../decisions/0006-adopt-better-auth-for-admin-access.md)。
- Revision、Job 与 Release 分工：[ADR 0002](../decisions/0002-separate-revisions-jobs-and-releases.md)。
- 管理端设计：[管理端 UI 规范](../design/README.md)。
- 管理员创建与轮换：[数据库运行手册](../../scripts/db/README.md#本地-homebrew-postgresql)。
