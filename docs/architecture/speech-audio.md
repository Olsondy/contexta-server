# 语音与音频

> 用途：内容音频的归属、生成、导入导出、存储、播放，以及语音服务维护的唯一文档。
> 代码核对日期：2026-12-30

本文只写当前规则与代码入口，以仓库代码为准。文本的生成、审核与发布见[内容生命周期与 Agent 边界](content-lifecycle-and-agent.md)，完成度与真实账号验收见[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md)。

音频是派生内容：没有独立的人工审核状态，不进入文本 Review Readiness，缺失也不阻断发布（[ADR 0038](../decisions/0038-treat-tts-audio-as-derived-content-without-separate-review.md)、[ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md)）。

## 1. 归属与完整度

发音归属和默认读音见 [ADR 0124](../decisions/0124-share-word-audio-per-reading.md)，口音音色设置见 [ADR 0118](../decisions/0118-keep-accents-in-business-parameters-and-voices-in-speech-services.md)。

| 种类 | 归属 | 口音 | 是否应有 |
| --- | --- | --- | --- |
| 单词发音 | 基础词条 + 口音 + 读音 | 美音、英音 | 美音应有；「口音音色」设置了英音音色时，英音也应有 |
| 词卡阅读 | Revision | 美音 | 应有 |
| 题目语境 | Revision 的每道题 | 美音 | 默认不计入；该 Revision 有过题目语境的绑定或任务后才逐题判断 |

- 词卡按自己的音标匹配读音，缺少对应发音时显示缺失。英音设为不生成、但词卡已有对应的有效英音时，发布仍会检查并冻结它。
- 完整度由 [delivery-readiness.ts](../../src/modules/content/tts/delivery-readiness.ts) 统一判断，题目语境的规则见 `loadQuestionContextRevisions`。
- 绑定按位置追加版本并保留 superseded 历史，记录源文本哈希。编辑 Draft 会重算阅读和语境的哈希；基础词条改名在同一事务内把哈希不符的发音标为 stale。
- Audio Asset 保存稳定 ID、对象引用、字节 hash、MIME、大小、时长与来源；绑定只引用资产，不保存二进制、凭证或长期 URL。Audio Asset ID 不属于人工审核内容哈希。

## 2. 生成与接续

### 批次选择与自动接续

- 方案确认卡只展示「口音音色」中可用的口音与音色，总开关和各口音的种类写入 Generation Batch 的 `audio_selection`。缺少选择的历史批次按 `auto_tts_enabled` 决定是否接续，种类取确认卡默认值。
- 内容首次成功、重试成功或重新生成成功后，按所属批次的选择创建音频任务。该读音已有有效发音时跳过。活动发音任务按词条、口音、读音键和源文本哈希去重。
- 新 Run 的生成输入不含 `scheme.tts`，历史输入仍可读取。

### 补全与替换

