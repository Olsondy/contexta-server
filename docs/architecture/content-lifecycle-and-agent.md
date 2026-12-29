# 内容生命周期与 Agent 边界

> 用途：内容从登记到发布的状态与冻结规则、Agent 当前流程、统计口径和护栏的唯一文档。
> 代码核对日期：2026-12-22

本文只写当前规则与代码入口，以仓库代码为准；背景与取舍见各节引用的 ADR，完成度与验收证据见[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md)，术语见 [CONTEXT.md](../../CONTEXT.md)。相关内容的位置：

- 音频的归属、生成、导入导出、播放与语音服务 → [语音与音频](speech-audio.md)
- 页面组合与交互 → [管理端 UI 规范](../design/UI_DESIGN.md)
- 目录、依赖方向与路由职责 → [服务端架构](server.md)
- 已有数据环境的归属切换 → [数据库操作说明](../../scripts/db/README.md#已映射历史数据的最终切换)，不能直接重跑基线

## 1. 内容生命周期

生成、审核和发布是三个独立动作。登记基础词条不会调用模型；运营人员确认内容方案后才创建后台生成任务。

```text
登记全局唯一基础词条（不绑定来源、不创建空草稿）
→ 内容运营助手澄清要求、确认词条与内容模型
→ 人工确认每个用途的内容主题、场景范围、目标词本与准确词条
→ 同一事务创建或复用主题／范围、词条与词本，并创建 Scheme、Batch、用途执行组、成员及 Runs
→ Worker 按冻结的用途、主题及范围生成并校验完整候选
→ 保存绑定 Word、用途、主题及范围修订的 Draft Revision
→ 人工编辑并重新执行确定性校验
→ 提交审核 in_review → 审核通过 approved
→ 在词本详情发布：已批准且通过检查的成员进入 Release
→ 激活并冻结 Release Content Snapshot
→ Client API 读取并由 Client Experience Assembler 包装冻结快照
```

| 对象 | 状态 | 职责 | 依据 |
| --- | --- | --- | --- |
| Job | `pending → running → succeeded / failed / cancelled` | 执行与恢复 | [ADR 0002](../decisions/0002-separate-revisions-jobs-and-releases.md)、[ADR 0023](../decisions/0023-adopt-single-pass-configured-content-generation.md) |
| Revision | `draft → in_review → approved`，退回到 `draft` | 内容版本；批准表示文本冻结，不表示 Client 可读 | [ADR 0002](../decisions/0002-separate-revisions-jobs-and-releases.md) |
| Release | `draft → active → inactive` | 首次激活冻结成员的内容快照 | [ADR 0016](../decisions/0016-confirm-server-product-and-wordbook-release-boundaries.md)、[ADR 0027](../decisions/0027-adopt-safety-first-wordbook-release-rollback-and-revocation.md) |

### 内容归属

- 内容按 `(word_id, purpose_id, theme_id)` 形成独立版本线，Revision 编号在每条线内从 1 递增（[ADR 0091](../decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)、[ADR 0093](../decisions/0093-number-revisions-within-each-content-scope.md)）。
- 主题独立于来源，名称全局唯一；场景范围只能追加修订，当前范围取最大修订号。主题改名或扩展场景不转移已有归属，也不回写冻结的方案、Run、Revision 或 Release。
- 用途登记在 `learning_purposes`，在方案确认或手工建本时显式选择；`code` 由服务端根据规范化名称生成，代码不预设考试枚举，用途名称也不是词条或来源的固有属性（[ADR 0051](../decisions/0051-separate-wordbook-learning-purposes-from-content-scenes-and-safeguard-release-replacement.md)）。
- 来源只记录外部导入内容的出处。Agent 生成、人工原创与环境迁移的内容不引用来源，由 `creation_method`（`agent`、`manual`、`import`）说明产生方式（[ADR 0113](../decisions/0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md)）。
- 一本词本固定一个用途和一个主题。归属相同的词本共享内容；缺少本主题内容的成员保持待生成，不用其他主题补位。
- 词本成员顺序在收录时确定：新建词本整本随机排序；向已有词本加词时只在新词之间随机排序后接到末尾，已有和恢复的成员保持原位；内容迁移导入沿用内容包中的位置。Release 冻结该顺序，付费词本的试学词取其前若干个。
- 基础词条的登记、改名、归档与恢复独立于内容管理（[ADR 0095](../decisions/0095-separate-base-word-management-from-content-operations.md)）。

### Draft 与审核

- 任何生成结果都先成为 Draft。结构、安全或一致性校验失败不保存部分 Draft，Provider 也不输出可由人工接受的自报警告。
- 编辑 Draft 时原子重建关系投影、重算内容哈希，并运行同一套校验。
- 手工复制新版本，只能从该词条相同用途、相同主题的当前最新 Approved Revision 完整复制。
- 人工录入只选择用途和主题，提交完整结构化内容创建 Draft，记为 `manual`，不要求也不伪造方案或 Run。这个入口只用于原创内容，不选择来源。
- 复制和录入都要求同归属没有进行中的生成任务；录入还要求最新版本已批准，避免同一条内容线上并存两份待处理内容。
- 单条送审、词本批量送审、单条批准和最多 100 条的原子批量批准共用 Review Readiness。在词本内批量批准时，所选草稿在同一事务内先送审再批准，两步各写审计。
- 退回必须填写原因。批量退回最多 100 条、共用一条原因，只退回仍在审核中的版本，其余跳过并计数，每条各写审计。

### 发布与回滚

- 每个 `(environment, wordbook)` 最多一个 Open Draft 和一个 Active Release，可以只发布已准备的成员。激活使用预期 Active ID、幂等键与词本级事务锁原子替换版本。
- 管理端在词本详情一步发布，不逐词挑选（[ADR 0056](../decisions/0056-publish-wordbooks-from-their-detail-page-without-member-selection.md)）。`getWordbookPublishPlan` 把成员归为新增、更新、保留、移除或暂不能发布；`publishWordbook` 在同一事务内重算同一计划，创建或复用 Open Draft 并激活。发布集合是最新内容已批准且通过内容检查的全部成员。
- 已发布词条在新版本审核通过前保留线上内容，沿用当前 Release 中冻结的快照（[ADR 0112](../decisions/0112-keep-published-content-until-its-replacement-is-approved.md)）。
- 查看词本用 `getWordbookPublishOverview`：形状相同，但不加载内容包、把已批准成员视为通过内容检查，也不检查生产环境的 mock 内容，因此可能多算可发布成员。确认单和发布事务始终使用完整计划。
- 词本已归档、缺少英文标题或有效封面时不能发布；没有变更或成员超过 500 个时拒绝。生产环境拒绝 mock 内容。
- 确认的成员集合与服务端重算不一致时按冲突拒绝。会让已发布成员离开时，必须带上一致的 `confirmedRemovedWordIds`；审计记录移除的词条和前后公开数。
- 缺失或过期的音频冻结为 `null`，不阻断发布；当前有效绑定的文件完整性异常阻断整次发布（[ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md)）。同一 Revision 的音频引用或学习优先级变化也算更新。
- 首次激活冻结 `release-content-snapshot.v3`，包含音频引用、关联词和学习优先级；历史 v1、v2 快照只读。
- 回滚是重新激活历史 Release，与发布走同一套就绪检查：成员须仍引用同一归属下当前最新的 Approved Revision（沿用线上快照的成员除外），且该 Release 未被吊销。
- 紧急吊销仅 `admin` 可执行，须复核词本名称并填写原因，不可逆，也不自动回退旧版。
- `getReleaseDraftBaseline` 与草稿编排函数只供内部与历史兼容。

### 学习与 Client 读取

- 内容模块通过 `ClientReleaseReader` 与 `LearningReleaseReader` 提供读取，学习模块不直接连接内容 Repository。`src/modules/client-api` 只通过公开字段白名单映射。
- 创建训练 Session 时冻结 Release、Revision、Snapshot Hash、用途与题目顺序。
- 激活新 Release 的同一事务内，Revision 已变化的进行中 Session 被 supersede；Revision 未变（包括仅音频变化）时保留原会话的冻结内容。
- 吊销的同一事务内，相关 Session 被 revoke，并清理可操作的复习投影。之后训练内容、词卡阅读、题目与音频都不可用；有学习历史的账户只能从冻结快照读取 Word、基础发音与 Sense 白名单（[ADR 0029](../decisions/0029-retain-safe-read-only-vocabulary-after-release-revocation.md)）。
- `LearningFactsService.getTrainingSession` 与 `getLearningState` 分别提供会话恢复和冷启动聚合，协议层不得绕过它们拼接 Repository 数据。

### 历史数据兼容

- ADR 0113 之前的 `generation-input.v1` Run 及快照只读保留，新 Run 一律使用不含来源的 `generation-input.v2`。
- 缺少主题的旧 Run 只能通过明确的执行组迁移审计解析归属：方案、用途、词本、来源、主题、范围和 Selection 必须一致，映射缺失或有多个都拒绝执行。人工重试把解析结果冻结到新 Run 并记录迁移审计 ID（[legacy-content-ownership.ts](../../src/modules/content/generation/legacy-content-ownership.ts)）。
- 未确认主题的旧提案保留原记录，但不能直接确认，须在新需求中重新澄清。
- 缺少当前内容标准、内容 hash 或后来新增模块的旧 Revision 标为历史内容：可查看，不能编辑、送审或发布，重新生成后进入当前流程。

## 2. 对话与方案确认

### 意图与查询

- 助手注册内容生成、词本查询、内容统计和任务查询四种意图。模型在 `agent-turn-output.v1` 的可选 `intent` 中声明，缺省按内容生成处理（[ADR 0120](../decisions/0120-route-query-turns-by-declared-intent-and-show-business-steps.md)）。
- 查询先由授权工具读取业务事实再回答。模型调用过该意图的查询工具时采用其正文；否则服务端执行兜底工具（`list_wordbooks`、`get_content_statistics`、`list_tasks`），只用确定性文案。
- 结果完整且能关联真实 Tool Activity 时，另外形成受限的 `agent-query-result.v1` 摘要；缺少证据或结构不合法时只保留已验证的公开文本。

### 处理过程与停止

- 处理过程只展示业务步骤：模型先调用无副作用的 `understand_request` 复述理解，查询工具给出结果，生成轮再由 Service 追加 `record_requirements` 与 `next_step`。文案由 [agent-process-steps.ts](../../src/modules/content/generation/agent-process-steps.ts) 生成，读取配置、校验等内部步骤只留在轨迹。
- Turn 阶段事件只表达真实执行：执行阶段由实际 Tool Activity 触发，按稳定 Call ID 合并。Provider 或流异常进入 `failed`，用户停止进入 `interrupted`，二者都不发送完成事件。刷新后只恢复终态，不重演瞬态阶段，也不保存或推断隐藏推理。
- 助手头像只是这些公开阶段的前端投影，不新增协议或业务状态。
- 每轮模型请求的总超时为 120 秒，与停止后的收尾查询相互独立。
- 停止回复沿用 HTTP AbortSignal：之后的事件被丢弃，新的业务写入前检查取消；已开始提交的服务调用允许完成，不回滚既有事实，也不取消 Batch。流适配器等准备流程退出后，才保存公开部分回复和 `interrupted` 终态。
- 前端最多等待 30 秒确认收尾；未确认时保留当前内容、阻止下一轮并允许重试。首条消息没收到响应头时，可按已发送的 Turn ID 恢复会话。

### 会话与 Objective

- “新建会话”先是浏览器草稿，首条有效消息提交时才创建 Conversation。例外是词本详情的“生成内容”：先创建空会话，预填内容只留在当前标签页的待发送输入中，手动发送后才调用模型（[ADR 0098](../decisions/0098-generate-unready-wordbook-members-via-content-assistant.md)）。
- 一个会话可以依次处理多个独立 Objective，切换、暂停和恢复由服务端管理。每个 Objective 开始时冻结当时的 Agent 配置（见[配置冻结](#文案与配置冻结)）。

### 澄清

- 一份方案支持一至八个用途，每个用途一个执行组；同一用途的多个主题分开形成方案与 Batch。
- 要求组的顺序是：学习用途、用途要求、词本去向、生成目标、训练形式。先确认用途清单，再按用途收集说明、目标、难度、场景、词本与选词，最后确认共用的题量、题型、阅读长度与解析要求。
- Facts 按方案级和用途级隔离：`*` 要求分别写入每个用途，移除用途使对应 Facts 失效。同一问题组通过 `scheme-clarification.v5` 卡片原子提交，建议只有明确采用才成为 Fact。
- 用途说明、学习目标与内容场景的建议必须完整覆盖用户所述范围，多个建议只能侧重不同；内容场景大约每 10 个词配一个（[ADR 0108](../decisions/0108-confirm-whole-purpose-scope-and-list-answers-in-clarification.md)）。
- 列表类建议采用时保留原始条目，不按标点重新拆分；自行填写按行拆分，只有单行输入才按逗号与顿号拆分。
- 首轮待确认项是用途清单时，服务端推算下一组问题，随 `pendingClarification.upcoming` 交给模型，模型只为这一组给建议（`stepAfterPurposeList`）。
- 提交澄清卡后要求仍未齐全时，前端发起一轮续跑：不新增用户消息，以该回答作为本轮输入。同一回答只能续跑一次，之后已有新输入时拒绝；要求齐全时直接形成方案。

### 选词、词本与主题

- 选词推荐保存完整集合并要求明确采用，不能替换为其他词。运营在推荐之后确认了自己的词表时，以该词表为准（`outstandingRecommendedWords`）。
- 词条不必已登记：`targetWords` 中未登记的词只保存词形，确认卡标出新登记与已归档的词条。查询、澄清、推荐和提案都不创建 Word、来源、主题、词本或后台任务。
- 只给书名或网址的第三方词表不视为已复现，系统不联网核对；`wordListSource` 只保留选词出处审计。
- `get_scheme_context` 读取真实的用途、词本和可用主题。点名的 `targetWordbook` 解析为唯一实体并沿用其用途和主题，也可用 `targetTheme` 复用已有主题；词本与需求冲突时拒绝静默改绑。
- 未指定已有主题时提出新主题，由方案卡确认，不因同名或场景相似自动归并；名称与实体必须一致。未登记的用途须显式确认后才能创建。

### 确认方案

- 确认需要批准内容的权限（`publisher`、`admin`）。
- 方案建议加入已有词本时，必须明确选择加入或不加入，不能省略（[ADR 0065](../decisions/0065-join-the-wordbook-that-already-holds-a-schemes-words.md)）。
- 确认卡逐用途展示词本去向、主题、场景范围、精确词条和可复用内容。只有同一归属下最新的已批准内容可复用，复用不创建 Run，运营可改为重新生成。
- “内容生成模型”列出当前允许执行 `content_generation` 的模型。对话模型在列表中时默认选中，否则须手动选择。请求省略 `contentModelVersionId` 时沿用对话模型，并校验其生成能力。
- 服务端重新核对提案 hash、预期范围修订、归档状态、权限、模型、词表及并发，在同一事务内完成登记、收录、冻结与建批；任一步失败全部回滚。
- 方案与提案使用 `approved-generation-scheme.v2`、`approved-scheme-proposal.v2`，v1 只读可解析。Selection 最多 500 个成员；全部复用时 Batch 以零 Run 完成。规则依据 [ADR 0042](../decisions/0042-use-proposal-conversation-model-for-content-generation.md) 与 [ADR 0091](../decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)。
- 收录成员后、Run 入队前，`fillSchemeLearningPrioritiesWithTransaction` 在同一事务内按词表建议填写未设置的学习优先级，保留已有值，无建议时留空。
- 新词本的描述由既有对话调用拟写，可编辑或清空，不成为 Fact，也不进入生成要求；加入已有词本时不覆盖描述。描述最多 40 个 Unicode 码点，历史超长描述保留，修改时须缩短（[ADR 0090](../decisions/0090-propose-wordbook-descriptions-before-scheme-approval.md)）。
- 已确认方案在右侧产物面板查看，见[产物面板](../design/UI_DESIGN.md#产物面板)。

## 3. 后台生成

### 执行输入

- Worker 只消费冻结的执行输入，不读取聊天历史、当前 Agent 配置或默认模型，也不用主题的最新范围重新解释历史任务。
- 每个 `(单词, 用途, 主题)` 一个 Run/Job、一个 `content` Stage；每个 Run 只冻结当前用途执行组的一个 `targetPurposes` 码。同归属的活跃任务去重，不同主题互不阻塞。
- 执行快照只负责执行、原条件重试与审计；审核、发布和页面展示读取 Revision 内容与稳定关系字段，如 `origin_generation_batch_id` 与 `retry_of_generation_run_id`（[ADR 0039](../decisions/0039-separate-generation-execution-snapshots-from-content-read-models.md)）。
- 真实 Provider 与非生产 Mock 使用同一套输出校验和 Draft 持久化。内容结果只形成 Draft，Worker 不送审、不批准、不发布。

### 执行 Prompt

- 内容生成调用不带工具，system 使用 `content-execution-policy.v1` 与 `content-domain-policy.v2`，后者禁止使用、改写或引用未经授权的第三方内容；执行快照为 `content-generation-execution.v2`。方案的 Policy 过期校验比较的是对话侧版本。
- `{{purpose}}` 给出当前用途的名称和说明，不含用途码；学习目标、难度、场景与共用规则经 `{{scheme}}` 出现一次。其他用途的要求不进入该 Run，执行 Prompt 不含来源。
- `{{difficultyGuide}}` 说明当前用途冻结的难度：由代码持有，只渲染通用要求和当前级别（[ADR 0121](../decisions/0121-describe-purpose-difficulty-levels-in-the-generation-prompt.md)，[difficulty-guide.ts](../../src/modules/content/generation/difficulty-guide.ts)）。
- `{{creationCard}}` 放置本词创作卡（见下）。冻结模板缺少这两个变量时，渲染器把内容追加到末尾。
- 按指定模型执行的内容生成温度固定为 0.7，推理模型可能忽略。单个模型可设置思考等级（`thinking_mode`：默认、关闭、低、中、高），建批次时非默认值冻结为 `routingSnapshot.content.thinking`，重试沿用。OpenAI 兼容 Chat 发送 `reasoning_effort`，Responses 发送 `reasoning.effort`，关闭对应 `none`；`cli-bridge` 的 Codex 只提供默认、低、中、高。Antigravity 的等级包含在模型 ID 中，与 Anthropic 协议一样不提供此设置。可选范围由 [thinking-modes.ts](../../src/modules/content/generation/thinking-modes.ts) 决定。默认不发送任何字段，由上游决定。
- Provider Call 记录本次的思考等级与 `reasoning_tokens`。思考 Token 已包含在输出 Token 中，不重复计入总量或费用；上游未报告时记为空，不记为 0。

### 创作卡

逐词调用互不可见，只换词条会让模型把一本词本反复写成同一个故事。因此每个词带一张由代码分配的创作卡（[ADR 0107](../decisions/0107-spread-wordbook-content-with-code-assigned-creation-cards.md)，[creation-card.ts](../../src/modules/content/generation/creation-card.ts)）：

- **场景**：按该词在冻结 Selection 中的位置，轮流取当前用途已确认的场景。
- **篇章类型、推进方式、人物、开头方式与行业视角**：以“用途 + 主题 + 词条”为种子从代码素材池抽取。同一词重试得到同一张卡，在用途或主题不同的词本里得到不同的卡。
- **逐题写法**：单选题从对应题型的写法池取写法，态度判断题另指定正确选项表达的态度。判断题指定答案与陈述写法，题干只写陈述句，解析以陈述是否正确开头，同一词条内对错数量最多相差一道。语境形式、视角和开头方式按词打乱后依次取用，相邻不重复。
- **义项**：词汇题按义项序号指定考查义项，主义项至少占一半；生成后按各义项题数核对。

卡片与冻结方案冲突时以方案为准。题目语境不沿用主阅读的故事和人物。

### 校验与 Repair

- 正常一次调用生成完整内容，可修复的确定性错误最多触发一次整包 Repair。词义、练习和选项解析全部检查后汇总返回；存在不可修复项时不调用 Repair。
- Adapter 只做有界的语法修补（转义字符串内多余的引号、更正写错种类的闭合括号），不补全被截断的内容。仍无法解析时以不可修复的 `OUTPUT_NOT_JSON` 结束。
- 错误文案写明现状、要求与改法。Repair 指令附上按冻结方案计算的题型配比、主阅读区间与义项分配，并限定只改报错部分。
- 题目语境长度是题型的固定规则：词汇题 15–50 词且一至两句，阅读理解题 40–100 词（[contracts.ts](../../src/modules/content/generation/contracts.ts) 的 `questionContextLengthRules`），不属于运营确认的 Facts。
- 部分质量规则在生成后立即检查并并入同一次 Repair：题目语境照搬、词汇题选项出现目标词、判断题写成疑问句、判断题解析与答案矛盾、英文字段混入中文、搭配不含目标词，以及义项题数不符（[generation-gate.ts](../../src/modules/content/quality/generation-gate.ts)）。修正后仍不符的保留为 Draft 并照常评级；修正结果反而未通过校验时沿用原稿。
- 音标必须是 IPA，否则按可修复错误处理。
- 单选题的正确选项由代码均匀分布到四个位置；解析中用字母指称选项的题保持原顺序。
- 主阅读译文与英文段落一一对应，以空行分段；只用单个换行且段数吻合时自动归一，仍不对应时交给 Repair。
- 提示注入检查分两类：明确的注入句式，或控制动词与指令类名词同时出现，不可修复；仅限定词与指令类词相邻（如 new policies）可修复一次。检查前会还原拆字与连写，但不在较长的普通单词内部匹配。

### 失败与重试

- 基础设施错误按 Job 策略有限重试；结果不明的调用保留 `unknown`，不自动重复。
- 请求没有到达模型服务、且本次尝试还没有任何已应答的调用时，推迟 Run，不消耗尝试次数：等待 30 秒起，每次连续不可达翻倍，最长 5 分钟，不设次数上限。Run 的 `lastError` 为 `PROVIDER_UNREACHABLE`，审计 `generation_run.deferred`；调用标记 `providerUnreachable`，不计入 Token 与未应答调用上限（[ADR 0116](../decisions/0116-reach-client-only-models-through-a-cli-bridge.md) §9）。服务已应答的 5xx、限流和超时按原重试规则处理。
- 供应商错误以外的意外异常直接记为失败（`UNEXPECTED_ERROR`），不自动重试。
- 供应商并发上限读取该模型服务当前的“最大并发”，修改后对排队中的任务同样生效；同一方案的并发上限随 Run 冻结。`WORKER_CONCURRENCY` 是整个 Worker 的总并发，不区分供应商。
- 供应商或同一方案的并发名额已满时，Worker 在当前租约内每秒重新核对，期间不占用事务和锁、不调用模型，也不消耗尝试。Repair 使用同一准入路径，等待时保留原候选。
- 校验失败保留全部校验项及字段路径。调用元数据记录候选的类型、长度、SHA-256 与语法修补（`candidateSyntaxRepairCount`、`candidateSyntaxRepairs`），不保存正文。
- 未通过校验或经过修补的调用，另把公开响应文本和校验错误保存到 `generation_provider_call_diagnostics`，不含隐藏推理、密钥和完整 Prompt，拥有 `generationConfig.read` 的角色可查看（[ADR 0063](../decisions/0063-keep-model-answers-for-rejected-or-repaired-content-calls.md)）。

任务中心对已结束的 Run 提供一个入口，每次 1–20 个，逐个独立成败。每次都新建 Run，保留来源 Run 与历史调用，可显式换模型并写审计：

| 方式 | 规则 |
| --- | --- |
| 不填说明 | 原样使用冻结输入与 Prompt，包括来源 Run 已有的说明。来源失败或取消时是重试，来源成功时是重新生成 |
| 填写说明 | 最多 500 字，渲染进原方案 Prompt，归属与词条不变。说明不能改变方案要求，也不能涉及审核、发布或官方材料；正文与 hash 保存在新 Run 并写入审计 |

同归属的最新 Revision 正在审核时拒绝重新生成。结果是新的 Draft Revision，不改写已有版本。ADR 0113 之前的 v1 Run 恢复时，新 Run 改用 v2：冻结模板只移除来源相关的两处原文再渲染，对不上时拒绝；Prompt 版本标识加 `:source-free`（[source-free-prompt.ts](../../src/modules/content/generation/source-free-prompt.ts)）。

### 题材重复、输出异常与暂停

- 组内每完成 8 个词检查一次，样本为每个词最新一次成功的 Draft（[ADR 0110](../decisions/0110-stop-a-batch-purpose-group-when-its-content-repeats.md)，[repetition-checkpoint.ts](../../src/modules/content/generation/repetition-checkpoint.ts)）。检查失败只记日志，不影响 Run。
- 主阅读或题目语境的开头重复率达到 20%，或同一专有名词出现在 40% 的主阅读中时，取消该组排队中的原始 Run，原因为 `REPETITION_GUARD_STOPPED`，审计 `generation_batch.repetition_stopped`。人工重试与重新生成不受影响。
- 组内每个 Run 成功或失败后检查模型输出（[ADR 0122](../decisions/0122-stop-a-batch-purpose-group-when-model-output-degrades.md)，[output-checkpoint.ts](../../src/modules/content/generation/output-checkpoint.ts)）：最近 10 个有结论的词中有 4 个校验失败、经过 Repair 或首次评分为 C 及以下时，取消该组排队中的 Run，原因为 `OUTPUT_GUARD_STOPPED`，审计 `generation_batch.output_stopped`。供应商和 Worker 故障不计入。
- 运营也可手动暂停整个批次（`pauseGenerationBatch`），停下排队中的原始 Run，以及“继续生成”产生的重试，执行中的 Run 正常完成；原因为 `OPERATOR_PAUSED`，审计 `generation_batch.operator_paused`。
- `continueStoppedGenerationRuns` 一并重新排队以上三种停止，不受手动重试 20 个的上限约束，按停止原因审计 `generation_batch.repetition_continued`、`generation_batch.output_continued` 或 `generation_batch.operator_continued`。因重复停止的组继续后不再检查重复；因输出异常停止的组只看继续之后开始的 Run，仍可再次停止；继续手动暂停不关闭检查。

### Worker 更新与中断恢复

依据 [ADR 0081](../decisions/0081-drain-workers-and-recover-interrupted-generation.md)。

- 收到 `SIGTERM` / `SIGINT` 先停止领取并排空当前工作，默认 180 秒后中断请求，再留 10 秒保存恢复状态。容器停止宽限期为 200 秒，systemd 为 240 秒，避免外层先强杀。
- 中断的内容 Run 记为 `WORKER_INTERRUPTED`，在有限次数内回到 `pending`。强杀遗留的锁在最后一次续租超过 5 分钟后被接管；每次领取递增 attempt，配合进程实例身份隔离旧持有者。
- 已通过校验的 Stage 输出直接继续保存 Draft，即使尝试次数已用完；没有可复用输出时仍受 Job、调用和 Token 上限约束。
- 中断造成的 `unknown` 调用保留已预留 Token，允许有限重发；其他来源的 `unknown` 阻断自动重发。人工取消和既有终态不自动复活。
- 审计 `generation_run.interrupted` / `generation_run.recovered` 记录进程身份和次数。
- 开发入口只在源码新建、删除或内容变化时重启，并等旧进程排空；`pnpm dev:worker:nowatch` 不监视源码。
- 内容与音频任务的开始、成功、重试和失败各记一条日志：重试为 `warn`，最终失败为 `error`，带错误码、尝试次数和耗时。日志不写生成正文，内容校验失败只记错误码与字段路径。`pnpm dev:worker` 在终端中显示为易读格式，输出到管道或文件时仍为 JSON。

## 4. 配置与追溯

### 文案与配置冻结

Agent 结构归代码所有，运营人员只编辑文案（[ADR 0046](../decisions/0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md)）。

- **代码定义**：Intent、Outcome、工具白名单、Fact 结构、Prompt operation 与变量白名单、Schema、Compiler 和默认文案，统一由 `content-operations-definition.v1` 标识，随应用发布生效。新增内容类型只需新增 Recipe，当前只有 `vocabulary-training.v1`。
- **文案作用域**：`agent`（助手身份）和 `recipe:<recipeKey>`（澄清文案与 Prompt 模板正文）。二选一要求组不含文案，由成员 Fact 的显示名拼出（[alternative-wording.ts](../../src/modules/content/generation/alternative-wording.ts)）。
- **版本**：每个作用域追加不可变版本，校验通过即生效；回滚是把历史版本另存为新版本。并发保存按“期望当前版本”拒绝冲突。
- **降级**：只保存与默认值不同的字段；代码不再接受的字段回退到默认值，并在配置页标记“需要处理”，不阻断新对话。
- **冻结**：每个 Objective 开始时（`beginConversationObjective`）把定义与文案合并成 `agent-resolved-configuration.v1` 快照，之后的 Turn、澄清、编译与批准只读这份快照（[ADR 0066](../decisions/0066-freeze-agent-configuration-per-objective.md)）。每个 Turn 按所延续的 Objective 解析（`resolveTurnConfiguration`），没有前台 Objective 时取当前配置；Conversation 上的快照只供没有自身快照的旧 Objective 使用。
- **引用**：Approved Scheme 记录 `agent-configuration-ref.v1`，对话的模型选择也携带配置 hash。历史配置中的 `tts` 只用于校验冻结哈希，运行时忽略。

### 模型服务

- 长度限制只放在用户输入入口：单条消息上限由 [agent-message-limit.ts](../../src/modules/content/generation/agent-message-limit.ts) 定义，前后端共用；超出时 Composer 就地提示并禁止发送或排队，保留原文，不截断。模型引用的用户原文不设长度上限，只有 suggestion 的推荐依据有上限。
- 对话在 Composer 中逐轮选择模型：已有会话沿用最近一轮，新会话沿用操作人最近使用的模型，不可选时取第一个。内容生成使用确认时冻结的独立快照。
- 移除单个模型由 `removeProviderModel` 追加一个不含该模型的供应商版本，旧版本与引用保留；重新登记相同 Model ID 会得到新的模型身份。配置记录只展示这次删除，不展示内部复制（[governance-audit.ts](../../src/modules/content/generation/governance-audit.ts)），原始审计行不变。
- 模型厂商页的数据与组合见[模型厂商](../design/UI_DESIGN.md#模型厂商)。

### 轨迹

- 轨迹持久化 Turn/Step、脱敏的模型可见 Request/Response 与 Tool 事实，并与 Provider Call 双向关联（[ADR 0024](../decisions/0024-persist-redacted-content-operations-traces.md)、[ADR 0053](../decisions/0053-connect-operational-traceability-and-present-agent-decisions.md)）。历史缺失的事实不推测补录。
- `turn-decision-view` 在服务端组装本轮结论与工具调用摘要，原始工具载荷不进入浏览器。
- 调用记录包括收到响应头与首个内容块的相对时间，用于区分上游无响应与响应缓慢；非流式的内容生成调用只有响应头时间。
- 会话归档满 180 天后，`pnpm trace:purge` 清除轨迹正文，保留元数据（[conversation-trace.ts](../../src/modules/content/generation/conversation-trace.ts)）。

## 5. 数据口径

### 任务中心批次的数据口径

`getGenerationTaskCenter` 从数据库读取当前页批次及单独打开的批次，列表不依赖是否加载过明细。

- **统计单位**是词条任务，即一个 `(batchPurposeId, wordId)`。重试和重新生成是同一任务的再次尝试，不增加总数；同词不同归属分别计数；预检跳过和复用的内容不计为任务。`wordCount` 是冻结 Selection 的去重词条数。
- **任务状态**看全部尝试：有尝试排队或执行中时为排队或生成中；否则只要成功过一次即为已生成，之后重新生成失败只作提示；从未成功时取最近一次结果。
- **批次状态**由任务状态汇总：有任务执行中为执行中；只有排队为排队中；全部已生成为全部成功，部分已生成为部分成功；一个都没生成时，全部取消为已取消，否则为失败。规则在 [production-contracts.ts](../../src/modules/content/generation/production-contracts.ts) 的 `summarizeGenerationTasks` 与 `deriveGenerationBatchStatus`，列表、产物面板与 `refreshGenerationBatchStatus` 共用。
- **排序与分组**按批次 `updated_at` 倒序，创建、完成、取消、重试或重新生成都会刷新它。`activityDay` 按业务时区分组，`latestActivity` 取最近更新的一次尝试。
- **权限**：用途与主题 `editor` 可读；冻结模型受技术信息权限控制，无权限时不展示。
- **音频**不在内容页呈现，由音频页独立查询。

`getGenerationTaskActivity` 独立于筛选和分页，分别返回内容 Run 与音频 Job 的执行或排队状态，供页签圆点和自动刷新使用。

### 词本列表的生成统计

`listWordbooks`（[wordbook-service.ts](../../src/modules/content/generation/wordbook-service.ts)）按当前页词本的未归档成员、用途与主题批量读取 Run，在 PostgreSQL 去重。归属相同的词本共享同一词条的生成状态。

- 每个 `(wordId, purposeId, themeId)` 只计一次；存在 `pending` 或 `running` Run 即计入“生成中”。
- 没有活动 Run 时，按 `createdAt`、`id` 倒序取最新一次尝试，只有 `failed` 计入“生成失败”，不累计历史失败。
- 重试和重新生成通过 `batchPurposeId` 归属，不能因其 `generationBatchId` 为空而遗漏。
- 审核计数使用本归属的最新 Revision，可与生成统计同时存在。TTS Job 不影响这里的统计。

### 词本详情的就绪读取

- `buildReleaseContentSnapshots` 批量读取关系投影，但按 Revision 分别校验和计算哈希，一个投影损坏不影响其他 Revision。
- 一次发布计划只加载一遍成员内容包，传给审核和音频检查复用；复用只限本次调用，没有跨请求缓存。
- 活跃音频由 `hasActiveWordbookMemberAudioWork` 单独检查；`hasActiveWordbookMemberWork` 留给独立调用方。

### 内容质量与学习优先级

- 质量报告遵循 [ADR 0092](../decisions/0092-score-content-quality-with-deterministic-inspection-rules.md)：`loadRevisionQualityReport` 只读已存报告；报告在生成、录入、复制或编辑 Draft 时写入，缺失或过期的由 Worker 后台补算。读取时优先取当前 hash 与规则版本的结果；历史报告只用于提示等待重算，页面读取时不评级。报告另按用途与主题统计开头重复率与高频专有名词（[repetition.ts](../../src/modules/content/quality/repetition.ts)）。
- 学习优先级按“词条 + 用途 + 主题”存储在 `word_learning_priorities`，每次决定追加到 `word_learning_priority_assessments`，不属于 Revision，激活 Release 时与关联词一起冻结（[ADR 0096](../decisions/0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md)）。

## 6. Agent 与 Provider 护栏

以下是硬边界，“必须／禁止”与根目录 `AGENTS.md` 的硬规则同等效力。

### 内容 Agent

- Content Generation Agent 是受约束的离线工作流，不是可自主发布内容的通用智能体。
- Agent 只创建 Draft Revision；**绝对禁止**审核、发布、修改正确答案历史、激活 Release 或执行任意 SQL。
- Agent 输入仅来自白名单词条、已审核上下文和显式生成策略，不包含来源。
- 数量、题型分配、阅读长度与解析程度来自用户确认的 Facts，不得写死在流程中；模型候选不自动确认。类型、最大值、安全、工具、内容能力与 Schema 是代码硬边界。
- 用户直接指定的词条不得替换；按数量和方向选词时必须先确认确切集合。方案确认必须同时确认精确 Selection 与显式内容模型，不能由模型或客户端自动批准。
- 输出必须通过版本化 Zod Schema；不得直接保存自由 HTML 或未经校验的 Markdown 作为生产结构。

### 结构与文案

- Agent 结构（Intent、Outcome、工具白名单、Fact 结构与上限、Prompt operation 与变量白名单、Schema、Compiler、Workflow）与 System／Domain Policy 只在代码中声明；数据库和管理端**禁止**保存或编辑结构字段。
- Prompt 模板正文、Agent 身份、澄清文案和 Recipe 可调参数只在 Agent 配置中管理，模型服务不得建立第二套 Prompt 配置。
- 不兼容的已保存文案回退到默认值并提示处理，不静默改写已保存版本。

### 模型与 Provider

- LLM、TTS、对象存储、微信和 QQ 通过 Provider interface 隔离；module service 不直接绑定供应商 SDK。
- 供应商编辑创建新版本；停用、启用和软删除只影响新任务的选择，已创建的任务继续读取冻结版本。激活只表示允许在该环境选择，不绑定使用方。Worker 不查询默认模型；Routing Policy 只作历史兼容，不得成为新增能力的前置。语音服务的例外见[语音与音频](speech-audio.md#2-生成与接续)。
- LLM 结果记录 provider、model、systemPolicyVersion、taskPromptVersion、可选 repairPromptVersion、schemaVersion、inputHash、渲染 Prompt 哈希、token、费用和延迟。
- `cli-bridge` 通过独立进程执行官方 CLI。服务端只保存私网 Bridge 地址与加密访问令牌，回传文本经过与 HTTP Provider 相同的修复、`generated-content.v1` 校验、Repair 和诊断；Provider Call 保存 CLI 上报的用量、引擎、版本、认证方式、上游标识及 Prompt 包装版本（[ADR 0116](../decisions/0116-reach-client-only-models-through-a-cli-bridge.md)）。
- Provider API Key 必须使用独立部署的主密钥认证加密，数据库只保存密文、末四位和更新时间。页面、DTO、日志、错误与审计不得回显完整 Key 或密文；新增或轮换 Key 不得要求修改环境变量或重启服务（[ADR 0015](../decisions/0015-store-provider-api-keys-encrypted.md)）。
- 不实施环境月预算、费用预留或按预估费用阻断调用；有可用价格目录时附带明确标记的预估费用，缺少价格不得阻断模型选择或调用（[ADR 0020](../decisions/0020-observe-provider-cost-without-budget-enforcement.md)）。请求数、并发、超时和 Token 上限继续作为技术防失控边界。

### 权限

- `agentCopy: ['read', 'write']`：`editor`、`publisher`、`admin` 均可读写，保存即生效，每次保存与回滚必须审计。Service 保留 `recipeKey` 参数，但 Recipe 级授权尚未实现，不得描述为已实现。
- 取消、重试、重新生成、暂停与继续生成任务仅 `admin` 可执行。
- 模型服务：`admin` 可写和激活，`publisher` 全局只读，`editor` 只能在 `content.read` 范围内查看去除技术细节的 Run 摘要。`content.read` 是全局权限，不得描述成逐任务授权。配置变更与密钥轮换必须审计。

### 框架

- Agent 实现变更前，须先确认输入输出、工具白名单、节点状态机、Prompt、评测和运行护栏。
- 未达到多节点复用、复杂分支、暂停恢复或人工节点门槛时，不得仅为“Agent”名称引入重型工作流框架（[ADR 0004](../decisions/0004-defer-agent-framework-selection.md)）。
- Vercel AI SDK 只允许用于 Agent 基础设施、受保护的管理端流式协议和叶子 UI 适配；领域 Service、Repository、Worker 状态机和正式 Client API 不得依赖其消息对象。Provider 密钥、调用事实、方案、批次、Run、Revision 和批准事实由 Contexta 自己的 Adapter、Service 和 PostgreSQL 管理。
- AICSS 只按 [ADR 0011](../decisions/0011-adopt-ai-sdk-runtime-and-aicss-visual-language.md) 的固定提交选择性移植 MIT 源码并保留通知；不得安装 `@aicss/react`、运行其 CLI、保留自动批准／演示定时器／硬编码模型与 Skills，或展示隐藏推理。AI Elements 只可参考协议映射，不得形成第二套视觉系统。

## 7. 代码与测试入口

字段、默认值、工具清单和协议细节直接读代码。未注明目录的文件位于 `src/modules/content/generation/`；多数流程另由 [configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) 在真实 PostgreSQL 上覆盖，表中不重复列出。音频入口见[语音与音频](speech-audio.md#8-代码与测试入口)。

### 对话与方案

| 关注点 | 代码 | 测试 |
| --- | --- | --- |
| Intent、Recipe 与默认文案 | [content-operations-definition.ts](../../src/modules/content/generation/content-operations-definition.ts)、[vocabulary-training-recipe.ts](../../src/modules/content/generation/vocabulary-training-recipe.ts)、[content-operations-agent.ts](../../src/modules/content/generation/content-operations-agent.ts) | [content-operations-agent.test.ts](../../test/content-operations-agent.test.ts) |
| 文案保存、回滚与差异 | [agent-copy-service.ts](../../src/modules/content/generation/agent-copy-service.ts)、[agent-copy-diff.ts](../../src/modules/content/generation/agent-copy-diff.ts)、[agent-copy.ts](../../src/db/schema/agent-copy.ts)、[agent-copy-workbench.tsx](../../src/components/agent/agent-copy-workbench.tsx) | [agent-copy.integration.test.ts](../../test/agent-copy.integration.test.ts)、[agent-copy-workbench.test.tsx](../../test/agent-copy-workbench.test.tsx) |
| 配置解析与冻结 | [agent-configuration-resolver.ts](../../src/modules/content/generation/agent-configuration-resolver.ts)、[agent-configuration-snapshot.ts](../../src/modules/content/generation/agent-configuration-snapshot.ts)、[conversation-configuration.ts](../../src/modules/content/generation/conversation-configuration.ts)、[prompt-template-preview.ts](../../src/modules/content/generation/prompt-template-preview.ts) | [agent-configuration-resolver.test.ts](../../test/agent-configuration-resolver.test.ts) |
| Turn、流式协议与查询 | [agent-runtime.ts](../../src/modules/content/generation/agent-runtime.ts)、[scheme-agent-service.ts](../../src/modules/content/generation/scheme-agent-service.ts)、[agent-query-result.ts](../../src/modules/content/generation/agent-query-result.ts)、[stream/route.ts](<../../src/app/dashboard/(protected)/content-plans/stream/route.ts>) | [agent-runtime.test.ts](../../test/agent-runtime.test.ts)、[agent-query-result.test.ts](../../test/agent-query-result.test.ts)、[agent-workbench-route.test.ts](../../test/agent-workbench-route.test.ts) |
| 停止与恢复 | [conversation-trace.ts](../../src/modules/content/generation/conversation-trace.ts)、[agent-turn-stop.ts](../../src/components/agent/agent-turn-stop.ts) | [agent-turn-stop.test.ts](../../test/agent-turn-stop.test.ts) |
| 助手头像与进行反馈 | `AgentTurn`、`ConversationAvatar`、`turn-progress.ts` | [assistant-avatar.test.tsx](../../test/assistant-avatar.test.tsx)、[turn-progress.test.ts](../../test/turn-progress.test.ts) |
| Objective、Facts 与澄清 | [conversation-objective-service.ts](../../src/modules/agent/conversation-objective-service.ts)、[configurable-scheme-agent-service.ts](../../src/modules/content/generation/configurable-scheme-agent-service.ts)、[conversation-fact-service.ts](../../src/modules/content/generation/conversation-fact-service.ts) | [clarification-strategy-runtime.test.ts](../../test/clarification-strategy-runtime.test.ts) |
| 推荐词、方案编译与批准 | [word-recommendation.ts](../../src/modules/content/generation/word-recommendation.ts)、[approved-scheme.ts](../../src/modules/content/generation/approved-scheme.ts)、[approved-scheme-service.ts](../../src/modules/content/generation/approved-scheme-service.ts) | [word-recommendation.test.ts](../../test/word-recommendation.test.ts)、[approved-scheme.test.ts](../../test/approved-scheme.test.ts) |
| 产物面板 | [conversation-artifact-panel.tsx](../../src/components/agent/conversation-artifact-panel.tsx)、[agent-workbench.tsx](../../src/components/agent/agent-workbench.tsx)、[workbench-service.ts](../../src/modules/content/generation/workbench-service.ts)、[conversation-task-contracts.ts](../../src/modules/content/generation/conversation-task-contracts.ts) | [conversation-artifact-panel.test.tsx](../../test/conversation-artifact-panel.test.tsx) |
| 轨迹、脱敏与清理 | [conversation-trace.ts](../../src/modules/content/generation/conversation-trace.ts)、[conversation-trace-snapshot.ts](../../src/modules/content/generation/conversation-trace-snapshot.ts) | [conversation-trace-snapshot.test.ts](../../test/conversation-trace-snapshot.test.ts) |

### 生成与任务

| 关注点 | 代码 | 测试 |
| --- | --- | --- |
| 执行快照与 Prompt 渲染 | [approved-execution-service.ts](../../src/modules/content/generation/approved-execution-service.ts)、[execution-prompt-renderer.ts](../../src/modules/content/generation/execution-prompt-renderer.ts)、[contracts.ts](../../src/modules/content/generation/contracts.ts) | [execution-prompt-renderer.test.ts](../../test/execution-prompt-renderer.test.ts)、[content-generation-contracts.test.ts](../../test/content-generation-contracts.test.ts) |
| 生成、Repair、校验与投影 | [stage-runner.ts](../../src/modules/content/generation/stage-runner.ts)、[content-package-v2-adapter.ts](../../src/modules/content/generation/content-package-v2-adapter.ts)、[validation.ts](../../src/modules/content/generation/validation.ts)、[official-content-policy.ts](../../src/modules/content/generation/official-content-policy.ts) | [content-generation-stage-runner.test.ts](../../test/content-generation-stage-runner.test.ts)、[content-package-v2.test.ts](../../test/content-package-v2.test.ts) |
| Provider 协议 | [scheme-chat-provider.ts](../../src/modules/content/generation/scheme-chat-provider.ts)、[content-generation-provider.ts](../../src/modules/content/generation/content-generation-provider.ts) | [scheme-chat-provider.test.ts](../../test/scheme-chat-provider.test.ts)、[content-generation-provider.test.ts](../../test/content-generation-provider.test.ts) |
| 并发、Token、取消和重试 | [run-loop.ts](../../src/worker/run-loop.ts)、[processor.ts](../../src/modules/content/generation/processor.ts)、[repository.ts](../../src/modules/content/generation/repository.ts)、[service.ts](../../src/modules/content/generation/service.ts)、[execution-limits.ts](../../src/modules/content/generation/execution-limits.ts) | [worker-run-loop.test.ts](../../test/worker-run-loop.test.ts)、[content-generation-budget.test.ts](../../test/content-generation-budget.test.ts) |
| 中断恢复 | [shutdown.ts](../../src/worker/shutdown.ts)、[repository.ts](../../src/modules/content/generation/repository.ts) | [worker-recovery.integration.test.ts](../../test/worker-recovery.integration.test.ts)、[worker-watch.test.ts](../../test/worker-watch.test.ts)、[content-generation-processor.test.ts](../../test/content-generation-processor.test.ts) |
| 题材重复、输出异常与暂停 | [repetition-checkpoint.ts](../../src/modules/content/generation/repetition-checkpoint.ts)、[output-checkpoint.ts](../../src/modules/content/generation/output-checkpoint.ts) | [repetition-checkpoint.test.tsx](../../test/repetition-checkpoint.test.tsx)、[repetition-checkpoint.integration.test.ts](../../test/repetition-checkpoint.integration.test.ts) |
| 模型治理 | [governance-service.ts](../../src/modules/content/generation/governance-service.ts)、[scheme-turn-model-service.ts](../../src/modules/content/generation/scheme-turn-model-service.ts) | [provider-governance.test.ts](../../test/provider-governance.test.ts)、[provider-governance.integration.test.ts](../../test/provider-governance.integration.test.ts) |
| 任务中心查询与控制 | [task-center-service.ts](../../src/modules/content/generation/task-center-service.ts)、[task-center-presentation.ts](../../src/modules/content/generation/task-center-presentation.ts)、[batch-service.ts](../../src/modules/content/generation/batch-service.ts)、[tasks/actions.ts](<../../src/app/dashboard/(protected)/tasks/actions.ts>) | [task-center-presentation.test.tsx](../../test/task-center-presentation.test.tsx)、[generation-task-status.test.ts](../../test/generation-task-status.test.ts)、[operator-note.test.ts](../../test/operator-note.test.ts) |
| 任务中心界面 | [generation-task-center.tsx](../../src/components/agent/generation-task-center.tsx)、[batch-task-list.tsx](../../src/components/agent/batch-task-list.tsx)、[task-operation-feedback.tsx](../../src/components/agent/task-operation-feedback.tsx)、[task-execution-record.tsx](../../src/components/agent/task-execution-record.tsx)、[task-batch-audio-link.tsx](../../src/components/agent/task-batch-audio-link.tsx) | [batch-task-list.test.tsx](../../test/batch-task-list.test.tsx)、[task-center-page.test.tsx](../../test/task-center-page.test.tsx)、[task-center-pagination.test.tsx](../../test/task-center-pagination.test.tsx)、[task-operation-feedback.test.tsx](../../test/task-operation-feedback.test.tsx) |
| 业务模拟 | [scripts/agent-simulator](../../scripts/agent-simulator/README.md)，复用现有 Service 与 Worker，推进到文本 Draft | — |

### 内容、审核与发布

| 关注点 | 代码 | 测试 |
| --- | --- | --- |
| 主题、范围与归属 | [theme-service.ts](../../src/modules/content/theme-service.ts)、[content.ts](../../src/db/schema/content.ts) | [content-theme.integration.test.ts](../../test/content-theme.integration.test.ts) |
| 基础词条 | `listBaseWords`（[service.ts](../../src/modules/content/service.ts)） | [base-word-management.integration.test.ts](../../test/base-word-management.integration.test.ts) |
| Draft 编辑、送审与批准 | [revision-content-service.ts](../../src/modules/content/revision-content-service.ts)、[revision-section-edit.ts](../../src/modules/content/revision-section-edit.ts)、[review-readiness.ts](../../src/modules/content/review-readiness.ts)、[service.ts](../../src/modules/content/service.ts) | [revision-section-edit.test.ts](../../test/revision-section-edit.test.ts)、[content-review-release-contract.test.ts](../../test/content-review-release-contract.test.ts) |
| 词本、成员与统计 | [wordbook-service.ts](../../src/modules/content/generation/wordbook-service.ts) | [wordbook-generation-counts.integration.test.ts](../../test/wordbook-generation-counts.integration.test.ts)、[wordbook-admin.test.ts](../../test/wordbook-admin.test.ts) |
| 发布计划与一步发布 | [publish-plan.ts](../../src/modules/content/release/publish-plan.ts)、[wordbook-publishing.ts](../../src/modules/content/release/wordbook-publishing.ts)、[audio-delivery.ts](../../src/modules/content/release/audio-delivery.ts)、[wordbook-publishing.tsx](../../src/components/wordbook-publishing.tsx) | [publish-plan.test.ts](../../test/publish-plan.test.ts)、[keep-published-revision.integration.test.ts](../../test/keep-published-revision.integration.test.ts) |
| 冻结快照、回滚与吊销 | [service.ts](../../src/modules/content/release/service.ts)、[snapshot-builder.ts](../../src/modules/content/release/snapshot-builder.ts)、[snapshot-validation.ts](../../src/modules/content/release/snapshot-validation.ts)、[contracts.ts](../../src/modules/content/release/contracts.ts)、[wordbook-release-history.tsx](../../src/components/wordbook-release-history.tsx) | [content-release-contracts.test.ts](../../test/content-release-contracts.test.ts)、[release-replacement.integration.test.ts](../../test/release-replacement.integration.test.ts) |
| Client 与学习读取 | [client-reader.ts](../../src/modules/content/release/client-reader.ts)、[learning-reader.ts](../../src/modules/content/release/learning-reader.ts) | [client-release-reader.integration.test.ts](../../test/client-release-reader.integration.test.ts)、[client-content-api.test.ts](../../test/client-content-api.test.ts)、[learning-facts.integration.test.ts](../../test/learning-facts.integration.test.ts) |
| 生成后的质量规则与选项分布 | [generation-gate.ts](../../src/modules/content/quality/generation-gate.ts) | [content-quality.test.ts](../../test/content-quality.test.ts) |
| 质量报告 | [report-service.ts](../../src/modules/content/quality/report-service.ts)、[report-view.ts](../../src/modules/content/quality/report-view.ts)、[content-quality-report.tsx](../../src/components/content-quality-report.tsx)、[content-quality-evidence.tsx](../../src/components/content-quality-evidence.tsx) | — |
| 学习优先级 | `src/modules/content/learning-priority/` | — |

## 8. 管理端与 Client 边界

管理端各页面的职责见[服务端架构](server.md)的路由表。

小程序、H5 和正式 Client API 只消费经人工审核并随 Release 冻结的内容，不提供模型调用、Prompt、轨迹或内部生成元数据。自动检查通过不等于真实 Provider 语言质量、浏览器 E2E、跨仓 Client 联调或生产发布已经验收。

## 9. 其他设计依据

正文已引用的 ADR 不再列出。按 ADR 之间明确的取代关系阅读，其中的实施记录不是今天的能力清单。

| 主题 | 依据 |
| --- | --- |
| 模块化内容、生成证据与 Revision 投影 | [ADR 0012](../decisions/0012-adopt-modular-content-standards-and-bounded-chat-agent.md)，执行形态由 ADR 0018、0023 演进 |
| 词卡阅读与逐题语境分离 | [ADR 0025](../decisions/0025-separate-card-reading-from-question-contexts.md) |
| 对话与后台执行的职责分离 | [ADR 0017](../decisions/0017-separate-scheme-design-assistance-from-content-generation-execution.md) |
| Facts、Strategy、确定性编译与不可变 Scheme | [ADR 0018](../decisions/0018-adopt-configurable-agent-architecture.md)，组件版本化部分由 ADR 0046 取代 |
| 一次确认即创建任务 | [ADR 0019](../decisions/0019-start-generation-when-content-plan-is-approved.md) |
| 模型可用性与显式选择 | [ADR 0014](../decisions/0014-separate-model-availability-from-runtime-selection.md) |
| Prompt 只在 Agent 配置入口管理 | [ADR 0021](../decisions/0021-unify-agent-prompt-pack-and-model-service.md)，整包版本化与仅 admin 可写由 ADR 0046 取代 |
| Objective 与领域 Recipe | [ADR 0022](../decisions/0022-evolve-to-capability-driven-content-operations-agent.md) |
