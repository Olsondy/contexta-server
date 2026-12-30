# 数据库表速查

> 核对日期：2026-12-05。依据：[Drizzle Schema](../../src/db/schema/)、[SQL migrations](../../drizzle/) 与当前业务代码；表数不表示目标环境已迁移。

共 **149 张表**：`public` 中 148 张应用表，以及 `drizzle` 中 1 张迁移记录表。本文描述代码目标结构，不代表业务库已经迁移。本文只记录表名、功能和关系；完整字段及约束以 Schema 和 [SQL migrations](../../drizzle/) 为准。数据库初始化与运维见[数据库运行手册](../../scripts/db/README.md)。

关系列的 `→` 表示本表通过外键引用目标表，多数为多对一；“业务关联”表示通过 ID、代码注册表或 JSON 快照关联，没有对应数据库外键。常见创建、审核、激活等操作人外键统一指向 `admin_users`，下表仅在认证和审计处单列。

## 管理员认证（5 张）

Schema：[auth.ts](../../src/db/schema/auth.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `admin_accounts` | 管理员认证账户与登录凭证 | → `admin_users` |
| `admin_rate_limits` | 管理员认证接口的限流计数 | 按限流键关联认证请求，无外键 |
| `admin_sessions` | 管理员登录会话 | → `admin_users` |
| `admin_users` | 管理员身份、角色与账号状态 | 由认证账户、会话及业务操作人字段引用 |
| `admin_verifications` | 管理员认证流程的临时验证记录 | 按验证标识匹配认证流程，无外键 |

## 学习者身份与账户（14 张）

Schema：[learner-identity.ts](../../src/db/schema/learner-identity.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `learner_access_tokens` | 学习者短期访问令牌摘要与有效期 | → `learner_client_sessions` |
| `learner_accounts` | 学习者正式账户及生命周期状态；创建时一次性记录微信场景值、渠道标识与带来该账户的单题挑战作为获客来源（ADR 0103） | 由 `learner_*` 身份表及学习、奖励记录引用 |
| `learner_action_tokens` | 账户关闭、恢复等操作的单用途令牌 | → `learner_accounts`、`learner_closure_requests` |
| `learner_anonymous_closure_facts` | 账户关闭后的最小匿名证明 | → `learner_accounts`、`learner_closure_requests` |
| `learner_client_sessions` | 学习者在各客户端的登录会话，含签发时离线解析的登录地（ADR 0072） | → `learner_accounts` |
| `learner_closure_participant_states` | 各业务模块参与账户关闭的处理进度 | → `learner_closure_requests` |
| `learner_closure_requests` | 账户关闭申请、等待期与执行状态 | → `learner_accounts` |
| `learner_external_identities` | 微信、QQ、手机号等外部身份绑定 | → `learner_accounts` |
| `learner_handoff_codes` | OAuth 回调与客户端之间的一次性交接码 | → `learner_accounts`、`learner_oauth_transactions` |
| `learner_idempotency_keys` | 身份变更请求的幂等结果 | → `learner_accounts` |
| `learner_identity_events` | 登录、绑定、会话及账户操作的身份事件；Client 登录与会话事件附带请求方 IP（ADR 0072） | → `learner_accounts`、`learner_client_sessions` |
| `learner_oauth_transactions` | OAuth 登录或账户关闭重新认证的临时事务 | → `learner_accounts` |
| `learner_profiles` | 学习者昵称、注册时分配的预设头像与当前自定义头像 | → `learner_accounts`、`learner_custom_avatars` |
| `learner_custom_avatars` | 学员上传头像的存储后端、对象 Key、SHA-256 与替换／删除时间（ADR 0076/0087）；账户关闭时删除 | → `learner_accounts` |
| `learner_refresh_token_history` | 已轮换刷新令牌的历史摘要与宽限期 | → `learner_client_sessions` |

## 词条、内容版本与词本（23 张）

Schema：[content.ts](../../src/db/schema/content.ts)、[learning-priority.ts](../../src/db/schema/learning-priority.ts)、[share-challenges.ts](../../src/db/schema/share-challenges.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `content_sources` | 外部导入内容的出处与可追溯使用依据；历史“Agent原创内容”记录只作证据（ADR 0113） | 无外键引用 |
| `content_themes` | 具有稳定身份、名称全局唯一的内容主题及归档状态，不属于来源（ADR 0113） | 被词本、Revision 与用途执行组引用 |
| `content_theme_scope_revisions` | 主题场景范围的追加修订；最大版本号为当前范围 | → `content_themes`；被 Revision 与用途执行组通过主题、修订复合外键引用 |
| `learning_purposes` | 学习用途的稳定身份、名称与归档状态 | 被 `wordbooks`、`word_revisions`、`generation_batch_purposes` 引用 |
| `question_options` | 单选题选项 | → `question_revisions` |
| `question_revisions` | 内容版本中的题目、答案与解析 | → `word_revision_contexts`、`word_revisions` |
| `release_activation_commands` | 激活或回滚发布版本的幂等命令记录 | → `wordbook_releases` |
| `release_revocations` | 发布版本的不可逆吊销事实 | → `wordbook_releases` |
| `revision_content_modules` | 内容版本内的模块载荷与顺序 | → `word_revisions` |
| `content_quality_reports` | 内容版本按内容 hash 与规则集版本追加的质量等级、建议动作与发现列表（ADR 0092）；分数只作内部排序 | → `word_revisions` |
| `user_agreement_acceptances` | 账户对某一版《用户服务协议》的同意：账户、版本、来源（`login` / `prompt`）与时间；每个账户每个版本至多一行，只追加，账户不可逆关闭时删除（ADR 0102） | → `learner_accounts` |
| `card_reading_likes` | 学习者对一份词卡阅读的点赞：账户、Word 与阅读指纹，每个账户每份阅读至多一行；取消即删除，账户不可逆关闭时删除该账户全部点赞（ADR 0097） | → `learner_accounts`、`words` |
| `share_challenges` | 单题挑战的不透明分享令牌：分享者、环境、词本、Release、Release Item 与题目，以及只累计的打开、作答、答对次数（ADR 0103），不按人保存作答；账户不可逆关闭时解除分享者关联，令牌与计数保留；被 `learner_accounts` 作为获客来源引用 | → `learner_accounts`、`wordbooks`、`wordbook_releases`、`wordbook_release_items` |
| `content_question_reports` | 学习者对训练会话中一道题的问题报告：问题类型、可选说明及冻结的 Release、内容版本与 `question_key`；只追加，处置更新状态（ADR 0094）；账户不可逆关闭时清空说明并解除账户关联 | → `learner_accounts`、`learning_training_sessions`、`wordbook_releases`、`word_revisions`、`admin_users` |
| `word_examples` | 词义对应的例句 | → `word_senses` |
| `word_revision_contexts` | 内容版本的词卡阅读及逐题语境 | → `word_revisions` |
| `word_revision_generated_contents` | 内容版本的发音文本、关联词与原创声明 | → `word_revisions` |
| `word_revisions` | 按词条、用途、主题隔离的内容版本与审核状态，记录范围修订及产生方式 | → `learning_purposes`、`words`、`content_themes`、`content_theme_scope_revisions` |
| `word_senses` | 内容版本中的词义 | → `word_revisions` |
| `word_learning_priorities` | 学习优先级当前值：每个词条、学习用途与确切主题至多一行，未设置时无行（ADR 0096） | → `words`、`learning_purposes`、`content_themes`、`word_learning_priority_assessments` |
| `word_learning_priority_assessments` | 学习优先级的每次设置或清除；只追加，数据库拒绝修改和删除（ADR 0096） | → `words`、`learning_purposes`、`content_themes`、`admin_users` |
| `wordbook_release_items` | 发布版本的有序成员及冻结内容快照 | → `word_revisions`、`wordbook_releases`、`words` |
| `wordbook_releases` | 词本在指定环境中的发布版本 | → `wordbooks` |
| `wordbook_words` | 词本成员与排序 | → `wordbooks`、`words` |
| `wordbooks` | 固定用途与主题的词本及展示信息，含免费或付费的访问等级（ADR 0104）；同归属多本可共享内容 | → `learning_purposes`、`content_themes` |
| `words` | 全局唯一基础词条、规范化词形、首次登记方式及归档状态，不绑定来源 | 被内容、成员、任务与学习事实引用 |

## 词本内容迁移（6 张）

Schema：[content-transfer.ts](../../src/db/schema/content-transfer.ts)，使用方式见[本地内容迁移](deployment.md#本地内容迁移)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `content_transfer_packages` | 导出或导入的内容包：导出选择、词本名称快照、归档大小和 SHA-256 | → `admin_users` |
| `content_transfer_runs` | 打包、推送、检查、确认计算或导入的状态、进度、心跳与结束原因；检查、确认计算和导入共享一个执行名额 | → `content_transfer_packages` |
| `content_transfer_deliveries` | 同一内容包每次下载、上传或推送的操作人、时间与结果 | → `content_transfer_packages`、`admin_users` |
| `content_transfer_uploads` | 收到的内容包：分块上传状态、保留期限、来源、推送公钥名称快照、预览汇总与试听范围 | → `content_transfer_packages`、`content_transfer_receiver_keys` |
| `content_transfer_previews` | 每个词本的逐词预览、计划与目标状态摘要，归档到期时删除 | → `content_transfer_uploads` |
| `content_transfer_import_details` | 确认范围、执行者、校验值、按词本的预期与实际结果及恢复检查点 | → `content_transfer_runs`、`admin_users` |
| `content_transfer_sender_keys` | 每个发送环境的公钥、指纹和加密私钥 | — |
| `content_transfer_receiver_keys` | 每个接收环境登记的公钥、名称、使用时间和撤销时间 | → `admin_users` |
| `content_transfer_push_nonces` | 每个公钥已使用的随机数与过期时间 | → `content_transfer_receiver_keys` |
| `content_transfer_targets` | 推送目标的名称和管理端 HTTPS 地址 | — |
| `content_transfer_pushes` | 出站投递对应的目标、最新推送进程、签名指纹和目标内容包 UUID | → `content_transfer_deliveries`、`content_transfer_runs`、`content_transfer_targets` |

## 内容助手与文案配置（10 张）

Schema：[generation.ts](../../src/db/schema/generation.ts)、[agent-copy.ts](../../src/db/schema/agent-copy.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `agent_conversation_facts` | 业务目标内的事实、建议与修订历史 | → `agent_conversation_objectives`、`agent_conversations`、`agent_messages` |
| `agent_conversation_objectives` | 会话内相互隔离的业务目标与状态，以及目标开始时冻结的助手配置快照 | → `agent_conversations` |
| `agent_conversation_trace_payloads` | 轨迹步骤的脱敏请求与响应快照 | → `agent_conversation_trace_steps` |
| `agent_conversation_trace_steps` | 每轮模型、工具与结果的公开执行步骤 | → `agent_conversation_turn_traces`、`generation_provider_calls` |
| `agent_conversation_turn_traces` | 每轮会话的轨迹容器与完成状态 | → `agent_conversation_objectives`、`agent_conversations`、`agent_messages` |
| `agent_conversations` | 内容助手会话及冻结的解析后配置 | 被目标、消息、Facts、提案、轨迹与方案引用 |
| `agent_copy_scopes` | 各文案作用域当前版本的指针 | → `agent_copy_versions` |
| `agent_copy_versions` | 按 Agent / Recipe 作用域保存的不可变文案版本 | → `agent_copy_versions`（自身历史） |
| `agent_messages` | 会话消息、公开活动与结构化回复 | → `agent_conversation_objectives`、`agent_conversations`、`generation_model_versions`、`generation_provider_versions` |
| `agent_proposals` | 澄清或方案的待确认提案 | → `agent_conversation_objectives`、`agent_conversations` |

## 生成方案与任务（9 张）

Schema：[generation.ts](../../src/db/schema/generation.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `approved_generation_schemes` | 人工确认并冻结的内容生成方案 | → `agent_conversation_objectives`、`agent_conversations`、`agent_proposals` |
| `generated_content_packages` | 生成执行产出的完整内容包及哈希 | → `generation_runs`、`word_revisions` |
| `generation_batch_purposes` | 批次内冻结用途、主题、范围修订与目标词本的执行组 | → `generation_batches`、`generation_selection_snapshots`、`learning_purposes`、`wordbooks`、`content_themes`、`content_theme_scope_revisions` |
| `generation_batches` | 一次方案执行的生成批次及冻结执行选择，含本批音频选择。存量批次保留自动音频开关 | → `agent_proposals`、`approved_generation_schemes`、`generation_selection_snapshots` |
| `generation_provider_call_diagnostics` | 未通过校验或经本地语法修补的内容生成调用所保存的模型响应文本与校验错误 | → `generation_provider_calls` |
| `generation_provider_calls` | 助手对话或后台生成的模型调用、用量与耗时 | → `agent_conversations`、`generation_model_versions`、`generation_price_catalog_versions`、`generation_prompt_bundle_versions`、`generation_provider_versions`、`generation_routing_policy_versions`、`generation_runs` |
| `generation_run_stages` | 单个生成执行的阶段状态 | → `generation_runs` |
| `generation_runs` | 单个词条／用途／主题的生成执行与重试记录，归属冻结执行组 | → `approved_generation_schemes`、`generation_batch_purposes`、`generation_batches`、`generation_runs`（自身历史）、`word_revisions`、`words` |
| `generation_selection_snapshot_words` | 选词快照中的词条成员与顺序 | → `generation_selection_snapshots`、`words` |
| `generation_selection_snapshots` | 确认时冻结的精确选词范围摘要 | 被快照成员、批次与用途执行组引用 |

## 模型服务治理（6 张）

Schema：[generation-governance.ts](../../src/db/schema/generation-governance.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `generation_connection_checks` | 模型服务连接检查结果 | → `generation_model_versions`、`generation_provider_versions` |
| `generation_model_versions` | 供应商模型的能力、参数限制与开放范围版本 | → `generation_provider_versions` |
| `generation_price_catalog_versions` | 模型单价版本，用于调用费用估算 | → `generation_model_versions`、`generation_provider_versions` |
| `generation_prompt_bundle_versions` | 保留的 Prompt 包治理版本；当前 Agent 文案入口使用 `agent_copy_*` | → `generation_model_versions`、`generation_provider_versions` |
| `generation_provider_versions` | LLM 供应商连接、加密凭证与能力版本 | 被模型版本、价格、连接检查与调用记录引用 |
| `generation_routing_policy_versions` | 保留的模型路由策略版本；当前会话与 Run 显式冻结模型选择 | → `generation_model_versions`、`generation_prompt_bundle_versions`、`generation_provider_versions` |

## 语音服务与音频（17 张）

Schema：[tts.ts](../../src/db/schema/tts.ts)、[tts-governance.ts](../../src/db/schema/tts-governance.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `audio_assets` | 不可变音频对象的存储引用、完整性与来源信息 | 被音频绑定、TTS 任务和导入明细引用；来源 ID 为业务关联 |
| `audio_playback_rate_limits` | 音频播放签发的账户、会话与网络限流计数 | 按主体摘要关联账户、Client Session 或网络，无外键 |
| `word_pronunciation_bindings` | 基础词条每个口音、每种读音的当前发音与历次绑定，记录音标、读音键、源 lemma 哈希和唯一来源 | → `words`、`audio_assets`、`tts_job_items`、`tts_import_items` 或 `revision_audio_bindings` |
| `revision_audio_bindings` | 词卡阅读、题目语境的版本绑定及历史，也保留历史版本发音绑定 | → `audio_assets`、`tts_import_items`、`tts_job_items`、`word_revisions` |
| `tts_bulk_export_items` | 批量导出包内的文本、发音音标、音频槽位与文件清单 | → `tts_bulk_export_jobs`、`word_revisions` |
| `tts_bulk_export_packages` | 批量导出分包的私有对象、SHA-256、条目数量及清理状态 | → `tts_bulk_export_jobs` |
| `tts_bulk_export_jobs` | 冻结所选范围和音频种类，跟踪后台生成待配音文本的任务。旧任务的单包文件仍可下载 | 被 `tts_bulk_export_items`、`tts_bulk_export_packages` 引用 |
| `tts_connection_checks` | 语音供应商连接检查结果 | → `tts_provider_versions` |
| `tts_default_voices` | 历史默认音色，供 ADR 0118 参数迁移使用 | 按 Code 指向 `tts_provider_versions`、`tts_voice_versions`（无外键） |
| `tts_import_items` | 导入包中每个音频文件的处理结果，发音条目记录目标音标和读音键 | → `audio_assets`、`tts_import_jobs`、`words`、`word_revisions` |
| `tts_import_jobs` | 配音包上传和导入进度，整包 SHA-256 由 Worker 核验后保存。词本迁移也用此表记录音频绑定来源 | 被 `tts_import_items` 引用 |
| `tts_job_items` | 音频任务的执行明细，发音指向词条、口音和读音键并冻结音标，阅读和语境指向内容版本，新任务冻结到音色版本 | → `audio_assets`、`tts_jobs`、`words`、`word_revisions`、`tts_voice_versions` |
| `tts_job_batches` | 一次批量音频操作（词本整本替换、成员或词条批量补全／替换）的来源、模式与音频种类；拆分出的任务及其重试都归属该批次 | → `admin_users`、`wordbooks`；被 `tts_jobs` 引用 |
| `tts_jobs` | 可执行音频任务的当次服务快照，或内容已成功但音频条件不满足的失败；保留来源内容版本、所属批量操作、执行及人工重试关系，旧无版本记录仅作兼容 | → `generation_runs`、`tts_job_batches`、`word_revisions`、自身 |
| `tts_provider_calls` | 音频槽位的实际供应商调用记录，保存实际模型及协议适用的供应商音色 ID；`attempt` 按音频项单调增加，任务等待服务恢复退回重试预算时不复用调用编号 | → `tts_job_items`、`tts_jobs`、`tts_provider_versions`、`tts_voice_versions` |
| `tts_provider_versions` | 语音供应商连接、加密凭证与能力版本，含软删除标记；全表最多一个启用版本 | 被音色版本、连接检查与语音调用引用 |
| `tts_voice_versions` | 供应商音色、语言、使用方式、型号与参考输入（参考音频及其原文）的不可变版本。保留旧版口音字段 | → `tts_provider_versions`、`tts_reference_assets`、`tts_voice_preparations` |
| `tts_reference_assets` | 私有参考音频的对象身份、SHA-256、格式、大小与时长 | → `admin_users`；历史音色与准备任务引用时保留 |
| `tts_voice_preparations` | 云音色创建、查询、租约与结果不明恢复状态 | → `tts_provider_versions`、`tts_reference_assets`、`admin_users` |

## 学习事实（9 张）

Schema：[learning-facts.ts](../../src/db/schema/learning-facts.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `learning_bookmarks` | 学习者收藏的词条及词本上下文 | → `learner_accounts`、`wordbooks`、`words` |
| `learning_current_wordbooks` | 学习者当前选择的词本 | → `learner_accounts`、`wordbooks` |
| `learning_daily_word_completions` | 按日记录的单词完成事实，用于新词统计 | → `learner_accounts`、`wordbooks`、`words` |
| `learning_events` | 被接受的作答、查看答案、跳过与完成事件 | → `learner_accounts`、`learning_training_sessions` |
| `learning_idempotency_records` | 学习操作的幂等请求与响应 | → `learner_accounts` |
| `learning_needs_review` | 学习者在指定词本中的待复习投影 | → `learner_accounts`、`word_revisions`、`wordbooks`、`words` |
| `learning_session_questions` | 练习会话内逐题的顺序、状态与作答结果 | → `learning_training_sessions` |
| `learning_training_sessions` | 一次练习或复习会话及冻结内容 | → `learner_accounts`、`word_revisions`、`wordbook_release_items`、`wordbook_releases`、`wordbooks`、`words` |
| `learning_word_completions` | 学习者在指定词本中的单词完成事实 | → `learner_accounts`、`word_revisions`、`wordbooks`、`words` |

## 奖励、等级、伙伴与勋章（22 张）

Schema：[learning-progression.ts](../../src/db/schema/learning-progression.ts)、[learning-rewards.ts](../../src/db/schema/learning-rewards.ts)、[learning-daily-goal-history.ts](../../src/db/schema/learning-daily-goal-history.ts)、[learning-xp-overrides.ts](../../src/db/schema/learning-xp-overrides.ts)、[badge-definitions.ts](../../src/db/schema/badge-definitions.ts)、[badge-completions.ts](../../src/db/schema/badge-completions.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `learning_account_levels` | 账户等级及累计 XP 门槛配置 | 被 `learning_buddy_form_levels` 引用；账户等级由 XP 账本计算 |
| `learning_badge_asset_versions` | 随目录提交的完整已发布素材版本，供公开读取校验与历史 URL 保留 | → `learning_badge_definitions` |
| `learning_badge_definitions` | 初始勋章展示覆盖及新增定义、有限动作与阈值、当前素材版本、启用状态及不含身份的曾经授予标记 | 初始稳定标识与代码默认目录业务关联；被素材版本引用 |
| `learning_badge_wordbook_completions` | 账户在真实事件中首次完整学完不同词本的永久事实，不随发布成员变化重算 | → `learner_accounts`、`wordbooks`；账户／词本联合主键 |
| `learning_appearances` | 旧宠物外观目录与价格，保留历史兼容 | 被 `learning_point_redemptions` 引用 |
| `learning_buddy_catalog` | 代码注册的付费伙伴价格与上架状态覆盖 | buddy_id 对应代码伙伴注册表，无外键 |
| `learning_buddy_form_levels` | 进阶伙伴形态所需的账户等级配置 | → `learning_account_levels`；buddy_id / form_id 对应代码形态注册表 |
| `learning_buddy_form_names` | 伙伴形态默认展示名称的运营覆盖 | buddy_id / form_id 对应代码形态注册表，无外键 |
| `learning_buddy_form_unlocks` | 已拥有伙伴的永久进阶形态解锁事实 | → `learning_buddy_ownership` |
| `learning_buddy_names` | 伙伴默认展示名称的运营覆盖 | buddy_id 对应代码伙伴注册表，无外键 |
| `learning_buddy_ownership` | 学习者已取得的伙伴及每只伙伴选定的形态 | → `learner_accounts`；buddy_id 对应代码注册表；被形态解锁记录引用 |
| `learning_buddy_redemptions` | 积分兑换伙伴的追加式事实 | → `learner_accounts`；buddy_id 对应代码注册表，业务关联 |
| `learning_buddy_selections` | 学习者当前选择的伙伴 | → `learner_accounts`；current_buddy_id 对应已拥有伙伴，业务校验，无伙伴外键 |
| `learning_companions` | 旧宠物领取与装扮状态，保留历史兼容 | → `learner_accounts` |
| `learning_daily_goal_history` | 每日目标变更历史，用于还原历史日期目标 | → `learner_accounts` |
| `learning_daily_goals` | 学习者当前每日答题目标 | → `learner_accounts` |
| `learning_daily_question_claims` | 账户每日按题去重的有效处理记录 | → `learner_accounts`；question_id、first_event_id 为题目与学习事件的业务关联 |
| `learning_point_redemptions` | 旧宠物外观的积分兑换历史 | → `learner_accounts`、`learning_appearances` |
| `learning_reward_badges` | 学习者已获勋章及首次获得日期 | → `learner_accounts`；badge_id 与默认／数据库目录业务关联，无目录外键 |
| `learning_reward_rules` | 全局 XP、积分与徽章相关奖励规则 | 通过 event_code 与 XP 覆盖规则对应，业务关联 |
| `learning_reward_transactions` | XP 发放、积分收入与支出的追加式账本 | → `learner_accounts`；来源事件或兑换通过 source_type / source_id 关联，无来源外键 |
| `learning_xp_rule_overrides` | 按事件与题型覆盖默认 XP 数额的规则 | 通过 event_code 对应 `learning_reward_rules`，业务关联 |

## 词本权益与兑换码（4 张）

| 表 | 功能 | 关系 |
| --- | --- | --- |
| `wordbook_entitlements` | 账户学习付费词本的资格：范围为一本词本或全部付费词本，有效期为永久或截至某时；只追加，撤销只做标记（ADR 0104） | → `learner_accounts`、`wordbooks`、`redemption_codes`、`admin_users` |
| `redemption_code_batches` | 兑换码批次：发放用途、权益范围与时长、码的失效时间 | → `wordbooks`、`admin_users` |
| `redemption_codes` | 单次使用的兑换码，兑换后记录兑换账户与时间 | → `redemption_code_batches`、`learner_accounts` |
| `redemption_failures` | 兑换失败时间，只用于按账户限制每小时的尝试次数 | → `learner_accounts` |

## 微信虚拟支付购买（5 张）

| 表 | 用途 | 主要关系 |
| --- | --- | --- |
| `purchase_orders` | 不可变的商品、金额、环境和订单归属快照；加密 OpenID 与身份摘要在最终注销时擦除 | → `learner_accounts`、`wordbooks` |
| `purchase_order_events` | 追加式支付、发货与关闭历史，关联微信交易号和发放权益 | → `purchase_orders`、`wordbook_entitlements` |
| `purchase_order_keys` | 幂等键与商品请求摘要到原订单的不可变关联，不保存登录 code 或签名响应 | → `learner_accounts`、`purchase_orders` |
| `purchase_refunds` | 按微信退款 ID 去重的成功退款金额，用于全额撤销及部分退款人工处理 | → `purchase_orders` |
| `purchase_reconciliations` | Worker 独立对账租约、可用时间、连续失败次数和重试上限 | → `purchase_orders` |

接口与沙箱运营入口见[购买契约](../api/store-contract.md)。

## 三项目标（8 张）

Schema：[learning-goal-plans.ts](../../src/db/schema/learning-goal-plans.ts)。账户创建时的首次引导适用状态由 `learner_accounts.goal_onboarding` 保存。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `learning_goal_presets` | 管理员维护的目标套组及三项阈值 | 被配置映射业务引用，不关联已保存的用户目标 |
| `learning_goal_configuration` | 一次初始化标记、完整 16 项映射及乐观锁计数 | 单例；套组引用由同一事务校验 |
| `learning_goal_plans` | 账户答案、阈值快照、开关和首次设置时间 | → `learner_accounts` |
| `learning_goal_plan_history` | 目标变更历史及相同时刻的稳定顺序 | → `learner_accounts` |
| `learning_practice_clocks` | 服务端计时锚点、计时流身份、开始时间（空闲上限起点）与请求序号；账户关闭时清理 | → `learner_accounts`、`learner_client_sessions`、`learning_training_sessions` |
| `learning_practice_intervals` | 服务端心跳生成及历史已接受的练习时间区间 | → `learner_accounts`、`learning_training_sessions` |
| `learning_goal_word_days` | practice/review 完整完成按账户、业务日、Word 去重 | → `learner_accounts`；word_id 为业务关联 |
| `learning_goal_achievements` | 账户／业务日唯一的首次整体达成时间与原因 | → `learner_accounts` |

## 审计、后台队列与运行状态（3 张）

Schema：[audit.ts](../../src/db/schema/audit.ts)、[system.ts](../../src/db/schema/system.ts)、[business-calendar.ts](../../src/db/schema/business-calendar.ts)。

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `business_calendar_state` | 已迁移的系统业务时区，供运行时一致性检查 | 单例运行状态，无外键 |
| `audit_logs` | 管理员业务操作的追加式审计日志 | → `admin_users`；对象通过 target_type / target_id 关联，无对象外键 |
| `background_jobs` | Worker 文本生成任务的队列、租约与重试状态 | generation_run_id 对应 `generation_runs`，业务关联，无外键 |

## 迁移记录（1 张）

| 表名 | 功能作用 | 主要关系 |
| --- | --- | --- |
| `drizzle.__drizzle_migrations` | Drizzle 记录已应用 migration 的哈希与时间 | 独立于业务表，由 migration 工具维护 |

### 业务日历部署状态

`business_calendar_state` 保存已迁移的系统时区、前一个时区、迁移时刻及投影校验数量，供学习事务和 readiness 校验。它是部署状态，不是运营统计表；实现与迁移规则见 [ADR 0064](../decisions/0064-build-operational-overview-from-existing-business-facts.md)。


运营概览沿用上述业务事实表，没有统计汇总表。`0004_learner.sql` 中的 `learning_events_handled_occurred_idx` 为 `learning_events` 的 `answer`／`reveal` 提供 `occurred_at` 部分索引，服务跨账户的日期范围读取；既有账户和 Session 索引继续服务个人明细。性能口径与后续扩展见 [ADR 0064](../decisions/0064-build-operational-overview-from-existing-business-facts.md)。
