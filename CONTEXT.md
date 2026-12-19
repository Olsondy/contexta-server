# Contexta Agent 与内容运营语境

该语境定义 Contexta 内容生成、审核与发布中需要稳定使用的领域语言。详细生命周期、实现和取舍分别由架构文档、代码与 ADR 维护。

## Language

**Agent**:
一个领域 Agent 的稳定身份，由代码定义加上各作用域当前文案配置解析而成；Agent 本身不版本化。当前产品只提供一个面向运营人员的内容运营 Agent，新增内容类型通过新增 Generation Recipe 实现，不新建 Agent。
_Avoid_: Scheme、单一 Intent、执行任务、模型

**Agent Platform Kernel**:
跨领域复用的 Agent 基础设施，负责配置解析与冻结、Conversation、Objective、Intent 分发、Facts、Tool Activity、Outcome、Provider Call、权限、审计和评测，不拥有具体领域业务字段。
_Avoid_: 内容运营 Agent、动态业务平台、任意 Schema

**Domain Agent Package**:
某一业务领域接入 Agent Platform Kernel 的注册集合，包含领域 Policy、Intent、Recipe Definition、Tools、Fact consumers、Compiler、Workflow、Handler 和默认文案。
_Avoid_: Agent Platform Kernel、单个 Prompt、数据库插件

**Recipe Definition**:
代码中注册的一类内容的结构定义，包括 Intent 与 Outcome、工具白名单、Fact 结构与硬性取值上限、Requirement Group、Prompt operation 与变量白名单、输入输出 Schema、校验器、Compiler、Workflow 和默认文案；只能随应用发布修改。
_Avoid_: 数据库配置版本、Capability Set、运营文案

**Intent**:
Conversation Objective 要完成的已注册业务目标类型；LLM 可以提出候选，领域运行时负责授权并确定性解析唯一绑定。
_Avoid_: 页面路由、自由标签、用户原始消息

**Generation Recipe**:
`content.generate` 下某类内容的生成插件边界，注册自己的 Facts、consumer、Scheme Compiler、Prompt operations、Workflow、输出 Schema 和校验。例如 `vocabulary-training.v1`。
_Avoid_: Agent、Intent、内容标准

**Clarification Strategy**:
Recipe Definition 中声明可收集哪些 Facts、何时需要、怎样询问以及由哪些确定性消费者使用它们的部分；结构属于代码，Fact 名称、说明、建议提示语和候选说明等文本属于文案配置；二选一要求组只有结构，路径未定的追问与冲突提示由成员 Fact 的名称拼出。
_Avoid_: 规则引擎、执行脚本、独立数据库版本

**文案配置**:
代码定义声明为可编辑的文本与受限参数，例如 Agent 身份、Recipe 澄清文案、Prompt 模板正文和音频要求。按作用域（`agent`、`recipe:<recipeKey>`）追加不可变版本，保存校验通过即成为当前版本，只影响之后开始的 Objective；运营、发布者和管理员都可编辑。
_Avoid_: Prompt Pack、组件草稿、结构配置、Platform Policy

**解析后配置快照**:
Conversation 创建时由代码定义与各作用域当前文案合并而成的完整 Agent 配置（`agent-resolved-configuration.v1`），连同文案版本、定义版本和 hash 一起冻结；该 Conversation 之后只读取这份快照。
_Avoid_: 版本引用组合、当前配置、Approved Scheme

**Conversation**:
运营人员与某个 Agent 的持久化对话容器，创建时冻结解析后配置快照，可以顺序承载多个相互隔离的 Conversation Objective。
_Avoid_: Conversation Objective、Scheme、Agent、任务

**Conversation Objective**:
Conversation 内一个明确业务目标的运行实例，可以跨多个 Turn，并在理解、澄清、等待确认、暂停、完成、拒绝或失败之间流转；Facts、Suggestions、Proposal 和 Outcome 按 Objective 隔离。
_Avoid_: HTTP Request、Generation Run、Conversation

**Fact**:
运营人员在 Conversation Objective 中明确确认、可被类型校验和追溯的具体业务事实。
_Avoid_: 系统默认值、模型猜测

**Suggestion**:
模型针对模糊要求提出的候选 Fact 值，必须由运营人员明确确认后才能成为 Fact。
_Avoid_: 默认值、已确认要求

