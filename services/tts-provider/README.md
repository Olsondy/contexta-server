# Contexta TTS Provider

可选的独立 Python 语音服务。符合环境的主机下载 `contexta-server` 后，只按本文件安装和启动即可；无需安装 pnpm、启动 Web/Worker 或连接 PostgreSQL。其他电脑运行业务端时无需安装本目录依赖。

服务接收本机或局域网调用方提交的纯文本与登记音色，返回一段完整的 MP3 或 PCM WAV 字节。服务主机不保存词条、业务任务、源文本、生成音频或下载地址；业务电脑负责排队、幂等、重试、保存文件以及 Revision/Release 关联。边界见 [ADR 0059](../../docs/decisions/0059-co-locate-stateless-local-tts-provider.md)，固定参考音色与长文本处理见 [ADR 0060](../../docs/decisions/0060-use-designed-voice-references-and-serve-whole-passages.md)，可切换引擎见 [ADR 0061](../../docs/decisions/0061-select-one-tts-engine-per-provider-process.md)，Kokoro 见 [ADR 0123](../../docs/decisions/0123-add-a-kokoro-engine-to-the-local-speech-provider.md)。

## 环境

- 所有引擎使用 Conda 和 Python 3.11。Qwen3-TTS 和 VoxCPM2 的安装流程使用 Windows x64 与 NVIDIA CUDA GPU；Kokoro 也可安装在 macOS 和 Linux 上使用 CPU。
- `.env` 的 `TTS_ENGINE` 选择当前引擎：`qwen3`（默认）、`voxcpm2` 或 `kokoro`。每个引擎使用独立的 Conda 环境。每次只运行一个引擎，三个引擎共用同一 HTTP 协议。
- Qwen3-TTS 同时启用预置音色与设计音色时两个模型常驻，显存约 10GB；VoxCPM2 官方参考显存约 8GB。建议预留至少 12GB 可用显存和 20GB 磁盘用于安装、下载与缓存。同时运行其他 GPU 应用会影响可用显存与速度。
- `TTS_DEVICE=auto` 为默认值，Kokoro 优先用 `cuda:0`，没有可用 CUDA 时用 CPU。GPU 主机可设 `TTS_DEVICE=cuda`，CUDA 不可用时以 `CUDA_UNAVAILABLE` 启动失败。设 `TTS_DEVICE=cpu` 可强制 Kokoro 使用 CPU。Qwen3-TTS 和 VoxCPM2 要求 CUDA，并拒绝 `cpu`。见 [ADR 0125](../../docs/decisions/0125-run-kokoro-on-cpu-across-platforms.md)。
- 模型在单独的子进程中逐个处理请求。Qwen3-TTS 和 VoxCPM2 使用 PyTorch 2.9.1 CUDA 12.8 与 Torchaudio 2.9.1。Qwen3-TTS 使用 qwen-tts 0.1.1；VoxCPM2 使用 VoxCPM 2.0.3、TorchCodec 0.9.0 和 `optimize=False`，不加载降噪模型。VoxCPM2 的完整依赖见 `requirements.lock.txt`。
- 音频编码优先使用配置的已有 FFmpeg，未配置时使用 `imageio-ffmpeg` 携带的编码器。参考音频只来自本机的声音设计，不接受上传。

