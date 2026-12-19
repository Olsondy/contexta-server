# ADR 0096：随 Release 交付关联词，并按用途与主题维护学习优先级

- 状态：已接受（用户 2026-11-16 确认小程序关联词抽屉原型、词条管理学习优先级原型，并同意按本文实施）；已实施，2026-11-18 用户在本地完成管理端浏览器验收与微信小程序真机验收。staging 与 production 尚未部署：部署前须先执行 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 补充中的快照约束 DDL，再由部署脚本执行 `0010` 迁移
- 日期：2026-11-16
- 对应客户端：[Client ADR 0036](../../../contexta-client/docs/decisions/0036-show-related-vocabulary-and-learning-priority-on-the-word-card.md)
- 部分取代：[ADR 0044](0044-defer-learning-priority-to-editorial-assessment.md)（优先级归属 Revision、Draft 上编辑、Client 隐藏）
- 关联：[ADR 0091](0091-scope-content-by-purpose-and-source-owned-theme.md)（用途与主题构成内容身份）、[ADR 0095](0095-separate-base-word-management-from-content-operations.md)（词条管理）、[ADR 0027](0027-adopt-safety-first-wordbook-release-rollback-and-revocation.md)（Release 不可变与回滚）、[ADR 0002](0002-separate-revisions-jobs-and-releases.md)

## 背景

**关联词**已经随每条 Revision 生成并进入人工审核：存放在 `related-vocabulary.v1` 模块，属于 Revision 内容哈希。但 Release Content Snapshot 和正式 Client DTO 都没有带上它，小程序拿不到。本地 863 条 Draft 共 3648 条关联词。其中有两处是占位数据：

- `senseKey` 全部等于该词第一个词义，3648 条中 3648 条。`d151993` 之后的新生成已不再这样填，但历史数据的词义归属不可信。
- `meaningZh` 全部等于 `noteZh`，3648 条中 3648 条。

所以只有 `term`、`relation`、`noteZh` 三个字段可以交付。

**学习优先级**按 ADR 0044 存在 Revision 模块里，只能在 Draft 上人工设置，Client 不展示。这条路有两个问题：

- **改动成本高**：内容一旦送审或批准就冻结，改一次优先级就要复制出新 Draft、重新审核、再发布。历史内容量大，这样行不通。本地目前一条优先级也没有设置。
- **和展示维度不一致**：小程序按词本展示优先级，词本固定绑定一个用途和一个主题。同一个 Word 会出现在越来越多的“用途+主题”组合下，本地已经是每词 3 到 4 个组合，各组合需要各自的判断。

## 决策

### 1. 关联词随 Release 交付

- 新增 `release-content-snapshot.v3`，在 Release Item 首次激活时，按 `position` 顺序冻结该 Revision `related-vocabulary.v1` 的 `term`、`relation`、`noteZh`。不冻结 `relatedWordKey`、`senseKey`、`meaningZh`。v1、v2 快照保持原样。
- 正式 Client 的 `releaseItemContent` 增加 `relatedVocabulary: { term, relation, noteZh }[]`：
  - `relation` 取模块已有的枚举 `synonym | antonym | derivative | collocation | confusable`。目前生成只产出前四种。
  - 旧快照或没有关联词时返回 `[]`，不返回 `null`。
  - 列表摘要 `releaseWordSummary` 不带关联词。
  - 契约升级次版本到 11.3.0，同步 OpenAPI、fixtures、`docs/api/content-contract.md` 和 Client 的 `contracts/server/`。
- 关联词仍是 Revision 内容的一部分，跟 Revision 一起审核，不新增独立的审核状态。
- 首期不做“关联词本身也在词本里”的标记和跳转。

### 2. 学习优先级归属“用途 + 主题 + Word”