**Fact 作用域**:
Fact 属于整个方案或某个学习用途。方案级 Fact（用途清单、每词题目数、题型分配、阅读长度、解析程度）所有用途共用；用途级 Fact（选词、学习目标、难度、内容场景、词本名称等）按用途分别确认，彼此不共用；运营人员对全部用途给出的同一要求会分别写入每个用途。从用途清单移除某个用途时，它的用途级 Fact 一并失效。
_Avoid_: 全局默认、跨用途继承

**问题组**:
Clarification Strategy 中声明为一次确认的一组同作用域 Fact，例如某个用途的说明、目标、难度、内容场景和词本名称。问题组以一张可翻页的澄清卡呈现，答案一起提交，全部有效才写入。
_Avoid_: 表单、批量默认值

**Tool**:
某个 Intent 获得授权后可使用的代码注册读取、校验或提案能力，只通过稳定 DTO 调用领域 Service，不提供任意 SQL、Repository、Shell、文件或网络访问。
_Avoid_: Action Handler、数据库连接、模型权限

**Outcome**:
Conversation Objective 按 Intent 的 Outcome Policy 产生的终态结果，例如可追溯直接回答、Approved Scheme、Action Proposal 或能力指引。
_Avoid_: Clarification、Suggestion、Tool Activity

**Action Proposal**:
命令型 Intent 对业务变更形成的待确认结构化提案；人工确认后仍由领域 Service 重新校验并调用代码注册 Handler，模型不能直接执行副作用。
_Avoid_: Tool Call、已执行动作、Approved Scheme

**内容方案**:
`content.generate` Objective 的完整讨论与最终确认过程，包含 Recipe、内容要求、精确目标范围和本次执行模型。
_Avoid_: Agent 配置、可复用模板、词条生产

**Approved Scheme**:
内容方案最终确认时由 confirmed Facts 确定性编译并冻结的不可变结果，只服务这次执行及历史追溯。
_Avoid_: Active Scheme、Agent 子配置

**Provider Call**:
一次真实模型请求的可观察事实，记录业务来源、Provider/模型、Token、状态、延迟和可选预估费用；它不是供应商账单或额度扣减。
_Avoid_: 月预算、配额、实际结算费用

**Conversation Trace**:
内容运营 Conversation 的持久化语义轨迹，以 Turn 为外层并组织 CONTEXT、USER 与 ASSISTANT Step；它保存 Adapter 边界的脱敏模型可见 Request/Response 和受控 Tool 事实，不保存隐藏推理或 Provider 原始 HTTP。
_Avoid_: 聊天消息、Provider Call、系统日志、chain-of-thought

**Turn Trace**:
从一条被接受的 USER 消息到对应公开 ASSISTANT 完成、失败或中断结果的稳定轨迹单元，可以包含零到多个 Provider Call 和 Tool Step。
_Avoid_: Conversation Objective、单条 Message、Provider Call

**Trace Step**:
Turn Trace 中按真实发生顺序追加的公开执行事实，例如模型请求/响应、Tool Call/Result、Repair 或最终回复；通过稳定 ID 可关联 Provider Call 技术事实。
_Avoid_: 隐藏思考步骤、前端推断、日志行

**Selection Snapshot**:
最终确认时冻结的精确词条成员集合。
_Avoid_: 搜索条件、候选列表

**Generation Batch**:
一次 Approved Scheme 执行的聚合事实，按方案中已确认的一个或多个学习用途分组；批次级 Selection Snapshot 是各用途词条的并集。
_Avoid_: 内容方案、Conversation

**用途执行组**:
Generation Batch 中一个已确认学习用途的执行范围，冻结该用途自己的 Selection Snapshot，冻结主题及其范围修订，归属一本用途、主题均一致的 Wordbook（确认时新建，或加入运营人员点名的、或已收录这些词的同用途同主题词本，见 [ADR 0078](docs/decisions/0078-join-the-existing-wordbook-the-operator-names.md) 与 [ADR 0065](docs/decisions/0065-join-the-wordbook-that-already-holds-a-schemes-words.md)），聚合该用途各个词条的 Run；每个 Run 必须属于一个用途执行组，它不拥有独立的 Job 状态机。同一词条出现在多个用途时，每个用途各有一个 Run。
_Avoid_: Wordbook、Generation Batch、独立方案

