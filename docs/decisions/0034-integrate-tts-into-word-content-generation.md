# ADR 0034：将 TTS 作为单词内容生成的一部分

- 状态：已接受；音频人工审核语义由 ADR 0038 修正；MVP 实际交付的音频槽位由 [ADR 0062](0062-ship-american-english-audio-only-for-mvp.md) 修正
- 日期：2026-09-14

> 当前决策应与 [ADR 0038](0038-treat-tts-audio-as-derived-content-without-separate-review.md) 一起阅读：音频不进入人工 Review Readiness，可以按冻结源文本为 `in_review`/`approved` Revision 补齐；Release 冻结实际交付的 Audio Asset。
>
> 外部导出的同步/异步边界与自包含签名包由 [ADR 0040](0040-separate-direct-and-bulk-tts-exports.md) 修正：已选内容实时导出且不建任务记录，只有整个筛选范围使用后台批量导出任务。

## 背景

Word Revision 最终不仅包含文本，也需要包含可随 Release 交付的固定音频。文本与音频的业务属性没有区别，只是获取渠道不同：文本通过 LLM Provider 生成，音频通过 TTS Provider 或外部工具取得。

现行 ADR 0009 已确认离线固定音频、Provider Adapter、COS 存储、人工审核和禁止 Client 实时 TTS 等边界，但把 TTS 描述成 Approved Revision 与 Release 之间的独立准备阶段，并把 MVP Provider 固定为腾讯云。这不符合当前希望在内容生成 Job 中自动接续、也能在 Draft 上手动补全或导入的产品流程。

## 已确认决策

### 内容边界

TTS 是单词内容生成的一个阶段，不建立与内容生产平行的语音业务领域、独立语音工作台、独立验收流程或独立发布流程。

`vocabulary-training.v1` 当前注册以下音频内容槽位：

- 单词美式发音；
- 单词英式发音；
- 词卡阅读；
- 每道题自身的题目语境。

词义例句、题干、选项、中文翻译和解析当前不生成音频。音频内容与其他 Word Revision 内容一起接受现有 Draft、人工审核、Approved 冻结和 Wordbook Release 发布规则。

Generation Recipe 在代码中注册允许配置的音频内容槽位、源字段提取器和能力边界，不能由管理端输入任意字段路径。Agent Configuration 的 Capability Set 从当前 Recipe 注册项中配置实际需要生成的槽位、语言或口音等抽象要求以及自动 TTS 默认值；配置中选中的槽位就是该内容的完整性要求，当前配置选择上述四类槽位。该规则随 Conversation 和 Approved Scheme 冻结，不包含任何 Provider 地址、凭证或供应商 voice ID。

### 获取方式

音频内容支持三种入口，但最终写入相同的 Revision 音频内容槽位：

- 自动生成：环境开关开启时，在内容 Generation Run 成功产出 Draft 后调用已配置的 TTS Provider；
- 手动生成：开关关闭或需要补全时，由运营人员从已有内容批量触发 TTS Provider；
- 外部导入：运营人员导出 Contexta 自有格式，在外部平台或工具生成后通过管理端批量导入。

Contexta 不适配任意第三方导入格式，正式运营入口不依赖 CLI。自动和手动生成使用同一 Provider Adapter 能力；云产品和自托管模型服务都作为 TTS Provider 配置，只有具体协议不同才需要新增 Adapter。

模型服务设置中的 TTS Provider 只登记 Adapter、服务地址、加密凭证、环境开放、连接诊断以及可用模型或音色目录，不绑定 `word_us` 等业务角色。自动生成的 Generation Batch 在确认时，根据冻结 TTS 内容规则从当前可用 Provider 能力中显式选择实际音色并冻结执行选择；手动批量生成在触发时完成相同选择。Provider 选择和 voice ID 不写入 Agent Configuration。

第一版接入讯飞 TTS Provider，同时支持管理端批量导出与导入。独立主机上的 VoxCPM 当前通过导出与导入使用，未来可以通过自托管 Provider Adapter 直接接入。

当前只生成英文音频：单词美音与英音分别朗读 lemma；词卡阅读依次朗读英文标题和英文段落；每道题只朗读自身的英文题目语境。中文翻译、题干、选项和解析不进入当前音频。未来需要中文音频时新增明确的内容槽位，不改变现有槽位语义。

### 与 Generation Run 和 Revision 的关系

内容 Generation Run 成功保存完整 Draft Revision 后即按现有语义成功，不等待外部 TTS 网络调用。自动化开启时，在保存 Draft 的事务中同时登记关联的 TTS Job，由 Worker 异步补全该 Revision 的音频内容；TTS 失败不删除 Draft、不把文本生成改为失败，也不重新调用 LLM，只在现有任务详情和内容状态中显示音频待补全。自动化关闭时不登记该后续 Job。

自动化设置包含环境默认值，但每个 Generation Batch 在运营人员最终确认时都明确展示“同时生成音频”开关，并允许覆盖该默认值。Batch 启动后冻结本次选择，后续全局设置变化不影响已经开始的任务；开启时逐个接续 TTS Job，关闭时只生成文本并允许之后人工补全。

自动生成、手动生成和外部导入都只能修改 Draft Revision。`in_review` 与 `approved` Revision 不接受音频写入；必需音频槽位未补齐、文件不可用或对应源文本已经变化时，Draft 不能提交审核。音频引用纳入 Revision 内容哈希，并在批准时与文本一起冻结。已批准内容需要更换音频时，应复制为新的 Draft Revision，再补全、审核和发布，不建立独立音频版本。