- **定义**：学习优先级是运营对一个 Word 在一个用途与确切主题下学习先后的判断。取值 `high | medium | low`，`null` 表示未设置。设置时必须填写中文理由。它不是客观词频，也不代表官方或机构结论。
- **共享范围**：同一用途、同一主题下的所有词本共用同一份值，这与 ADR 0091 中内容版本线的归属一致。
- **与 Revision 脱钩**：不再属于 Revision 内容、内容哈希或审核流程，修改不需要重新审核。Review Readiness 和 Release Readiness 不要求设置优先级。
- **存储**：新增只追加的评估记录表 `word_learning_priority_assessments`，每次设置或清除都追加一行：
  - 字段包括 `word_id`、`purpose_id`、`theme_id`、`level`（可为空，空表示清除）、`reason_zh`、`basis`、参考快照、操作人和时间。
  - `basis` 取 `editorial`（人工判断）或 `wordlist_reference`（采用了词表参考等级）。
  - 参考快照记录采用词表参考时的规则版本、词表和名次。
  - 每个 `(word, purpose, theme)` 取最新一行作为当前值。不原地修改，也不删除。
  - 单条和批量操作都写审计日志，批量操作写一条带对象数量和 ID 列表的记录。
- **可写范围**：只有当该 Word 至少属于一本该用途、该主题的词本时，才能写入。Word 离开词本后保留历史，但不再显示。已归档的 Word 只读。
- **权限**：读取需要 `content.read`，写入需要 `content.update`，并在 Service 层再次校验。

### 3. 词表参考等级（界面文案为“建议”）

- **确定性建议与采用**：由确定性规则从开放许可词表算出建议等级。词条管理仍支持人工采用；方案确认流程按下面规则自动采用。两种方式均记为 `wordlist_reference`，同时保存依据，例如“NGSL 第 312 位”。
- **方案确认时自动填写（用户 2026-11-17 确认）**：确认方案、词条收录到对应用途与确切主题的词本后，在同一事务内为本次选定词条填写未设置的优先级；覆盖新登记和复用的 Word，以及新建或加入已有词本。执行发生在内容 Run 入队之前，不要求存在 Revision，也不等待内容生成或质检成功。
  - 已设置的值和理由保持不变，包括人工判断和此前采用的词表值；词表无建议则继续未设置，不默认填低。
  - 共用现有建议规则、评估记录和审计；审计记录 `source: scheme_approval`、Batch、用途和主题，操作人沿用确认方案的管理员。方案确认失败时一并回滚。
  - 不增加模型调用，不在词条查询时写入，不自动扫描历史词条；历史数据仍由运营按范围采用建议。
- **规则不区分用途**：用途是运营登记的数据，代码不预设考试枚举（ADR 0051），所以各用途、各主题使用同一套规则，差异由人工判断体现。
- **候选词表**：首期使用 NGSL 1.2（通用高频）和 NAWL 1.2（学术）。两份词表页面均写明 “licensed under a Creative Commons Attribution-ShareAlike 4.0 International License”（2026-11-16 核对 newgeneralservicelist.com 的词表页；FAQ 中“least restrictive”的说法与之不一致，以词表页为准），允许商用和派生。
  - 义务：在小程序“关于”和 `resources/wordlists/` 的来源说明中署名（Browne, C., Culligan, B. & Phillips, J.），注明改动；对外分发的派生数据须沿用 CC BY-SA 4.0。我们只向 Client 交付已设置的三档等级，不分发词表本身或名次。
  - 不使用 `newgeneralservicelist.org`（非官方域名）。
  - 不使用：COCA（付费且未列明条款）、Oxford 3000/5000、Cambridge EVP 和各类考试大纲词表。
  - wordfreq（CC BY-SA 4.0）和 CEFR-J（注明出处即可商用）留作以后的补充。