官方参考：[Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS)、[VoxCPM](https://github.com/OpenBMB/VoxCPM)、[VoxCPM 运行问题](https://voxcpm.readthedocs.io/en/latest/faq.html)、[PyTorch](https://pytorch.org/get-started/previous-versions/)、[TorchCodec 兼容表](https://github.com/meta-pytorch/torchcodec#installing-torchcodec)。运行 smoke 不能证明英美口音、发音和音色稳定性正确。

## Windows 安装

在 Conda 可用的 PowerShell 中，从仓库根目录进入本目录，为默认的 Qwen3-TTS 引擎创建环境：

```powershell
cd services\tts-provider
conda create -n contexta-tts-qwen python=3.11 -y
conda activate contexta-tts-qwen
python -m pip install torch==2.9.1 torchaudio==2.9.1 --index-url https://download.pytorch.org/whl/cu128
# 安装本服务及 Qwen3-TTS 依赖，并自动注册 contexta-tts 系列命令
python -m pip install -e ".[qwen]"
python -m pip check
```

已有环境时跳过创建步骤。先安装 CUDA PyTorch，再安装本服务。不要修改业务端 pnpm 依赖，也不要复用其他 GPU 应用的 Conda 环境。VoxCPM2 引擎的环境见[使用 VoxCPM2 引擎](#使用-voxcpm2-引擎)。

`contexta-tts` 系列命令已在本目录 [pyproject.toml](pyproject.toml) 的 `[project.scripts]` 中定义，安装本服务时由 pip 自动注册到当前 Conda 环境，无需手动定义命令或设置别名：

| 命令 | 用途 |
| --- | --- |
| `contexta-tts-download` | 从 ModelScope 下载并校验模型 |
| `contexta-tts-design-voice` | 用声音设计生成候选参考音频，并把选定的一段安装为登记音色 |
| `contexta-tts-preview` | 在对应的 Conda 环境中试听 Qwen 预置音色或 Kokoro 音色 |
| `contexta-tts-doctor` | 检查推理设备、模型目录、音色和 FFmpeg 配置 |
| `contexta-tts` | 启动 HTTP 服务 |

使用这些命令前需激活所用引擎的 Conda 环境。下载和启动也可使用等价的模块调用方式：

```powershell
python -m tts_provider.download
python -m tts_provider.cli
```

### ModelScope 下载与权重位置

Qwen3-TTS 的模型放在同一个根目录下，每个 ModelScope 仓库一个文件夹：

| 文件夹 | 用途 | 下载名 |
| --- | --- | --- |
| `Qwen3-TTS-12Hz-1.7B-CustomVoice` | 预置音色（美音 Aiden），运行时加载 | `qwen3-custom-voice` |
| `Qwen3-TTS-12Hz-1.7B-Base` | 按参考音频合成设计音色，运行时加载 | `qwen3-base` |
| `Qwen3-TTS-12Hz-1.7B-VoiceDesign` | 只在设计参考音色时使用，运行时不加载 | `qwen3-voice-design` |

不带参数时下载当前引擎用到的全部模型；用 `--model` 只下载其中一个：

```powershell
contexta-tts-download
contexta-tts-download --model qwen3-base
```

默认根目录是用户目录下的 `.cache/contexta-tts/models/Qwen3-TTS`，位于仓库外。自定义目录时，在本服务 `.env` 中设置 `TTS_QWEN_MODEL_ROOT_DIR`（首次创建方式见[凭据与启动](#凭据与启动)），例如：

```dotenv
TTS_QWEN_MODEL_ROOT_DIR=D:/models/Qwen3-TTS
```

下载命令和服务加载均读取该配置，进程环境变量优先于 `.env`。下载不要求先生成接口密钥；服务启动仍要求有效密钥。

建议使用仓库外的绝对路径。相对路径以本服务目录为基准，和启动终端的当前目录无关。权重、下载暂存与缓存均放在目标目录或其相邻目录。下载中断后，再次执行同一命令续传；已有权重会校验并复用，不覆盖。

清单保存来源、请求 revision、逐文件哈希和内容摘要。默认 `master` 是浮动下载入口，不能当作不可变模型版本；服务以实际文件 SHA-256 标识版本。指定发布 revision 时用 `--revision <revision>`。

已经用 ModelScope 自行下载过的，把文件夹按上表命名放到根目录下，再加 `--adopt` 登记现有文件，不会重新下载：

```powershell
contexta-tts-download --model qwen3-custom-voice --adopt
```

`--adopt` 以当前文件为准生成清单，之后每次启动都按它校验；只对自己确认完整的下载使用。

### 参考音色

设计音色必须有一段固定的参考音频，服务才会启动。参考音频用声音设计在本机合成，不对应任何真人；之后每次合成都引用它，保证同一音色在所有文本上一致。预置音色不需要参考音频。

Qwen3-TTS 和 VoxCPM2 的英语音色均为美音。这些模型即使用声音设计得到英式腔调，单词仍按美式读法发音，不能用于单词英式发音，因此不登记英音音色，见 [ADR 0062](../../docs/decisions/0062-ship-american-english-audio-only-for-mvp.md)。

Qwen3-TTS 登记了两个美音音色：

| 音色 ID | 来源 | 用途 |
| --- | --- | --- |
| `qwen-en-us-magnetic-v1` | 自己设计的低沉、带气泡音的男声；VoiceDesign 生成参考音频，Base 按它合成 | MVP 全部音频使用的音色，管理端显示为“美式青年音” |
| `qwen-en-us-aiden-v1` | CustomVoice 预置音色 Aiden，不需要参考音频 | 备用 |

选定过程、对比结果和已知局限见 [ADR 0068](../../docs/decisions/0068-use-one-designed-local-voice-for-all-mvp-audio.md)。

**当前参考音频。** 由 `voices.py` 中该音色的中文描述、短文本（`--sample short`）和种子 5 生成，版本号 `2c26be494e8453ce`（响应头 `X-Voice-Version` 与 `/health/ready` 返回同一个值）。它就是产品的声音：重新 `generate` 不保证得到同一个声音，所以选定的文件随仓库保存，不要改动或重新生成后覆盖。

#### 复用已选定的参考音色

[voices/qwen3/](voices/qwen3/) 保存已选定的 `qwen-en-us-magnetic-v1`。`voices.json` 记录文本与 SHA-256，`qwen-en-us-magnetic-v1.wav` 是 Base 推理读取的参考音频；另保留选中候选 `qwen-en-us-magnetic-v1-short-seed5.wav` 及其 `.txt`，两个 WAV 内容相同。

在 `.env` 配置即可直接复用，无需重新生成或安装参考音频：

```dotenv
TTS_VOICE_DIR=voices/qwen3
```

相对路径以本服务目录为基准，与启动终端的当前目录无关。模型仍从 `TTS_QWEN_MODEL_ROOT_DIR` 指定的外部目录加载；参考清单及音频摘要继续在启动时校验。此目录是定版资源，重新设计和安装使用外部 `TTS_VOICE_DIR`，选定并核对后再更新仓库。候选与试听批次目录被 Git 忽略，只有明确选定的两个 WAV 放行。分发约定见 [ADR 0060 的后续决策](../../docs/decisions/0060-use-designed-voice-references-and-serve-whole-passages.md#后续决策定版参考音色随仓库分发2026-10-14)。

#### 自行设计并安装参考音色

重新设计或更换参考音频（需要已下载 `qwen3-voice-design` 与 `qwen3-base` 两个模型）：

```powershell
contexta-tts-design-voice generate --voice qwen-en-us-magnetic-v1 --sample short
contexta-tts-design-voice install --voice qwen-en-us-magnetic-v1 --source <选中的候选.wav>
```

候选保存在参考音色目录下的 `candidates/`，默认是用户目录下的 `.cache/contexta-tts/voices`，可用 `.env` 的 `TTS_VOICE_DIR` 或 `--output-dir` 调整。候选文件名带有所念的样本（`-long-`、`-short-` 或 `-homograph-`）和种子，旁边的同名 `.txt` 记录它实际念的文字；用 `--description "..."` 改写描述，用 `--seeds` 换一批，用 `--output-dir` 分开存放以免同名覆盖。种子不是音色的编号：同一描述和种子，换一段文本就是另一个声音，所以挑中的是那个候选文件本身。候选由 VoiceDesign 生成，它读得对不代表安装后 Base 也读得对，读音要在安装并启动服务后用试听脚本确认。

安装会把音频复制为 `<音色ID>.wav` 并在 `voices.json` 记录文本与 SHA-256。文本取自候选旁边的 `.txt`，所以之后修改样本文件不会让已有候选装错文字；没有这个文件的旧候选需要重新生成，或用 `--transcript-file` 指定一个写有其原文的文件。不要手工替换这些文件；需要更换时重新执行 `install` 并重启服务。更换参考音频等于更换音色：响应里的 `X-Voice-Version` 会改变，已经生成的音频不会改变，同一词本内不应混用两个版本。

#### 中文旁白音色（宣传用）

`qwen-zh-cn-narrator-v1` 是给官网宣传短片配中文解说用的普通话女声，不用于词条音频，业务端也不登记它，见 [ADR 0073](../../docs/decisions/0073-register-an-opt-in-mandarin-narration-voice-for-promotion.md)。做法和 `qwen-en-us-magnetic-v1` 相同：VoiceDesign 生成参考音频，Base 按参考音频合成。参考音频念中文样本 [samples/short_zh.txt](src/tts_provider/samples/short_zh.txt) 或 [samples/long_zh.txt](src/tts_provider/samples/long_zh.txt)。

它只在 `TTS_VOICES` 显式列出时才提供，`TTS_VOICES` 留空时不会加载它，也不要求它的参考音频，所以更新代码后，现有安装照常启动。安装中文参考音频只会在 `voices.json` 里新增一条，已经安装的音色和它的版本号不变。

```powershell
conda activate contexta-tts-qwen
# 1. 生成候选（需要 qwen3-voice-design 模型）；短样本先试，觉得不稳再试 --sample long
contexta-tts-design-voice generate --voice qwen-zh-cn-narrator-v1 --sample short
# 2. 试听上一步打印的 Candidate 文件（在 TTS_VOICE_DIR 下的 candidates\），选一个安装
contexta-tts-design-voice install --voice qwen-zh-cn-narrator-v1 --source <选中的候选.wav>
```

然后在 `.env` 中同时列出两个音色，并重启服务：

```dotenv
TTS_VOICES=qwen-en-us-magnetic-v1,qwen-zh-cn-narrator-v1
```

两个设计音色共用 Base 模型，显存占用不增加。声音不满意时，用 `--description "..."` 改写描述（中文，不要写人名），或用 `--seeds` 换一批。试听脚本 `scripts/audition.py` 的内置样本只有英文，测试中文时用 `--voice qwen-zh-cn-narrator-v1 --text "..."`。

**只启用部分音色。** `.env` 的 `TTS_VOICES` 用逗号列出本次要提供的音色，留空表示全部。Aiden 走 CustomVoice，设计音色走 Base，两个都启用时两个模型常驻，显存约 10GB；只启用一个时只加载对应的模型：

```dotenv
TTS_VOICES=qwen-en-us-magnetic-v1
```

未启用的音色不出现在 `GET /v1/voices` 中，请求它返回 422。业务端把两个音色登记为两个语音服务，停用其中一个不影响另一个的连接检查。

### 使用 VoxCPM2 引擎

VoxCPM2 使用自己的 Conda 环境和锁定依赖：

```powershell
conda create -n contexta-tts python=3.11 -y
conda activate contexta-tts
python -m pip install torch==2.9.1 torchaudio==2.9.1 --index-url https://download.pytorch.org/whl/cu128
python -m pip install -r requirements.lock.txt
python -m pip install -e . --no-deps
python -m pip check
```

在 `.env` 中设置 `TTS_ENGINE=voxcpm2`，然后通过 [ModelScope OpenBMB/VoxCPM2](https://modelscope.cn/models/OpenBMB/VoxCPM2) 下载模型：

```powershell
contexta-tts-download
```

默认保存到用户目录下的 `.cache/contexta-tts/models/VoxCPM2`。自定义目录时在 `.env` 中设置 `TTS_VOXCPM_MODEL_DIR`，例如：

```dotenv
TTS_VOXCPM_MODEL_DIR=D:/models/VoxCPM2
```

也可以只指定本次下载位置：

```powershell
contexta-tts-download --model voxcpm2 --model-dir D:\models\VoxCPM2
```

目录优先级为：下载命令的 `--model-dir` → 进程环境变量 `TTS_VOXCPM_MODEL_DIR` → 本服务 `.env` 的 `TTS_VOXCPM_MODEL_DIR` → 用户目录下 `.cache/contexta-tts/models/VoxCPM2`。命令参数只改变该次下载位置；使用参数后，启动前也要将 `.env` 的 `TTS_VOXCPM_MODEL_DIR` 设置为同一路径。

VoxCPM2 登记一个美音设计音色 `en-us-neutral-v1`。为它生成一组候选（默认 5 个随机种子）：

```powershell
contexta-tts-design-voice generate --voice en-us-neutral-v1
```

参考音频念的是长文本 [samples/long_en.txt](src/tts_provider/samples/long_en.txt)：较长的参考比单句更能稳住音色和语速，代价是每次合成都要带着它一起计算。逐个试听，重点确认口音正确、没有杂音或吞字、语速平稳、结尾没有拖音。都不满意时用 `--seeds 6 7 8 9 10` 换一批，或用 `--description "..."` 改写声音描述（英文，不要写人名）。选定后安装，安装规则与上文相同：

```powershell
contexta-tts-design-voice install --voice en-us-neutral-v1 --source <选中的候选.wav>
```

### 使用 Kokoro 引擎

从仓库根目录进入 `services/tts-provider`，在 Conda 可用的终端中创建独立环境。准备阶段需要联网下载依赖和模型，安装完成后可离线启动和合成。

#### Windows x64 与 NVIDIA GPU

```powershell
conda create -n contexta-tts-kokoro python=3.11 -y
conda activate contexta-tts-kokoro
python -m pip install torch==2.9.1 --index-url https://download.pytorch.org/whl/cu128
python -m pip install -e ".[kokoro]"
python -m pip install https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl
python -m pip check
```

#### macOS 与 Linux CPU

Intel 和 Apple 芯片的 Mac 使用同一组命令。依赖组按平台选择 PyTorch，Intel Mac 使用 2.2.2 和 NumPy 1.26，其他平台使用 PyTorch 2.9.1。Linux 步骤先安装 PyTorch 的 CPU wheel。

```bash
conda create -n contexta-tts-kokoro python=3.11 -y
conda activate contexta-tts-kokoro
if [ "$(uname -s)" = Linux ]; then
    python -m pip install torch==2.9.1 --index-url https://download.pytorch.org/whl/cpu
fi
python -m pip install -e '.[kokoro]'
python -m pip install https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl
python -m pip check
```

Intel Mac 实测安装时，ModelScope 的间接依赖 `cryptography` 从源码构建。这一步使用了本机的 Rust 和系统编译工具。

#### 下载、启动与试听

按[凭据与启动](#凭据与启动)准备 `.env` 和密钥。设置 `TTS_ENGINE=kokoro`，清空 `TTS_VOICES` 可同时提供下列音色。Windows GPU 主机需要在 CUDA 故障时停止服务，可设 `TTS_DEVICE=cuda`。

| 音色 ID | Kokoro 音色 | 用途 |
| --- | --- | --- |
| `kokoro-en-us-magnetic-v1` | 产品的美式参考音色离线转换 | 美式男声，单词和阅读 |
| `kokoro-en-gb-emma-v1` | `bf_emma` | 英式女声，单词 |

从 [ModelScope](https://modelscope.cn/models/hexgrad/Kokoro-82M) 下载 Kokoro-82M 的 `config.json`、`kokoro-v1_0.pth` 和 `voices/bf_emma.pt`。默认目录为 `~/.cache/contexta-tts/models/Kokoro-82M`，可用 `TTS_KOKORO_MODEL_DIR` 改为外部目录。已有这三个文件时可运行 `contexta-tts-download --model kokoro --adopt` 登记。启动时根据 `provider-model.json` 校验这三个文件的 SHA-256。

美音直接加载随仓库分发的 [音色包](voices/kokoro/kokoro-en-us-magnetic-v1.pt)。启动时按 [音色清单](voices/kokoro/voices.json) 校验文件 SHA-256，再检查张量形状与类型。清单记录合成参考音频及离线转换工具的来源、版本和许可证。运行只需仓库中已有的音色包。

```text
contexta-tts-download --model kokoro
contexta-tts-doctor
```

Windows 用 `scripts\start.ps1`，macOS 和 Linux 用 `./scripts/start.sh`。服务就绪后，在管理端使用「本地语音服务」预设登记上表的两个供应商音色 ID，执行连接检查，再按需选择「口音音色」。服务地址支持 `local` 与 `test` 环境。离线对比可在服务停止后运行：

```powershell
contexta-tts-preview --engine kokoro --sample long --take 0
contexta-tts-preview --engine kokoro --text-file word.txt --take 1
```

`word.txt` 写一个无句末标点的英语单词。服务把单词放进引导句，按音素时长切出原速发音，保留 50 ms 前置和 100 ms 后置静音。Worker 生成单词发音时，可以在 `phonetic` 字段附上词卡该口音的 IPA。服务比较主重音和音素，忽略弱元音、次重音和美音闪音等记法差别。主重音或音素有实质差异时使用词卡音标，其余情况沿用 Kokoro 默认读法。省略 `phonetic` 时也用默认读法，例如词条还没有内容。Kokoro 合成阅读或语境时忽略此字段。

阅读按换行分段。首行没有句末标点时按标题处理，与正文开头同组。各段优先按句子分组，超长时依次拆到分句和词，每组最多 510 个音素。组间留 0.12 秒、段间留 0.4 秒。美音的基础语速系数为 0.955，Emma 为 1.0。

Kokoro 阅读在转成音素前改写要朗读的文本：

- `1:00` 到 `12:00` 的整点读作 `N o'clock`。后接 `AM`、`p.m.` 等写法时读作 `N a.m.` 或 `N p.m.`。
- 紧挨两个数字的短破折号（`–`）读作 `to`，例如 `30–45`。
- `LED` 和 `LEDs` 逐个字母读。要增加另一项，把大写的单数写法加入 [`SPELLED_INITIALISMS`](src/tts_provider/kokoro_spoken_text.py)，并用现有阅读测试核对单数与复数。
- 单词内部的弯撇号 `’` 转成直撇号，例如 `Didn’t`。

改写只用于朗读，词卡内容保持原样。阅读改写规则计入音色版本。

| `take % 4` | 单词引导句 | 阅读分组目标（音素） | 阅读语速倍率 |
| --- | --- | --- | --- |
| 0 | Now, please repeat after me: | 250 | 1.0 |
| 1 | Listen carefully. | 235 | 0.985 |
| 2 | The next word is: | 265 | 1.015 |
| 3 | Here is the word, | 250 | 0.97 |

Kokoro 忽略 `TTS_SEED` 和 `TTS_CHUNK_CHARACTERS`。相同文本、音标、音色版本和 `take` 在同一主机、运行环境和设备上可复现。音色文件、音标转换和比较规则、引导句、语速及裁剪留白参数都计入音色版本。设备和 PyTorch 版本不计入音色版本，不同设备或 PyTorch 版本的音频字节可能不同。Kokoro 只支持英语。无法转换的词卡音标返回 `INVALID_PHONETIC`，无法朗读的文本返回 `INVALID_REQUEST`，不可拆分的片段超过模型上限时返回 `AUDIO_GENERATION_LIMIT`。转换后的美音接近产品参考音色，重音、自然度与口音仍需人工抽听。Whisper 可核对听到的词。

#### Intel Mac CPU 实测

2026-12-30 在 macOS 12.7.6、Intel Core i7-6820HQ（4 核、2.70 GHz、16 GiB RAM）实测。Python 3.11.13、PyTorch 2.2.2 和 NumPy 1.26.4 安装后通过 `pip check`。`TTS_DEVICE=auto` 选中 CPU，两种音色同时预热，从运行 Bash 启动脚本到首次 HTTP 就绪用时 19.60 秒。

Conda 环境占用 1.41 GiB，默认目录下的模型占用 321 MiB，合计 1.72 GiB（按目录实际磁盘占用计，未计全局安装缓存）。推理子进程在启动和合成期间按约 100 ms 间隔采样，峰值 RSS 为 1.72 GiB。

| HTTP MP3 样本 | 字符 | 请求耗时 | 音频时长 |
| --- | ---: | ---: | ---: |
| 单词，美音 | 7 | 4.17 秒 | 1.21 秒 |
| 单词，英音 | 7 | 2.93 秒 | 1.28 秒 |
| 阅读，美音 | 737 | 36.49 秒 | 43.12 秒 |
| 阅读，英音 | 736 | 34.75 秒 | 43.99 秒 |
| 阅读，美音 | 728 | 33.91 秒 | 42.94 秒 |
| 上限阅读，美音 | 2,000 | 84.82 秒 | 122.43 秒 |

样本来自原创英文短文和单词，逐个请求，耗时包含 HTTP 和编码。2,000 字符样本在 240 秒推理期限内完成。Windows CUDA 主机（RTX 4070 Ti SUPER）也已核对：`auto` 选中 `cuda:0`，音色版本与加入 CPU 支持前相同，两个单词和一篇阅读（`take` 0 与 1）的 WAV 逐字节一致。Apple 芯片 Mac 和 Linux CPU 尚待实机验证。

### 切换引擎

切换引擎就是停掉当前服务，把 `.env` 的 `TTS_ENGINE` 改为另一个引擎，再在它的环境里运行 `contexta-tts-doctor` 和 `contexta-tts`。也可以不改 `.env`，用启动脚本临时指定：

```powershell
scripts\start.ps1 -Engine voxcpm2
```

```bash
./scripts/start.sh --engine voxcpm2
```

两个脚本都按命令行参数、进程环境变量 `TTS_ENGINE`、`.env`、默认值 `qwen3` 的顺序选择引擎。默认 Conda 环境为 `contexta-tts-qwen`（qwen3）、`contexta-tts`（voxcpm2）、`contexta-tts-kokoro`（kokoro）。自定义环境名时必须传给脚本，PowerShell 用 `-EnvironmentName <环境名>`，Bash 用 `--environment-name <环境名>`。

如果 `.env` 的 `TTS_VOICES` 列出了原引擎的音色，临时切换时也要设置进程变量 `TTS_VOICES`，传入新引擎的音色 ID 或空字符串。否则服务会拒绝启动。为 Qwen3-TTS 或 VoxCPM2 提供设计音色时，也要指向对应的 `TTS_VOICE_DIR`。

### 复用已有 FFmpeg

如需使用已安装的 FFmpeg，在本服务 `.env` 配置**可执行文件完整路径**，例如：

```dotenv
IMAGEIO_FFMPEG_EXE=D:/Tools/ffmpeg/bin/ffmpeg.exe
```

将示例替换为实际安装路径，不能只填写安装目录。该配置用于 MP3 编码，`contexta-tts-doctor` 显示实际选择的文件。无需将 FFmpeg 加入系统 PATH；未配置时使用随 Python 依赖安装的编码器。修改后重启服务。

### 凭据与启动

首次安装时创建本地配置及随机服务密钥，不打印密钥；已有 `.env` 时跳过此步骤，直接修改路径配置：

```powershell
Copy-Item .env.example .env
python -c "from pathlib import Path; import secrets; p=Path('.env'); p.write_text(p.read_text().replace('replace-with-a-random-key-of-at-least-32-characters', secrets.token_urlsafe(48)))"
```

macOS 和 Linux 使用 `cp .env.example .env`，再执行上面同一条 `python -c` 命令。

按需在 `.env` 设置模型目录、参考音色目录与已有 FFmpeg，然后下载模型、准备对应引擎的音色并启动：

```powershell
contexta-tts-download
contexta-tts-doctor
contexta-tts
```

`contexta-tts-doctor` 显示实际推理设备，CUDA 可用时也显示 GPU 型号与显存。推理设备不可用、模型或音色检查失败时以非零状态退出。

启动脚本会先打印所选 Conda 环境与引擎，随后实时输出服务日志。加载模型时显示 `loading model`，模型加载与预热完成后显示 `model ready`、实际推理设备和 Uvicorn 监听地址。每次合成结束记录请求编号、字数与耗时。模型库的进度条、HTTP access log、正文和密钥不输出。加载期间没有模型进度条属于正常现象；如果连启动提示或 Uvicorn 启动日志都没有，应检查启动命令与 Conda 环境。

`.env` 被 Git 忽略。将其中的密钥通过受控方式配置到业务调用方；不要写进 URL、仓库或普通日志。占位密钥和不足 32 字符的密钥不能启动。

默认只监听 `127.0.0.1:8808`。首次验证完成后再将 `TTS_HOST` 改为 GPU 主机的固定内网 IP（推荐），或 `0.0.0.0`，并在 Windows 防火墙限制来源。不要配置公网端口映射；受信局域网之外必须加 TLS 或 VPN。

管理员 PowerShell 中设置防火墙，替换业务电脑 IP：

```powershell
New-NetFirewallRule -DisplayName 'Contexta TTS from business computer' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8808 -RemoteAddress '<业务电脑IP>' -Profile Private
```

检查并移除冲突的宽泛 Python 入站允许规则，否则单条限定来源规则不能保证其他主机被阻止。网络应为 Private，且 IP 地址固定或 DHCP 保留。Windows 任务计划程序可使用 `powershell.exe -NoProfile -WindowStyle Hidden -File "<本目录>\scripts\start.ps1"`，配置失败重启、禁用闲置停止并避免 GPU 主机休眠；任务账户必须能访问其 Conda 环境和 `.env`，后台任务的 PATH 应包含 Conda。

前台服务用 `Ctrl+C` 停止。后台运行时，可用 `Get-NetTCPConnection -LocalPort 8808 -State Listen` 确认 `OwningProcess`，再执行 `taskkill /PID <确认后的服务PID> /T /F` 停止整棵进程树并释放 GPU；该操作会中止当前请求。修改 `.env` 后需要重启服务。

### 通过 SSH 使用 GPU 主机

在 GPU 主机上保持 `TTS_HOST=127.0.0.1` 和 `TTS_PORT=8808`，业务电脑通过 SSH 转发本地空闲端口。将占位符替换为可登录的 SSH 用户和主机：

```bash
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:18808:127.0.0.1:8808 <ssh-user>@<gpu-host>
```

保持 SSH 会话打开，在业务电脑的管理端登记 `http://127.0.0.1:18808`，凭证填写 GPU 主机的 `TTS_API_KEY`。语音服务端口只在 GPU 主机的回环地址监听。

## 内部 HTTP 协议

这些接口是业务端 Worker 通过 `contexta-tts-provider` Adapter 调用的内部 Provider 协议。在管理端登记语音服务时选择「本地语音服务」预设，填入实际监听或转发的地址（如 `http://127.0.0.1:8808`）、`.env` 的 `TTS_API_KEY` 和下文的供应商音色 ID。该服务仅用于 `local` 和 `test` 环境。

所有接口（含健康检查）使用 `Authorization: Bearer <TTS_API_KEY>`。禁止 query string。可附加 UUID 格式 `X-Request-Id`；不合法或未提供时由服务生成。服务不对相同请求编号做持久化去重，调用方负责幂等。

| 方法与路径 | 返回 |
| --- | --- |
| `GET /health/live` | 进程存活 |
| `GET /health/ready` | 模型预热完成、模型内容摘要、音色版本、采样率、`device`（`cpu` 或 `cuda:0`）和 busy；重载中为 503 |
| `GET /v1/voices` | 音色 ID、口音目标、版本及 `qualityStatus: unverified` |
| `POST /v1/audio/speech` | 整段文本对应的一段 MP3 或 PCM 16-bit 单声道 WAV 字节 |

请求示例：

```json
{
  "text": "consist",
  "voice": "kokoro-en-us-magnetic-v1",
  "phonetic": "/kənˈsɪst/",
  "format": "mp3",
  "take": 0
}
```

音色 ID 以 `GET /v1/voices` 的返回为准。`format` 可选 `mp3`（默认）或 `wav`。`take` 表示该文本与音色的第几次生成，首次为 0。Qwen3-TTS 和 VoxCPM2 使用 `TTS_SEED + take` 作为随机种子。Kokoro 根据 [take 配置](#使用-kokoro-引擎)选择引导句或阅读设置。`phonetic` 可选，Kokoro 仅用于孤立单词。Qwen3-TTS 和 VoxCPM2 会忽略它，并把括号转成逗号停顿，按普通旁白朗读其中的内容。请求只允许上例中的字段。

成功响应包含 `Content-Type`、`X-Request-Id`、`X-Model-Version`、`X-Voice-Version`（设计音色使用参考音频摘要，Qwen 预置音色使用 `preset` 或附加指令摘要，Kokoro 使用模型与合成设置摘要）、`X-Audio-Duration-Ms`、`X-Audio-Sample-Rate` 和 `Cache-Control: no-store`。WAV 使用模型采样率，以响应头为准（VoxCPM2 为 48kHz）；MP3 以 128kbps 编码，通过管道转换，不写临时音频。

错误为 `{ code, message, requestId }`，不回显文本、密钥或 Provider 异常正文：

| 状态 | 常见 code | 调用方处理 |
| --- | --- | --- |
| 401 | `UNAUTHORIZED` | 修正凭据 |
| 400 / 413 / 422 | `QUERY_NOT_ALLOWED` / `REQUEST_TOO_LARGE` / `INVALID_REQUEST` / `TEXT_TOO_LONG` | 修正请求，不自动重试 |
| 422 | `INVALID_PHONETIC` | 检查该口音的词卡音标，修正后可发起替换 |
| 429 | `PROVIDER_BUSY` | 按 `Retry-After: 5` 与退避重试 |
| 503 | `MODEL_NOT_READY` / `MODEL_PROCESS_EXITED` / `VOICE_REFERENCE_MISSING` | 等待 readiness 后重试；参考音色缺失需先安装 |
| 504 | `INFERENCE_TIMEOUT` | 原推理进程已终止，等待重载；必要时切短文本 |
| 502 | `SYNTHESIS_FAILED` / `GPU_OUT_OF_MEMORY` / `AUDIO_GENERATION_LIMIT` / `AUDIO_DURATION_INVALID` / `AUDIO_SIZE_INVALID` | 记录业务端失败；检查环境或文本后有限重试 |

默认实际请求体最多 16KiB、正文最多 2,000 字符、输出最多 200 秒和 10MiB。文本中的换行是段落边界。Qwen3-TTS 和 VoxCPM2 分别合成标题与各段，段间停顿 0.6 秒，组间停顿 0.25 秒。Kokoro 的切分与停顿见[引擎说明](#使用-kokoro-引擎)。调用方始终得到一段完整音频；超过上限的文本整体拒绝，不返回截断音频。上限可在 `.env` 调到 6,000 字符与 600 秒，但业务端单次调用期限为 280 秒，调高前先按本机实测合成速度确认能在期限内完成。语音服务无持久化队列；并发由调用方统一控制为 1，忙碌或重载时业务端 Adapter 会在调用期限内等待。

### 语速或语气在中途变化

Qwen3-TTS 和 VoxCPM2 独立合成各段，拼接处的语速和语气可能不连贯。可在 `.env` 调整分组和采样参数后重启服务。

- `TTS_CHUNK_CHARACTERS`（默认 280，范围 80–900）：每段的最大字符数。调大后一篇阅读被切成更少的段，拼接处更少；过大时单段过长，模型更容易在段内跑偏或触发生成上限。
- `TTS_QWEN_TEMPERATURE`（默认不设置，沿用模型的 0.9）：Qwen3-TTS 的采样温度。调低（如 0.6–0.7）语速和语调更平稳，但会更平淡。只对 Qwen3-TTS 生效。

- `TTS_SEED`（默认 42）：每段合成前使用的随机种子。相同的文本、音色和种子总是得到相同的音频，所以某一句读得不好时重试不会变好；换一个种子可以判断问题是这一次采样的偶然结果，还是这个音色稳定的倾向。

给预置音色加一条语速指令也有帮助，例如 `Speak at a steady, moderate pace.`。这些调整都会改变输出，批量生成开始后不要再改。

默认推理截止时间 240 秒，模型启动/重载上限 300 秒。模型进程的输出被屏蔽，故障时服务日志只记录错误码与异常类型（`worker error code=... detail=...`）。超时或模型错误会终止并重载子进程，期间 readiness 为 false；重载失败需人工重启。断连不提前释放运行槽位；正常结果被丢弃，重试可能重复计算。进程重启不恢复任何业务任务。

## 已知问题

以下结论来自 2026-10-13 至 10-14 的实机试听，样本为二十多个单词和十余个句子、每项合成一次，并逐项对照词典复核。它们说明了大致水平，不是质量保证。完整的对比见 [ADR 0068](../../docs/decisions/0068-use-one-designed-local-voice-for-all-mvp-audio.md)。

### 上下文越少越容易读错

模型靠上下文决定读法，这是所有测过的来源共有的限制，包括付费的云端音色。

- **孤立的单词。** Aiden 把 `thank` 读成 tank，`think`、`thank.`、`think.` 丢失词尾辅音；写成 `Thank.` 后读对。服务因此把只含一个单词的段落自动写成首字母大写并加句号的一句话。设计音色（Base 带参考音频合成）的 24 个单词全部读对，包括这两个词。
- **句首且没有前文的短句。** `Wind the clock before the wind picks up.` 单独合成时，所有来源都把句首的动词读错；同一句放在一段话的末尾时，有的来源能读对。

### 同形异音词

`live`、`lead`、`wind`、`tear`、`close`、`record`、`present`、`read` 这类词的读法取决于词义。

- 孤立时只有一种读法，不一定是词条想要的那一个（`polish` 被读成 POH-lish）。
- 在句子里多数读对。设计音色在测过的句子里把 `live`（现场，/laɪv/）和段落末尾的 `wind`（上发条）读错。
- 这类误读是稳定的，换 `take` 修不了：`live` 那一句的五个 `take` 全部读错。
- 没有自动的解决办法。审核时听到读错，只能保留现状、让这一条不带音频发布，或对这一条改选其他音色或语音服务。

### 换一个 `take` 能修什么

对 Qwen3-TTS 和 VoxCPM2，`take` 会改变随机结果。偶然的失误有机会修好；由输入形式或模型倾向引起的误读修不好，见上两节。

### 参考音频不影响读音

参考音频念的是哪段文本，不改变合成结果的读音：用短文本和用同形异音词那段生成的两个参考音频，在同一组句子上错的是同一个词。参考音频只决定音色，按听感挑选即可。

### 速度

设计音色的合成耗时约为音频时长的 1.4–1.8 倍：一篇 645 字符的词卡阅读约 40 秒，合成约 55–67 秒。业务端单次调用期限为 280 秒，能容纳念出来约两分半钟的文本。

## 离线音色试听

试听入口为 [preview.py](src/tts_provider/preview.py)，用于人工比较发音、语速、断句和分段衔接。Kokoro 用法见[引擎说明](#使用-kokoro-引擎)。Qwen 试听加载 Aiden 所用的 CustomVoice 模型，直接输出试听文件。设计音色可通过运行中的服务试听。在 Qwen3-TTS 环境中执行：

```powershell
conda activate contexta-tts-qwen
python -m pip install -e . --no-deps
# 默认使用长文本
contexta-tts-preview --engine qwen3 --sample long
# 使用 samples/short_en.txt 短文本
contexta-tts-preview --engine qwen3 --sample short
```

短文本维护在 [samples/short_en.txt](src/tts_provider/samples/short_en.txt)，长文本维护在 [samples/long_en.txt](src/tts_provider/samples/long_en.txt)，两个文件都随 Python 包安装。短文本用于快速试听，长文本用于检查段落与语速；两者都可以用于参考音色设计。另有 [samples/homograph_en.txt](src/tts_provider/samples/homograph_en.txt)（`--sample homograph`）：record、present、read、wind 各出现两次且读音不同，用来听一个音色在句子里能否把它们分清，也可以作为中等长度的参考文本。[voices.py](src/tts_provider/voices.py) 只登记音色，不再保存任何文本。带指令的预置音色，其指令直接读取音色定义，不在试听脚本中维护副本。也可使用等价入口 `python -m tts_provider.preview`。

Qwen 试听复用 `.env` 的 `TTS_QWEN_MODEL_ROOT_DIR`、`TTS_SEED`、`TTS_QWEN_TEMPERATURE`、`TTS_CHUNK_CHARACTERS` 和文本／音频上限。试听与 HTTP 服务共用合成函数（[synthesis.py](src/tts_provider/synthesis.py)），使用对应引擎的切分和停顿。以下参数可以覆盖单次试听，不修改 `.env`：

```powershell
# 自定义 UTF-8 文本、音色、种子、温度、分段长度及输出目录
contexta-tts-preview --text-file D:/Text/research.txt --voices qwen-en-us-aiden-v1 --seed 42 --temperature 0.7 --chunk-characters 280 --output-dir D:/TTS/previews
# 对比段落内不再按句切分的效果；段落之间仍然分开合成，此模式不同于 HTTP 服务
contexta-tts-preview --sample long --whole
```

`--sample` 与 `--text-file` 二选一。默认输出到 `TTS_VOICE_DIR/previews/`；`--output-dir` 指定输出父目录，每批新建一个带时间戳的子目录，不覆盖已有试听。每个音色生成一个 PCM WAV，`results.json` 记录完整文本、分段、音色与模型版本、实际采样参数、模型加载时间、各段及整段音频时长、每份生成耗时。模型加载时间单独记录，不计入每份音频的生成耗时。

这是显式保存文本和音频的本地试听工具，HTTP 服务仍不持久化请求内容。模型权重与试听批次不进入 Git；试听和服务应分开运行，避免同时占用显存。试听结果需人工评估，生成成功不代表语言质量已验收。

## 为导出包生成音频

管理端无法直接访问本服务时（例如 staging、production，或 GPU 主机不在业务电脑的局域网内），在管理端词条列表导出音频包，在 GPU 主机上用本工具生成音频，再把得到的包导入管理端。包的格式见 [ADR 0069](../../docs/decisions/0069-exchange-tts-audio-through-a-json-manifest-and-per-word-folders.md)。

服务需要先启动。密钥从本地 `.env` 加载到当前进程，不放在命令参数中：

```powershell
python -c "from dotenv import load_dotenv; import runpy, sys; load_dotenv('.env'); sys.argv=['fill', 'contexta-tts-selected-xxxx.zip']; runpy.run_module('tts_provider.package', run_name='__main__')"
```

- 输出默认写到同目录的 `<包名>-filled.zip`，可用 `--output` 指定；跨机运行时加 `--url http://<主机IP>:8808`。
- 每个音频位置按清单给出的口音选择音色。服务对该口音只提供一个音色时自动使用，否则用 `--voice-american`、`--voice-british` 指定音色 ID。
- 音频写入清单为每个位置指定的路径。支持 v2、v3 和 v4 清单。v4 的同一词条和口音可以有多个读音，工具将条目中的音标随请求发送给 Provider。`manifest.json` 与 `manifest.sig` 原样复制，不能修改，否则导入会因签名不符被拒绝。
- 中断后用相同的命令重新运行，已生成的音频保留，只补剩余的位置。服务拒绝的文本（例如超出 `TTS_MAX_TEXT_CHARACTERS`）会被跳过并在结尾计数，管理端可以导入只含部分音频的包。
- 控制台只打印音频路径和计数，不打印文本。导出包和生成的包含有业务文本与音频，已被 Git 忽略，用完后自行删除。
- 管理端单次导入最多 500 个音频、64 MB，更大的批次分多次导出。

本工具只调用正在运行的服务，合成结果与管理端直接生成的一致；它不访问业务数据库。

## 音频抽检

每本词本的音频生成后，用 Whisper 把音频转写回文字，与原文比对，找出多余的尾音、读错的词和多读的段落（[ADR 0111](../../docs/decisions/0111-clone-the-product-voice-through-fish-audio-with-local-qwen-fallback.md)）。抽检默认在 CPU 上运行，有 NVIDIA 显卡时可改用 GPU；使用独立的 Conda 环境，与本服务的 GPU 环境和 Web／Worker 都无关，也不访问业务数据库。

首次准备环境（`small.en` 模型约 460 MB，首次运行时下载）：

```bash
conda create -n contexta-asr python=3.11 -y
conda run -n contexta-asr pip install faster-whisper==1.2.1
```

要用 NVIDIA GPU 时，再装 CUDA 12 的 cuBLAS 与 cuDNN 9 运行库：

```bash
conda run -n contexta-asr pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"
```

Windows 还需让环境激活时把它们的 DLL 目录加入 `PATH`，在 `<环境目录>\etc\conda\activate.d\nvidia-cuda-libs.bat` 写入：

```bat
@set "PATH=%CONDA_PREFIX%\Lib\site-packages\nvidia\cublas\bin;%CONDA_PREFIX%\Lib\site-packages\nvidia\cudnn\bin;%PATH%"
```

先在业务仓库导出词本当前音频的清单。脚本只读数据库，从每个音频记录的存储位置复制文件，默认导出美式单词发音和阅读，输出到 `.local/audio-check/<词本 code>/`：

```bash
pnpm audio-check:export --wordbook <词本 code 或 ID> [--slots word.pronunciation.us,card.reading]
```

再运行抽检：

```bash
conda run -n contexta-asr python -I services/tts-provider/scripts/audio_check.py .local/audio-check/<词本 code>/items.jsonl [--device cuda]
```

- 清单每行是 `{ key, slot, text, file }`，`file` 可以相对清单所在目录。结果逐行写入同目录的 `items.verdicts.jsonl`，控制台只列出被标记的条目和总数。
- 单词发音：音频里有不止一段语音（`extra_speech`），或转写结果不是这个词（`misheard`）时标记。[`homophones.json`](scripts/homophones.json) 中同组的写法不算读错：同音词（如 role／roll）、拼写变体（adviser／advisor），以及人工复听确认读对、但 Whisper 稳定听成别的说法的词（如 afford 听成 “of Ford”，同组可写多词）。人工确认的新误报补进这个文件。
- 阅读：转写中连续插入 4 个以上原文没有的词（`inserted_speech`），或最后一个原文词之后还有 2 秒以上语音（`trailing_speech`）时标记；结果同时给出词错率供参考。
- 标记只是待复听的清单，不会自动重新生成。Whisper 偶有误听（如把 member 听成 remember），以人工试听为准。
- 每个单词约 1 秒、每篇阅读约 10–20 秒（CPU）；`--device cuda` 的转写约快 9 倍（RTX 4070 Ti SUPER 实测），因计算精度不同，个别转写的措辞可能与 CPU 略有出入。清单和复制出的音频含业务内容，已被 Git 忽略，用完后自行删除。

## 检查与验证

```powershell
python -m ruff check .
python -m ruff format --check .
python -m pytest
```

这些测试使用隔离的 Stub Worker 验证协议、鉴权、输入不回显、内存编码、并发、断连等待、超时杀进程与重载，并覆盖括号转换、按句切分和参考音色清单校验。Kokoro 测试用模拟音素时长和波形验证切词、音标转换与比较、阅读拼接和两种口音。测试不调用真实模型。

真实 smoke 在另一个终端执行，密钥从本地 `.env` 加载到当前 Python 进程，不放在命令参数中；生成音频只保留在内存：

```powershell
python -c "from dotenv import load_dotenv; import runpy; load_dotenv('.env'); runpy.run_path('scripts/smoke.py', run_name='__main__')"
```

默认使用服务提供的第一个音色，可追加 `--voice <音色ID>`；也可追加 `--repeat 3 --report verification.local.json`，报告只保存日期、耗时、字节数、时长和哈希，不含文本与音频。回环 smoke 不等于跨电脑联调；声音试听、英美口音、词条发音、长阅读完整性、连续批量稳定性与其他主机部署仍需单独验收。测试不访问业务数据库，也不修改 Revision 或 Release。

### 通过服务试听

调参数和比较音色用上面的 `contexta-tts-preview`。这个脚本用来确认完整链路：它向正在运行的服务发 HTTP 请求并保存返回的 MP3，覆盖鉴权、接口限制、MP3 编码和跨机访问，也适用于 VoxCPM2 与需要参考音频的音色。

```powershell
python -c "from dotenv import load_dotenv; import runpy, sys; load_dotenv('.env'); sys.argv=['audition']; runpy.run_path('scripts/audition.py', run_name='__main__')"
```

不带参数时用 `samples/` 下的全部样本把当前引擎的全部音色各合成一遍，MP3 保存到 `audition/`，并打印每条的时长、语速（词/秒）和合成耗时。正常朗读约为每秒 2.3–3 个英文词。把 `sys.argv` 换成需要的参数即可指定内容，例如 `['audition', '--voice', 'qwen-en-us-aiden-v1', '--sample', 'long', '--repeat', '3']`：`--voice` 可重复，用于对比音色；`--sample` 选择 `short`、`long` 或 `homograph`；`--text-file` 每行一段自定义文本；`--repeat` 把同一段合成多次，用于确认结果是否稳定。跨机试听加 `--url http://<主机IP>:8808`。生成的 MP3 被 Git 忽略。

服务禁用 HTTP access log、输入错误回显和模型库 stdout/stderr，合成摘要只记录请求编号、字数和耗时。应用不主动持久化业务内容；系统分页、崩溃转储与网络设备日志不在该保证内。