**Generation Run**:
Generation Batch 中一个目标内容项的独立执行事实；在 `vocabulary-training.v1` 中对应一个 `(基础词条, 学习用途, 内容主题)` 的完整内容生成，拥有自己的冻结输入、调用记录、重试和 Draft 结果。
_Avoid_: 单次 Provider Call、Generation Batch、Scheme

**Content Generation Execution Snapshot**:
Approved Scheme 与精确 Selection、当前内容项、合法上下文、可选补充说明及显式模型选择绑定后，为一个 Generation Run 形成的不可变内部执行输入；它记录怎样生成，不承载生成后的 Revision 内容。
_Avoid_: Prompt Pack、Conversation 历史、中央模型默认值、Word Revision 读取模型、Release Content Snapshot

**TTS 内容生成**:
单词内容生成中为 Word Revision 补全固定音频内容的阶段；允许槽位和提取器由 Generation Recipe 注册，当前需要生成的槽位由 Recipe 文案配置中的音频要求选择，并随 Approved Scheme 冻结。自动生成、手动 Provider 调用和外部导出都遵循该配置，最终音频也可以按 Contexta 格式从外部批量导入，但不构成独立的语音业务流程。
_Avoid_: 独立语音工作台、Client 实时 TTS、任意文本合成

**TTS Provider**:
为 TTS 内容生成提供音频的已配置服务实例，可以是云产品或自托管模型服务，并通过 Provider Adapter 隔离具体协议；它登记连接和可用语音能力，不拥有 Recipe 的音频内容规则。文件式外部处理通过批量导入接入，不冒充在线 Provider。
_Avoid_: LLM 模型服务、外部导入包、部署位置

**语音接入预设**:
一种语音服务接入的固定身份与能力范围；同一预设可以配置多个独立服务连接，各连接使用各自的地址与凭据。
_Avoid_: 单个 TTS 模型、音色、部署位置

**TTS 音色**:
语音服务中供内容音频使用的命名声音，具有明确的语言与口音；可以直接使用服务已有的声音，也可以通过固定参考音频复现声音。
_Avoid_: TTS Provider、TTS 参考音频、单条内容音频

**TTS 参考音频**:
用于让语音合成延续指定音色的固定声音样本；同一声音样本可以供不同 TTS 服务复现音色。它是合成输入，不是交付给学习者的内容音频。
_Avoid_: 供应商音色 ID、Audio Asset、TTS 导入包

**TTS Job**:
按照 Approved Scheme 已冻结的 TTS 内容规则补全固定音频的任务记录；可执行时必须对应确切 Word Revision，并保存该次选择的语音服务与音色。它可以由内容成功后自动接续（包括重试和重新生成）或由运营人员触发；内容失败不创建音频记录。每次新任务按 [ADR 0086](docs/decisions/0086-select-speech-execution-per-audio-job-and-separate-content-retries.md) 选择当前启用的语音服务，音频重试不重新调用 Agent 或 LLM。
_Avoid_: Generation Run、Speech Build、Word Revision

**音频任务**:
运营人员跟踪的一份具体内容版本的音频生成需求；历次合成、补全与重试属于同一任务的执行历史。不同内容版本各自跟踪。只有内容成功后才进入音频阶段。
_Avoid_: 单次 TTS 执行、Provider Call、同一单词的所有版本

**音频失败记录**:
音频需求未能完成的可追溯记录；内容已成功后，音频失败可以发生在执行条件不满足或实际语音合成阶段，不等同于已经向供应商发起请求。音频失败固定对应具体内容版本；内容生成失败只属于内容任务。
_Avoid_: Provider Call、供应商故障、已发生费用、缺少音频槽位数量

**TTS 导出包**:
按照 Revision 已确定的 TTS 内容规则生成、供外部工具补充 MP3 后导回的自包含签名交换包；少量已选内容实时生成，大范围内容由 TTS 批量导出任务后台生成，但两者使用相同协议。
_Avoid_: TTS Job、语音版本、导出数据库记录

**TTS 批量导出任务**:
针对整个词条筛选结果异步生成 TTS 导出包的可恢复后台任务；它记录后台执行和临时下载结果，不代表每次 TTS 导出，也不作为导入包的身份来源。
_Avoid_: TTS 导出、TTS Job、Speech Build

