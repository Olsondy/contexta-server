# ADR 0043：在同一内容方案中按训练方向组织词本和执行

- 状态：已接受；训练方向身份与共用词表、目标由 ADR 0051 取代
- 日期：2026-09-24
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

> 2026-09-25：第 4 节的增量迁移实施方式已由 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 取代；训练方向与内容生命周期决策继续有效。

## 背景

产品以基础单词及其语境题目训练为核心。变更前，基础词条的 `word_exam_tags`、来源的 `program_codes` 把训练方向误放在基础数据上；澄清卡只允许固定的 IELTS/TOEFL 多选；方案确认只创建 Batch 和 Run，自动创建词本依赖一次性测试脚本。词本的 `program_code` 只能接受两个固定值，Release 又按单词的全局最新 Revision 做准备检查。因此，同一个基础单词分别生成两个方向的内容时，后生成的 Revision 会阻碍先前方向的 Release。

运营规则已确认：一个词本只代表一个训练方向；当请求明确包含多个方向时，只确认**一个**包含多个方向的方案，由一个 Batch 分方向执行；同一基础单词保持全局唯一，可在不同方向形成不同内容并进入不同词本；方向支持运营人员用自然语言指定的新名称；每本词本的名称由 Agent 建议、运营人员确认。方向只表示内容训练场景，不表示官方材料、机构授权或以考试为产品目的。

## 决策

### 1. 方向身份与基础数据

- 新增 `training_directions`，保存稳定 `id`、公开 `code`、展示 `name` 和规范化名称唯一键。IELTS/TOEFL 作为普通训练方向记录；新增“商务沟通”等方向时由确认的名称建立身份，同名复用，不根据名称推断官方内容来源。
- 基础 `words` 只保留唯一 lemma 与合法来源；`content_sources` 只描述来源和许可。移除 `word_exam_tags`、`exam_type` 和 `content_sources.program_codes` 及其管理端、筛选、TTS 导出引用。
- `wordbooks` 保存一个 `training_direction_id`，列表、详情和 Client 目录展示该方向的 `name`；Client 契约中的 `directionCode` 继续使用稳定 `code`。已有冻结 Release Snapshot 保持原样。
- `word_revisions` 保存生成时冻结的 `training_direction_id`。词条身份仍以全局唯一 `(normalized_lemma)` 为准；版本序号可以继续按词条全局递增，但“当前最新”在词本审核和 Release 中按 `(word_id, training_direction_id)` 判断。

### 2. 对话与确认

- 新版本 Clarification Strategy 允许一个或多个可自定义训练方向。用户一次说“雅思托福语境训练 10 个单词”时，Agent 将两个方向整理进同一份待确认方案，并确认准确的 10 个基础单词；每个方向对这 10 个单词分别生成内容，因此最多形成 20 个成功的 Draft Revision。没有明确确认的方向不进入执行。
- Agent 在待确认卡为每个方向分别建议词本中文名称和英文标题；运营人员可以修改，最终确认时同时核对方向集合、准确 Selection、内容模型、内容要求及各本词本的名称。模型建议只作为建议，不能自动批准。
- Approved Scheme 冻结方向集合和共享的 Selection。Batch 按方向拆分执行；每个 Run 的内容生成输入只包含该 Run 的冻结方向，模型输出的方向优先级必须精确对应，不能附加其他方向。旧 Conversation/Scheme/Run 保留原快照，新配置只用于新对话。

### 3. 原子建本与执行边界

- 在现有 `Scheme → Batch → Run（每词）→ Stage/Job` 之间新增 `generation_batch_directions`：每个方向执行组归属一个 Batch、一个冻结方向和一本自动创建的词本，下面是该方向的每词 Runs。组状态由 Runs 汇总，不另建一套 Job 状态机。
- 在**方案人工确认的同一数据库事务**内创建每个方向的词本及共享 Selection 成员、Approved Scheme、Batch、方向执行组和每个 `(方向, 单词)` 的 Run；用 Proposal ID 和 `(batch_id, direction_id)` 建立唯一幂等归属。现有 `(batch_id, word_id)` 与 `(scheme_id, word_id)` 活动 Run 唯一约束应改为方向作用域。词本不成为生成合法性的前置条件，也不被绑成 Scheme 的 Generation Track。
- Worker 只领取 Runs，按所属方向组的冻结输入生成方向专属 Draft Revision；失败和重试不重复建词本。词本成员可显示未开始、失败、草稿、待审和已批准状态。单方向失败不撤销其他方向已成功保存的 Draft。
- 人工编辑、新建 Revision、词本批量送审、Release Draft、激活准备和历史回滚均按词本方向找该词条的当前 Revision；跨方向 Revision 不互相遮蔽。Release 选入的 Revision 必须与词本方向一致，仍需人工审核通过和音频等现有发布检查。Agent/Worker 不审核或发布。

### 4. 迁移与兼容

- 当前系统尚未上线。使用版本化 Drizzle 增量迁移，不清空数据库，不删除管理员或学习者账户数据；本地迁移前词本和 Revision 数量均为零，因此没有旧内容回填。非本地环境若存在旧 Wordbook 或 Revision，必须在执行迁移前单独核对并处理，不能把本次迁移视作已经完成旧内容方向映射。
- 旧 Release 快照和学习事实继续按冻结内容读取；新方向约束只作用于新内容和新 Release。旧字段的删除迁移只涉及内容来源和词条考试标签，身份表不在 SQL 范围内。
- Client 远端模式改用服务端返回的词本名称及方向展示；Mock mode 夹具保持原样。若 Client 遇到此前未见过的方向 `code`，以返回的展示名呈现，不退化成“考试”分类。

## 验收条件

1. 创建“商务沟通”方向的方案、确认词本名称与 10 个准确词条后，数据库中只有一个方向、一本文本已确认名称的词本、10 个成员、一个 Batch 方向组和 10 个 Runs。
2. 一份同时包含“雅思”和“托福”方向、10 个准确基础单词的方案确认后，只有一个 Approved Scheme、一个 Batch、两个方向组和词本，每组 10 个成员与 10 个 Runs；基础词条仍只有 10 条。
3. 第二个方向产生新 Revision 后，第一个方向已批准的当前 Revision 仍可用于新 Release 和符合条件的回滚；跨方向 Revision 不能被误选入该词本。
4. 双方向自然语言请求形成一个待确认方案，Agent 不自行批准；Worker 失败、重试、确认重放不重复创建词本或方向组。
5. 基础词条、来源、词本和 Client 远端文案均不出现考试标签或备考定位；保留禁止仿制受保护材料和虚构机构授权的内容边界。
6. 版本化迁移在真实 PostgreSQL 验证，管理员和学习者账户记录数量保持不变；`pnpm check`、`pnpm type-check`、`pnpm test`、`pnpm build`、`pnpm test:integration`、`pnpm db:check` 通过。

## 与既有决策的关系

本决策细化 ADR 0016 的 F6/F7：Wordbook 仍是学习组织与发布集合，训练方向不决定基础词条或生成的合法性；但新内容的 Revision 和 Wordbook Release 必须共享已确认方向。其余 F1–F8、Draft-only Agent、人工审核与发布边界不变。