手动调用 TTS Provider 和外部导出都不重新运行 Agent。对于正常的新 Draft，它们通过 `approvedGenerationSchemeId` 读取原方案已经冻结的 Capability Set TTS 配置，只处理配置中选择的内容槽位；同一导出包允许包含采用不同冻结配置的 Revision，每行自包含实际槽位和源文本关联事实。

本决策前已经存在的旧 Draft 没有冻结 TTS 配置。运营人员导出这类 Draft 时，系统自动读取当前 Active Agent Configuration 的 TTS 配置，并把本次实际使用的槽位和源文本事实写入清单；运营人员仍然只选择要导出的 Draft，不需要额外选择规则。旧 Approved Revision 可以按 ADR 0038 直接补充匹配冻结文本的音频。

### 外部导出与导入

外部交换使用一个简单且固定格式的 ZIP：根目录包含 `manifest.csv`、`manifest.sig` 和 `audio/`。清单只包含 Capability Set TTS 配置选中的内容槽位，并携带定位 Revision 当前槽位与源文本所需的稳定字段；导出时音频目录为空，外部工具保持清单和签名不变，只按 `audioFile` 写入对应 MP3 后导回。运营人员不选择 Provider 或格式。

内容列表提供两个语义明确的入口：“导出已选”实时生成 1–100 个 Revision 的 ZIP，不写导出任务表或对象存储；“批量导出筛选结果”创建可恢复的后台任务，由 Worker 生成相同协议的 ZIP 并保存到私有 `transfer` 存储。系统不通过隐藏数量阈值切换行为，只有后台批量入口使用 `tts_bulk_export_jobs/items`。

导入允许只包含清单中的部分音频，后续继续补齐。系统先验证清单签名，再以清单中的 Revision、槽位、内容引用和源文本哈希复核当前内容；导入不依赖同步或批量导出的数据库记录。文本已经变化、文件不属于清单或格式不合法时逐项拒绝，不影响同包其他合法项目。上传大小、解包路径、媒体探测等作为协议入口的安全校验处理，不形成额外业务版本体系。

### 管理端边界

TTS 操作嵌入现有内容流程：内容任务展示自动生成结果，内容列表提供批量生成、导出和导入，Revision 详情提供音频检查与试听，Draft Release 只展示整体内容是否满足发布条件。Provider、默认配置和自动开关放入现有设置区域，不增加语音顶级导航。

内容列表批量选择 Draft 后提供生成音频、导出 TTS 和查看音频状态；现有任务详情同时展示文本结果以及自动 TTS 的处理中、完成和失败数量，并提供仅重试失败音频与导入外部结果的操作。Revision 详情按美音、英音、词卡阅读和题目语境展示播放、缺失及与当前文本不匹配状态，不进入独立页面。

TTS 调用记录、失败重试、对象存储身份和文件哈希属于支持生成、追溯和可靠上传的内部技术事实，不扩张为运营人员必须理解的独立版本体系。具体存储与访问边界见 ADR 0035。

### Release 与 Client 交付

Approved Revision 冻结各音频内容槽位的 `audioAssetId`，Release Content Snapshot 与其他内容值一起冻结这些引用，不新增独立语音准备或验收门禁。Client DTO 在单词、词卡阅读和题目语境对象中提供对应 `audioAssetId`；Client 通过已认证的版本化播放地址入口取得短期 Presigned URL，音频字节由对象存储直接分发，不经过 Next.js。Bucket 保持私有，Revision 和 Release 不保存长期播放 URL；具体边界见 ADR 0035。

对象使用内容哈希形成稳定文件名并支持长缓存，更换音频时产生新的 Asset ID。Client 只能播放 Release 冻结的音频，不能调用任何 TTS Provider。

## 对既有决策的影响

- 部分取代 ADR 0009 中“只在 Approved Revision 后准备 TTS”和“MVP 固定腾讯云标准音色”的具体结论；保留固定音频、Provider Adapter、人工审核、禁止 Client 实时 TTS、禁止声音克隆和商业使用权核验等边界。ADR 0009 的 COS 选择由 ADR 0035 取代。
- 不改变 ADR 0002 的 Word Revision、Generation Job 与 Wordbook Release 主生命周期；TTS 作为内容生成的补全阶段接入这些既有对象。
- 延续 ADR 0025 对词卡阅读、题目语境和词义例句的语义分离。

## 第一版范围

第一版形成一条完整的内容生产与交付链路：

- Agent Capability Set 配置并随 Approved Scheme 冻结 TTS 内容规则；Generation Batch 冻结自动开关和具体 Provider/音色执行选择；
- Draft Revision 保存音频内容槽位，自动 TTS 以关联后台 Job 异步接续，手动生成和失败重试不重新调用 LLM；
- 模型服务设置登记 TTS Provider、音色能力、加密凭证和连接诊断，第一版实现讯飞在线语音合成 Adapter；
- 内容列表与现有任务详情提供批量手动生成、简单 ZIP/CSV 导出、分批 MP3 导入、状态与失败重试；
- Revision 详情提供试听，源文本变化使对应音频失配，必需音频未完成时不能提交审核，Approved Revision 冻结文本和音频；
- Release Snapshot 和 Client API 交付四类 `audioAssetId`，Client 通过认证后取得对象存储的短期播放地址，不调用实时 TTS；
- VoxCPM 第一版通过导出与导入使用，未来只有在需要直连时才增加自托管 Adapter/Provider。

第一版不建设独立语音工作台、Speech Build/Profile/Acceptance 产品体系、语音克隆、中文朗读、例句或题干音频、第三方专有格式适配、运营 CLI 或 VoxCPM 在线 Adapter。

实施前仍需在讯飞控制台核对当前账号实际开通的接口、音色、调用限制和生成文件商业使用条件，并以真实样本确认输出 MP3 参数；这些核验不改变本文的内容与流程边界。