**音频内容槽位**:
Word Revision 中由内容 Recipe 注册、绑定确定文本来源的音频位置；当前包括单词美音、单词英音、词卡阅读和每道题的题目语境。配置的槽位定义生成目标和期望交付范围，音频只接受媒体与源文本关联校验，不具有独立人工审核状态，也不进入 Revision 审核内容哈希；Release 冻结实际交付的有效 Audio Asset。
_Avoid_: 独立语音资产流程、人工音频批准、任意上传附件、Release Item

**Audio Asset**:
一个经过媒体校验、以稳定 ID 被 Word Revision 和 Release Content Snapshot 引用的不可变音频对象；它记录对象存储位置、内容哈希、格式、大小、时长和来源追溯，但临时播放 URL 不属于资产事实。
_Avoid_: 音频内容槽位、TTS Job、Garage URL、可覆盖文件

**Object Storage Provider**:
通过 Provider Adapter 保存和读取 Audio Asset、TTS 参考音频、学习者上传头像与临时交换文件的基础设施服务；业务模块依赖逻辑存储角色、对象 Key 和签名能力，不依赖供应商域名、Bucket 命名或管理 API。
_Avoid_: TTS Provider、公开文件服务器、业务内容模型

**资源存储用途**:
按业务身份区分的资源类别，例如内容音频与交换文件、TTS 参考音频、学习者上传头像及预设头像；同一用途可以统一选择存储方式，不表示资源属于哪个词条、词本或账户。
_Avoid_: 文件扩展名、Bucket 名称、上传时手动选项

**学习优先级**:
运营人员对一个 Word 在一个学习用途与确切主题下学习先后的高／中／低判断，附理由；同用途同主题的词本共用，不属于 Revision 内容，不需要审核，随 Release 激活冻结后供 Client 按词本展示。Agent 不生成此值；未设置时为 null。它不表示客观语料出现次数或官方频率（ADR 0096，取代 ADR 0044 的 Revision 归属）。
_Avoid_: 频次等级、全局 Word 属性、词本 ID 属性、语料统计、机构权威结论

**词表参考等级**:
由确定性规则从开放许可词表得出的学习优先级参考值，界面称“建议”；只供运营采用或忽略，不会自动成为学习优先级。两份词表都没收录的词条没有建议，不等于低优先级。
_Avoid_: Suggestion、模型建议、官方词频

**关联词**:
Word Revision 中随审核的近义词、反义词、派生词、搭配与易混词，每项只有词或短语、关系和中文说明，随 Release 冻结交付；不绑定具体词义，也不是基础词条之间的关系。
_Avoid_: 相关词汇胶囊、同义词库、词义关联

**学习用途**:
一本 Wordbook 面向的学习诉求，例如雅思词汇学习或日常英语，由运营人员确认后登记为带稳定 `id`、服务端生成 `code` 和展示名的身份；每本 Wordbook 与每个 Word Revision 都必须引用一个用途，同一基础词条按用途与确切主题的组合形成互不遮蔽的内容版本。用途名称不表示官方来源或授权，代码不预设考试枚举；基础词条和来源不保存用途或考试标签。题目发生的场景属于内容场景，不构成用途，见 [ADR 0051](docs/decisions/0051-separate-wordbook-learning-purposes-from-content-scenes-and-safeguard-release-replacement.md)。用途可以改名（身份与 `code` 不变）、归档与恢复；归档的用途和主题不能用于新方案、新词本和人工录入，已有词本、内容与 Release 不受影响（[ADR 0113](docs/decisions/0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md)）。
_Avoid_: 训练方向、内容场景、来源标签、官方分类、隐式默认用途

**内容场景**:
内容方案中确认的阅读和题目发生场景，例如询盘报价或商务会议；只约束原创内容的题材，不建词本、不构成学习用途，也不成为基础词条的分类。同一名称不能在一份方案中同时作为用途和场景。场景越具体、数量与词数越匹配，同一用途下各词的题材越分散。
_Avoid_: 内容语境（旧称，易与题目语境混淆）、学习用途、训练方向、词条分类、官方来源

**本词创作卡**:
执行 Prompt 中由代码按词分配的写作要求：内容场景按词条在冻结选词中的位置轮流取用，篇章类型、推进方式、具名人物、开头方式与行业视角按“用途 + 主题 + 词条”固定抽取；卡片还按冻结题型分配为每道题指定题型写法、语境形式与视角，并为判断题指定答案（同一词条内对错数量最多相差一道），为词汇题按义项序号指定考查义项（主义项至少占一半）。同一词条重试得到同一张卡，在另一本词本中得到不同的卡。它只改变写法与题材分布，不越出冻结方案；与方案冲突时以方案为准。
_Avoid_: 运营补充说明、随机提示词、可编辑模板

