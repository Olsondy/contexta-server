# ADR 0057：音频作为可选的冻结内容，不阻挡已批准词条发布

- 状态：已接受
- 日期：2026-10-10

## 背景

本地「学术阅读词汇」的 `analyze` 与 `evidence` 最新 Revision 均已批准，文本发布检查通过，但每个词条缺少英音、美音、词卡阅读和四道题目语境共七项音频，因此发布集合为空。Client 当前尚未接入真实播放，文本学习与跨仓联调却被全部音频齐全的门槛阻断。

[ADR 0002](0002-separate-revisions-jobs-and-releases.md) 将文本审核、资产准备与发布分开，这一边界继续有效。问题是将 Recipe 中的音频生成目标同时解释为发布必需条件。Agent 的“同时生成音频”开关只控制是否创建任务，不能决定内容发布资格。

## 决策

### 音频完整性不再是发布必要条件

- 在所有 Deployment Environment 中，最新 Revision 已批准、通过文本与 Client 内容投影检查的词条，可以在完全没有音频或只有部分音频时发布。词本元数据、成员、生产内容来源、移除确认及其他现有发布门禁继续适用。
- 不新增“无音频发布”按钮、词本开关、环境豁免或 Agent 发布配置。音频可选是统一发布规则，不依赖 `autoGenerateByDefault` 或 Batch 的“同时生成音频”选择。
- Approved Scheme 中的 TTS Capability 与 `requiredSlots` 保持原样，继续定义自动任务、手动补全和外部交换包的音频生成目标，不再表示发布必须齐全。已有 Approved Revision 无需重新生成、重新审核或修改冻结方案。
- 文本 Review Readiness 不增加音频检查，Agent 仍只能产生 Draft，不能审核或发布。

### Release 冻结实际可用的音频

- 发布时逐槽位处理：没有绑定或绑定已 stale、源文本哈希不匹配时，不使用该音频，对应 Snapshot 字段冻结为 `null`。部分音频存在时只冻结这些槽位的有效 Audio Asset ID。
- 对准备纳入快照的当前有效绑定，继续验证资产记录、媒体格式、对象可读性、大小、时长与 SHA-256。资产损坏、对象丢失或存储读取失败仍阻断本次激活，并返回明确原因；不得将完整性故障静默转为正常缺失。
- 单词英音、美音、词卡阅读与每道题语境独立判断，不能复用其他槽位、口音或文本的音频补齐。Snapshot 与正式 DTO 不暴露 TTS 任务、Provider 或内部诊断。
- 管理端成员表保留音频状态、筛选和补全入口；缺失与 stale 音频属于准备状态，不再显示为无法发布的原因。资产完整性故障仍说明具体失败原因。

### 补音频通过新 Release 交付

- 已激活 Release 的 Audio Asset ID 与 `null` 均不可变。Client 查询始终读取 Release 或 Training Session 冻结内容，不能从 Revision 当前绑定动态补回音频。
- 文本 Revision 未变化，但可交付 Audio Asset ID 集合相对当前 Release 发生变化时，也构成待发布内容更新。发布计划与确认单必须识别新增、替换或移除音频，允许创建并激活新 Release；不能仅比较 Revision ID 后判定“没有变化”。
- 音频绑定变化不会自动发布。文本不变的音频换版不撤销完成事实，也不 supersede 既有 Training Session；原 Session 继续使用原冻结内容，包括原来的 `null`。新内容读取和新 Session 才采用新版音频。
- 历史回滚仍按 ADR 0027 检查并使用历史冻结值，不要求当时缺音频的历史 Release 现在补齐，也不改写其资产引用。

### Client 契约

- 沿用现有可空音频字段：`pronunciation.ukAudioAssetId`、`pronunciation.usAudioAssetId`、`cardReading.audioAssetId` 与每道题 `context.audioAssetId`。新建 v2 Snapshot 中未交付的位置明确为 `null`；Client 同时兼容现有 DTO 的字段省略。
- 不增加 API 路径、协议必填字段、数据库列或独立音频发布对象。真实播放沿用已有 `issueAudioAssetPlayback` 契约，仍要求账户、Release 或有效冻结 Session 授权与短期签名。
- Client 的领域映射、无音频交互和真实播放器边界由 [Client ADR 0027](../../../contexta-client/docs/decisions/0027-treat-release-audio-as-optional-learning-content.md) 维护。

## 对既有决策的影响

- 修订 [ADR 0056](0056-publish-wordbooks-from-their-detail-page-without-member-selection.md) 第 1、2 节中将音频不齐作为发布障碍、要求全部所需音频齐全的结论。整本发布、顺序、移除确认及版本记录规则继续有效。
- 保留 ADR 0056 第 3 节的音频状态与对象完整性检查，但完整性检查只针对实际准备交付的音频。
- 保留 ADR 0002 的审核与发布分离，以及 ADR 0027 的不可变快照、合法回滚和不可逆吊销规则。
- 不修改 ADR 0046 的 Agent 配置归属与 TTS 生成能力。

## 拒绝的替代方案

- **用自动生成音频开关控制发布资格**：任务执行选择不应改变发布规则，也不能解决已有冻结版本的阻塞。
- **仅在非生产环境绕过检查**：让联调与正式规则不同，仍把文本学习依赖于非必要媒体。
- **先生成模拟音频填满槽位**：适合专项流程验证，但不能替代可选音频的产品语义。
- **发布后动态补音频**：破坏 Release 与 Session 的冻结事实，缓存和历史学习内容无法复现。

## 实施边界

决策接受时，发布计划、Activation Readiness 与 Snapshot Builder 仍要求冻结目标音频齐全。当前实现入口统一见[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)，实施与验证状态由[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md)维护；Client 真实播放器仍属独立范围。

实施范围覆盖发布集合与激活、部分音频冻结、仅音频变化的换版、管理端发布提示以及 Client 缺音频交互。验证应包含无音频与部分音频发布、无效资产拒绝、历史快照不变、音频补齐后的同 Revision 新 Release，以及旧 Session 不被音频换版打断。正式 API 形状若保持不变，无需提升版本；测试夹具覆盖真实 `null` 场景，并按既有流程同步 Client 契约锁定产物。