- **数据存放**：词表数据和来源说明放在 `resources/wordlists/`，规则版本号随代码发布。官方只提供 NAWL 的网页版名次，没有可下载的名次文件，因此 NAWL 只看是否收录。
- **分界（规则 `wordlist-reference.v1`，用户 2026-11-17 看过覆盖率报告后确认）**：
  - NAWL 收录 → 高；NGSL 第 1001–2809 位 → 高；NGSL 前 1000 位 → 中；两份都没收录 → 不给建议，单元格显示“无建议”，不建议成“低”。
  - 只按词头精确匹配（不区分大小写）。词表的屈折形式会误配（如 `haven` 配到 have、`our` 配到 we），不参与匹配。
  - 覆盖率（本地 790 个未归档词条）：NGSL 前 1000 占 29%，NGSL 1001–2809 占 27%，NAWL 占 9.5%，两份都没收录占 35%。托福词本 72–80% 在 NGSL 前 1000；雅思词本 55–57% 两份都没收录。因此考试导向的分界不把基础高频词标成高优先级。
  - 采用时理由自动记为“依据词表：NGSL 第 312 位”或“依据词表：NAWL 收录”，评估同时保存规则版本、词表与名次。改分界必须升版本号。
- **没有词表时照常可用**：词表导入前或词表未收录时，界面显示“无建议”，人工设置不受影响。

### 4. 管理端：在词条管理与内容详情中维护