**基础词条（Word）**:
具有唯一身份的基础词汇对象；同一词条被多个词本收录、用于多个学习用途或拥有多个内容版本，都不产生新的基础词条。
_Avoid_: Wordbook Member、Word Revision、Release Item

**词条登记方式**:
基础词条首次登记时的产生方式，分为 Agent 生成与手工录入。Agent 推荐词表中的新词属于 Agent 生成，运营指定或提供词表中的新词属于手工录入；复用、改名、归档与恢复不改变首次登记方式，与内容版本的产生方式分别记录。
_Avoid_: 内容来源、登记人、Word Revision 产生方式、最新生成任务

**内容来源**:
外部导入内容（第三方授权或公有领域材料）的出处及使用依据，由被导入的内容引用，不属于主题，也不绑定基础 Word。Agent 生成、人工原创与环境迁移的内容不引用来源，出处由 Revision 的产生方式与冻结方案说明；人工录入、Agent 生成和导入是产生方式，不是来源分类。历史的“Agent原创内容”记录与词形登记出处只作历史证据，见 [ADR 0113](docs/decisions/0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md)。
_Avoid_: 学习用途、基础词条标签、内容产生方式

**内容主题**:
具有稳定身份、供词本和内容共同采用的场景范围，例如综合语境、留学生活或数据与趋势；主题独立于内容来源，可与任意学习用途搭配。主题名称在全部主题中唯一（按规范化名称比较，[ADR 0113](docs/decisions/0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md)），但名称相近或场景相同不代表同一主题；内容身份为 Word、学习用途与确切主题 ID 的组合。同主题可被同用途多本词本共用，也可用于不同用途。来源或主题归档不改写已发布快照，见 [ADR 0091](docs/decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)。
_Avoid_: 基础词条标签、单次内容方案、场景数组哈希

**主题范围修订**:
主题下追加的场景范围版本；最大修订号为当前范围。扩展保留既有场景及历史记录；方案、Run 与 Revision 绑定当时确认的确切修订，不因主题后来扩展而重解释旧内容，也不自动重生成。
_Avoid_: Word Revision、主题身份、新方案

**Word Revision**:
一个 Word 在确定用途与主题下的完整、版本化内容候选，记录确切主题范围修订与产生方式；数字版本号在同一用途与主题内从 1 递增，不同主题各自编号（ADR 0093）。Draft 可编辑，送审后冻结，Approved 仅表示人工审核通过而非已经发布。
_Avoid_: Question Revision、Release、已发布内容

**Review Readiness**:
Word Revision 送审和批准共同使用的确定性结构、完整性、一致性与安全门禁；它不替代人工语言质量判断。
_Avoid_: 人工批准、Activation Readiness、语言质量评分

**词卡阅读**:
一个 Word 在词卡背面展示的唯一一份经审核双语阅读内容；它独立于练习题，不作为任何题目的作答语境。
_Avoid_: 词卡例句、题目语境、共享题目材料

**阅读指纹**:
词卡阅读文字（标题、各段英文与中文译文、目标词位置）的 SHA-256，不含音频；学习者对词卡阅读的点赞按“Word + 阅读指纹”计数，文字一变计数就重新开始（ADR 0097）。
_Avoid_: Revision 哈希、Snapshot 哈希

**用户服务协议版本**:
《用户服务协议》的一份不可变正文，以生效日期 `YYYY-MM-DD`（同日修订加 `-n`）标识；代码登记唯一的当前版本，账户未同意当前版本时须在 Client 确认（ADR 0102）。
_Avoid_: 协议修订号、隐私协议版本

**题目语境**:
一道练习题自身携带、用于理解并回答该题的双语内容；它与词卡阅读没有引用或复用关系。
_Avoid_: 词卡阅读、全词共享主阅读

**词义例句**:
内容生成中归属于某个词义的例句素材，可用于 Agent 生成或审核辅助；它不等于词卡阅读或题目语境，也不直接作为 Client 词卡内容。
_Avoid_: 词卡阅读、题目语境

