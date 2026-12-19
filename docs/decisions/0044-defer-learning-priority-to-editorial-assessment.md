# ADR 0044：暂停自动学习优先级，保留可选的人工判断

- 状态：已接受；优先级归属 Revision、Draft 编辑入口与 Client 隐藏三项已被 [ADR 0096](0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md) 取代，其余结论继续有效
- 日期：2026-09-25

## 背景

现行 `learning-priority.v1` 是必需内容模块：真实模型随每条 Draft Revision 按训练方向给出 `high / medium / low` 和理由，Review 与 Release 要求该模块完整，Client 展示等级。这个判断有 Prompt 规则，但没有可核验的语料统计或逐词证据；“词频”等文案尤其容易被误认为客观频率。运营人员已明确：MVP 暂停 Agent 生成等级，服务端保留人工编辑能力，Client 暂时隐藏入口，待判断依据完善后再评估是否开放。训练方向仍用于选择词本和生成语境内容，不作为优先级的评分维度。

目前不存在 `words.learning_priority` 之类的独立 SQL 列；优先级存于 `revision_content_modules.payload`，属于 Revision 内容及其哈希和审核生命周期。本决策保留这条归属，不把优先级扩展成基础 Word 或 Source 的固定属性。

## 决策

### 1. 优先级是可留空的人工内容判断

- 新生成的 Draft 默认没有优先级；`null` 表示未设置，不转换为 `low`、`medium` 或其他等级。未设置不影响生成成功、送审、批准、音频准备或 Release 激活。
- 运营人员可以在 Draft Revision 上设置或清除一个 `high | medium | low` 值。设置时填写中文判断理由，依据类型固定为 `editorial_assessment`；不再保存 `directionCode` 或沿用方向相关的 `learning-priority-rubric.v1`。Reason 是运营判断说明，不宣称语料统计、词频或第三方权威依据。
- 同一基础 Word 的不同 Revision 可以各自有或没有人工判断；系统不从训练方向推导值，也不要求同一 Word 的全部 Revision 等级相同。这是现有 Revision 归属的延续，不新增 Word 级共享评分。若以后需要跨词本唯一评级，应单独设计其证据和版本生命周期。
- `in_review`、`approved` 和已冻结 Release 保持不可编辑。修改已批准内容时按现有规则从同方向 Approved Revision 复制为新 Draft，再人工编辑、审核和发布；历史值不原地改写。

### 2. 生成、内容标准与管理端

- 当前 `generated-content.v1` 输出直接移除 `learningPriorities`；Task/Repair Prompt、Zod 输出契约、Mock Provider、内容编译和确定性校验不再要求模型给出优先级，也不再检查优先级覆盖 `targetDirections`。这不改变方案方向、选词、题目数量、题型或其他内容生成规则。
- 直接调整尚未上线的 `short-training.v2` 内容标准和 `short-training-workflow.v2`：生成工作流不生产优先级模块；Revision 中 `learning-priority.v1` 模块可选，载荷为无方向的单值人工判断。保留现有协议标识，避免为未上线内容叠加兼容版本；本地旧内容记录在保留管理员和学习者身份数据的前提下清理。
- 管理端在 Draft Revision 提供明确的等级选择、理由和清除操作，调用现有内容编辑 Service 的事务、权限、内容哈希、关系投影与审计边界。当前通用 JSON 编辑器不足以作为唯一的人工维护入口；人工设置的内容在详情和审核视图中明确标记为“编辑判断”，未设置显示“未设置”。
- Review Readiness 和 Release Readiness 只校验**存在的**人工优先级模块是否有效，不因缺失模块阻断内容；修订方向身份仍由 `word_revisions.training_direction_id` 与词本关系校验，不再借用优先级数组判断方向。

### 3. Release、API 与 Client

- 现有 Release Snapshot 冻结可空的优先级值，且不在优先级中存储词本方向。本地旧内容和 Release 在清理范围内；管理员与学习者身份数据保留。
- 正式 Client 内容 DTO 暂保留 `learningPriority` 键，但改为 `high | medium | low | null`，由 Release 冻结值映射；不存在时返回 `null`，不使用客户端默认值。同步 OpenAPI、夹具、生成类型和 Client remote adapter。当前系统未上线，此 DTO 调整随同一跨仓版本发布。
- Client 首页不显示优先级文字、等级条及说明入口；收藏页不显示频次／优先级标签，也不按等级排序或选择默认词本。多词本收藏仍保留词本名称、最近收藏词本的默认入口及 `+N` 的词本选择能力。Client 的 Mock mode 原始数据保持不变，但同样不展示优先级入口。
- 今后重新向用户开放等级前，需单独确认评分依据、人工审核口径、可验证证据、文案和回填／发布策略；仅有字段或人工值不自动授权 Client 展示。

### 4. 数据与实施边界

- 此方案不新增优先级 SQL 列，也不删除管理员、学习者与身份数据。先只读核对本地内容与 Release 数量，随后清理不再符合当前协议的本地生成数据；不改写或重置用户身份与账户。
- 更新当前 Prompt Pack 配置，使后续新方案使用无优先级输出；已经冻结的本地旧方案与运行记录随内容清理，不为尚未上线的内容保留新增协议版本。
- 服务器与 Client 文档同步删除“按方向评估学习优先级”“客观词频”等当前规范，历史 ADR 和归档规格保留原文，由本 ADR 明确取代其优先级结论。

## 验收场景

1. 不设置优先级：真实／Mock 生成均不产出等级，Draft 可送审、批准并激活 Release；冻结值和正式 Client DTO 为 `null`，Client 两个入口均不显示等级。
2. 人工设置、修改或清除：仅 Draft 可操作；设置值限定 `high | medium | low` 且理由非空；修改重算内容 Hash，审核后 Release 冻结对应版本，旧 Release 保持不变。
3. 一个 Scheme 含两个训练方向，同一 Word 生成两个方向的内容时，两条 Draft 都不自动带等级；人工只设置其中一条，不影响另一条的审核或发布，方向校验仍成立。
4. 收藏跨多个词本时仍可按词本名称选择进入相应语境练习；默认词本仍由最近收藏上下文决定，优先级不参与排序。Client Mock 数据文件无改动。
5. 当前 Snapshot 和 API 对 `null` 与人工值均可无损投影。服务端必需检查及涉及数据库查询的真实 PostgreSQL 集成验证通过，Client 必需检查、小程序构建与产物检查通过。

## 与既有决策的关系

本决策取代 ADR 0043 第 2 节“模型输出的方向优先级必须精确对应”及此前“学习优先级按学习方向生成”的产品／内容标准结论。ADR 0043 的训练方向身份、自动建本、分组执行、方向专属 Revision、审核与 Release 隔离继续有效。ADR 0002 的 Draft／人工审核／不可变 Release 边界继续有效。
