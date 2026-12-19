# ADR 0038：TTS 音频作为无需独立审核的派生内容

- 状态：已接受
- 日期：2026-09-15

## 背景

ADR 0034 将 TTS 纳入 Word Revision 内容生成，并为了冻结内容完整性把必需音频放入 Review Readiness；ADR 0035 延续了该门禁。进一步讨论后确认，这把专业配音或教育机构的人工听检标准错误地施加到了普通文本朗读能力上。Contexta 的人工审核对象是 Agent 生成的文本与题目，TTS 只是从确定文本得到的播放能力；常见应用也允许终端或服务直接朗读文字，而不为每段语音建立单独验收。

## 决策

- TTS 音频不建立 `draft / in_review / approved`、通过/驳回或其他独立人工审核状态，也不要求审核人员逐条试听、抽检或确认语言质量。Revision 详情的试听与重新生成只是运营排障能力，不是送审或批准动作。
- TTS Job 的 `pending / running / succeeded / failed / cancelled` 与 Revision 音频绑定的 `active / stale / superseded` 都是执行和一致性事实，不表示音频质量已经由人工批准。
- Review Readiness 继续只判断 Word Revision 的文本、题目及结构化内容；不得因为音频缺失、生成失败、对象暂时不可用或未试听而阻止文本送审与批准，也不得让审核人员对 TTS 发音质量承担批准责任。
- 系统只对音频执行确定性的媒体与关联校验，包括允许的格式和 MIME、可解码、非空、受控大小与时长、源文本哈希、对象身份和内容哈希。校验通过只表示文件可安全交付且对应正确文本，不声称口音、重音、韵律或语言质量正确。
- Word Revision 的审核内容哈希不包含 `audioAssetId`；音频绑定始终携带其源文本哈希。Draft、`in_review` 和 `approved` Revision 都允许后台任务或运营导入补齐或替换音频，只要源文本哈希仍与该 Revision 一致；文本送审后仍不可修改。这样已经启动的 TTS 不会因文本进入审核而失去结果，旧 Approved Revision 也可以按导出/导入方式补音频而无需复制并重审相同文本。
- Agent Capability Set 中选择的槽位仍定义 TTS 的生成目标和期望交付范围。Activation Readiness 可以把这些槽位的缺失、stale、损坏或不可读取作为 Release 交付完整性问题，但该自动门禁不构成音频审核；运营人员无需通过试听才能发布。
- 音频仍使用不可变 Audio Asset，绑定替换保留技术历史，Release Content Snapshot 只冻结通过技术校验的 Asset ID 并把它纳入快照哈希。已经激活的 Release 不因 Revision 后续补齐或重新生成而变化；修复已发布音频通过引用同一 Approved Revision 的新 Release 冻结新 Asset ID，不覆盖历史对象，也不要求重新审核未变化文本。

## 对既有决策的影响

- 修正 ADR 0034 中“音频与其他内容一起接受人工审核”、音频缺失进入 Review Readiness、仅 Draft 可以补写音频、音频进入 Revision 审核哈希，以及更换音频需要复制 Draft 重新审核的表述；保留 TTS 属于内容生成、固定槽位、Provider Adapter、源文本哈希保护、不可变资产和禁止 Client 实时 TTS。
- 修正 ADR 0035 中 Draft 提交审核前必须完成音频校验的结论；对象校验移至 TTS 写入边界与 Release Activation Readiness，其他 Garage 私有访问、容量、备份和交付决策不变。
- 不改变 Word Revision 的文本审核生命周期，也不引入独立语音工作台、Speech Acceptance 或音频发布流程。