**Wordbook**:
面向学习组织与发布的稳定词条集合，固定绑定一个学习用途与一个主题；方案确认可创建词本，也可把词加入已有的同用途同主题词本。多本词本可共用同一内容版本线，无匹配内容的成员保持待生成。词本不绑定单个内容方案；名称、描述与封面编辑不改变用途和主题归属。
_Avoid_: Approved Scheme、Release、Generation Track

**Wordbook Release**:
一个 Wordbook 在某个 Deployment Environment 中经过明确选择和排序的不可变发布版本；激活与安全回滚切换版本，不改写历史内容。
_Avoid_: Wordbook、Word Revision、全环境全局 Release

**Open Draft Release**:
尚未激活且没有废弃事实的 Draft Wordbook Release；它是由状态和废弃事实共同确定的派生概念，不是第四种 Release 状态。
_Avoid_: Draft Revision、Inactive Release、可恢复草稿

**Release Item**:
Wordbook Release 中一个有序成员，绑定确定的 Word、Approved Word Revision，并在首次激活时拥有不可变的 Release Content Snapshot。
_Avoid_: Wordbook Member、当前 Word Revision、训练 Session Item

**公开词条数**:
当前生效 Wordbook Release 交付的不同基础词条数量；同一词条出现在多个词本、多个学习用途或多个发布成员中，都只计一次。
_Avoid_: Release Item 总数、Approved Revision 数、历史发布词条数

**Release Content Snapshot**:
Release Item 首次激活时冻结的实际交付内容值及其 Schema 版本和哈希；它不包含 HTTP 响应外壳、用户学习事实或生成治理信息。
_Avoid_: API 版本、当前 Revision 投影、客户端本地快照

**Activation Readiness**:
激活或回滚 Wordbook Release 前对词本、成员、Revision、发布元数据和 Release Content Snapshot 可构造性的确定性门禁。
_Avoid_: Review Readiness、人工批准、发布差异

**Deployment Environment**:
隔离配置、数据与发布事实的逻辑运行范围，不等同于物理服务器：local 用于开发机，test 用于自动化验证，staging 是长期可测试的生产式预发布环境，production 是正式环境。管理端请求不能切换 Deployment Environment。
_Avoid_: 物理服务器、请求参数、Wordbook 方向、跨环境晋级

**Application Release**:
由源码 tag、commit 与不可变制品共同标识的服务端代码交付版本；同一版本可以依次部署到不同 Deployment Environment，但不携带环境配置或业务数据。
_Avoid_: Wordbook Release、源码分支、运行时配置、数据库快照

**Deployment**:
将一个明确的 Application Release 安装或切换到目标 Deployment Environment 并启动运行单元；它可以发生在公网域名、备案或正式用户入口就绪之前，不表示已经对外上线，也不搬运环境业务数据。
_Avoid_: Application Release、Go-live、Wordbook Release、跨环境数据同步

**Go-live**:
production 在域名、合规与运行验收门禁通过后，开始通过正式公网入口向目标用户提供服务；服务器上容器已经运行或 Deployment 成功不等于 Go-live。
_Avoid_: Deployment、staging 验收、容器启动、源码上传

**Draft Release 废弃**:
使从未激活的 Open Draft Release 永久停止编辑、检查和激活的追加式事实；废弃不删除 Release，也不回收版本号。
_Avoid_: Release Revocation、Wordbook 归档、物理删除

**Release Revocation**:
针对 Active Wordbook Release 的不可逆紧急安全动作，保存吊销事实并清除 Active 指针，且不自动激活历史版本。
_Avoid_: 普通停用、回滚、Draft Release 废弃

**Training Session**:
一个正式账户在一个 Wordbook 中针对一个 Word 发起的一次 `practice` 或 `review` 练习尝试；它从创建到终态始终是同一个聚合。
_Avoid_: Client Session、Word Attempt、跨词训练批次

**Learning Event**:
Training Session 中一次被服务端接受的 answer、reveal、skip 或系统完成事实；历史事件只追加，不由当前题目状态覆盖。
_Avoid_: 客户端正确性、可变进度、埋点事件

**练习人数**:
统计期间至少有一次被服务端接受的 answer 或 reveal 的不同学习主体数量，仅登录、浏览或 skip 不计；已注销账户的匿名历史贡献仍计入，且不关联其后创建的新账户。
_Avoid_: 登录人数、有效 Client Session 数、每日人数之和

