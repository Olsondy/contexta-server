# ADR 0041：正式发布前重置数据库迁移基线

- 状态：已接受
- 日期：2026-09-16

> 2026-09-25：预上线的 `0006`–`0008` 已按 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 合入原六段基线；下文“后续从 `0006` 增量生成”的结论由该决策取代。

## 背景

项目尚未完成生产发布，现有 44 条 Drizzle migration 记录了开发期的多轮 Schema 探索，其中包含字段增删、一次性回填和已结束的兼容重建流程。继续把这些历史步骤作为新环境初始化路径，会扩大部署时间、失败面和审查成本，也会让已经不再成立的中间状态进入正式发布基线。

当前 Drizzle Schema、已接受 ADR 与可运行代码已经定义最终数据库结构。部分追加式审计、学习事实不可变性及学习者关闭能力依赖手写 PostgreSQL 函数和触发器，不能只靠 Drizzle Schema 自动生成。

## 决策

- 删除开发期 44 条 migration 及其 metadata，使用当前 `src/db/schema` 按依赖顺序生成 6 条领域基线：`foundation`、`generation_governance`、`content`、`generation`、`learner` 和 `tts`。
- 把最终有效的 7 个 PostgreSQL 函数和 8 个触发器放入其所属领域基线，并继续撤销 PUBLIC 执行权限；两个 `SECURITY DEFINER` 业务函数只授权给由 migrator 角色名确定的 application 角色。
- 基线直接创建最终列、约束和索引，不包含 `ADD COLUMN`、`DROP COLUMN`、历史兼容回填或业务数据迁移。为解决建表依赖顺序，外键继续允许使用 `ALTER TABLE ... ADD CONSTRAINT`。
- 基线只支持空数据库初始化，不为已经应用旧迁移链的数据库提供原地升级路径。
- 删除仅服务于旧迁移链的业务数据重建授权、脚本和专项测试，使标准 `pnpm db:migrate` 恢复为单一迁移入口。

## 后果

- 本地数据库必须删除并通过 `pnpm db:bootstrap` 重建；旧的本地业务数据和管理员身份不会由基线保留。
- staging 或 production 若存在非空数据库，必须在应用本基线前另行形成经审核的数据迁移、备份和回退方案，不能直接运行本地重建步骤。
- 后续 Schema 变化从 `0006` 继续生成增量 migration，不修改 `0000` 至 `0005` metadata。手写数据库对象仍需在 SQL migration 中显式维护和验证。

## 验证

- 在隔离空数据库按顺序执行 6 条新基线，并核对表、enum、列、约束、索引、函数和触发器目录；
- 对照旧 44 条迁移全部应用后的最终数据库结构，确认仅存在等价的 enum CHECK 规范化差异；
- 扫描基线 SQL，确认不存在列增删和顶层历史回填语句；
- 重建本地数据库后运行数据库角色、集成测试、migration 检查及项目完整验证。
