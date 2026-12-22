# 内容生命周期与 Agent 边界

> 用途：Agent 当前实现的唯一文档入口，以及生成、审核与发布的生命周期说明。
> 代码核对日期：2026-11-12

当前行为以仓库代码为准。ADR 0091 的主题归属及本地开发库历史转换已接通；旧 Word 来源关系已经留档并解除，归属约束与七份领域基线一致。其他已有数据环境仍需独立审查与授权，不能直接重跑基线。受控切换入口见[数据库操作说明](../../scripts/db/README.md#已映射历史数据的最终切换)。本文只维护流程摘要和代码入口；详细技术设计与取舍引用下方 ADR，后续修复或重构的推导与验证留在对应任务记录。README、AGENTS 和路线图不再复制实现细节。术语见 [CONTEXT.md](../../CONTEXT.md)，完成度与验收证据见[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md)。


音频按 [ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md) 作为可选冻结内容，不依赖 Agent 自动生成开关。Client 对应边界见 [Client ADR 0027](../../../contexta-client/docs/decisions/0027-treat-release-audio-as-optional-learning-content.md)。

可选的本地 GPU 推理单元位于 `services/tts-provider/`，安装与内部 HTTP 协议见其 [README](../../services/tts-provider/README.md)，同仓与无业务持久化边界见 [ADR 0059](../decisions/0059-co-locate-stateless-local-tts-provider.md)，固定参考音色与长文本处理见 [ADR 0060](../decisions/0060-use-designed-voice-references-and-serve-whole-passages.md)。该服务不连接数据库；Worker 通过 `contexta-tts-provider` Adapter 调用它，HTTP 地址只允许本机或局域网并且只开放给本地或测试环境，业务端仍负责排队、重试、音频保存与绑定。同一数据库的音频生成任务一次只领取一个，执行期间续期任务锁；文本生成和音频导入导出不受此限制。本地语音服务连接失败时记录调用失败，暂停当前任务 30 秒再试，未完成音频保持待处理且不消耗任务尝试次数。跨机真实联调与音质验收尚未完成。

## 1. 内容生命周期

生成、审核和发布是三个独立动作。基础词条登记不会自动调用模型；运营人员确认内容方案后才创建后台生成任务。 基础 Word 的登记、改名、归档／恢复集中在 `/dashboard/word-library` 的“词条管理”，通过 `listBaseWords` 读取词形与登记人，不加载内容生产投影；`/dashboard/words` 继续承载内容管理与详情，保留人工导入、草稿、审核与音频，见 [ADR 0095](../decisions/0095-separate-base-word-management-from-content-operations.md)。

```text
登记全局唯一基础词条（不绑定来源、不创建空草稿）
→ 内容运营助手澄清要求、确认词条与内容模型
→ 人工确认每个用途的内容主题、场景范围、目标词本与准确词条
→ 原子创建或复用主题／范围、词条与词本，并创建 Scheme、Batch、用途执行组、成员及 Runs
→ Worker 按冻结的用途、确切主题及范围生成并校验完整候选
→ 保存绑定 Word、用途、主题及范围修订的 Draft Revision
→ 人工编辑并重新执行确定性校验
→ 提交审核 in_review
→ 审核通过 approved
→ 显式编排 Draft Wordbook Release 成员子集与顺序
→ 激活并冻结 Release Content Snapshot
→ Client API 读取并由 Client Experience Assembler 包装冻结快照
```

内容按 `(word_id, purpose_id, theme_id)` 形成独立版本线。主题独立于内容来源，名称全局唯一；来源只记录外部导入内容的出处，Agent 生成、人工原创与环境迁移的内容不引用来源（[ADR 0113](../decisions/0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md)）。范围修订只能追加，当前范围取最大修订号。一本词本固定用途与主题；多本同归属词本共享内容，缺少本主题内容的成员保持待生成，不回退其他主题。Revision 数字编号在每个 `(word_id, purpose_id, theme_id)` 内从 1 递增（[ADR 0093](../decisions/0093-number-revisions-within-each-content-scope.md)），`creation_method` 区分 `agent`、`manual` 与 `import`。主题改名或场景扩展不转移既有归属，也不回写冻结方案、Run、Revision 或 Release。规则见 [ADR 0091](../decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)。

缺少主题的旧 Run 只能通过明确的执行组迁移审计解析归属：方案、用途、词本、来源、主题、范围和 Selection 必须一致，多个或缺失映射均拒绝执行。原 Scheme／Run 快照及 hash 保持不变；人工重试将解析结果冻结到新 Run，并记录迁移审计 ID。入口为 `generation/legacy-content-ownership.ts`、`generation/service.ts` 和 `generation/repository.ts`。未确认主题的旧提案保留原记录，确认时要求在新需求中重新澄清，不能替运营人员静默选主题。

任何生成结果都先成为 Draft。结构、安全或一致性校验失败不会保存部分 Draft，Provider 不再输出可由人工接受的自报警告。Draft 编辑会原子重建关系投影、重算内容哈希并运行同一套校验；手工复制新版本只能从该 Word 相同用途、相同主题的当前最新 Approved Revision 完整复制。人工也可在完整详情选择来源、主题和用途，提交完整结构化内容创建 Draft；它记录 `manual` 产生方式，不要求也不伪造 Agent 方案或 Run。新登记的基础词条不自带空白 Draft。单条送审、词本批量送审、单条批准和最多 100 条的原子批量批准共用结构化 Review Readiness；退回必须填写原因，最多 100 条的批量退回共用一条原因，只退回仍在审核中的版本，其余跳过并计数，每条各写审计。Approved 只表示人工审核通过和文本冻结，不表示 Client 可读。

**考试标签已从基础数据移除。** 内容基线 `0002` 不再创建 `word_exam_tags`、`exam_type` 和 `content_sources.program_codes`，基础词条与来源的表单、筛选和 TTS 导出也不再读写这些字段。学习用途由方案确认或手工建本时显式选择，登记在 `learning_purposes`；`wordbooks`、`word_revisions` 和 `generation_batch_purposes` 必填引用用途，Release 冻结对应用途的内容。用途 `code` 由服务端根据规范化名称生成，代码不预设雅思、托福等考试枚举，用途名称也不是词条或来源的固有属性、官方内容来源或产品目的。数据边界见 [ADR 0051](../decisions/0051-separate-wordbook-learning-purposes-from-content-scenes-and-safeguard-release-replacement.md)，它取代 [ADR 0043](../decisions/0043-scope-training-direction-to-wordbook-and-revision.md) 的方向身份；预上线迁移基线直接创建用途结构。

每个 Run 冻结且只冻结当前用途执行组的一个 `targetPurposes` 码。新 Run 使用不含来源的 `generation-input.v2`；ADR 0113 之前的 `generation-input.v1` Run 及其快照只读保留，不改写；预上线基线不保留无用途的旧 Run。关联 Revision 的管理端展示从关系化内容投影读取，不再以完整 Execution Snapshot 或当前内容包 Schema 解析成功为前提；缺少当前内容标准、内容 hash 或后来新增模块的旧 Revision 标记为历史内容，允许查看已有词义、例句、阅读和题目，但不能编辑、送审或发布，重新生成后进入当前流程。

[ADR 0039](../decisions/0039-separate-generation-execution-snapshots-from-content-read-models.md) 已将 Content Generation Execution Snapshot 收窄为 Run 的执行、原条件重试与审计协议。Review Readiness 和 Release 使用 Revision 内容、Provider Call 与稳定关系字段，TTS 使用 Revision 内容、批次音频选择与音频任务快照；任务中心按 Batch 展示共享冻结摘要，按 Run 展示输入协议、hash、调用和重试诊断。`origin_generation_batch_id` 与 `retry_of_generation_run_id` 显式保存查询关系，快照中的同值只保留为执行和审计证据。

| 对象 | 生命周期与职责 | 设计依据 |
| --- | --- | --- |
| Job | `pending → running → succeeded / failed / cancelled`，负责执行与恢复 | [ADR 0002](../decisions/0002-separate-revisions-jobs-and-releases.md)、[ADR 0023](../decisions/0023-adopt-single-pass-configured-content-generation.md) |
| Revision | `draft → in_review → approved`，退回到 `draft`；批准表示文本冻结 | [ADR 0002](../decisions/0002-separate-revisions-jobs-and-releases.md) |
| Release | `draft → active → inactive`，首次激活冻结已批准 Revision 的 Client Content Snapshot | [ADR 0016](../decisions/0016-confirm-server-product-and-wordbook-release-boundaries.md)、[ADR 0027](../decisions/0027-adopt-safety-first-wordbook-release-rollback-and-revocation.md) |

Release 按 Wordbook 发布，每个 `(environment, wordbook)` 最多一个 Open Draft 和一个 Active Release，可以只发布已准备成员子集。激活使用预期 Active ID、幂等键与词本级事务锁原子替换版本。管理端按 [ADR 0056](../decisions/0056-publish-wordbooks-from-their-detail-page-without-member-selection.md) 在词本详情一步发布：`getWordbookPublishPlan` 把每个成员归为新增、更新、保留、移除或暂不能发布，`publishWordbook` 在同一事务内重新计算同一计划并创建（或复用遗留的 Open Draft）并激活 Release，发布集合是全部最新内容已批准且通过内容检查的成员，顺序沿用成员顺序。查看词本时用 `getWordbookPublishOverview`（#173）：形状相同，但不加载内容包、把已批准成员视为通过内容检查、用 `loadTtsDeliveryOverview` 只读音频文本计算音频状态，生产 mock 检查也只在完整计划中执行；因此概况可能多算可发布成员，内容包有效时音频结论与完整计划一致。发布确认单和发布事务始终使用完整计划。缺失或过期音频按 ADR 0057 冻结为 `null`；当前有效绑定的文件完整性异常阻断整次发布。同一 Revision 的音频引用新增、替换或移除也算更新。发布者确认的成员集合与服务端重新计算不一致时按冲突拒绝。发布会让任何已发布成员离开时，激活必须带上与服务端重新计算一致的 `confirmedRemovedWordIds`，缺少确认会被拒绝，确认与实际差异不符按冲突处理，审计记录移除词条和前后公开数。`getReleaseDraftBaseline` 与草稿编排函数保留为内部与历史兼容，管理端不再提供逐词挑选；历史 Release 只有在成员仍引用同 Word／用途／主题范围内当前最新 Approved Revision 且未被吊销时才能回滚。Learning Facts activation participant 在同一事务内 supersede Revision 已变化的进行中 Session；仅音频变化保留旧 Session 的冻结内容。紧急吊销仅允许 admin 执行，不可逆且不自动回退旧版；revocation participant 同事务 revoke 相关 Session 并清理可操作复习投影。内容模块的 `ClientReleaseReader` 提供目录、吊销 metadata、绑定 Release 的分页和冻结 Item 查询 seam；`src/modules/client-api` 只通过公开字段白名单映射这些事实。

词本成员顺序在收录时确定并保持不变：确认方案新建词本时整本随机排序，向已有词本加词时只在新词之间随机排序后接到末尾，已有成员和恢复的成员保持原位置；内容迁移导入沿用内容包中的位置。Release 冻结该顺序，付费词本的试学词取其前若干个。

Learning Facts 通过内容模块的 `LearningReleaseReader` 解析指定 Release Item，并在创建训练 Session 时冻结 Release、Revision、Snapshot Hash、purpose 与题目顺序；学习模块不直接连接内容 Repository。普通同 Revision 换版不改写已开始会话，Revision 变化与紧急吊销分别通过上述 participant 在发布事务内形成确定终态。吊销后训练内容继续不可用，但有学习历史的账户可以从已校验的冻结快照读取 Word、基础发音与 Sense 白名单投影；边界见 ADR 0029。`LearningFactsService.getTrainingSession` 与 `getLearningState` 分别提供服务端会话恢复源和冷启动聚合，协议层不得绕过它们拼接 Repository 数据。

## 2. Agent 当前流程

### 对话与方案确认

内容运营助手目前注册内容生成、词本查询、内容统计和任务查询。模型在 `agent-turn-output.v1` 的可选 `intent` 中声明本轮意图，缺省按内容生成处理（[ADR 0120](../decisions/0120-route-query-turns-by-declared-intent-and-show-business-steps.md)）。查询由授权工具读取业务事实后回答：模型调用过该意图的查询工具时采用其正文，否则服务端执行兜底工具（词本 `list_wordbooks`、统计 `get_content_statistics`、任务 `list_tasks`）并只用确定性文案。结果完整且可关联真实 Tool Activity 时，同时形成受限的 `agent-query-result.v1` 对象摘要、列表、指标摘要或状态摘要，缺少证据或结构不合法时只保留已验证的公开文本。内容生成使用词汇短训练 Recipe 收集 Facts，再由确定性 Compiler 形成待确认方案。

处理过程只展示业务步骤：模型每轮先调用无副作用的 `understand_request` 复述理解，查询工具给出结果与要点，生成轮再由 Service 追加“记录要求”和“下一步”（活动键 `record_requirements`、`next_step`）。步骤文案由 `agent-process-steps.ts` 从工具结果与 Service 决定生成；读取内容标准、内容能力、方案上下文以及模型自行调用的方案校验与提交只留在轨迹。

每轮方案对话的模型请求冻结 120 秒总超时并传给 Provider Adapter；该上限与下文停止回复后的 30 秒收尾查询相互独立。

每个受保护的对话流使用公开 Turn 阶段事件表达理解、真实执行、组织输出与成功完成。执行阶段只由实际 Tool Activity 触发，开始与结果按稳定 Call ID 原位合并；完成阶段携带产物类型和独立的用户介入状态。Provider 或流异常进入 `failed`，用户停止进入 `interrupted`，二者都不发送成功完成事件；停止前已持久化的公开 Activity 和部分正文继续保留。成功完成摘要保存到既有 Assistant Message 结构化 Trace，失败或中断从持久化 Turn Trace 恢复，刷新后都只恢复终态、不重演瞬态阶段；这些事件不保存或推断隐藏推理。

对话头像只是上述公开阶段的前端投影，不新增协议或业务状态；入口为 `AssistantAvatar` 与 `avatar/state.ts`。当前持久化等待姿态核对尚未处理的澄清、最新提案及用途级推荐词表，历史回复静态，停止仍遵循既有收尾协议；不消费后台生成状态。主题、尺寸与动态效果规则见[管理端 UI 规范](../design/UI_DESIGN.md)，回归入口为 `test/assistant-avatar.test.tsx`，交付与人工验收跟踪[工单 #85](https://github.com/Olsondy/contexta-server/issues/85)。

“新建会话”先进入浏览器草稿态，首条有效消息提交时创建 Conversation。词本详情的“生成内容”交接是显式例外：按 [ADR 0098](../decisions/0098-generate-unready-wordbook-members-via-content-assistant.md) 先创建空 Conversation，预填内容仅保留在当前标签页、按账户和会话隔离的待发送输入中，不创建消息或发起模型调用；运营手动发送后继续标准流程。一个会话可以顺序处理多个独立 Objective，每个 Objective 开始时冻结当时的 Agent 配置，生成方案后仍可继续对话；目标切换、暂停和恢复由服务端管理。模型建议不会自动成为已确认 Fact。

首轮待确认项是用途清单时，模型本轮既要识别用途、又要为下一组问题给建议；服务端按真实提问顺序推算用途确认后的第一组问题，随 `pendingClarification.upcoming` 交给模型，代码持有的系统指令要求只为这组问题给建议（`stepAfterPurposeList`）。要求组的声明顺序与实际提问顺序一致：学习用途、用途要求、词本去向、生成目标、训练形式。提交澄清卡时同时记录 Composer 当前选择的模型；要求仍未齐全时，前端随即发起一轮续跑 Turn：不新增用户消息，以该回答消息作为本轮输入和轨迹的用户消息，模型据此给出下一组建议，服务端照常生成下一张澄清卡或二选一追问；同一回答只能续跑一次，之后已有新输入时拒绝续跑。要求齐全时直接形成方案，不续跑。

选词推荐保存完整集合并要求明确采用，不能被替换为其他词；运营在推荐之后确认了自己给出的词表时，以该词表为准，原推荐不再等待采用（`outstandingRecommendedWords`）。推荐或指定的词不必已登记，`targetWords` 中未登记的词只保存词形，确认卡标出新登记与已归档词条。查询、澄清、推荐和提案不创建 Word、来源、主题、词本或后台任务。只给书名或网址的第三方词表不被当作已复现，系统不联网核对；`wordListSource` 只保留选词出处审计，不参与基础词条归属。

一份方案支持一至八个用途，每个用途一个目标执行组；同用途多个主题分开形成方案与 Batch。先确认用途清单，再按用途收集说明、目标、难度、内容场景、目标词本与选词，最后确认共用题量、题型、阅读长度与解析要求。Facts 仍按方案级和用途级隔离，`*` 要求分别写入每个用途，移除用途使对应 Facts 失效。同一问题组通过 `scheme-clarification.v5` 卡片原子提交，建议只有明确采用才成为 Fact。用途说明、学习目标与内容场景只要求一个完整覆盖用户所述范围的建议，多个建议只能在侧重上不同，不能把范围拆成互斥子集；内容场景建议按大约每 10 个词一个具体场景配置。列表类建议在卡片上逐条展示并保留原始条目，采用时不按标点重新拆分；自行填写按行拆分，只有单行输入才沿用逗号与顿号拆分（[ADR 0108](../decisions/0108-confirm-whole-purpose-scope-and-list-answers-in-clarification.md)）。

`get_scheme_context` 读取真实用途、词本和可用主题。点名已有词本的 `targetWordbook` 解析为唯一实体，沿用其用途和主题；也可明确指定 `targetTheme` 复用已有主题。未指定已有身份时提出新主题，由方案卡确认，不能因同名、相交或相同场景数组自动归并主题。现有“用途要求”继续收集内容场景，不增加重复必填澄清卡。已有词本与需求冲突时拒绝静默改绑；主题当前范围随方案可见；主题名称与实体必须一致，记错的名称不算匹配。未登记用途仍需显式确认后才能创建。方案确认新建的主题不挂内容来源（ADR 0113），也不显示新词登记来源下拉框。

最终确认卡逐用途展示词本去向、主题新建／复用、场景范围、精确词条和可复用内容。仅同 Word／用途／确切主题下最新已批准内容可复用，复用不创建 Run；运营可改为重新生成。服务端重新核对提案 hash、预期范围修订、归档状态、权限、模型、词表及并发，在同一事务复用或登记全局 Word、创建或校验主题及范围、创建或校验固定用途／主题词本、收录成员，冻结 Approved Scheme 与 Selection，并创建 Batch、用途执行组及需要生成的 Run／Stage／Job。确认失败全部回滚；新建主题不挂来源，已有词条也不登记来源。方案与提案使用 `approved-generation-scheme.v2`、`approved-scheme-proposal.v2`，冻结的主题归属不含来源；v1 记录只读可解析。全部复用时 Batch 以零 Run 完成，Selection 最多 500 个成员。缺少主题归属的历史提案不能直接确认；旧任务只有执行组具备明确迁移审计时才能继续，运行时不猜测归属。模型规则见 [ADR 0042](../decisions/0042-use-proposal-conversation-model-for-content-generation.md)，主题规则修订 ADR 0065、0078、0079 的旧范围，见 ADR 0091。

确认卡的“内容生成模型”下拉框列出当前允许执行 `content_generation` 的模型。形成方案的对话模型在列表中时默认选中，否则留空，运营需选中可用模型后才能确认。服务端在确认事务内核对对话模型来源与所选模型的可用性，Batch 与 Run 冻结所选模型。省略 `contentModelVersionId` 的请求沿用对话模型并校验其内容生成能力。

停止回复沿用 HTTP AbortSignal，运行时丢弃取消后的事件，Turn Service 在 Provider 返回、Tool 执行及各次新的业务写入前检查取消。用户消息与 Turn 的初始记录仍保留；已经开始提交的服务调用允许完成，停止不回滚既有事实，不取消 Batch。流适配器等待准备流程退出后才保存公开部分回复和 interrupted 终态，避免恢复查询先于仍在运行的业务收尾。前端通过受保护 Action 查询 Turn 的 completedAt 与 assistantMessageId，最多等待 30 秒；未确认时保留当前内容并阻止下一轮，允许重试。首条消息没有收到会话响应头时，可按已发送的 Turn ID 查询恢复会话。此恢复只确认本轮收尾，不恢复历史缺失 Activity。

内容方案对话顶部保留已确认方案索引。普通进入会话时右侧产物面板关闭；点击顶部方案、确认记录或页头图标可打开，带 `schemeId` 的深链直接定位并打开对应方案。面板只展示所选 Approved Scheme 的冻结要求、精确词条和对应 Batch；确认前的完整方案卡在确认后收为带入口的简短对话记录。面板按需读取批次并每 5 秒更新状态，终态批次仍可查看；任务中心保留逐词执行、取消与重试。面板与任务中心使用同一词条任务口径：重试或带说明重新生成进行中时批次显示执行中，各用途进度也按词条任务的全部尝试计算；逐次执行历史保留不变。页面与刷新规则见[产物面板](../design/UI_DESIGN.md#产物面板)。

新建词本的描述由 Recipe 注册的可选建议在既有对话调用中拟写，方案卡片允许编辑或清空，确认事务把最终描述与词本一并保存并记录创建审计；描述建议不自动成为已确认 Fact，也不进入单词内容生成要求。加入已有词本时不覆盖描述，旧提案与冻结配置缺少描述仍可确认，不额外调用模型补齐。方案卡片和手动新建／编辑表单统一按去除首尾空白后的 Unicode 码点限制为 40 字，并共用服务端校验；历史超长描述完整保留，手动修改时需缩短后保存。见 [ADR 0090](../decisions/0090-propose-wordbook-descriptions-before-scheme-approval.md)。

### 后台生成

Worker 只消费已冻结执行输入，不读取 Chat 历史、当前 Agent 配置或中央默认模型。当前词汇训练每个 `(单词, 用途, 主题)` 一个 Run/Job、一个 `content` Stage；Run 的 Prompt 从 Approved Scheme 已确认 Facts 读取用途名称、规则及冻结主题范围。恢复、重试与 Draft 保存校验执行组和冻结归属一致，不读取主题最新范围重新解释历史任务；同归属活跃任务去重，不同主题互不阻塞。正常一次调用生成完整内容，可修复的确定性错误最多触发一次整包 Repair。Adapter 解析响应文本时只做有界的确定性语法修补（转义字符串内多余的引号、把写错种类的闭合括号换回应有的那个），不补全被截断的内容；修补后的对象照常经过全部校验。仍无法解析的文本以不可修复的 `OUTPUT_NOT_JSON` 结束 Stage，不调用 Repair。校验对词义、练习和选项解析三部分全部检查后汇总返回，唯一的一次 Repair 能拿到全部问题，存在不可修复项时不再调用 Repair。错误文案写明现状、要求与具体改法：题型逐类计数并给出补写、改写或删除动作；主阅读超长或过短时给出留有余量的目标区间；目标词只以变形出现时指出该变形并要求原形；选项解析与迷惑项对比列出实际标注和应填选项；多余字段指出所在位置。Repair 指令末尾追加从冻结方案计算的题型配比、主阅读区间与义项分配，并限定只改报错涉及的题目或区域，其余内容逐字保留。题目语境的长度是题型的固定形态规则（词汇题 15–50 词且一至两句，阅读理解题 40–100 词），由 [contracts.ts](../../src/modules/content/generation/contracts.ts) 的 `questionContextLengthRules` 同时供校验和输出契约引用，不属于运营确认的 Facts。主阅读译文必须与英文段落一一对应：以空行分段，模型改用单个换行且段数吻合时自动归一，仍无法对应时作为可修复错误交给 Repair，不再把整段译文写入每个段落。提示注入检查区分两类命中：明确的注入句式，或控制动词与指令类名词（instructions、rules、prompt 等）同时出现，不可修复；控制动词只配限定词（如 replace … original shelf）不算命中；仅有限定词与指令类词相邻（如 new policies）可修复一次。为识别拆字或连写的混淆，检查前会把被标点、不可见字符拆开的片段拼回控制词，并把完全由控制词连写成的片段拆开，再按同一套按词规则判断；只拼接或拆分完整片段，不在较长的普通单词内部匹配（committee、newly、because 不会命中）。真实 Provider 与非生产 Mock 使用同一输出校验和 Draft 持久化路径。

基础设施错误按 Job 策略有限重试；结果不明的 Call 保留 `unknown`，不自动重复调用。请求没有到达模型服务时（连接被拒绝、域名解析失败、无路由或连接超时），按 [ADR 0116](../decisions/0116-reach-client-only-models-through-a-cli-bridge.md) §9 推迟 Run 而不消耗尝试次数：Call 记为失败并标记 `providerUnreachable`，不计入 Token 与未应答调用上限；Job 回到 `pending`，尝试上限加一以保持每次领取的 attempt 递增，等待 30 秒、此后每次连续不可达翻倍、最长 5 分钟，不设次数上限，Run 的 `lastError` 为 `PROVIDER_UNREACHABLE`，审计 `generation_run.deferred`。服务已应答的 5xx、限流和超时仍按原重试规则处理。内容结果只形成 Draft，Worker 不送审、不批准、不发布。

供应商或同一 Approved Scheme 的并发名额已满时，Worker 在当前租约内等待，每秒重新核对所有权与容量；等待期间释放数据库事务和 advisory lock，不登记 Provider Call、不调用模型，也不消耗新的 Job 尝试或调用次数。首次生成和 Repair 使用同一准入路径，Repair 等待时保留原候选。名额预留仍在锁内原子完成，Token 门禁不变；取消可使等待中的旧租约失效，停机信号可中断等待并沿用既有恢复规则。

内容校验失败时，Run 与 Stage 的错误记录保留全部校验项及字段路径，任务收尾不再以首条摘要覆盖详细错误。Provider Call 元数据记录 Adapter 候选的类型，以及字符串候选的长度、SHA-256 和 JSON 语法校验状态，用于区分无法解析的文本与字段不合规的对象；`candidateSyntaxRepairCount` 与 `candidateSyntaxRepairs` 记录本地语法修补的次数，以及每处修补的种类、位置和替换前后的字符；元数据本身不保存响应正文，也不回填历史调用。候选未通过校验或经过本地语法修补的调用，另把模型公开响应文本和校验错误列表保存到 `generation_provider_call_diagnostics`，以 Call ID 关联，不含隐藏推理、密钥和完整渲染 Prompt；拥有 `generationConfig.read` 的角色在模型服务的调用详情中查看，任务详情的对应调用链接进入同一详情；执行成功时，Stage 已保存的通过校验的输出在该执行最后一次调用的详情中一并展示，不另行存储（[ADR 0063](../decisions/0063-keep-model-answers-for-rejected-or-repaired-content-calls.md)）。

任务中心有两种人工恢复方式，都会新建一个独立 Run，保留来源 Run、冻结限制和历史调用：

- **重试**：只针对失败或取消的 Run，默认沿用冻结输入（`generation-input.v1` 的 Run 例外，见下）；显式换模型时保存新的执行选择及审计，用于处理基础设施或偶发失败。
- **带说明重新生成**：针对已经结束的 Run，包括已成功的。适用于内容不满意的情况。运营人员填写一段补充说明（Operator Note，最多 500 字），系统把它作为代码固定的补充要求块渲染进原方案的生成 Prompt，用途、主题、范围修订与精确词条保持不变；可通过统一入口显式改选可用模型，审计记录前后模型。
  - 说明不能改变方案要求，也不能包含审核、发布或官方材料相关内容。
  - 该词条相同用途／主题的最新 Revision 正在审核时拒绝重新生成。
  - 说明正文与 hash 保存在新 Run 上，并写入审计。
- **ADR 0113 之前的 v1 Run**：重试、带说明重新生成和继续被停止的任务仍沿用原冻结方案，但新 Run 一律为 `generation-input.v2`：冻结输入去掉来源字段，方案冻结的执行模板只做两处固定修改（规则 2 不再列出“合法来源”，删除 `合法来源：{{sources}}` 一行），再按 v2 重新渲染；模板对不上这两处原文时拒绝，不猜测。新 Run 的 Prompt 版本标识在原版本后加 `:source-free`。原 v1 Run、快照与 Revision 不变（[source-free-prompt.ts](../../src/modules/content/generation/source-free-prompt.ts)）。
  - 结果是新的 Draft Revision，不改写已有 Revision。

方案确认卡按 [ADR 0118](../decisions/0118-keep-accents-in-business-parameters-and-voices-in-speech-services.md) 只展示「口音音色」中可用的口音与音色名称，并将总开关和各口音的种类选择写入 Generation Batch 的 `audio_selection`。缺少确认卡选择的历史批次沿用 `auto_tts_enabled`。开启时按「口音音色」中设置了音色的口音应用确认卡默认值，音色已不可用的口音记 `TTS_ACCENT_VOICE_UNAVAILABLE`。新 Run（含重试和重新生成）省略生成输入中的 `scheme.tts`，历史输入仍可读取。

单词发音按词条及口音保存。词卡阅读和逐题语境按 Revision 保存，生成时使用美音。完整度统一判断美音发音和美音词卡阅读，「口音音色」设置了英音音色时也判断英音发音。题目语境默认不计入，Revision 有过题目语境的绑定或音频任务后才判断它的每道题；补全不顺带生成题目语境，需要时在确认卡打开题目开关或按种类显式选择（[delivery-readiness.ts](../../src/modules/content/tts/delivery-readiness.ts) 的 `loadQuestionContextRevisions`）。手动补全和批量替换在创建任务时读取系统参数「口音音色」。自动接续跳过已有有效发音，活动发音任务按词条、口音和源文本哈希去重。任务中心音频页签中，阅读和语境按内容版本展示，与版本同一任务生成的发音并入该版本，单独生成的发音按词条展示；手动替换音频另列任务，不并入首次生成的任务。查询和操作入口见 [task-groups.ts](../../src/modules/content/tts/task-groups.ts)。

词条列表提供两种明确的外部包入口：“导出已选”实时生成 1–100 个 Revision 的签名 ZIP 并直接下载，不写任务表或对象存储；“批量导出筛选结果”登记 `TTS 批量导出任务`，由 Worker 解析任务开始时的筛选范围、冻结精确槽位输入、生成相同协议的 ZIP 并保存到 `transfer`。只有后者保留 Job/Item、恢复、临时对象和下载状态。交换包使用签名的 `tts-export-package.v3` JSON 清单。发音按词条与口音列出，目录为 `audio/<词条>/pron/`。阅读和语境继续按 `audio/<词条>/v<版本>/` 分目录。旧 v2 清单的发音通过原 Revision 定位词条。导入发音前复核当前 lemma 的哈希。导出只包含没有音频或源文本已变化的位置，所选内容没有这样的位置时不生成包。包内目录只是交换布局，导入后的对象键仍按内容寻址。

运营人员可在同一词条列表选择外部生成 ZIP；管理端鉴权后签发受限 Presigned Put URL，浏览器直接写入私有 `transfer`，Next.js 只登记上传元数据。Worker 在解压前限制压缩大小、中央目录、展开大小、条目数量、路径与符号链接，再验证不可修改的清单签名，并以 Revision、槽位、内容引用和当前源文本哈希逐项复核真实 MP3。导入不要求存在同步或批量导出数据库记录。包可只带清单中的部分 MP3，每个实际文件独立记录成功、业务拒绝或处理失败；合法音频提升为不可变 `media` Audio Asset，并在词条或 Revision 锁内仅补齐未被更新的当前槽位。Provider 或另一导入先完成时不会被覆盖，已经写入但未赢得绑定的对象事实保留给受控对账与清理。外部导入来源只保留为内部任务、资产与审计事实，页面不创建“离线语音版本”。

Worker 新生成的内容音频按 [ADR 0099](../decisions/0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md) 统一保存为不可变 `media` MP3 对象（`.mp3`、`audio/mpeg`）。Provider 返回 WAV 时，先校验源媒体与时长，再由 [mp3-encoder.ts](../../src/modules/content/tts/mp3-encoder.ts) 使用纯 JavaScript LAME 编码为单声道 CBR 48 kbps；仅接受单声道 16-bit PCM 与 16、22.05、24、32、44.1、48 kHz 源采样率，保留采样率，不重采样。输出 MP3 再经媒体校验，其字节决定存储 SHA-256、大小和时长；Provider 原本返回 MP3 时原样保存。Provider 调用事实、原 Provider 与音色、源文本哈希、槽位和文本审核哈希不因转码改变。历史 WAV 与已冻结 Release 继续按原格式读取。

内容迁移使用 `content:export --audio-format mp3` 在包内转换 WAV，目标导入也会在写入 `media` 前保证 MP3，已有 MP3 不重新编码。迁移包 v4 携带词条发音和其资产，导入 v2 或 v3 旧包时按 ADR 0117 的回填规则挑选最新匹配发音。源库、源对象与历史快照保持原样；staging 采用重建后重新导入 MP3 的方式，不保留存量 WAV 原地转码工具或资产来源自引用。参数、导入语义与验收边界见[本地内容迁移](deployment.md#本地内容迁移)和 [ADR 0099 修订](../decisions/0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md#决策修订2026-11-22在内容迁移边界保证-mp3)。

Audio Asset 只记录逻辑 Bucket 角色、对象键与完整性事实。Provider 生成与外部导入共用格式、MIME、可解码、大小、时长和对象元数据校验；Draft Release Activation Readiness 读取词条当前发音与 Revision 当前阅读和语境绑定，复核源文本哈希，缺失或过期槽位冻结为 `null`，其余槽位校验对象可读性与 SHA-256。这些是交付完整性事实，不进入文本 Review Readiness，也不表示发音已经人工批准。非生产 Fake 与真实 S3-compatible Adapter 遵循同一契约；真实实现固定 Path-style，Bucket 名、Endpoint 和凭据不进入内容或 Client 数据。讯飞流式 WebAPI Adapter 已按官方协议支持 APIPassword 与 HMAC 两种鉴权；腾讯云 TTS Adapter 使用官方 Node.js SDK 调用 TextToVoice，并把音色目录中的供应商音色 ID 映射为数字 `VoiceType`。两者都执行 MP3 响应校验、保存稳定错误和调用事实；限流或超时按 Job 退避，配额、鉴权与请求错误保持终态。

Audio Asset 只保存稳定 ID、内部对象引用、字节 hash、MIME、大小、时长与来源事实；Revision 只保存槽位绑定，不保存音频二进制、凭证或长期 URL。绑定按槽位追加版本并保留 superseded 历史；Draft 文本编辑会重新计算阅读和语境哈希。基础词条改名在同一事务把哈希不符的发音标记 stale。Worker 写回验证任务租约、目标、当前源文本和预期绑定版本；`in_review` 或 `approved` Revision 的冻结源文本与任务快照不一致时仍拒绝绑定。Audio Asset ID 不属于人工审核内容哈希；新激活的 `release-content-snapshot.v2` 在单词英/美音、词卡阅读和逐题语境的原位置冻结实际 `audioAssetId` 或 `null`，旧 v1 快照保持原样可读。后续发音或 Revision 绑定替换不改写已激活 Release，同一 Approved Revision 可由新 Release 冻结新引用。管理端试听只是受权限保护的排障能力，也不能当作正式 Client 播放协议。

对象存储容量保护仍属于 Adapter/部署边界，不成为另一套内容状态：部署探针关闭写门禁时，新 TTS、导入上传签名、导出和对象写入返回可重试失败，Worker 不领取新的媒体任务；Revision、Review、Release 文本读取和既有音频播放继续遵循原有内容语义。`transfer` 对象按 Job 精确引用和固定保留期清理；永久媒体只在词条发音、版本音频等数据库关系与冻结快照均证明没有历史引用后删除并审计，Audio Asset 保留删除时间作为技术墓碑。异机备份和恢复只复制数据库、永久媒体与受控配置，不复制可重建的交换包。

正式 Client 通过已认证的 `GET /api/v1/audio-assets/{audioAssetId}/playback` 换取五分钟 Presigned Get URL。Playback Service 只接受当前 Active Release 中的冻结引用，或该账户仍为 `in_progress` 且未吊销的冻结 Training Session；completed、superseded、revoked、其他账户或任意 Asset ID 都不能形成授权。签发入口按账户、Client Session 和可信代理网络来源分别使用 PostgreSQL 固定窗口限速，计数键与异常安全事件只保存 HMAC 摘要。对象 HEAD、元数据或签名失败返回稳定媒体暂不可用错误，不改变 Release；Next.js 不代理音频字节，nginx 日志格式继续排除 query string。

### 配置与追溯

Agent 结构归代码所有，运营人员只编辑文案，决策见 [ADR 0046](../decisions/0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md)。

- **代码定义**：Intent、Outcome、工具白名单、Fact 结构、Prompt operation 与变量白名单、Schema、Compiler 和默认文案都在代码中注册，统一由 `content-operations-definition.v1` 标识。
- **Recipe**：新增内容类型只需新增 Recipe 定义，当前只有 `vocabulary-training.v1`。
- **文案作用域**：分为 `agent`（助手身份）和 `recipe:<recipeKey>`（澄清文案与 Prompt 模板正文）两类。二选一要求组不含文案：路径未定的追问与冲突提示由成员 Fact 的显示名拼出（[alternative-wording.ts](../../src/modules/content/generation/alternative-wording.ts)），配置页的分组标签由 Recipe Definition 提供、不进入快照与模型 Prompt。
- **版本与生效**：每个作用域独立追加不可变版本，保存时校验通过即成为当前版本，回滚是把历史版本另存为新版本。并发保存按“期望当前版本”拒绝冲突。
- **兼容与降级**：只保存与代码默认值不同的字段。当前代码不再接受的字段会回退到默认值，并在配置页标记“需要处理”，不会阻断新对话。
- **结构升级**：随应用发布生效，不再需要升级脚本。

每个 Objective 开始时，把代码定义与各作用域当前文案合并成 `agent-resolved-configuration.v1` 快照，连同所引用的文案版本、定义版本和 hash 一起冻结在该 Objective 上（`beginConversationObjective`）。该 Objective 的 Turn、澄清、方案编译与批准只读这份快照；文案保存只影响之后开始的 Objective，进行中的 Objective、已确认方案和历史任务不变，因此同一会话可以长期复用，见 [ADR 0066](../decisions/0066-freeze-agent-configuration-per-objective.md)。每个 Turn 的模型与 Interaction Prompt 按它所延续或恢复的 Objective 解析（`resolveTurnConfiguration`），没有前台 Objective 时取当前配置。Conversation 上仍保留创建时的快照，供此前开始、没有自身快照的 Objective 使用。

Approved Scheme 记录 `agent-configuration-ref.v1` 来源引用，方案对话的模型选择也携带配置 hash。新方案的音频选择保存在批次上，历史配置中的 `tts` 随原快照保留用于校验冻结哈希，运行时忽略该字段。

学习用途、内容场景与学习目标职责分开：用途与确切主题共同确定词本内容版本线，执行 Prompt 通过 `{{purpose}}` 获得当前用途的名称和说明（不含用途码）；当前用途的学习目标、难度和内容场景与共用规则一起经 `{{scheme}}` 的 rules 出现一次，其他用途的要求不进入该 Run 的 Prompt，也不再生成独立的批次说明（Batch Brief）。学习优先级支持人工判断和确定性词表建议；方案确认收录成员后、内容 Run 入队前，`fillSchemeLearningPrioritiesWithTransaction` 在同一事务内按建议填写本次选定词条的未设置项，保留已有值，无建议时留空，不依赖 Revision 或内容生成结果。优先级按“词条 + 用途 + 主题”存储在 `word_learning_priorities`（每次决定追加到 `word_learning_priority_assessments`），不属于 Revision 内容；在词条管理和内容详情维护，Release Item 激活时冻结进 `release-content-snapshot.v3`，同时冻结 Revision 的关联词（`src/modules/content/learning-priority/`、`src/modules/content/release/snapshot-builder.ts`），见 [ADR 0096](../decisions/0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md)。

内容生成调用不带工具，system 使用独立的 `content-execution-policy.v1` 与 Content Domain Policy，不再携带对话侧 Platform Core Policy 的工具与循环条目；方案的 Policy 过期校验仍比较对话侧版本，因此已确认的旧方案可继续带说明重新生成。执行 Prompt 不再包含来源：`{{sources}}` 已从变量白名单移除，`{{word}}` 也不携带来源，执行快照为 `content-generation-execution.v2`；Content Domain Policy 为 `content-domain-policy.v2`，原“合法来源摘要”改为明确禁止使用、改写或引用未经授权的第三方内容（ADR 0113）。普通重试原样使用原 Run 冻结的 Prompt（[#91](https://github.com/Olsondy/contexta-server/issues/91)），v1 Run 的例外见上文“重试”。

执行 Prompt 用 `{{difficultyGuide}}` 说明当前用途冻结的难度级别（[ADR 0121](../decisions/0121-describe-purpose-difficulty-levels-in-the-generation-prompt.md)，[difficulty-guide.ts](../../src/modules/content/generation/difficulty-guide.ts)）：说明由代码持有，只渲染通用要求和当前级别；冻结模板没有该变量时追加到末尾。

逐词调用互不可见，若各词 Prompt 只有词条不同，模型会把一本词本反复写成同一个故事。因此每个词的执行 Prompt 带一张代码分配的本词创作卡（[ADR 0107](../decisions/0107-spread-wordbook-content-with-code-assigned-creation-cards.md)，[creation-card.ts](../../src/modules/content/generation/creation-card.ts)）：内容场景按该词在冻结 Selection 中的位置轮流取当前用途已确认的场景；篇章类型（参考）、推进方式、具名人物、开头方式与行业视角（参考）以“用途 + 主题 + 词条”为种子从代码素材池固定抽取，同一词重试得到同一张卡，同一词在另一本词本里得到不同的卡，素材池不进入文案配置。卡片声明与冻结方案冲突时以方案为准，篇章类型让位于用途说明限定的文体，推进方式让位于场景自带的论证结构。卡片同时按冻结题型分配给题号 1…N 逐题分配：单选题从对应题型的写法池取写法（如信息匹配、摘要填空），判断题指定答案与陈述写法——同一词条内对错数量最多相差一道，答错的陈述配一种改动方式（程度、时间、范围、因果、主体或条件），答对的陈述必须换说法；每题再按词打乱语境形式池（剔除与主阅读篇章类型同类的形式）、视角池和开头方式池依次取用（开头方式要求语境第一句直接进入内容、不用 "In response to…" 这类套话，[#228](https://github.com/Olsondy/contexta-server/issues/228)），题数超过池子时重新打乱且相邻不重复，多场景用途还按题号错开场景。词汇题另按义项序号指定考查义项：主义项至少占一半，其余依次分给次要义项，卡片按"列出几个义项"逐种写出题号映射，生成后按各义项题数核对，不符时和质量规则一样修正一次、仍不符保留原稿（[#239](https://github.com/Olsondy/contexta-server/issues/239)）。题目语境不沿用主阅读的故事和人物，片段类语境不写称呼语和落款。模板用 `{{creationCard}}` 放置卡片，卡片出现前冻结、模板没有该变量的方案由渲染器追加在末尾，带说明重新生成同样会带上卡片。按指定模型执行的内容生成温度固定为 0.7（`execution-model-service.ts`）；推理模型可能忽略温度，题材分散主要依靠创作卡。模型服务可对单个模型关闭思考模式（`generation_model_versions.thinking_mode = disabled`，混合推理模型如 DeepSeek 默认先思考，16k 输出上限会被思考全部耗尽）：建批次时冻结为 `routingSnapshot.content.thinking`，重试沿用；OpenAI 兼容 Chat 调用据此发送 `reasoning_effort: "none"`，其他协议忽略。改动只影响之后新建的批次。内容质量报告按用途与主题统计阅读和题目语境的开头重复率与高频专有名词，标出整本题材重复的组合（[repetition.ts](../../src/modules/content/quality/repetition.ts)）。

同样的信号在生成过程中按批次用途组检查（[ADR 0110](../decisions/0110-stop-a-batch-purpose-group-when-its-content-repeats.md)，[repetition-checkpoint.ts](../../src/modules/content/generation/repetition-checkpoint.ts)）：Worker 在内容 Run 成功并刷新批次状态后调用 `runRepetitionCheckpoint`，检查失败只记日志，不影响 Run。组内各词首次成功按完成时间排名，排名为 8 的倍数的那个 Run 负责该检查点，因此多个 Worker 同时完成也不会跳过或重复检查；样本取组内每个词最新一次成功的 Draft。主阅读或题目语境开头重复率达到 20%、或同一专有名词出现在 40% 的主阅读中时，在批次行锁内取消该组排队中的原始 Run（人工重试与重新生成不受影响），取消原因为 `REPETITION_GUARD_STOPPED` 并附指标，以系统身份写 `generation_batch.repetition_stopped` 审计。`continueStoppedGenerationRuns` 以批次为单位，按重试语义重新排队各组被停止且尚无后续尝试的 Run，不受手动重试 20 个的上限约束，每组写一条 `generation_batch.repetition_continued` 审计；组内已有被停止 Run 的重试即视为运营已判断，之后的检查点不再停止该组。运营也可以手动暂停整个批次（`pauseGenerationBatch`，[#230](https://github.com/Olsondy/contexta-server/issues/230)）：同一取消流程停下排队中的原始 Run 和继续暂停时的重试，原因为 `OPERATOR_PAUSED`，写 `generation_batch.operator_paused` 审计；`continueStoppedGenerationRuns` 一并重新排队两种停止，继续暂停不关闭检查点。本地模拟器在每个成功 Run 后执行同一检查。回归见 `test/repetition-checkpoint.test.tsx` 与真实 PostgreSQL 的 `test/repetition-checkpoint.integration.test.ts`。

模型服务管理 Provider/模型接入、密钥、环境、调用与可选预估单价；方案对话在 Composer 中逐轮选择模型（打开会话默认沿用该会话最近一轮的模型，新会话沿用操作人最近一次使用的模型，不可选时退回第一个），内容生成在方案确认时校验来源 Turn 的模型并冻结独立执行快照。TTS Provider 在同一设置入口复用不可变配置版本、加密凭证、环境开放、连接检查、激活/停用和审计模式，并以独立音色目录保存音色身份与合成配置。与 LLM 模型不同，每个环境同时只启用一个语音服务（数据库唯一索引保证，启用另一个时在同一事务停用当前服务）。可执行音频任务在创建时通过 `planActiveTtsExecution` / `resolveActiveTtsExecution` 按系统参数「口音音色」解析当前服务的音色并保存 v4 快照，包括实际型号、音色名称、内部版本、协议适用的供应商 ID 和克隆参考资产身份/hash；旧 v1/v2/v3 任务继续按原快照执行。设为「不生成」的口音直接跳过。已配置的音色不可用时记录 `TTS_ACCENT_VOICE_UNAVAILABLE`，其余可用口音继续生成。手动创建至少需要一个可用音色。`TTS_FAKE_AUDIO_ENABLED` 开启时（production 禁止）使用模拟音频。切换设置不改写已有任务或音频；人工重试新建任务才重选当前配置。内容批次不再固定 TTS，规则见 [ADR 0077](../decisions/0077-run-one-active-speech-service-with-per-accent-default-voices.md) 与 [ADR 0086](../decisions/0086-select-speech-execution-per-audio-job-and-separate-content-retries.md)。手动任务可以只针对单个 Revision 的指定音频位置，此时只涉及这些位置的口音，其余位置的音频不变。合成请求带有通用的 `take`（该位置已经绑定过的音频数，首次为 0）：能够复现不同结果的 Provider 据此在同一音色下给出新的结果，本地 GPU Provider 以 `TTS_SEED + take` 作为随机种子；讯飞与腾讯云这类对相同文本和音色总是输出相同音频的 Provider 忽略它，替换时需要先修改口音音色才会得到不同结果（能力判断见 [provider-capabilities.ts](../../src/modules/content/tts/provider-capabilities.ts)）。失败后重试同一任务条目不改变 `take`。讯飞和腾讯云连接检查都会以每个登记音色实际合成最小英文样本，只把结果标记为协议与音色可调用的技术事实；调用限制、免费额度、生成文件商用分发条件与语言质量仍需按当前账号材料单独验收，不能由连接通过或配置激活推定。

模型目录的单模型移除由 `removeProviderModel` 复用供应商版本替换流程：在同一事务中锁定当前供应商，追加连接配置相同但不包含目标模型的新版本，只复制剩余模型及其有效单价。旧版本与执行引用继续保留，后续编辑和启用只操作最新目录，不会恢复已移除模型；重新登记相同 Model ID 创建新模型身份。该操作不需要 Schema migration。配置记录读取通过 `governance-audit.ts` 按请求标识合并删除产生的内部复制和供应商更新记录，仅展示删除操作；原始审计行不变，真正的独立添加不受影响。模型厂商 DTO 分别提供每个模型在当前环境、密钥更新后的最近检查，以及按稳定模型身份关联的单价历史；页面组合见[模型厂商 UI 规范](../design/UI_DESIGN.md#模型厂商)。

Conversation 轨迹持久化 Turn/Step 及脱敏的模型可见 Request/Response、Tool 事实，并与 Provider Call 双向关联：调用记录通过 Step 对调用的唯一外键返回所属 Turn 与 Step，并附带调用冻结的供应商与模型版本（ADR 0053）。轨迹读取只为工具步骤加载已脱敏的输入与结果，由 `turn-decision-view` 在服务端组装本轮结论与工具调用摘要后下发，原始工具载荷不进入浏览器。历史缺失事实不推测补录。模型服务保存调用技术信息，包括相对调用开始的收到响应头与首个内容块时间（非流式的内容生成调用只有响应头时间），用于区分上游无响应与响应缓慢；正文由轨迹按需读取，保留与清理规则见 ADR 0024。

### Worker 更新与中断恢复

Worker 的停止领取与执行中断使用独立信号：收到 `SIGTERM` / `SIGINT` 先停止领取，各槽位排空当前工作；默认 180 秒后中断请求，再留 10 秒保存恢复状态。正常结束关闭数据库连接。开发入口使用显式文件监视启动器配合 `tsx` loader，只在源码文件新建、删除或修改时间与大小变化时重启，读取文件或只改访问时间等元数据不触发；重启通过 IPC 请求旧进程排空并等待其退出，Windows 上同样适用；`pnpm dev:worker:nowatch` 不监视源码，供有其他会话改代码的开发机使用；部署 Worker 的容器停止宽限期为 200 秒，systemd 为 240 秒，避免外层先强杀。

内容 Generation Run/Job 的 Worker 中断记为 `WORKER_INTERRUPTED` 并在有限次数内回到 `pending`，不再写成取消；强杀遗留锁在最后一次续租超过 5 分钟后通过领取入口接管。已成功校验的 Stage 输出直接继续持久化 Draft，即使 Provider 尝试次数已用完也允许只恢复保存；没有可复用输出时仍受原 Job、调用和 Token 上限约束。每次领取递增 attempt 并配合进程实例身份隔离旧持有者；Stage、调用状态和 Draft 事务均校验当前 Job 所有权。TTS 合成、批量导出与导入 Job 的遗留锁同样在 5 分钟后被接管；若尝试次数已用完，领取入口直接把该 Job 记为失败（`Worker 中断且重试次数已用完`），未完成条目记为 `WORKER_LOST`，进行中的供应商调用记为结果未知，释放这些音频槽位供新任务使用。

Worker 中断的未知调用保留 `unknown` 与已预留 Token，允许有限重发；已计量、但尚未保存有效输出的调用保留实际计量并标记中断恢复。其他来源的未知调用继续阻断自动重发。人工取消、既有失败/取消终态不自动复活。`generation_run.interrupted` / `generation_run.recovered` 审计记录进程身份和次数；进程日志记录退出信号及在途 Run。语义与可能重复供应商执行的取舍见 [ADR 0081](../decisions/0081-drain-workers-and-recover-interrupted-generation.md)。测试入口为 `worker-run-loop`、`worker-watch`、`content-generation-processor` 和真实 PostgreSQL 的 `worker-recovery.integration`。

## 3. 当前代码与测试入口

仓库内独立业务模拟入口为 [`scripts/agent-simulator/cli.ts`](../../scripts/agent-simulator/cli.ts)，命令与场景使用方式见[操作说明](../../scripts/agent-simulator/README.md)。它直接复用下列现有 Service 与 Worker processor，按步骤推进到文本 Draft，不另建业务状态机。

以下是定位入口，字段、默认值、工具清单和协议细节直接读取代码，避免维护第二份实现副本。

| 关注点 | 当前代码 | 相关验证 |
| --- | --- | --- |
| Intent、Recipe、Prompt operation 与默认文案的代码定义 | [content-operations-definition.ts](../../src/modules/content/generation/content-operations-definition.ts)、[vocabulary-training-recipe.ts](../../src/modules/content/generation/vocabulary-training-recipe.ts)、[content-operations-agent.ts](../../src/modules/content/generation/content-operations-agent.ts) | [content-operations-agent.test.ts](../../test/content-operations-agent.test.ts) |
| 文案解析、保存、回滚、差异与 Conversation 冻结 | [agent-configuration-resolver.ts](../../src/modules/content/generation/agent-configuration-resolver.ts)、[agent-configuration-snapshot.ts](../../src/modules/content/generation/agent-configuration-snapshot.ts)、[agent-copy-service.ts](../../src/modules/content/generation/agent-copy-service.ts)、[agent-copy-diff.ts](../../src/modules/content/generation/agent-copy-diff.ts)、[conversation-configuration.ts](../../src/modules/content/generation/conversation-configuration.ts)、[prompt-template-preview.ts](../../src/modules/content/generation/prompt-template-preview.ts)、[agent-copy.ts](../../src/db/schema/agent-copy.ts)、[agent-copy-workbench.tsx](../../src/components/agent/agent-copy-workbench.tsx) | [agent-configuration-resolver.test.ts](../../test/agent-configuration-resolver.test.ts)、[agent-copy-workbench.test.tsx](../../test/agent-copy-workbench.test.tsx)、[agent-copy.integration.test.ts](../../test/agent-copy.integration.test.ts) |
| 固定音频种类与批次选择 | [batch-audio-selection.ts](../../src/modules/content/tts/batch-audio-selection.ts)、[approved-execution-service.ts](../../src/modules/content/generation/approved-execution-service.ts) | [tts-capabilities.test.ts](../../test/tts-capabilities.test.ts)、[approved-scheme.test.ts](../../test/approved-scheme.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| 自动/手动/导出/导入 TTS、Provider 调用、Audio Asset、槽位绑定、交付校验与存储保留 | [batch-service.ts](../../src/modules/content/generation/batch-service.ts)、[repository.ts](../../src/modules/content/generation/repository.ts)、[service.ts](../../src/modules/content/tts/service.ts)、[export-service.ts](../../src/modules/content/tts/export-service.ts)、[export-contracts.ts](../../src/modules/content/tts/export-contracts.ts)、[import-service.ts](../../src/modules/content/tts/import-service.ts)、[import-contracts.ts](../../src/modules/content/tts/import-contracts.ts)、[import-processor.ts](../../src/modules/content/tts/import-processor.ts)、[processor.ts](../../src/modules/content/tts/processor.ts)、[audio-validation.ts](../../src/modules/content/tts/audio-validation.ts)、[delivery-readiness.ts](../../src/modules/content/tts/delivery-readiness.ts)、[repository.ts](../../src/modules/content/tts/repository.ts)、[providers.ts](../../src/modules/content/tts/providers.ts)、[iflytek-webapi-provider.ts](../../src/modules/content/tts/iflytek-webapi-provider.ts)、[tencent-cloud-tts-provider.ts](../../src/modules/content/tts/tencent-cloud-tts-provider.ts)、[contexta-tts-provider.ts](../../src/modules/content/tts/contexta-tts-provider.ts)、[provider-runtime.ts](../../src/modules/content/tts/provider-runtime.ts)、[Object Storage Provider](../../src/modules/object-storage/index.ts)、[local-provider.ts](../../src/modules/object-storage/local-provider.ts)、[storage maintenance](../../scripts/storage/maintenance.ts)、[tts.ts](../../src/db/schema/tts.ts) | [audio-validation.test.ts](../../test/audio-validation.test.ts)、[tts-export-contracts.test.ts](../../test/tts-export-contracts.test.ts)、[tts-import-contracts.test.ts](../../test/tts-import-contracts.test.ts)、[tts-export-download-route.test.ts](../../test/tts-export-download-route.test.ts)、[tts-providers.test.ts](../../test/tts-providers.test.ts)、[object-storage.test.ts](../../test/object-storage.test.ts)、[local-object-storage.test.ts](../../test/local-object-storage.test.ts)、[object-storage-write-guard.test.ts](../../test/object-storage-write-guard.test.ts)、[deployment-garage-config.test.ts](../../test/deployment-garage-config.test.ts)、[iflytek-tts-provider.test.ts](../../test/iflytek-tts-provider.test.ts)、[tencent-cloud-tts-provider.test.ts](../../test/tencent-cloud-tts-provider.test.ts)、[contexta-tts-provider.test.ts](../../test/contexta-tts-provider.test.ts)、[tts-processor.test.ts](../../test/tts-processor.test.ts)、[tts-source-inputs.test.ts](../../test/tts-source-inputs.test.ts)、[tts-ui.test.tsx](../../test/tts-ui.test.tsx)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| 可选音频发布、同 Revision 音频换版与冻结快照 | [publish-plan.ts](../../src/modules/content/release/publish-plan.ts)、[audio-delivery.ts](../../src/modules/content/release/audio-delivery.ts)、[wordbook-publishing.ts](../../src/modules/content/release/wordbook-publishing.ts)、[service.ts](../../src/modules/content/release/service.ts)、[snapshot-builder.ts](../../src/modules/content/release/snapshot-builder.ts)、[WordbookPublishing](../../src/components/wordbook-publishing.tsx) | [publish-plan.test.ts](../../test/publish-plan.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts)、[keep-published-revision.integration.test.ts](../../test/keep-published-revision.integration.test.ts) |
| Client 音频播放授权、短期签发与限速 | [media-handlers.ts](../../src/modules/client-api/media-handlers.ts)、[media-playback-service.ts](../../src/modules/client-api/media-playback-service.ts)、[media-playback-repository.ts](../../src/modules/client-api/media-playback-repository.ts) | [client-media-playback.test.ts](../../test/client-media-playback.test.ts)、[client-media-playback.integration.test.ts](../../test/client-media-playback.integration.test.ts)、[client-api-contracts.test.ts](../../test/client-api-contracts.test.ts)、[deployment-garage-config.test.ts](../../test/deployment-garage-config.test.ts) |
| TTS Provider 与音色治理 | [governance-service.ts](../../src/modules/content/tts/governance-service.ts)、[governance-contracts.ts](../../src/modules/content/tts/governance-contracts.ts)、[tts-governance.ts](../../src/db/schema/tts-governance.ts) | [tts-governance.integration.test.ts](../../test/tts-governance.integration.test.ts)、[tts-ui.test.tsx](../../test/tts-ui.test.tsx) |
| 首条消息创建会话、Turn 阶段、结构化查询、流式协议与取消 | [stream/route.ts](<../../src/app/dashboard/(protected)/content-plans/stream/route.ts>)、[agent-runtime.ts](../../src/modules/content/generation/agent-runtime.ts)、[agent-query-result.ts](../../src/modules/content/generation/agent-query-result.ts)、[scheme-agent-service.ts](../../src/modules/content/generation/scheme-agent-service.ts) | [agent-runtime.test.ts](../../test/agent-runtime.test.ts)、[agent-query-result.test.ts](../../test/agent-query-result.test.ts)、[agent-workbench-route.test.ts](../../test/agent-workbench-route.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| Objective、Facts、澄清与查询 | [conversation-objective-service.ts](../../src/modules/agent/conversation-objective-service.ts)、[configurable-scheme-agent-service.ts](../../src/modules/content/generation/configurable-scheme-agent-service.ts)、[conversation-fact-service.ts](../../src/modules/content/generation/conversation-fact-service.ts) | [clarification-strategy-runtime.test.ts](../../test/clarification-strategy-runtime.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| 来源、主题与场景范围；精确内容生命周期 | [theme-service.ts](../../src/modules/content/theme-service.ts)、[content.ts](../../src/db/schema/content.ts)、[wordbook-service.ts](../../src/modules/content/generation/wordbook-service.ts)、[revision-content-service.ts](../../src/modules/content/revision-content-service.ts) | [content-theme.integration.test.ts](../../test/content-theme.integration.test.ts)（独立 PostgreSQL schema；不转换现有业务数据） |
| 推荐词确认与方案编译、批准 | [word-recommendation.ts](../../src/modules/content/generation/word-recommendation.ts)、[approved-scheme.ts](../../src/modules/content/generation/approved-scheme.ts)、[approved-scheme-service.ts](../../src/modules/content/generation/approved-scheme-service.ts) | [word-recommendation.test.ts](../../test/word-recommendation.test.ts)、[approved-scheme.test.ts](../../test/approved-scheme.test.ts) |
| 执行快照与 Prompt 渲染 | [approved-execution-service.ts](../../src/modules/content/generation/approved-execution-service.ts)、[execution-prompt-renderer.ts](../../src/modules/content/generation/execution-prompt-renderer.ts)、[contracts.ts](../../src/modules/content/generation/contracts.ts) | [execution-prompt-renderer.test.ts](../../test/execution-prompt-renderer.test.ts)、[content-generation-contracts.test.ts](../../test/content-generation-contracts.test.ts) |
| 完整生成、Repair、校验与投影 | [stage-runner.ts](../../src/modules/content/generation/stage-runner.ts)、[content-package-v2-adapter.ts](../../src/modules/content/generation/content-package-v2-adapter.ts)、[repository.ts](../../src/modules/content/generation/repository.ts) | [content-generation-stage-runner.test.ts](../../test/content-generation-stage-runner.test.ts)、[content-package-v2.test.ts](../../test/content-package-v2.test.ts) |
| Provider 协议与返回结果 | [scheme-chat-provider.ts](../../src/modules/content/generation/scheme-chat-provider.ts)、[content-generation-provider.ts](../../src/modules/content/generation/content-generation-provider.ts) | [scheme-chat-provider.test.ts](../../test/scheme-chat-provider.test.ts)、[content-generation-provider.test.ts](../../test/content-generation-provider.test.ts) |
| Job 并发、Token、取消和重试 | [run-loop.ts](../../src/worker/run-loop.ts)、[processor.ts](../../src/modules/content/generation/processor.ts)、[repository.ts](../../src/modules/content/generation/repository.ts)、[service.ts](../../src/modules/content/generation/service.ts) | [worker-run-loop.test.ts](../../test/worker-run-loop.test.ts)、[content-generation-budget.test.ts](../../test/content-generation-budget.test.ts)、[provider-governance.integration.test.ts](../../test/provider-governance.integration.test.ts) |
| 模型治理 | [governance-service.ts](../../src/modules/content/generation/governance-service.ts)、[scheme-turn-model-service.ts](../../src/modules/content/generation/scheme-turn-model-service.ts) | [configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts)、[provider-governance.test.ts](../../test/provider-governance.test.ts) |
| 轨迹、脱敏、按需读取与清理 | [conversation-trace.ts](../../src/modules/content/generation/conversation-trace.ts)、[conversation-trace-snapshot.ts](../../src/modules/content/generation/conversation-trace-snapshot.ts) | [conversation-trace-snapshot.test.ts](../../test/conversation-trace-snapshot.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| Draft 编辑、Review Readiness、送审与批准 | [revision-content-service.ts](../../src/modules/content/revision-content-service.ts)、[revision-section-edit.ts](../../src/modules/content/revision-section-edit.ts)（逐区域字段与修订转换）、[review-readiness.ts](../../src/modules/content/review-readiness.ts)、[content/service.ts](../../src/modules/content/service.ts)、[wordbook-service.ts](../../src/modules/content/generation/wordbook-service.ts) | [revision-section-edit.test.ts](../../test/revision-section-edit.test.ts)、[content-review-release-contract.test.ts](../../test/content-review-release-contract.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| Release 编排、冻结快照、回滚与吊销 | [release/service.ts](../../src/modules/content/release/service.ts)、[snapshot-builder.ts](../../src/modules/content/release/snapshot-builder.ts)、[snapshot-validation.ts](../../src/modules/content/release/snapshot-validation.ts)、[contracts.ts](../../src/modules/content/release/contracts.ts)、[release-workbench.tsx](../../src/components/release-workbench.tsx) | [content-release-contracts.test.ts](../../test/content-release-contracts.test.ts)、[client-content-api.test.ts](../../test/client-content-api.test.ts)、[client-release-reader.integration.test.ts](../../test/client-release-reader.integration.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| Client Release 查询与共享快照校验 | [client-reader.ts](../../src/modules/content/release/client-reader.ts)、[snapshot-validation.ts](../../src/modules/content/release/snapshot-validation.ts)、[learning-reader.ts](../../src/modules/content/release/learning-reader.ts) | [client-release-reader.integration.test.ts](../../test/client-release-reader.integration.test.ts)、[learning-facts.integration.test.ts](../../test/learning-facts.integration.test.ts) |
| 停止回复与持久化恢复 | [agent-runtime.ts](../../src/modules/content/generation/agent-runtime.ts)、[configurable-scheme-agent-service.ts](../../src/modules/content/generation/configurable-scheme-agent-service.ts)、[stream/route.ts](<../../src/app/dashboard/(protected)/content-plans/stream/route.ts>)、[conversation-trace.ts](../../src/modules/content/generation/conversation-trace.ts)、[agent-turn-stop.ts](../../src/components/agent/agent-turn-stop.ts) | [agent-runtime.test.ts](../../test/agent-runtime.test.ts)、[agent-workbench-route.test.ts](../../test/agent-workbench-route.test.ts)、[agent-turn-stop.test.ts](../../test/agent-turn-stop.test.ts)、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) |
| 当前会话批次摘要与批准后定位 | [conversation-artifact-panel.tsx](../../src/components/agent/conversation-artifact-panel.tsx)、[agent-workbench.tsx](../../src/components/agent/agent-workbench.tsx)、[workbench-service.ts](../../src/modules/content/generation/workbench-service.ts)、[task-center-service.ts](../../src/modules/content/generation/task-center-service.ts)、[conversation-task-contracts.ts](../../src/modules/content/generation/conversation-task-contracts.ts) | [conversation-artifact-panel.test.tsx](../../test/conversation-artifact-panel.test.tsx)（静态渲染）、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts)；执行结果与限制见 B2 路线图 |
| 任务中心查询、展示与人工控制 | [task-center-service.ts](../../src/modules/content/generation/task-center-service.ts)、[batch-task-list.tsx](../../src/components/agent/batch-task-list.tsx)、[generation-task-center.tsx](../../src/components/agent/generation-task-center.tsx)、[task-operation-feedback.tsx](../../src/components/agent/task-operation-feedback.tsx)、[task-execution-record.tsx](../../src/components/agent/task-execution-record.tsx)、[task-batch-audio-link.tsx](../../src/components/agent/task-batch-audio-link.tsx)、[tasks/actions.ts](<../../src/app/dashboard/(protected)/tasks/actions.ts>)、[batch-service.ts](../../src/modules/content/generation/batch-service.ts)、[task-center-presentation.ts](../../src/modules/content/generation/task-center-presentation.ts) | [task-center-presentation.test.tsx](../../test/task-center-presentation.test.tsx)、[operator-note.test.ts](../../test/operator-note.test.ts)、[batch-task-list.test.tsx](../../test/batch-task-list.test.tsx)、[task-center-page.test.tsx](../../test/task-center-page.test.tsx)、[task-center-pagination.test.tsx](../../test/task-center-pagination.test.tsx)、[task-operation-feedback.test.tsx](../../test/task-operation-feedback.test.tsx)（静态渲染）、[configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts)；审查限制见 B2 路线图 |

近期修复的定位说明：推荐集合与旧卡片批准复核读取选词与批准 Service；请求模型冻结和返回模型记录分开，Provider 身份仍校验；Anthropic 兼容响应的公开文本恢复留在 Adapter 内。Token 的首次批次汇总与人工重试 Run 隔离在 Repository 执行，默认限制读取 [execution-limits.ts](../../src/modules/content/generation/execution-limits.ts)，不回写历史快照。生成内容的派生字段、迁移语境与学习辅助投影读取 Stage Runner 和 Package Adapter；Unicode 规范化、安全扫描读取 [validation.ts](../../src/modules/content/generation/validation.ts) 与 [official-content-policy.ts](../../src/modules/content/generation/official-content-policy.ts)。这些修复的现场与验证见路线图链接的任务记录。

### 语音服务目录维护

语音服务以稳定 Code 标识，管理端只展示各 Code 未归档的最新版本。连接设置编辑与音色删除在同一事务内停用旧目录、追加供应商与剩余音色版本，并写入审计；名称调整及音色子集删除继承原连接检查的时间与来源，地址、协议或凭证变更创建未启用版本。管理端不让操作者选择开放环境，创建或编辑时由服务端自动写入当前 `APP_ENV`；`allowed_environments` 仍作为兼容字段参与运行时校验，供未来共享配置库场景使用。凭证留空从原版本读取，不向管理端回传明文。删除最后一个音色保留连接，重新启用或编辑不会恢复音色。语音服务对外只呈现“已启用／已停用”两种状态；新建或编辑后的版本默认停用，不存在“草稿”状态。

删除服务写入 `archived_at` 并停用该 Code 的全部版本；旧的口音标记与默认音色记录保留为历史数据。启用服务另加全局事务锁，避免并发启用两个服务。管理写入按 Code 加事务锁并拒绝旧版本；连接探针返回时再次检查版本，防止并发修改或删除后的过期检查覆盖。Worker 继续按已冻结的 Provider/Voice Version 执行，旧凭证和引用不删除。实现与 PostgreSQL 验证入口为 `tts/governance-service.ts` 和 `test/tts-governance.integration.test.ts`。

管理端启用 Action 先在当前 `APP_ENV` 运行连接检查，通过后再调用事务内的启用操作；网络探针不占用切换服务的事务或全局锁。检查失败记录并刷新连接结果，不停用当前服务；检查期间配置被替换或删除时，既有版本复核拒绝启用。停用无需检查，单独检查不启用服务。编排回归见 `test/tts-provider-availability-action.test.ts`。

语音模型按服务列出全部音色。登记、编辑、检查和试听仅使用音色身份与合成配置。回归见 `test/tts-provider-governance-panel.test.tsx`。

即时参考克隆试听入口为 `/dashboard/tts-references/preview`，由 `tts/reference-preview.ts` 复用对应云 Adapter；能力由 `speech-presets.ts` 显式声明，目前为小米 MiMo 与 Fish Audio，Fish 试听使用表单里的参考原文和所选型号。费用确认后只发起一次合成、不自动重试；已保存连接复用治理版本复核，新连接只使用当前表单凭证与内置地址，参考文件复用身份和哈希校验。结果私有返回浏览器，不创建任务或正式音频，不启用服务；请求与结果保留审计。权限、能力、确认、协议与失败回归见 `test/tts-reference-preview.test.ts`、`test/tts-reference-preview-route.test.ts` 与 `test/tts-provider-governance-panel.test.tsx`。

重试入口须区分：`tts/service.ts` 的 `retryFailedTtsJobs` 从失败音频槽位创建新的手动补全任务，读取创建时的口音音色；内容人工重试成功后按原批次的音频选择接续；同一音频任务内部的自动重试也不换快照。本地服务不可达时，`deferUnavailableTtsJob` 退回任务重试预算并延后领取，已经记录的调用历史保留。`startTtsProviderCall` 在任务行锁内复核租约，以该音频项的最大历史调用编号加一、且不低于当前任务尝试次数的方式分配调用编号，避免退回预算后重复使用唯一键。数据库异常只向任务保存简短提示，SQLSTATE 和约束名进入服务端诊断日志；管理端读取时也屏蔽旧记录中的 SQL 与参数。回归见 `test/tts-provider-call-history.test.ts`、`test/tts-failure-presentation.test.ts`、`test/tts-processor.test.ts` 与 `test/tts-exhausted-job-recovery.integration.test.ts`。

语音接入按 [ADR 0085](../decisions/0085-configure-speech-presets-and-reference-audio-voices.md) 使用代码预设（`tts/speech-presets.ts`），首次连接与首个音色一次保存。小米与 Fish Audio（[ADR 0111](../decisions/0111-clone-the-product-voice-through-fish-audio-with-local-qwen-fallback.md)，`tts/fish-audio-provider.ts`）随合成提交私有参考文件；Fish 同时提交音色版本保存的参考原文，型号在预设列出的 `s3-pro-free`、`s3-pro` 中选择。Qwen 通过 `voice-preparation.ts` 在 Worker 内创建并查询云音色；准备就绪后才可用于新任务。`reference-audio.ts` 复用对象存储，管理端上传与试听入口为 `/dashboard/tts-references`。新任务冻结 v4 型号、音色版本、参考资产与哈希（有参考原文时一并冻结），每条音频明细记录其冻结音色版本。运行时仍接受 v1/v2/v3；替换、删除配置不改变历史任务。参考上传只在没有历史引用且超过保留期时单独清理。协议与生命周期回归见 `test/cloud-speech-provider.test.ts`、`test/fish-audio-provider.test.ts`、`test/speech-services.integration.test.ts`；真实云声音质量、网络和目标库升级不由测试夹具代替，状态见 [工单 #97](https://github.com/Olsondy/contexta-server/issues/97)。

内容质量报告遵循 [ADR 0092](../decisions/0092-score-content-quality-with-deterministic-inspection-rules.md)：`quality/report-service.ts` 的 `loadRevisionQualityReport` 按词条与 Revision 校验归属并只读已存报告，优先选择当前 hash 与规则版本的结果；历史报告仅用于等待重算提示，不在页面读取时执行评级。`quality/report-view.ts` 输出不含分数、扣分与内部统计的展示 DTO，`content-quality-report.tsx` 复用 Sheet 与 QualityGrade 展示列表入口、详情摘要和报告，`content-quality-evidence.tsx` 在快照与定位参数一致时展开并高亮原文。问题处置与 L3 模型检查仍未实施。

## 4. 技术设计索引

ADR 保留各次决策的背景、设计和取舍，按明确的取代关系阅读；其中日期对应的实施记录不当作今天的能力清单。

| 设计主题 | 依据 |
| --- | --- |
| 模块化内容、生成证据与 Revision 投影 | [ADR 0012](../decisions/0012-adopt-modular-content-standards-and-bounded-chat-agent.md)；当前标准与执行形态由 ADR 0018、0023 演进；词卡阅读与逐题语境纠偏见 [ADR 0025](../decisions/0025-separate-card-reading-from-question-contexts.md) |
| 对话与后台执行的职责分离 | [ADR 0017](../decisions/0017-separate-scheme-design-assistance-from-content-generation-execution.md) |
| Facts、Strategy、确定性编译与不可变 Scheme | [ADR 0018](../decisions/0018-adopt-configurable-agent-architecture.md)；组件版本化部分已由 ADR 0046 取代 |
| 内容方案一次确认即创建任务 | [ADR 0019](../decisions/0019-start-generation-when-content-plan-is-approved.md) |
| 模型可用性、显式选择与成本观察 | [ADR 0014](../decisions/0014-separate-model-availability-from-runtime-selection.md)、[ADR 0020](../decisions/0020-observe-provider-cost-without-budget-enforcement.md) |
| 密钥加密托管 | [ADR 0015](../decisions/0015-store-provider-api-keys-encrypted.md) |
| Prompt 只在 Agent 配置入口管理 | [ADR 0021](../decisions/0021-unify-agent-prompt-pack-and-model-service.md)；整包版本化与仅 admin 可写已由 ADR 0046 取代 |
| Objective 与领域 Recipe | [ADR 0022](../decisions/0022-evolve-to-capability-driven-content-operations-agent.md) |
| Agent 结构归代码、文案即时生效与解析后配置冻结 | [ADR 0046](../decisions/0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md) |
| 单次完整内容生成、真实 Provider 与 Worker | [ADR 0023](../decisions/0023-adopt-single-pass-configured-content-generation.md) |
| 内容生成执行快照与 Revision 读取边界 | [ADR 0039](../decisions/0039-separate-generation-execution-snapshots-from-content-read-models.md)；Revision 读取已与完整快照解耦，Batch/Run 诊断与显式重试关系已接入任务中心 |
| 持久化脱敏轨迹、访问和保留策略 | [ADR 0024](../decisions/0024-persist-redacted-content-operations-traces.md) |
| 词卡阅读与逐题语境 | [ADR 0025](../decisions/0025-separate-card-reading-from-question-contexts.md) |
| TTS 内容补全与私有音频存储 | [ADR 0034](../decisions/0034-integrate-tts-into-word-content-generation.md)、[ADR 0035](../decisions/0035-adopt-single-node-garage-for-mvp-object-storage.md)、[ADR 0038](../decisions/0038-treat-tts-audio-as-derived-content-without-separate-review.md)、[ADR 0040](../decisions/0040-separate-direct-and-bulk-tts-exports.md)、[ADR 0069](../decisions/0069-exchange-tts-audio-through-a-json-manifest-and-per-word-folders.md)；Capability 冻结、Batch 自动衔接、手动 Fake TTS tracer、实时已选导出、后台筛选范围批量导出、自包含签名包、部分 MP3 直传导入、stale 检测、条件绑定、任务去重、显式替换、Provider/音色治理、讯飞 WebAPI 与腾讯云 TTS Adapter、S3-compatible Object Storage Adapter、Release 交付校验、冻结音频引用的 v2 Snapshot、已认证短期播放入口、容量写保护、对象保留和可配置异机备份/恢复路径已实现，音频没有独立人工审核状态且不进入文本 Review Readiness；真实讯飞/腾讯云账号 smoke、额度与商用条件、真实 Garage/备份恢复演练与 Client 跨仓联调仍待验收 |
| 内容来源、主题与范围修订；词本及内容确切归属 | [ADR 0091](../decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)；基础词条不绑定来源，本地转换已完成；其他环境独立处理 |
| Wordbook Release 安全回滚与紧急吊销 | [ADR 0027](../decisions/0027-adopt-safety-first-wordbook-release-rollback-and-revocation.md) |
| Release 吊销后的安全只读词汇 | [ADR 0029](../decisions/0029-retain-safe-read-only-vocabulary-after-release-revocation.md) |
| AI SDK 适配边界与工作流框架门槛 | [ADR 0011](../decisions/0011-adopt-ai-sdk-runtime-and-aicss-visual-language.md)、[ADR 0004](../decisions/0004-defer-agent-framework-selection.md) |

## 5. 管理端与 Client 边界

| 入口 | 职责 |
| --- | --- |
| `/dashboard/content-plans` | 内容运营对话、方案确认与语义轨迹 |
| `/dashboard/tasks` | 后台文本任务分页观察、取消与人工再次生成：底部统一入口处理所选记录、本页或全批失败项，共用模型选择与可选补充说明（成功记录也可留空）；全批逐段提交并保留逐项结果；每次新 Run 关联原批次，模型变更有审计对照；文本页只展示内容，所有音频展示和操作归音频页 |
| `/dashboard/settings/agent` | Agent 身份、Recipe 澄清文案、Prompt 模板的文案编辑、差异、预览和版本历史 |
| `/dashboard/settings/generation` | 模型服务、TTS Provider/音色治理与调用技术信息 |
| `/dashboard/words/[wordId]` | 完整阅读式详情；用途→主题→Revision 联动，精确入口自动定位，显式归属冲突不回退。保留词义、阅读、逐题、音频、草稿编辑、审核、版本与追溯；人工录入按来源／主题／用途创建完整 Draft，基础词条 CRUD 独立保留 |
| `/dashboard/words` | 内容管理：Word 主行汇总主题数和生成概况，展开跨整表子行按“用途 · 主题”显示 Revision、审核、文本和音频状态，不展示内容来源；任务先于内容时也展示范围。子行直接进入完整详情；用途、主题、状态及日期筛选由 URL 承载，批量操作只取当前范围的各内容线最新版本 |
| `/dashboard/words?tab=review` | 审核队列（内容管理的“审核队列”页签）：按学习用途、主题与所属词本定位确切版本、Readiness、内容哈希、自审提示与最多 100 条原子批量批准；`/dashboard/review` 为跳转到此处的兼容路由 |
| `/dashboard/wordbooks/[wordbookId]` | 分页管理词本成员并按词本固定用途／主题的最新 Revision 的送审资格原子批量提交审核（校验成员仍在该词本），有批准权限时改为原子批量批准（草稿同事务先送审，见 [ADR 0106](../decisions/0106-approve-and-publish-from-the-wordbook-detail-page.md)）、成员音频状态、一步发布整本词本（发布集合由成员决定）、版本记录、回滚与紧急吊销，见 [ADR 0056](../decisions/0056-publish-wordbooks-from-their-detail-page-without-member-selection.md) |
| `/dashboard/releases` | 兼容路由，跳转到所属词本的版本记录或词本列表 |

旧 `/dashboard/agent-workbench` 与 Scheme/Profile 路由只作迁移重定向。页面组合与视觉规则见[管理端设计规范](../design/README.md)，部署与依赖方向见[服务端架构](server.md)，执行约束见 [AGENTS.md](../../AGENTS.md)。

小程序、H5 和正式 Client API 只允许消费经人工审核并随 Release 冻结的内容，不提供模型调用、Prompt、轨迹或内部生成元数据。`/api/v1` 通过 Client Experience Assembler 映射冻结快照；冻结 Audio Asset ID 仍需已认证播放入口重新验证 Release 或 Session 语境后换取短期地址。Release 吊销后阻断词卡阅读、全部题目内容与音频播放；有学习历史的账户只能从个性化学习投影读取 Word、基础发音和 Sense 白名单。自动检查通过也不等于真实 Provider 语言质量、浏览器 E2E、跨仓 Client 联调或生产发布已经验收。

## 6. Agent 与 Provider 护栏

以下是 Agent、Prompt 文案、模型服务与 Provider 的硬边界；“必须／禁止”与根目录 `AGENTS.md` 的硬规则同等效力。

- Content Generation Agent 是受约束的离线工作流，不是可自主发布内容的通用智能体。
- Agent 输入仅来自白名单词条、已审核上下文和显式生成策略；来源不再作为 Agent 输入（ADR 0113）。
- 数量、题型分配、阅读长度与解析程度来自用户确认的 Facts，不得写死在 Agent 流程；模型候选不自动确认。类型、最大值、安全、工具、内容能力与 Schema 仍是代码硬边界。
- 用户直接指定词条时不得替换；按数量和方向选词时必须先确认确切成员集合。内容方案确认必须同时确认精确 Selection 与显式内容模型，不能由模型或客户端自动批准。
- Agent 输出必须通过版本化 Zod Schema；不得直接保存自由 HTML 或未经校验的 Markdown 作为生产结构。
- Agent 只创建 Draft Revision；**绝对禁止**审核、发布、修改正确答案历史、激活 Release 或执行任意 SQL。
- LLM、TTS、对象存储、微信和 QQ 能力通过 Provider interface 隔离；module service 不直接绑定供应商 SDK。
- LLM 结果记录 provider、model、systemPolicyVersion、taskPromptVersion、可选 repairPromptVersion、schemaVersion、inputHash、渲染 Prompt 哈希、token、费用和延迟。
- Agent 结构（Intent、Outcome、工具白名单、Fact 结构与硬性上限、Prompt operation 与变量白名单、Schema、Compiler、Workflow）只在代码 Recipe Definition 中声明，随代码评审和应用发布修改；数据库和管理端**禁止**保存或编辑结构字段。硬性 System Policy 与 Domain Policy 同样只能作为代码资产修改。
- Task/Repair Prompt 模板正文、Agent 身份、澄清文案和 Recipe 可调参数只在 Agent 配置的文案作用域中管理，模型服务不得建立第二套 Prompt 配置。
  - 文案按作用域追加不可变版本，保存校验通过即生效；回滚是把历史版本另存为新版本，不改写或删除历史。
  - 文案只影响之后开始的 Objective。Objective 开始时冻结解析后配置快照，之后不回查当前文案；进行中的 Objective、已确认方案和历史任务不变，见 [ADR 0066](../decisions/0066-freeze-agent-configuration-per-objective.md)。
  - 不兼容的已保存文案在运行时回退到代码默认值并提示处理，不阻断新对话，也不静默改写已保存版本。
  - 详见 [ADR 0046](../decisions/0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md)。
- Provider/模型接入、参数和可选价格目录使用 PostgreSQL 受控版本；供应商编辑创建新版本，停用、启用和软删除只影响新任务选择，已创建、排队、执行或按原 Run 重试的 Worker 继续读取冻结版本。激活只表示模型允许在环境中被选择，不表示绑定使用方。语音服务是例外：每个环境只启用一个服务，服务端按系统参数「口音音色」为每次任务冻结语音服务和音色（[ADR 0118](../decisions/0118-keep-accents-in-business-parameters-and-voices-in-speech-services.md)）。方案 Turn 与内容方案确认形成的 Batch/Run/Stage 保存使用方显式选择的模型快照，Worker 不查询中央默认模型。现有 Routing Policy 只作历史兼容，不得成为新增能力前置。
- 内容生成和 Repair 按冻结协议分发。HTTP Provider 继续使用现有适配器，`cli-bridge` 通过独立进程执行官方 CLI。服务端只保存私网 Bridge 地址与加密访问令牌。Bridge 回传的文本继续经过本地 JSON 修复、`generated-content.v1` 校验、Repair 和诊断记录。Provider Call 保存 CLI 实际上报的 Token 用量、引擎、版本、认证方式、上游标识及 Prompt 包装版本。见 [ADR 0116](../decisions/0116-reach-client-only-models-through-a-cli-bridge.md)。
- 管理员可在模型服务中一次性提交或轮换 Provider API Key；服务端必须使用独立部署的主密钥认证加密，PostgreSQL 只保存密文、末四位提示和更新时间。页面、DTO、日志、错误与审计不得回显或记录完整 Key 或密文，新增/轮换供应商 Key 不得要求修改环境变量或重启服务。
- Agent 文案权限为 `agentCopy: ['read', 'write']`，`editor`、`publisher`、`admin` 均可读写，保存即生效、无二级审批，每次保存与回滚必须审计；Service 入口保留 `recipeKey` 参数，但 Recipe 级授权尚未实现，不得描述为已实现。
- 模型服务权限固定为：`admin` 可写和激活，`publisher` 全局只读，`editor` 只能在 `content.read` 权限范围内查看去除技术细节的 Run 摘要；当前 RBAC 的 `content.read` 是全局权限，尚无行级任务分配模型，不得把它描述成已实现的逐任务授权。配置变更与密钥轮换必须审计。
- 当前不实施环境月预算、费用预留、超额授权或按预估费用阻断调用。Provider Call 记录输入/输出 Token，界面展示总 Token；有可用价格目录时附带明确标记的预估费用，缺少价格不得阻断模型选择或调用。请求数、并发、超时和 Token 上限继续作为技术防失控边界。
- 阶段 A 后的 Agent 实现仍需先确认输入输出、工具白名单、节点状态机、Prompt、评测和运行护栏。
- 未达到多节点复用、复杂分支、暂停恢复或人工节点门槛时，不得仅为“Agent”名称引入重型工作流框架。
- Vercel AI SDK 只允许作为 Agent 基础设施、受保护的管理端流式协议和叶子 UI 适配层；领域 Service、Repository、Worker 状态机和正式 Client API 不得依赖其消息对象，Provider 密钥、调用事实、方案、批次、Run、Revision 和批准事实仍由 Contexta Adapter/Service/PostgreSQL 管理。
- AICSS 只按 ADR 0011 固定提交选择性移植 MIT 源码并保留通知；不得直接安装 `@aicss/react`、运行其 CLI、保留自动批准/演示定时器/硬编码模型与 Skills，或展示模型隐藏推理。AI Elements 只可参考协议映射，不得形成第二套视觉系统。

## 词本详情的就绪读取

词本详情的 Review Readiness 通过 `release/snapshot-builder.ts` 的 `buildReleaseContentSnapshots` 批量读取关系投影，按 Revision 分别执行原有快照 Schema 校验与哈希计算；单条构建委托同一实现，错误仍按对应 Revision 返回或抛出，不因相邻投影损坏扩大失败范围。内容包读取只投影生成包中的协议版本和生成元数据，其余模块、Schema 与内容哈希检查保持不变。

一次发布计划读取中，先加载成员最新 Revision 的内容包，再显式传给审核和音频就绪检查复用；复用只限本次调用，不引入缓存或跨请求状态。页面活跃文本任务直接取生成预览中的成员 ID，另用 `hasActiveWordbookMemberAudioWork` 检查同词本用途／主题的活跃音频；原 `hasActiveWordbookMemberWork` 继续保留给独立调用方。筛选、轮询、送审与发布校验语义不变。

## 词本列表的生成统计

`listWordbooks`（`src/modules/content/generation/wordbook-service.ts`）按当前页词本的未归档成员、学习用途与主题读取 Generation Run；用途来自 Run 的用途执行组，不以批次状态、任务条数或是否已产生 Revision 代替。相同用途、相同主题的不同词本共享同一词条的生成状态，不同用途或主题互不影响。

- 每个 `(wordId, purposeId, themeId)` 只计一次；只要存在 `pending` 或 `running` Run，就计入“生成中”。
- 没有活动 Run 时，按 `createdAt` 倒序、`id` 倒序取最新一次尝试；只有 `failed` 计入“生成失败”，`succeeded` 与 `cancelled` 均不计入这两项。重试和带说明重新生成通过 `batchPurposeId` 归属，不能因其 `generationBatchId` 为空而遗漏。
- 审核计数使用本用途／主题最新 Revision；已有 Approved 内容重新生成时，两类统计可以同时存在。TTS Job 不影响这里的文本生成统计。

查询对当前页成员与用途／主题批量读取并在 PostgreSQL 去重，不逐词或逐卡查询，不累计历史失败。真实数据库回归见 `test/wordbook-generation-counts.integration.test.ts`，卡片展示回归见 `test/wordbook-admin.test.ts`。

## 任务中心批次的数据口径

`getGenerationTaskCenter` 为当前页批次及单独打开的批次读取数据库事实，列表行与展开的词条任务不依赖是否已加载明细，也不从原型填入固定值：

- 列表按批次 `updated_at` 倒序分页：确认创建、Worker 完成一次尝试、取消以及创建重试或重新生成都会刷新它，所以有新活动的批次回到第一页顶部。`activityDay` 按系统业务时区把这一时间归为今天、昨天、近 7 天或更早，页面据此分组；`latestActivity` 取最近更新的一次尝试，说明是哪个词条的首次生成、重试还是重新生成及其状态。

- 方案名称与学习用途读取 Approved Scheme 的冻结配置；用途与主题为业务上下文，editor 也可读取。冻结模型仍受技术信息权限控制，无权限时不展示模型行。
- `wordCount` 为批次冻结 Selection 的去重词条数；`counts.total` 为该批次首次创建的真实 Run 数，每个 Run 对应一个 Job。同词不同用途／主题分别计数；预检跳过和复用内容未创建 Run，不计为生成任务，不以 Job 再累加一次。
- 统计单位是词条任务：一个 `(batchPurposeId, wordId)`，即首次创建的 Run 所占的位置。人工重试和带说明重新生成是同一任务的再次尝试，不扩大任务总数；首次和每次尝试的记录都保留在关联明细中，不改写历史。
- 每个任务的状态按全部尝试得出：有尝试排队或执行中时为排队或生成中；否则只要有一次成功即为已生成，之后带说明重新生成失败只记为“最近一次重新生成失败”提示，原草稿仍在；从未成功的任务取最近一次尝试的结果（失败或取消）。规则实现于 `summarizeGenerationTasks` 与 `deriveGenerationBatchStatus`（[production-contracts.ts](../../src/modules/content/generation/production-contracts.ts)），任务中心列表、产物面板与 `refreshGenerationBatchStatus` 共用。
- 批次状态由任务状态汇总：有任务正在执行为执行中；没有任务在执行但仍有任务排队为排队中（Worker 并发有限时，等待中的批次停在这里）；全部已生成为全部成功；部分已生成为部分成功；一个都没生成时，全部取消为已取消，否则为失败。Worker 领取任务、完成、取消和创建重试或重新生成后都会刷新保存的批次状态，状态筛选读取同一字段；旧增量迁移 `0016` 曾按此口径重算历史批次；该回填现已按 ADR 0045 移出空库基线。
- 行内进度为“已完成 / 任务总数”，成功、最终失败和取消均计入已完成，排队及执行中不计入；全部结束为 100%，仍有未结束任务时不因四舍五入提前显示 100%。结果数量单独列出，零任务不画进度。`tasks` 按最近更新列出每个词条任务的状态、重试与重新生成次数、最近一次重新生成是否失败、最近产出草稿的 Revision、最近一次失败的第一条内容校验原因和最近一次尝试的耗时，展开行时显示；Revision 按当前页全部 Run 批量读取；兼容 DTO 保留的音频字段不在内容页展示。
- 兼容查询仍聚合关联 Run 的历史自动音频字段，但文本任务页、折叠表、抽屉和执行记录均不呈现；音频页独立查询任务、前置失败和人工恢复任务。提交时间读取批次创建时间。

`getGenerationTaskActivity` 独立于列表筛选和分页，按全部活跃内容 Run（含人工重试／重新生成）与音频 Job 分别返回执行或排队状态，执行优先；任务中心页签圆点和自动刷新共用它，不把后续音频当成内容执行活动。真实 PostgreSQL 活动摘要回归复用 `test/wordbook-generation-counts.integration.test.ts` 的生成任务夹具。

真实 PostgreSQL 回归位于 `test/configurable-agent.integration.test.ts`，覆盖按最近活动排序与日期分组、三词四 Run 的多用途批次、部分和全部复用、未打开明细时的统计、运行完成与取消、重试后的任务状态与批次状态及 editor 信息裁剪；任务状态规则的单元回归见 `test/generation-task-status.test.ts`。
