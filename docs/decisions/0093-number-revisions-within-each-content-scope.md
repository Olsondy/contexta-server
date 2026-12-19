# ADR 0093：Revision 编号按内容归属分别从 1 开始

- 状态：已接受（用户 2026-11-13 确认，包括重排既有编号）
- 日期：2026-11-13
- 取代：[ADR 0091](0091-scope-content-by-purpose-and-source-owned-theme.md) 中“现有 Revision 数字编号可保留历史值，不能为显示‘从 1 开始’重编号历史记录”一句；ADR 0091 的其余决定不变

## 背景

ADR 0091 让内容按 `(word_id, purpose_id, theme_id)` 形成独立版本线，但没有改变编号分配：生成、人工新建、从已批准内容复制和迁移导入都取“该 Word 的最大编号 + 1”，数据库唯一约束也是 `(word_id, revision_number)`。结果同一个词在不同主题下的第一份内容显示为 v1、v2、v3，例如 champagne 的“综合语境”“数据与趋势”“留学生活”三条内容线。运营按用途与主题查看内容，跨主题递增的编号既不表示该内容线修改过几次，也容易被误读为同一份内容的第三版。

## 决策

- Revision 编号在一个内容归属 `(word_id, purpose_id, theme_id)` 内从 1 递增；不同归属互不影响。唯一约束改为 `(word_id, purpose_id, theme_id, revision_number)`。
- 四个分配入口统一按归属取最大编号：Agent 生成落库、人工新建、从已批准内容复制（新编号为来源版本号 + 1，来源必须是该归属的最新版本）、迁移包导入。
- 跨归属的“最近一份内容”按创建时间判断，不再比较编号。
- 既有编号由 migration `0007_revision_numbers_per_content_scope` 一次重排：每个归属内按原编号顺序重新从 1 编号，`tts_bulk_export_items` 中保存的编号同步更新。Revision ID、内容、状态、审核记录和 Release 成员关系不变。
- 审计日志、已冻结的训练会话快照等不可变记录中出现的旧编号保持原样；追溯以 Revision ID 为准。
- TTS 导出包中同一个词的两条内容线可能都是 v1，音频目录在冲突时追加序号（`v1`、`v1-2`）；导入仍按清单中的 Revision ID 匹配，不依赖目录名。
- ADR 0091 的主题切换工具仍以七份领域基线为目标，账本同步只对齐这七行；之后的 migration 由 `pnpm db:migrate` 正常执行。

## 后果

- 内容详情、任务中心和词本页面显示的版本号表示该用途与主题下的第几版。
- 同一个词的不同内容线可以出现相同编号；任何需要唯一定位的地方必须同时带上用途与主题，或使用 Revision ID。
- 本地开发库已于 2026-11-13 执行重排，重排前的编号备份在 Git 忽略的 `.local/database-backups/20261113-revision-renumber/`。staging／production 尚无内容数据，无需重排；部署时照常执行 migration 即可。
