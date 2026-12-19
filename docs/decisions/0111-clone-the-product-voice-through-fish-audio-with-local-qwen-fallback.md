# ADR 0111：用 Fish Audio 克隆定版音色作为主用语音服务，本地 Qwen 作为备用

- 状态：已接受（用户 2026-12-10 确认）
- 日期：2026-12-10
- 工单：[#261](https://github.com/Olsondy/contexta-server/issues/261)（接入 [#262](https://github.com/Olsondy/contexta-server/issues/262)、抽查脚本 [#263](https://github.com/Olsondy/contexta-server/issues/263)、首发音频替换 [#264](https://github.com/Olsondy/contexta-server/issues/264)）
- 关联：[ADR 0060](0060-use-designed-voice-references-and-serve-whole-passages.md)（定版参考音色）、[ADR 0068](0068-use-one-designed-local-voice-for-all-mvp-audio.md)（美式青年音）、[ADR 0077](0077-run-one-active-speech-service-with-per-accent-default-voices.md)（单一启用服务与默认音色）、[ADR 0085](0085-configure-speech-presets-and-reference-audio-voices.md)（语音接入预设）、[ADR 0086](0086-select-speech-execution-per-audio-job-and-separate-content-retries.md)（按任务选择执行服务）、[ADR 0099](0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md)（MP3 存储）

## 背景

首发 6 本词本（去重后 989 个词）的单词发音和阅读音频，都是用小米 MiMo `mimo-v2.5-tts-voiceclone` 克隆定版音色 `qwen-en-us-magnetic-v1` 生成的。2026-12-10 用本地 Whisper（faster-whisper `small.en`）听写回原文，并对照用户试听，结果如下：

- **MiMo 单词发音不可靠。** 一本 50 词词本里有 14 个被标出，用户试听确认大部分确实有问题：单词后面多出语气音或别的词（`learn` 拖到 6.9 秒），或读成别的词。只有 `member` 一条是误报。
- **问题主要是随机的。** 把这 15 个词原样重新生成一次，有 10 个变正常；`hunt` 三次都读错。
- **加标点没有用。** 把单词写成 `Table.` 再生成，50 个里有 18 个被标出。本地 Qwen 服务把单个单词写成一句话（`services/tts-provider/src/tts_provider/text.py`）的经验不适用于 MiMo。
- **阅读也会出同样的毛病。** 5 篇阅读里有 4 篇和原文一致，`table` 那篇在正文读完后又多出 13 秒：一句乱语，再加上重读末句。
- **Fish Audio 用同一段参考音频克隆，结果明显更好。** 同样 50 个词、每个生成 3 次，150 次里只有 4 次被标出：3 次是 `role` 被听成同音的 roll，1 次 `pay` 被听成 hey。单词中位时长 0.79 秒，最长 1.16 秒，没有多出的声音；`hunt` 三次都读对。5 篇阅读全部和原文一致，结尾都没有多出声音。用户试听后认为音色和 MiMo 版本听不出差别。

另外考察过的候选：

- **Fish 开源权重（S1-mini 等）**：许可为 CC-BY-NC-SA，只能非商业使用，排除。
- **Cloudflare Workers AI**：每天 10,000 Neurons 的免费额度，用 `aura-2-en` 约合 3,700 字符，首发音频要跑几百天；MeloTTS 已标记弃用。排除。
- **Google Cloud TTS**：每月有固定免费额度，但需要绑定计费账户。用的是 Google 的预置音色，音色不归自己；它的 AI/ML 使用限制禁止用输出替代 Google 模型，因此本地备用没法沿用同一个音色。不作为主用。
- **讯飞、腾讯云等国内服务**：用户已决定不长期依赖。

## 决策

### 1. 音色归自己，服务商可以替换

产品音色就是定版参考音频 `qwen-en-us-magnetic-v1`（SHA-256 `2c26be49…`，随仓库保存在 `services/tts-provider/voices/qwen3/`）。主用云服务只选支持用这段参考音频克隆的服务；本地 Qwen 用同一个音色作为备用。换服务商时不换音色，也不采用服务商的预置音色作为主用。

### 2. 新增 Fish Audio 语音接入预设

- 预设 `fish`，名称“Fish Audio”，Adapter `fish-audio-tts`，固定地址 `https://api.fish.audio`，凭证是 API Key（`Authorization: Bearer`）。
- **参考音频克隆**：参考音频及其原文随每次合成请求一起提交（`POST /v1/tts` 的 `references`，只能用 MessagePack 编码），不在 Fish 账户里创建持久音色，所以不需要音色准备流程。
- **直接使用**：填写 Fish 音色 ID，以 `reference_id` 调用（JSON 编码）。
- **型号**：代码预设列出 `s3-pro` 和 `s3-pro-free` 两个型号，运营在音色表单里二选一，不提供自由填写。音色版本冻结所选型号；换型号就是新建一个音色版本。这是对 ADR 0085“不增加型号选择”的窄修订：只有在代码里列了多个型号的预设才显示选择，其他预设不变。
- **音频格式**：直接请求 MP3（128 kbps）。Fish 返回的 WAV 文件头大小字段不规范，过不了现有的 WAV 校验；MP3 正好是 ADR 0099 规定的存储格式。
- **送入文本**：句子原样发送。单独一个英文单词（只含字母、连字符或撇号）发送时改成首字母大写并加句号，例如 `speech` 发成 `Speech.`；数据库里的原文和文本哈希不变（2026-12-11 修订，见下方补充）。
- **连接检查**：`GET /apikey/self`，不产生合成费用。
- **错误分类**：
  - 401/403 归为鉴权失败；
  - 402（没有 API 额度，或 Key 达到消费上限）不重试，提示检查额度或改用免费型号；
  - 400（包括音色 ID 不存在）不重试；
  - 429 和 5xx 可以重试。Fish 的 429 不带 `Retry-After`，按现有退避规则处理。
- **换一次 take**：Fish 不接受随机种子，同一文本每次生成结果都不同。Adapter 归入“换 take 会得到不同结果”的一类，替换同一音色的槽位才有意义。
- **即时克隆试听**：Fish 支持随请求提交参考音频，同步返回结果，因此和 MiMo 一样开放 ADR 0085 的“测试试听”。

### 3. 参考原文

- 参考原文是参考音频里说的那句话的文字，例如定版音色的 “The schedule was changed, so the laboratory tour starts at half past nine.”（已记录在 `services/tts-provider/voices/qwen3/voices.json`）。有了原文，克隆模型能把参考音频里的每个音对上字。
- 2026-12-10 实测：Fish 不带原文生成的 27 个词，读音全部正确，用户也听不出音色差别。但其他克隆服务往往要求原文，所以仍然作为通用能力加入，以后接入其他服务时复用。
- 原文保存在音色版本上，字段 `tts_voice_versions.reference_text`：可空，只允许出现在“参考音频克隆”音色上，最长 500 字符。改原文就新建音色版本，与型号一样。音频任务的执行快照 v3 在参考音频身份旁一并冻结原文，原文为可选字段，旧快照照常解析。
- 预设声明是否接收原文。接收原文的预设（首批只有 Fish）在音色表单中显示“参考原文”，并且必填；MiMo、Qwen 等不接收原文的预设不显示这个字段，也不保存原文。即时克隆试听同样使用表单里的原文。
- 数据库按 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 的做法：新字段和约束直接并入 `0005_tts.sql` 基线，不保留增量迁移脚本；已有数据的本地库、staging 和 production 用 ADR 0045 补充记录里的 DDL 原地补齐，迁移账本不变。

### 4. 暂时使用免费型号

- 由用户决定：首发 6 本先用 `s3-pro-free` 生成。官方把这个型号定位为测试和开发用途，“合理使用”限额没有公开具体数字；免费档生成的内容按 Fish 条款只限非商业使用。这些风险由用户知悉并接受。
- 有收益后改用 `s3-pro`：新建音色版本选择付费型号，再用替换模式重新生成已发布内容的音频。因为是同一段参考音频，替换前后音色一致。
- 免费型号如果在批量生成中途被限流、改名或下线，剩下的部分改用本地 Qwen 生成，音色相同。
- 实测 2026-12-10 免费型号的速度不稳定：上午约 3 秒一个单词，晚间约 40 秒一个单词。批量生成要按词本分批进行。

### 5. 首发 6 本的音频替换

- 在管理端新增 Fish 连接，连接检查通过后启用，替代 MiMo 成为当前服务，并设为美式默认音色。MiMo 连接保留，停用即可。
- 每本词本等另一个会话的文本质量检查定稿后，再用替换模式为最新版本重新生成单词发音和阅读音频，避免文本改完还要返工。题目音频仍按原计划上线后再生成。
- 历史任务、音频和已发布的 Release 按原样保留（ADR 0085、ADR 0086）。

### 6. 质量检查

- 不在音频任务里做自动检查和自动重新生成。Fish 的实测出错率已经很低，自动流程带来的收益小于它的改动成本。
- 每本词本生成完后，用本地 Whisper 抽查脚本跑一遍，只把标出来的条目交给人听。判定规则：
  - 单词音频出现多于一段的声音，或听写结果和目标词不一致，就标出来；同音词按词典读音判断。
  - 阅读按逐词比对原文，原文结束后还有声音，或者多出大段词，就标出来。
- 以后换到出错率高的服务，再单独决定是否把检查接入音频任务。到时检查要作为独立服务供 Worker 调用：Worker 不能依赖 Python。

## 对既有决策的影响

- ADR 0068 的音色选择（美式青年音及其参考音频）不变。“不使用云端语音服务”早已由 ADR 0085 和 ADR 0077 的云端接入取代，本决策只更换云端服务商。
- ADR 0085 增加 Fish 预设，并做两处窄修订：预设列出多个型号时，允许在其中选择；接收参考原文的预设在音色表单中显示“参考原文”字段（ADR 0085 原本就预留了“参考文本仅在所选 Adapter 要求时显示”）。
- ADR 0045 增加一条补充记录：`reference_text` 并入 `0005_tts.sql`，并给出已有环境原地补齐的 DDL。
- ADR 0077、ADR 0086 的单一启用服务、默认音色和按任务冻结的执行身份不变。

## 官方协议依据

- [Fish Audio 文本转语音](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech.md)：`references` 只能用 MessagePack 提交，`model` 由请求头指定，支持 `mp3` 格式。
- [Fish Audio 价格与限流](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits)：`s3-pro` 为每 100 万 UTF-8 字节 15 美元，`s3-pro-free` 为 0 美元且受合理使用限制；429 不带 `Retry-After`。
- [Fish Audio 错误码](https://docs.fish.audio/api-reference/errors.md)：401、402、429 的含义。
- [Fish Audio API Key 自查](https://docs.fish.audio/api-reference/endpoint/apikey/get-self-api-key.md)：用于连接检查。

以上协议事实来自官方文档和 2026-12-10 的实测，正式批量生成的速度和限额以实际运行为准。

## 补充（2026-12-11）：单词发音改写送入文本

原决定是送入文本一律原样发送。首发词本 托福·留学生活 替换单词发音时，`speech` 原样发送连续 5 次都把参考原文整句读了出来（约 3.4 秒），对照词 `table` 正常。同一参考音色下实测每种写法各 2 次：`Speech.` 和 `"speech"` 都读对，`speech.` 1 次读对、1 次可疑。本地 Qwen 此前也有同类问题，加标点后正常。

因此 Fish Adapter 把单独一个英文单词改成首字母大写加句号再发送，句子不变。改写只发生在发往 Fish 的请求里，存储的原文、`sourceTextHash` 和音频绑定都不受影响；用量统计按实际发送的文字计。其他服务商的送入文本不变。
