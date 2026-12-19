# ADR 0025：分离词卡阅读与逐题语境

- 状态：已接受
- 日期：2026-09-11
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

## 背景

Client 的产品结构已经确认：词卡背面展示一个 Word 自身的阅读内容；进入练习后，每道题由本题语境、题干、题型载荷、答案和解析组成。两者是独立内容，不应因为都包含英文正文和翻译而被建模成同一个“主阅读”。

ADR 0012 决定第一套短训练恰好包含一个 `anchor-reading.v1`，但没有决定所有练习题必须共享它。ADR 0023 的生成输出仍包含主阅读、迁移语境和题目引用。现行 `content-package-v2-adapter` 却把每道题的 `contextKey` 强制改成唯一主阅读，`short-training.v2` 校验随后又把这一实现固化为规则，这是对原决策的错误扩大。

2026-09-11 对本地 PostgreSQL 的只读核对显示：15 个 Draft Revision 共 150 道题，每个 Revision 的 10 道题都只引用同一个 `anchor_reading`；库中另有 31 条 `transfer` 语境，但没有任何题目引用。部分题干明确提及迁移语境，实际 `context_ref` 却仍指向主阅读，已形成不可发布的内容错配。

## 决策

- **词卡阅读**是一个 Word 在词卡背面展示的唯一一份经审核双语阅读内容。它不作为练习题的作答语境，也不与题目语境建立引用、复用或同步更新关系。
- **题目语境**是每道练习题自身不可缺少的内容。每道题必须拥有一份与本题题干、答案、证据和解析一致的双语语境；不同题目不能通过共享同一个语境记录省略该内容。
- 每道题目语境必须包含目标词，且同一 Revision 内不同题目的规范化语境正文不能完全相同。语境词汇题保持一至两句话，阅读理解题保持一个短段落；判断题按其考查方向使用相同规则。
  - 修订（2026-12-05）：语境词汇题仍必须包含目标词；阅读理解题考查读懂语境，语境可以不出现目标词，`targetText` 仍记录本词，Client 收到的该题语境不含高亮段。原因是题目场景按创作卡分散，适用面窄的词被迫硬塞进无关场景。
- Client 必须在题干和作答控件之前展示当前题目的语境。词卡背面只展示词卡阅读，不展示题目语境或词义例句候选。
- Client Experience DTO 分别提供词条级 `cardReading` 和每道题内聚的 `context`。Client 不接收内部 `anchor-reading`、`transferContexts`、`contextRef` 或词义例句候选，也不自行拼装二者的关系。
- 每道题的冻结内容以题型判别联合表达。P0 单选题固定四个选项，以 `solution.answer.optionId` 作为唯一正确答案事实；Option 不重复保存 `correct` 或角色。判断题直接保存布尔答案，不伪造成两个单选项，也不生成不适用的选项分析或干扰项比较。
- Release Item 返回冻结 `solution`，Client 仅在作答或主动查看答案后展示。正式账户只提交用户所选答案，Server 必须依据 Session 冻结内容独立判定正确性，Client 不能提交或决定 `correct`。
- 题目通用解析只保留一个中文 `explanationZh`，并可附带只引用本题语境的证据。单选题另按 Option ID 提供全部选项解析和一个最强干扰项对比；判断题不携带这些不适用结构。
- 内容生成输出必须直接产生一份词卡阅读，并为每道题产生对应题目语境。题目证据只能引用本题语境；确定性校验必须保证题目数与题目语境数一一对应、引用完整且正文一致。
- Revision 审核必须分别展示词卡阅读，以及每道题完整的“题目语境 → 题干 → 选项或判断载荷 → 答案 → 解析”。批准与 Release 冻结二者各自的内容，不能在发布或 Client 组装阶段临时复用另一方补齐。
- 当前系统尚未上线，数据库中的 15 个受影响 Revision 全部仍为 Draft。实现纠偏后直接按新契约重新生成并审核，不迁移为正式内容、不新增兼容用 `short-training.v3`，也不删除基础 Word、来源或 Wordbook 成员事实。

## 对既有决策的影响

- 取代 ADR 0012 中“一个 `anchor-reading.v1`”被实现为“全部题目共享主阅读”的具体内容形态；模块化内容标准、稳定引用、Revision 投影和版本化 Client DTO 等其余决定继续有效。
- 收窄 ADR 0023 中 `anchor reading + transfer contexts + questions` 的旧输出形态；单次完整生成、完整包校验、Prompt Pack、真实 Provider Adapter 和一个词条一个 Run/Job 等决定继续有效。
- 延续 ADR 0016 的说明：ADR 0012 的具体模块数量和题型不是更高层产品事实，可以在正式发布前按已确认 Client 体验纠偏。

## 实现影响

后续实现规格必须同时覆盖以下位置，不能只修改 Client DTO：

1. 内容生成 Task/Repair Prompt 与 `generated-content.v1` 输出 Schema；
2. 当前 `short-training.v2` 的模块形态、注册、跨模块规则与确定性校验；
3. `content-package.v2` 编译、关系投影和反向审核投影；
4. `word_revision_contexts`、`question_revisions` 及其一题一语境数据库约束和 migration；
5. 管理端 Revision 总览、逐题详情、编辑、送审和批准 Readiness；
6. Release Snapshot、Client Experience Assembler、正式 `/api/v1` DTO 与 OpenAPI；
7. Client 词卡背面和练习页的独立读取、展示、缓存与吊销清理；
8. Provider、内容标准、Repository、审核、Release 和跨仓 Client 契约测试；
9. 现有 15 个 Draft Revision 的失效处理与重新生成验证。

## 后果

- 同一单词的一组题不再反复展示完全相同的长阅读，每道题可以在不同语境中验证理解和迁移能力。
- Provider 输出体积与人工审核量会增加，但题目内容成为完整、可独立验证和冻结的业务单元。
- 词卡阅读和题目语境分别演进，修正其中一方仍需新 Revision，但不会迫使另一方在 Client 运行时承担未声明的语义。