**处理题数**:
被服务端接受的 answer 或 reveal 所形成的题目处理数量，同一学习主体对同一稳定题目在同一服务端系统自然日只计一次，skip 不计；已注销账户的匿名历史贡献仍保留。
_Avoid_: 作答事件总数、Training Session 数、正确题数

**Word Completion**:
正式账户在一个明确 Wordbook 中完成某个 Word 基础题组的稳定事实；内容换版或后续重练不撤销它，也不把它共享给其他 Wordbook。
_Avoid_: Session 完成状态、跨词本全局完成、当前 Release 序号

**Reward Rule**:
Admin 管理、适用于全部 Wordbook 的已识别学习事件奖励参数；配置变化只影响随后被接受的事件，不重算历史发放。
_Avoid_: 任意触发器、内容生成规则、历史发放记录

**Reward Grant**:
服务端根据已接受的学习事实向正式账户发放 XP 或积分的单笔记录，保留金额、原因、来源与时间；配置更改不覆盖它。
_Avoid_: 当前余额、Client 预测奖励、Learning Event

**Point Redemption**:
正式账户使用积分永久取得一种宠物外观的扣减事实，重复请求不能重复扣减。
_Avoid_: XP 发放、消耗品、词本解锁

**勋章**:
正式账户达到指定学习里程碑或完成注册后取得的纪念，在该账户生命周期内每种只获得一次、跨词本保留，不消耗积分，也不提供学习访问权限；最终关闭账户后不能恢复或转移。
_Avoid_: 等级标记、Reward Grant、积分商品、通知已读状态

**首次词本完成勋章**:
正式账户首次完整学完任意一个当前可用词本后获得的金色纪念，每个账户仅一枚；完整学完按该词本当前生效发布成员的单词完成事实判定，之后内容变化不收回已获得纪念。
_Avoid_: 当前已学完词本数、每词本奖章、每个发布版本奖章、勋章升级

**勋章等级**:
勋章本身的等级分类，当前分为银色和金色；不表示账户的学习等级，也不表示获得后可通过学习将同一枚勋章继续升级。
_Avoid_: 账户等级、材质、兑换档位、重复授予状态

**勋章定义**:
一枚勋章的稳定身份、名称、说明、等级、图片和获得条件；定义描述可以获得什么，账户获得记录描述谁在何时已经获得。启用允许后续授予，停用阻止后续授予但不撤销已有勋章；未曾授予的新增定义可以删除，初始定义保留。
_Avoid_: 个人勋章记录、Reward Rule、已获得数量

**勋章获得条件**:
在系统支持的账户或学习动作被接受时，检查首次发生或累计次数／天数是否达标的条件；满足后同一账户对同一定义最多获得一次。
_Avoid_: 待执行任务、任意脚本、客户端自行授予、重复领取

**Unique Learned Word**:
正式账户在任一 Wordbook 第一次形成 Word Completion 后得到的账户级唯一 Word 事实，以最早完成时间归属近七日新增统计；它不把完成、复习或训练状态共享给其他 Wordbook。
_Avoid_: 训练次数、全局 Wordbook Completion、跨词本掌握状态

**Needs Review**:
正式账户在一个 Wordbook 和当前 Word Revision 下仍需巩固的具体题目集合；它不跨 Wordbook 共享，也不等于历史错误次数。
_Avoid_: Skip、全局 Word 掌握度、不可变错误历史

**Word Learning State**:
正式账户在明确 Wordbook 与 Release Item 上的当前单词学习投影，汇总可恢复练习、完成、待复习和内容换版状态；它不是按钮文案，也不是一次新的 Training Session。
_Avoid_: 聚合 Learning State、Client 按钮状态、试探性 Session

**Closure Reauthentication Proof**:
由新鲜微信或 QQ 身份认证产生、用于解析目标 Learner Account 并授权发起关闭的短期证明；它不是 Client 保存的 Account ID，也不是普通登录凭证。
_Avoid_: Account ID、普通 Bearer Token、Closure Action Token

**Contexta Handoff Proof**:
QQ Provider callback 成功后交给固定 H5 回调页面、并与发起端 PKCE challenge 绑定的 60 秒单用途兑换证明；它不是 QQ Authorization Code，也不是 Contexta Session Credential。
_Avoid_: QQ Credential、Access Token、Refresh Token