- 手动补全和替换在创建任务时读取系统参数「口音音色」，可只针对单个 Revision 的指定位置。补全不顺带生成题目语境，需要时在确认卡打开题目开关，或按种类显式选择。
- 替换任务的新音频成功后才取代旧绑定，失败时保留旧音频。
- 合成请求带 `take`（该位置已绑定过的音频数，发音按读音独立计数，首次为 0），能复现不同结果的 Provider 据此给出新结果，本地语音服务的 Qwen3-TTS 和 VoxCPM2 以 `TTS_SEED + take` 为随机种子，Kokoro 按 `take` 轮换引导句或阅读分组和语速（[ADR 0123](../decisions/0123-add-a-kokoro-engine-to-the-local-speech-provider.md)）。目前本地语音服务、Qwen 和 Fish Audio 支持；其余服务对相同文本和音色视为输出相同，须先换音色（[provider-capabilities.ts](../../src/modules/content/tts/provider-capabilities.ts)）。同一条目失败重试不改变 `take`。
- 操作更新已有记录还是新建记录、失败何时消除，见[任务中心](../design/UI_DESIGN.md#任务中心)。

### 执行快照

- 同一数据库同时只启用一个语音服务（唯一索引保证，[ADR 0077](../decisions/0077-run-one-active-speech-service-with-per-accent-default-voices.md)）。任务创建时由 `planActiveTtsExecution` / `resolveActiveTtsExecution` 解析当前服务与音色，冻结 v4 快照：型号、音色名称与内部版本、供应商 ID、参考资产身份与哈希。v1–v3 任务按原快照执行。
- 音频存储不可写时，自动接续只登记失败记录 `TTS_STORAGE_UNAVAILABLE`，恢复后人工重试；手动创建直接拒绝。
- 设为“不生成”的口音直接跳过。音色不可用时记 `TTS_ACCENT_VOICE_UNAVAILABLE`，其余口音继续；手动创建至少需要一个可用音色。
- 切换设置不改写已有任务或音频，内容批次不固定语音服务（[ADR 0086](../decisions/0086-select-speech-execution-per-audio-job-and-separate-content-retries.md)）。
- `TTS_FAKE_AUDIO_ENABLED` 开启时使用模拟音频，production 禁止。

### 单词音标

创建发音任务时，条目冻结所选版本该口音的音标和读音键。只选基础词条时，取其最新已审核版本，其次取最新有内容的版本，跨用途和主题以创建时间排序。没有可用音标时读音键为空。Worker 向本地语音服务传条目上的音标，重试沿用它。修改草稿音标后，词卡按新读音匹配已有发音；缺失时可补全。[ADR 0124](../decisions/0124-share-word-audio-per-reading.md)

Kokoro 在词卡音标与默认读法的主重音或音素有实质差异时才使用词卡音标。无法转换时返回 `INVALID_PHONETIC`，Worker 记录为不可重试的请求错误。[本地语音服务运行手册](../../services/tts-provider/README.md#使用-kokoro-引擎)

### 重试与恢复

- **人工重试**：`retryFailedTtsJobs` 从失败位置创建新任务，重新读取当前口音音色。
- **内容重试成功后**：按原批次的音频选择接续。
- **任务内部的自动重试**：沿用原快照。
- 同一数据库一次只领取一个音频生成任务，执行期间续期任务锁；文本生成和音频导入导出不受此限制。
- 本地语音服务连接失败时，`deferUnavailableTtsJob` 记录调用失败、暂停任务 30 秒再试，不消耗尝试次数。对象存储暂时不可用时同样处理。
- `startTtsProviderCall` 在任务行锁内复核租约并分配调用编号：取历史最大编号加一，且不低于当前尝试次数，避免重复使用唯一键。
- 与文本生成不同，Worker 中断后结果不明的合成调用不会自动重发：对应条目记 `PROVIDER_CALL_OUTCOME_UNKNOWN` 并失败，由人工重新发起，避免重复计费。
- 合成、批量导出与导入任务的遗留锁 5 分钟后被接管。尝试次数已用完时任务直接失败，未完成条目记 `WORKER_LOST`，进行中的调用记为结果未知，并释放这些位置。
- 数据库异常只向任务保存简短提示，SQLSTATE 和约束名进入服务端日志；管理端读取旧记录时也屏蔽 SQL 与参数。

### 写回

- Worker 写回前验证任务租约、目标、内容规则、当前源文本和预期绑定版本，任一不一致就拒绝绑定，与 Revision 的审核状态无关。

## 3. 导出与导入

依据 [ADR 0127](../decisions/0127-let-operators-choose-and-exchange-large-audio-packages.md) 与 [ADR 0069](../decisions/0069-exchange-tts-audio-through-a-json-manifest-and-per-word-folders.md)。

- 在内容管理的「音频」菜单选择「导出待配音文本」。范围取所选内容，或当前筛选的全部页面，归档词条跳过。
- 按种类统计缺失和过期位置，排队和生成中的位置跳过。美音发音与词卡阅读默认勾选，英音发音有配置音色时默认勾选，题目语境由操作者主动勾选。列表完整度和发布检查仍使用现有音频规则。
- 所选种类合计 1–500 条时直接下载，超过 500 条由 Worker 打包，在「配音包记录」逐包下载。确认时重新统计，零条不建任务。每个后台包最多 10,000 个位置、预计 1.5 GB 音频，尽量保留同一内容版本的全部位置。
- 清单为签名的 `tts-export-package.v4` JSON，最大 16 MiB。发音条目记录音标，文件位于 `audio/<词条>/pron/`，非空读音键的摘要用于区分文件名。阅读和语境位于 `audio/<词条>/v<版本>/`。v2 和 v3 清单的发音导入词条的默认读音，v2 通过原 Revision 定位词条。导入后的对象键仍按内容寻址。
- 配音包最多包含 10,000 个 MP3，ZIP 不超过 2,000,000,000 字节且不使用 ZIP64。管理端鉴权后为私有 `transfer` 区签发 16 MiB 分块上传地址，S3 和本地存储均可续传。重新选择同一个文件只补传缺失分块。见 [ADR 0127](../decisions/0127-let-operators-choose-and-exchange-large-audio-packages.md)。
- Worker 流式计算整包 SHA-256，保存哈希和校验审计记录，再通过范围读取检查 ZIP 中央目录和签名清单。限制展开大小、条目数、路径、符号链接及单文件大小，按目标、位置、内容引用和当前源文本哈希逐个读取并校验 MP3。
- 每次领取约 30 秒，到时间或收到停止信号时完成当前音频并将任务放回队列，让 Worker 轮转处理其他任务。主动让出保留已完成的结果和重试次数，后续领取跳过已有结果和已校验的整包。校验若跨轮次，同一 Worker 继续读取剩余字节。Worker 重启后重新校验尚未验证完的包。
- 包可只带部分 MP3，每个文件独立记录成功、业务拒绝或处理失败。合法音频只补齐未被更新的当前位置，先完成的生成或导入不会被覆盖；未赢得绑定的对象留给受控清理。
- 导入来源只保留为任务、资产与审计事实，页面不创建“离线语音版本”。

## 4. 格式与内容迁移

依据 [ADR 0099](../decisions/0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md) 和 [ADR 0126](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md)。

- 新生成的内容音频统一保存为不可变 MP3。Provider 返回 WAV 时，先校验再由 [mp3-encoder.ts](../../src/modules/content/tts/mp3-encoder.ts) 编码为单声道 CBR 48 kbps：仅接受单声道 16-bit PCM 与 16、22.05、24、32、44.1、48 kHz 采样率，不重采样。Provider 返回 MP3 时原样保存。
- 存储的 SHA-256、大小和时长取自输出 MP3；转码不改变调用事实、音色、源文本哈希或审核哈希。历史 WAV 与已冻结 Release 按原格式读取。
- 内容迁移导出选择 `--audio-format mp3` 时，WAV 和高于 48 kbps 的 MP3 在打包时编码为单声道 CBR 48 kbps，保留源采样率。重新编码的资产使用 `tts/import/<SHA-256>.mp3`。不高于 48 kbps 的 MP3 原样复制。编解码库升级可能改变输出字节，迁移预览中会体现为音频替换。
- 内容迁移导入只写入 MP3。朗读文本匹配且 SHA-256 不同时，追加当前绑定，将原绑定标为 `superseded`；发音按词条、口音和读音匹配。包格式、旧包兼容与操作见[本地内容迁移](deployment.md#本地内容迁移)。

## 5. 存储、冻结与清理

- 生成与导入共用格式、MIME、可解码、大小、时长和对象元数据校验。资产只记录逻辑 Bucket 角色与对象键；Bucket 名、Endpoint 和凭据不进入内容或 Client 数据。非生产 Fake 与 S3-compatible Adapter 遵循同一契约，真实实现固定 Path-style（[ADR 0035](../decisions/0035-adopt-single-node-garage-for-mvp-object-storage.md)）。
- S3 兼容存储写不可变对象前先核对对象元数据：缺失才写入，元数据一致则复用，有差异则报冲突。
- 激活 Release 时，读取成员 Revision 对应读音的当前发音及其阅读、语境绑定并复核源文本哈希：缺失或过期的位置冻结为 `null`，其余校验对象可读性与 SHA-256。这是交付完整性检查，不表示发音经过人工批准。
- 冻结后的引用不随后续替换变化，新音频通过新 Release 交付。
- 磁盘写入门禁关闭时，新的合成、导出和导入暂停，文本流程和已有音频播放不受影响。
- 永久媒体只在数据库关系与冻结快照（Release 和训练会话）都没有历史引用后删除并审计，资产保留删除时间。门禁阈值、保留期与备份见[部署流程](deployment.md)。

## 6. Client 播放

- Client 通过已认证的 `GET /api/v1/audio-assets/{audioAssetId}/playback` 换取五分钟 Presigned Get URL。
- 只授权当前 Active Release 中的冻结引用，或该账户仍为 `in_progress` 且未吊销的 Training Session 中的冻结引用。
- 签发按账户、Client Session 和可信代理来源分别限速（PostgreSQL 固定窗口），计数键与安全事件只保存 HMAC 摘要。
- 对象 HEAD、元数据或签名失败返回稳定的“媒体暂不可用”错误，不改变 Release。Next.js 不代理音频字节，nginx 日志不记录 query string。
- 管理端试听是受权限保护的排障能力，不能当作 Client 播放协议。
- Client 对应边界见 [Client ADR 0027](../../../contexta-client/docs/decisions/0027-treat-release-audio-as-optional-learning-content.md)。

## 7. 语音服务维护

### 目录与版本

- 语音服务以稳定 Code 标识，管理端只展示各 Code 未归档的最新版本，只有“已启用／已停用”两种状态，新建或编辑后默认停用。
- 编辑连接或删除音色时，在同一事务内停用旧目录、追加供应商与音色版本并写入审计。只改名称或删除部分音色时继承原连接检查结果；地址、协议或凭证变更需重新检查。
- 凭证留空沿用原版本，不向管理端回传明文。删除最后一个音色仍保留连接。
- 创建或编辑时由服务端写入当前 `APP_ENV`；`allowed_environments` 作为兼容字段参与运行时校验。
- 删除服务写入 `archived_at` 并停用该 Code 的全部版本。Worker 继续按已冻结的版本执行，旧凭证和引用不删除。
- 管理写入按 Code 加事务锁并拒绝旧版本，启用另加全局事务锁；连接检查返回时再次核对版本，避免过期结果覆盖。

### 启用与连接检查

- 启用前先在当前 `APP_ENV` 运行连接检查，网络请求不占用事务或全局锁。失败时只刷新检查结果，不停用当前服务；检查期间配置变化时拒绝启用。停用无需检查，单独检查不会启用服务。
- 讯飞和腾讯云的检查会以每个登记音色合成最小英文样本。通过只表示协议与音色可调用，不代表额度、商用条件与语言质量已验收。

### 预设与 Provider

依据 [ADR 0085](../decisions/0085-configure-speech-presets-and-reference-audio-voices.md)，预设在 [speech-presets.ts](../../src/modules/content/tts/speech-presets.ts)，首次连接与首个音色一次保存。

| Provider | 要点 |
| --- | --- |
| 小米 MiMo | 随合成提交私有参考文件 |
| Fish Audio | 随合成提交参考文件与参考原文，型号为 `s3-pro-free` 或 `s3-pro`（[ADR 0111](../decisions/0111-clone-the-product-voice-through-fish-audio-with-local-qwen-fallback.md)） |
| Qwen | [voice-preparation.ts](../../src/modules/content/tts/voice-preparation.ts) 在 Worker 内创建并查询云音色，就绪后才可用于新任务 |
| 讯飞 WebAPI | 支持 APIPassword 与 HMAC 两种鉴权 |
| 腾讯云 | 官方 Node.js SDK 调用 TextToVoice，供应商音色 ID 映射为数字 `VoiceType` |
| 本地语音服务（`contexta-tts-provider`） | `services/tts-provider/`；Qwen3-TTS 与 VoxCPM2 要求 CUDA，Kokoro 支持 CPU（[ADR 0125](../decisions/0125-run-kokoro-on-cpu-across-platforms.md)）；不连接数据库；地址只允许本机或局域网，只开放给本地或测试环境。见其 [README](../../services/tts-provider/README.md)、[ADR 0059](../decisions/0059-co-locate-stateless-local-tts-provider.md)、[ADR 0060](../decisions/0060-use-designed-voice-references-and-serve-whole-passages.md) 与 [ADR 0123](../decisions/0123-add-a-kokoro-engine-to-the-local-speech-provider.md) |

限流或超时按 Job 退避；配额、鉴权与请求错误保持终态。

### 参考音频与试听

- 参考音频由 [reference-audio.ts](../../src/modules/content/tts/reference-audio.ts) 复用对象存储，上传与试听入口为 `/dashboard/tts-references`，只在没有历史引用且超过保留期时清理。
- 即时克隆试听入口为 `/dashboard/tts-references/preview`（[reference-preview.ts](../../src/modules/content/tts/reference-preview.ts)），目前支持小米 MiMo 与 Fish Audio。确认费用后只合成一次、不自动重试；结果私有返回浏览器，不创建任务或正式音频，也不启用服务，请求与结果保留审计。

## 8. 代码与测试入口

未注明目录的文件位于 `src/modules/content/tts/`；多数流程另由 [configurable-agent.integration.test.ts](../../test/configurable-agent.integration.test.ts) 在真实 PostgreSQL 上覆盖，表中不重复列出。

| 关注点 | 代码 | 测试 |
| --- | --- | --- |
| 音频种类与批次选择 | [batch-audio-selection.ts](../../src/modules/content/tts/batch-audio-selection.ts)、[source-inputs.ts](../../src/modules/content/tts/source-inputs.ts) | [tts-capabilities.test.ts](../../test/tts-capabilities.test.ts)、[tts-source-inputs.test.ts](../../test/tts-source-inputs.test.ts) |
| 创建、接续与重试 | [service.ts](../../src/modules/content/tts/service.ts)、[automatic-jobs.ts](../../src/modules/content/tts/automatic-jobs.ts)、[batch-service.ts](../../src/modules/content/tts/batch-service.ts) | [tts-pending-job-retry.integration.test.ts](../../test/tts-pending-job-retry.integration.test.ts)、[tts-job-batches.integration.test.ts](../../test/tts-job-batches.integration.test.ts) |
| 领取、合成与写回 | [processor.ts](../../src/modules/content/tts/processor.ts)、[repository.ts](../../src/modules/content/tts/repository.ts)、[tts.ts](../../src/db/schema/tts.ts) | [tts-processor.test.ts](../../test/tts-processor.test.ts)、[tts-provider-call-history.test.ts](../../test/tts-provider-call-history.test.ts)、[tts-exhausted-job-recovery.integration.test.ts](../../test/tts-exhausted-job-recovery.integration.test.ts) |
| 完整度与发音绑定 | [delivery-readiness.ts](../../src/modules/content/tts/delivery-readiness.ts)、[word-pronunciation.ts](../../src/modules/content/tts/word-pronunciation.ts) | — |
| 任务中心归组与失败消除 | [task-groups.ts](../../src/modules/content/tts/task-groups.ts)、[failure-resolution.ts](../../src/modules/content/tts/failure-resolution.ts)、[admin-query.ts](../../src/modules/content/tts/admin-query.ts) | [tts-ui.test.tsx](../../test/tts-ui.test.tsx)、[tts-failure-presentation.test.ts](../../test/tts-failure-presentation.test.ts)、[tts-job-batches.integration.test.ts](../../test/tts-job-batches.integration.test.ts) |
| 导出 | [export-service.ts](../../src/modules/content/tts/export-service.ts)、[export-contracts.ts](../../src/modules/content/tts/export-contracts.ts) | [tts-export-contracts.test.ts](../../test/tts-export-contracts.test.ts)、[tts-export-download-route.test.ts](../../test/tts-export-download-route.test.ts) |
| 导入 | [import-service.ts](../../src/modules/content/tts/import-service.ts)、[import-contracts.ts](../../src/modules/content/tts/import-contracts.ts)、[import-processor.ts](../../src/modules/content/tts/import-processor.ts) | [tts-import-contracts.test.ts](../../test/tts-import-contracts.test.ts) |
| 格式校验与转码 | [audio-validation.ts](../../src/modules/content/tts/audio-validation.ts)、[mp3-encoder.ts](../../src/modules/content/tts/mp3-encoder.ts) | [audio-validation.test.ts](../../test/audio-validation.test.ts) |
| Provider 适配 | [providers.ts](../../src/modules/content/tts/providers.ts)、[provider-runtime.ts](../../src/modules/content/tts/provider-runtime.ts)、[iflytek-webapi-provider.ts](../../src/modules/content/tts/iflytek-webapi-provider.ts)、[tencent-cloud-tts-provider.ts](../../src/modules/content/tts/tencent-cloud-tts-provider.ts)、[contexta-tts-provider.ts](../../src/modules/content/tts/contexta-tts-provider.ts)、[cloud-speech-provider.ts](../../src/modules/content/tts/cloud-speech-provider.ts)、[fish-audio-provider.ts](../../src/modules/content/tts/fish-audio-provider.ts) | [tts-providers.test.ts](../../test/tts-providers.test.ts)、[iflytek-tts-provider.test.ts](../../test/iflytek-tts-provider.test.ts)、[tencent-cloud-tts-provider.test.ts](../../test/tencent-cloud-tts-provider.test.ts)、[contexta-tts-provider.test.ts](../../test/contexta-tts-provider.test.ts)、[cloud-speech-provider.test.ts](../../test/cloud-speech-provider.test.ts)、[fish-audio-provider.test.ts](../../test/fish-audio-provider.test.ts) |
| 语音服务与音色治理 | [governance-service.ts](../../src/modules/content/tts/governance-service.ts)、[governance-contracts.ts](../../src/modules/content/tts/governance-contracts.ts)、[tts-governance.ts](../../src/db/schema/tts-governance.ts) | [tts-governance.integration.test.ts](../../test/tts-governance.integration.test.ts)、[tts-provider-availability-action.test.ts](../../test/tts-provider-availability-action.test.ts)、[tts-provider-governance-panel.test.tsx](../../test/tts-provider-governance-panel.test.tsx)、[speech-services.integration.test.ts](../../test/speech-services.integration.test.ts) |
| 参考音频试听 | [reference-preview.ts](../../src/modules/content/tts/reference-preview.ts)、[reference-audio.ts](../../src/modules/content/tts/reference-audio.ts) | [tts-reference-preview.test.ts](../../test/tts-reference-preview.test.ts)、[tts-reference-preview-route.test.ts](../../test/tts-reference-preview-route.test.ts) |
| 对象存储与清理 | [index.ts](../../src/modules/object-storage/index.ts)、[local-provider.ts](../../src/modules/object-storage/local-provider.ts)、[maintenance.ts](../../scripts/storage/maintenance.ts) | [object-storage.test.ts](../../test/object-storage.test.ts)、[local-object-storage.test.ts](../../test/local-object-storage.test.ts)、[object-storage-write-guard.test.ts](../../test/object-storage-write-guard.test.ts)、[deployment-garage-config.test.ts](../../test/deployment-garage-config.test.ts) |
| Client 播放 | [media-handlers.ts](../../src/modules/client-api/media-handlers.ts)、[media-playback-service.ts](../../src/modules/client-api/media-playback-service.ts)、[media-playback-repository.ts](../../src/modules/client-api/media-playback-repository.ts) | [client-media-playback.test.ts](../../test/client-media-playback.test.ts)、[client-media-playback.integration.test.ts](../../test/client-media-playback.integration.test.ts)、[client-api-contracts.test.ts](../../test/client-api-contracts.test.ts) |

设计起点见 [ADR 0034](../decisions/0034-integrate-tts-into-word-content-generation.md)。
