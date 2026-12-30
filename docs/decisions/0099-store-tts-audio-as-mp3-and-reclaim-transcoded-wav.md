# ADR 0099：内容音频统一存为 MP3，并回收转码后的 WAV 对象

- 状态：已接受
- 日期：2026-11-22
- 关联：[ADR 0035](0035-adopt-single-node-garage-for-mvp-object-storage.md)（Garage 容量、不可变对象与受控清理）、[ADR 0038](0038-treat-tts-audio-as-derived-content-without-separate-review.md)（音频是派生内容，只做确定性技术校验）、[ADR 0057](0057-publish-approved-content-with-optional-frozen-audio.md)（Release 冻结音频资产）、[ADR 0077](0077-run-one-active-speech-service-with-per-accent-default-voices.md)（单一活动语音服务）、[ADR 0080](0080-migrate-local-content-to-deployed-environments-by-script.md)（环境间只增不覆盖的内容迁移）

## 决策修订（2026-12-30）：导出包统一为 48 kbps

[ADR 0126](0126-transfer-wordbook-content-from-the-dashboard.md) 第 3 节取代下文“已有 MP3 原样复制”的规则：从管理端导出或使用 `--audio-format mp3` 时，高于 48 kbps 的 MP3 也重新编码为 48 kbps。源环境的音频保持原样。

## 决策修订（2026-11-22）：在内容迁移边界保证 MP3

本节取代下文要求依次执行本地／staging 存量转码与清理的安排，以及对 ADR 0035 常规清理条件的修改。用户试听 WAV、48 kbps 与 64 kbps 样本后接受单声道 CBR 48 kbps，编码参数保持不变。