按用户确认的[原型](https://github.com/Olsondy/contexta-resources/blob/main/assets/server/prototypes/content/learning-priority/index.html)，在 `/dashboard/word-library` 的现有表格中实现。基础词条的新建、编辑、归档和批量归档不变。

- **新增筛选和列**：筛选区增加“用途”和“主题”，主题跟着用途联动；表格增加“学习优先级”列。
- **选定单个用途和主题时**：
  - 单元格显示当前值和理由；未设置时显示建议值。点击打开紧凑弹窗，可设置高、中、低或未设置，可一键采用建议，并填写理由。
  - 筛选行显示对应词本名。
  - 勾选后出现“设置优先级（N）”和“采用建议（N）”，确认框列出涉及的词和跳过的原因。
- **未选主题时**，单元格按等级与未设置数量显示分布：多主题按“高 → 中 → 低 → 未设置”展示非零项，已设置等级使用有细中性边框的胶囊，包含三阶信号条、等级文字和数量；未设置使用虚线边框标签，全部未设置时只显示“未设置 N”。仅有一个主题时，已设置直接显示无边框的信号条与等级，未设置显示不带数量的虚线标签。不再显示“已设置 X / Y”或线性进度条；分布紧凑横排并允许换行，最多四项。仅有差异时在下一行以 warning 圆点显示“与建议不同”（单主题）或“N 处与建议不同”（多主题）。整格仍可点击，保留主题总数与已设置数的可访问说明、键盘焦点环，链接按内容宽度排列，箭头紧跟内容且默认隐藏，仅在悬停或键盘聚焦时显现并轻微右移，减少动态效果时关闭位移。点击打开右侧 Sheet：
  - 列出该词全部主题，按用途分组，组标题显示已设置数量。
  - 可以搜索主题或词本名，按用途和设置状态筛选。
  - 点“设置”在该行内展开编辑，一次只展开一行。
  - 底栏提供本词的“按建议填写未设置”。
- **批量设置只在单个主题下提供**，避免把同一等级套到多个主题上。
- **“按建议填写未设置（N）”在任何筛选下都可用**：按“词条 × 主题”计数，范围是当前筛选结果的全部页，已设置的不受影响。
- **优先级筛选的选项随范围变化**：
  - 单个主题：高、中、低、未设置、与建议不同。
  - 多个主题：有未设置、有与建议不同、全部已设置。
- **内容详情同样显示和编辑**（用户 2026-11-17 确认）：内容详情按“词条 + 用途 + 主题”打开，与优先级维度相同。
  - 辅助栏在关联词下方显示当前用途与主题的值：等级、理由、最近设置人和时间；未设置时显示“未设置”。
  - 这个值不随正在查看的 Revision 变化，切换历史版本时显示同一个值。
  - 有 `content.update` 权限且词条属于该主题的词本时，可用与词条管理相同的弹窗编辑；写入同一张表、同一套审计，不改动 Revision，也不需要重新审核。
  - 词条不在该主题的词本中或已归档时只读。
- **不再使用 Revision 级入口**：删除原先写入 Revision `learning-priority.v1` 模块的编辑表单（`revision-learning-priority-editor`）和对应的 Service 写入函数。内容详情改为读写上面的按范围存储的值。

### 5. 发布时冻结

- **冻结时机**：Release Item 首次激活时，读取 `(词本用途, 词本主题, Word)` 的当前评估，写入快照 v3 的 `learningPriority` 和 `learningPriorityAssessmentId`。Client DTO 的 `learningPriority: high | medium | low | null` 形状不变，只是来源改了。
- **已激活的 Release 不受后续修改影响**。之后的修改需要发布新的 Release 才能让学员看到。界面在弹窗、Sheet 等位置提示“下次发布对应词本后对学员可见”。
- **只改了优先级也能发布**：词本详情显示当前值与生效版本不同的成员数，发布确认单把“学习优先级变化”列为一类变更。回滚重新激活历史 Release 时，使用该 Release 冻结的值。

### 6. 现有数据

- **旧模块只保留为历史**：快照构建不再读取 Revision 中的 `learning-priority.v1`，内容编辑 Service 也不再写入。模块 Schema 保留，用于读取历史 Revision。
- **不需要迁移**：本地库没有 Revision 级优先级；用户 2026-11-17 确认 staging 和 production 也没有。因此不写迁移脚本。
- **历史词条量大**，由运营在词条管理中按范围使用“按建议填写未设置”处理。

## 待确认

1. 小程序优先级的视觉与文案，见 Client ADR 0036。

已解决：词表参考等级的分界与采用时的自动理由，见第 3 节（2026-11-17）。

## 实施顺序

1. 确认本文后，先写正式 API 契约（11.3.0），同步给 Client。
2. 服务端：评估表 migration、评估 Service、词条管理的列、筛选、弹窗和 Sheet、快照 v3、发布差异与确认单，以及真实 PostgreSQL 集成测试。
3. 导入词表并确定参考规则的分界（2026-11-17 已完成，规则 `wordlist-reference.v1`）。
4. Client 按 Client ADR 0036 接入，在微信小程序真机验收。

## 取舍

- **仍放在 Revision 模块（ADR 0044 原方案）**：每次修改都要重新审核，历史数据处理不动。不采用。
- **每个 Word 只有一个全局值**：小程序按词本展示，不同用途需要不同判断。不采用。
- **按词本 ID 存**：同一用途、同一主题下的多本词本会出现不同的值，与 ADR 0091 的共用版本线冲突。不采用。
- **修改后立即生效、不随 Release 冻结**：违反“Client 只读取随 Release 冻结的内容”，回滚也无法复现。不采用。
- **让模型给出等级**：ADR 0044 的理由仍然成立，模型没有可核验的依据。改用确定性词表建议，由运营采用或在确认方案时自动填写未设置项。
- **独立页签，或在表格行里逐个列出各主题的标签**：前者被用户否决；后者在主题增多后无法扩展。最终采用“单个主题时显示值，多个主题时显示汇总，明细进 Sheet”。

## 与既有决策的关系

- **ADR 0044**：
  - 取代的部分：第 1 节的优先级归属 Revision、第 2 节的 Draft 编辑入口、第 3 节的 Client 隐藏，以及快照从 Revision 读取优先级。
  - 继续有效的部分：不由模型生成、`null` 表示未设置且不转成默认等级、不宣称客观词频或权威依据、审核与发布检查不要求设置优先级。
- **ADR 0095**：词条管理表格增加优先级列和用途、主题、优先级筛选。基础词条的增删改查和“单词纯文本”规则不变。
- **ADR 0091**：沿用“Word + 用途 + 确切主题”作为内容身份，优先级按同一维度归属。
