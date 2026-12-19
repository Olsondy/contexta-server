# ADR 0073：为宣传短片登记一个按需启用的中文旁白音色

- 状态：已接受
- 日期：2026-10-17

## 背景

官网宣传短片（`contexta-site/promo`）需要中文解说。本地 TTS Provider 已经部署在 GPU 主机上，Qwen3-TTS 本身支持普通话，但 Provider 只登记了美式英语音色（[ADR 0062](0062-ship-american-english-audio-only-for-mvp.md)），合成语言也写死为英语。

宣传解说不进入词条、Revision 或 Release，也不经过业务端 Worker：调用方直接请求 Provider 的 `/v1/audio/speech`，自己保存音频。

## 决策

- 在 Qwen3 引擎下登记设计音色 `qwen-zh-cn-narrator-v1`（口音字段为 `mandarin`）。它和 MVP 音色 `qwen-en-us-magnetic-v1` 的做法相同：VoiceDesign 按中文描述生成参考音频，Base 按参考音频合成。参考音频念的是中文样本 `samples/short_zh.txt` 或 `samples/long_zh.txt`。
- 音色定义新增两个字段：`language` 表示模型合成和声音设计使用的语言，默认 English；`served_by_default` 为假的音色，只有 `TTS_VOICES` 显式列出时才会提供。中文旁白音色属于后一种，所以 `TTS_VOICES` 留空的现有安装不会提供它，启动时也不要求它的参考音频。
- Qwen 的生成长度上限按语言估算。普通话每个字所需的帧数大约是英语每个字母的三倍，沿用英语的系数会把正常的中文句子截断。
- 长文本切块同时识别中文的句末和句中标点。
- 业务端的 `contexta-tts-provider` Adapter 仍然只接受英文内容，管理端也不登记这个音色。ADR 0062 关于产品音频只交付美式英语的结论不变。

## 后果

- 提供中文旁白时，GPU 主机需要把它写进 `TTS_VOICES`（例如 `TTS_VOICES=qwen-en-us-magnetic-v1,qwen-zh-cn-narrator-v1`）。两个设计音色共用 Base 模型，显存占用不增加。
- 安装中文参考音频只会在 `voices.json` 中新增一条，不影响已经安装的音色及其版本号。参考音频选定后，按 ADR 0060 的后续决策随仓库保存。
- 以后如果产品音频也需要中文，需要另行决策；不能因为已经有这个音色，就把它接入业务端。