- 本地已存 WAV 保持原样，不执行存量转码。staging 改为重建数据库后从本地以 `content:export --audio-format mp3` 导出并重新导入，实际重建与导入由独立操作处理，不表示已经完成。#140 的存量 WAV 原地转码工具在 [#148](https://github.com/Olsondy/contexta-server/issues/148) 移除，不再保留可选命令。
- ADR 0035 的常规清理规则不变：仍要求没有任何历史业务引用且经过保留期。下文「转码替换下来的 WAV 对象允许回收」不实施；[#141](https://github.com/Olsondy/contexta-server/issues/141) 已以不计划实施（not planned）关闭，不向常规清理增加已转码 WAV 的回收分支。
- [#143](https://github.com/Olsondy/contexta-server/issues/143) 的一次性存量 WAV 转码与回收操作已关闭，staging 重建后重新导入 MP3，不再需要这条路径；不增加永久功能、开关或常规清理规则。
- `audio_assets` 不再保存转码来源自引用；预上线 migration `0012_audio_asset_transcode_source` 由 Drizzle Kit 删除，迁移链结束于 `0011_card_reading_likes`，不把已移除的列合入基线。已有开发库由 host 在备份后原地对齐，具体边界见 [ADR 0045 补充](0045-fold-prelaunch-migrations-into-domain-baseline.md#补充2026-11-22-移除存量-wav-转码迁移)。
- `content:export --audio-format original|mp3` 默认 `original`，保留现有导出行为。选择 `mp3` 时只在包内转码 WAV：核对源对象 SHA-256／大小、校验 WAV、编码并校验 MP3，以 MP3 的 SHA-256、大小和时长更新清单；已有 MP3 字节和资产事实原样复制。报告包含转码／复制条数与处理前后字节数，转码失败携带对象 Key 并终止；`--skip-missing-audio` 仍只跳过缺失对象。
- 内容迁移导入接受旧 v2 包中的 WAV，在目标 `media` 写入前经同一编码与校验，按 MP3 SHA-256 和 `audio/mpeg` 去重。转码对象使用 `tts/import/<MP3 SHA-256>.mp3`，导入资产与追溯记录指向实际目标对象；已有 MP3 不重新编码。staging→production 走相同导入路径，因此目标新建的内容音频资产均为 MP3；不替换目标已有槽位，不修改源库、源对象或历史 Release。
- 交换清单版本继续为 `content-migration-package.v2`，保留对 WAV 和 MP3 的读取兼容。使用方式见[本地内容迁移](../architecture/deployment.md#本地内容迁移)。
- 下文实施范围第 3 项工具已移除，第 4 项不实施，第 6 项的存量转码与回收操作随 #143 关闭，均不作为内容迁移的执行前置。#138 的新生成音频 MP3 编码与 #139 的迁移边界 MP3 保证继续保留。#142 关闭，第 5 项真机播放与 production MP3-only 验收由 [#146](https://github.com/Olsondy/contexta-server/issues/146) 承担；人工证据仍独立记录，不由本地测试代替。

以下保留原始决策与实施范围作为历史记录；存量转码、回收及对 ADR 0035 的影响以本节修订为准，不得据此恢复已取消的常规清理变更或执行安排。

## 背景

当前云端语音服务（MiMo）返回未压缩 WAV：单声道、24 kHz、16 bit，约 48 KB/s。系统按原样写入 `media` Bucket。4 本小词本（541 个 Revision，只含美式发音与卡片朗读两个槽位）的音频约 1.4 GB，平均每个 Revision 约 2.6 MB。

按此推算，补齐题目语境音频、加入两本综合语境词本（约 1000 个 Revision），再由 staging 与 production 各存一份后，总量约 10–13 GB。单机系统盘 59 GB，目前剩余约 28 GB，且与 PostgreSQL、镜像和 Release 文件共用。上传与环境提升的耗时也随归档体积线性增长：1.4 GB 在当前链路需要约 15 分钟。

系统已经支持 `audio/mpeg`：`validateAudioMedia` 能检查 MP3 帧与时长，Release 激活检查接受 `audio/mpeg` 与 `audio/wav`，自建 Python TTS Provider 已用 `libmp3lame` 输出 MP3。缺的是在 Node 侧把 WAV 结果转成 MP3，以及处理已入库的 WAV。

现有受控清理（`scripts/storage/maintenance.ts` 的 `cleanupUnreferencedMedia`）只删除没有任何引用的资产。被替换后标为 `superseded` 的绑定、产生该资产的 TTS Job Item 和 Import Item 都算引用，因此即使转码替换了绑定，旧 WAV 对象也永远不会被回收，空间无法释放。

## 决策

### 新写入的内容音频一律存为 MP3

- `media` Bucket 中新建的内容音频资产（Revision 绑定使用的 Audio Asset）一律为 `audio/mpeg`。Provider 返回 WAV 时，在 TTS 写入边界先校验 WAV，再转码为 MP3，然后对 MP3 字节执行既有的媒体校验、计算 SHA-256、写入对象并创建资产。Provider 本来就返回 MP3 时，不再重新编码。
- 管理端音频导入与 ADR 0080 内容迁移导入遵守同一规则：包内是 WAV 时，在目标环境写入 `media` 前转码；是 MP3 时原样使用。
- 编码参数固定在代码中，不进入数据库或管理端配置：单声道、CBR 48 kbps，保留源采样率。源采样率必须是 MP3 支持的值（16、22.05、24、32、44.1 或 48 kHz），否则按媒体校验失败处理，不在服务端重采样。按当前 MiMo 输出，每秒约 6 KB，体积约为 WAV 的八分之一。
- 编码器使用纯 JavaScript 的 LAME 编码库，在 Web、Worker 与 Operations 进程中直接调用，不在运行时镜像中安装 `ffmpeg` 或其他系统二进制，也不依赖 Python。具体依赖在实施时核对维护状态与许可证（LAME 系为 LGPL），并登记到 `THIRD_PARTY_NOTICES.md`。
  - 编码实现为 `src/modules/content/tts/mp3-encoder.ts`，固定依赖 `@_mehrad/lamejs@2.0.0`（LGPL-3.0，2026-10-02 发布）。仓库内 pnpm 补丁禁用其按码率自动选择输出采样率的逻辑，保留已校验的源采样率；补丁与上游来源见 [第三方声明](../../THIRD_PARTY_NOTICES.md)。Web、Worker 与 Operations 均将编码库保留为外部依赖。
- 转码是确定性技术处理，不构成音频审核，也不改变源文本哈希、槽位或 Revision 审核哈希（ADR 0038）。音频资产仍记录原 Provider 与音色。

### 已入库的 WAV 用转码命令迁移

- 新增一个 Operations 命令，在指定环境（本地、staging、production）中把当前 `active` 绑定所引用的 WAV 资产逐个转码。它不调用语音服务，不重新合成。
- 每条绑定的处理与运营重新生成一致：读出 WAV 并按 SHA-256 核对，转码，写入新的 MP3 对象并创建新资产，新增一个 `bindingVersion` 指向 MP3，旧绑定标为 `superseded`。源文本哈希沿用旧绑定，不改动 Revision。
- 多个绑定共用同一 WAV 资产时只转码一次，新绑定复用同一 MP3 资产。命令可重复执行；已经是 MP3 的绑定跳过；单条失败不影响其他条，失败项保留原 WAV 绑定。
- 命令支持 `--dry-run`，报告候选数量、预计释放的字节数和失败原因。每批写入审计日志 `audio_asset.transcoded`，记录旧资产、新资产与两者的 SHA-256。
- 本地开发库同样执行一次，此后 ADR 0080 的导出包直接携带 MP3，归档体积同比缩小。

### 转码替换下来的 WAV 对象允许回收

- 新建的 MP3 资产记录它替代的源资产（`transcoded_from_asset_id` 或等价字段）。被某个 MP3 资产标记为转码来源的 WAV 资产，称为“已转码 WAV”。
- 对已转码 WAV，受控清理只把以下情况视为仍在使用：被 `active` 或 `stale` 绑定引用；被任何 Wordbook Release 内容快照冻结。`superseded` 绑定、产生它的 TTS Job Item 和 Import Item 只是技术历史，不再阻止删除对象。
- 删除沿用 ADR 0035 的受控清理流程与保留期：数据库锁定资产，复核上述条件，`deleteIfMatch` 按 SHA-256 删除对象，写入 `object_deleted_at`，记录审计 `audio_asset.object_deleted`。资产行、绑定行、Job 和 Import 记录全部保留，只删除对象字节。
- 已被 Release 冻结的 WAV 永不回收，继续按原格式交付。修复或缩小已发布音频，按 ADR 0057 发布引用同一 Approved Revision 的新 Release，冻结新的 MP3 资产；旧 Release 不变。
- 未转码资产的清理规则不变：仍要求没有任何引用。

## 后果

- 新音频及转码后的存量约为原体积的八分之一。4 本词本从约 1.4 GB 降到约 180 MB，迁移归档上传时间同比缩短。
- MP3 是有损编码。WAV 对象回收后，原始无损字节不可恢复；需要更高质量时通过语音服务重新生成。按 ADR 0038，音频是从确定文本派生的播放能力，这一损失可以接受。
- 同一 WAV 在不同环境用同一编码器版本与参数转码，预期得到相同字节，ADR 0080 迁移可按 SHA-256 复用资产；系统不依赖这一点保证正确性。编码库升级可能改变字节，只影响去重，不影响绑定。
- 客户端交付格式从 WAV 变为 MP3。小程序 `InnerAudioContext` 支持 MP3；上线前须在真机确认播放、时长显示与倍速。Release 快照可以同时包含两种格式，激活检查已接受两者。
- 对已有决策的影响：补充 ADR 0035 的受控清理条件，对已转码 WAV 放宽引用判断，其他资产不变；不改变 ADR 0038 的无独立审核原则、ADR 0057 的 Release 冻结语义和 ADR 0080 的只增不覆盖规则。转码命令新增绑定版本，不覆盖或删除绑定记录。

## 实施范围

1. Node 侧 WAV→MP3 编码模块，接入 TTS 生成、管理端音频导入和内容迁移导入的写入边界。
2. Schema：音频资产增加转码来源引用（expand-only migration）。
3. 存量转码 Operations 命令，提供 `--dry-run`，可按环境运行，并有对应的部署包装脚本。
4. `cleanupUnreferencedMedia` 增加已转码 WAV 的回收分支。
5. 真机确认小程序播放 MP3。
6. 依次执行：本地转码、staging 转码与清理、导入后的空间核对。production 尚无内容，按新规则直接写入 MP3。