**Closure Cancellation**:
等待期内由学习者明确发起、把 Learner Account 恢复到关闭前状态的动作；它不恢复旧 Client Session，也不签发新 Session。
_Avoid_: 普通登录、账户恢复、管理员恢复操作

**Bookmark**:
正式账户对一个 Word 的全局收藏事实；它保留最近一次显式选择的 Wordbook 上下文，但上下文失效不会删除收藏或触发自动改绑。
_Avoid_: Wordbook 内收藏、可用内容保证、自动学习方向

**Wordbook Tombstone**:
已吊销 Wordbook 面向有学习历史账户保留的不可用身份、进度摘要与安全只读词汇投影；该投影可覆盖被吊销 Release 的冻结成员，但只包含 Word、基础发音和 Sense 白名单字段。
_Avoid_: 完整词卡、题目内容、Inactive Release

**Wordbook 归档**:
仅用于从未发布且没有学习事实的 Wordbook 的可用性状态；它不是撤回已发布内容的手段。
_Avoid_: Release Revocation、Draft Release 废弃、物理删除

**任务中心**:
观察和控制既有 Generation Batch 与 Generation Run 的运营入口，不创建首次生成方案。
_Avoid_: 词条生产、生成配置

**运营概览**:
以内容生产、审核与发布为主，兼顾注册与学习使用趋势的内部运营观察入口；可见信息遵循运营人员已有的权限边界。
_Avoid_: 任务中心、模型厂商、学习者管理

**补充说明（Operator Note）**:
运营人员对已结束的 Run 带说明重新生成时填写的一段附加要求，以代码固定的补充要求块渲染进原方案的生成 Prompt，并保存在新 Run 上。它只能细化内容，不能改变方案要求、声称审核或发布，也不能引入官方材料；与按原冻结输入原样执行的“重试”不同。
_Avoid_: 批次说明（Batch Brief）、方案修改、审核意见

**模型厂商**:
治理 Provider、API Key、Model ID、环境开放、连接诊断、可选预估单价和调用记录的系统设置入口；文本生成的供应商在“文生模型”分区，TTS 服务与音色在“语音模型”分区。不管理 Prompt，也不绑定使用方模型。
_Avoid_: 模型服务（旧称）、Agent 配置、Prompt 配置、中央模型路由

**获客来源**:
正式账户首次创建时记录的进入来源，包括微信场景值、渠道标识或带来该账户的单题挑战分享者；创建后不再改变，只用于内部统计。
_Avoid_: 每次启动来源、邀请关系、推荐奖励

**词本访问等级**:
Wordbook 上的免费或付费标记，决定学习该词本是否需要词本权益；它属于词本，不属于 Release 或内容版本。
_Avoid_: Release 价格、会员词本

**词本权益**:
正式账户在一段时间内或永久学习指定付费词本、或全部付费词本的资格；只属于该账户，不可转让，账户最终关闭时作废。权益只决定能学哪些词，不按功能区分。
_Avoid_: 订单、Point Redemption、积分解锁、功能权限

**会员**:
范围为全部付费词本、有固定期限的词本权益在用户界面上的名称；季度会员（90 天）与年度会员（365 天）权益相同，只是期限不同，同范围叠加时顺延。不自动续费。单本词本的买断是另一条与会员无关的词本权益。
_Avoid_: 订阅、连续包月、VIP 特权

**兑换码**:
运营生成、只能使用一次的凭证，只通过赠送、合作或活动免费发放，不对外销售；兑换后为该正式账户产生一条词本权益。
_Avoid_: 优惠券、邀请码、售卖卡密

**试学**:
未取得词本权益时，付费词本中仍可学习的前若干个词。
_Avoid_: 预览、免费章节

**单题挑战**:
学习者把已作答的一道题分享给他人，对方在该词本当前 Active Release 中独立作答这道题；它不是 Training Session，不产生学习事实、XP 或积分。
_Avoid_: 练习、Training Session、邀请

**付费商品**:
在代码中注册、并在微信虚拟支付登记为道具的可购买项，分为词本买断、季度会员和年度会员三类；购买成功后为正式账户产生一条词本权益。
_Avoid_: 道具（微信侧叫法）、订阅、积分商品

**购买订单**:
正式账户购买一个付费商品的记录，状态只追加不覆盖，是付费对账与退款撤销权益的依据。
_Avoid_: 兑换记录、Point Redemption、Reward Grant
