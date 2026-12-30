# ADR 0125：Kokoro 引擎支持 CPU，可在 macOS 与 Linux 上运行

- 状态：已接受（用户 2026-12-30 要求支持 Mac 并交付实现）
- 日期：2026-12-30
- 关联：[ADR 0059](0059-co-locate-stateless-local-tts-provider.md)（本地 Provider 边界）、[ADR 0061](0061-select-one-tts-engine-per-provider-process.md)（每个进程一个引擎）、[ADR 0123](0123-add-a-kokoro-engine-to-the-local-speech-provider.md)（Kokoro 引擎）

## 背景

团队的开发机既有 Windows 也有 Mac，但本地语音服务只能在带 NVIDIA 显卡的主机上启动：推理设备写死为 `cuda:0`，没有显卡就报 `CUDA_UNAVAILABLE`，启动脚本也只有 PowerShell 版。没有显卡的开发者只能连接另一台主机，那台主机关机时无法生成音频。

Kokoro 只有 8,200 万参数，权重 312 MB，此前在一台主机的 CPU 上测得约为实时的 9.5 倍（ADR 0123）。Qwen3-TTS 与 VoxCPM2 大得多，在显卡上合成也比实时慢，不适合用 CPU。

PyTorch 2.9.1 的 macOS 安装包只支持 Apple 芯片，2.2.2 仍提供 Intel Mac 安装包。PyTorch 2.2.2 按 numpy 1.x 编译，需要搭配 numpy 1.26；Kokoro 的其他依赖在现有版本范围内都有 Intel Mac 可用的安装包。

## 决策

### 1. 推理设备

- 新增设置 `TTS_DEVICE`，可选 `auto`（默认）、`cuda`、`cpu`。
- Kokoro 使用 `auto` 时，有可用的 CUDA 显卡就用显卡，否则用 CPU；指定 `cuda` 而显卡不可用时启动失败，不改用 CPU。
- Qwen3-TTS 与 VoxCPM2 仍要求 CUDA。对它们设置 `cpu` 时启动失败，并说明原因。
- 实际使用的设备写入启动日志、诊断命令和就绪检查，让误用 CPU 的显卡主机能被发现。
- 暂不支持 Apple 芯片的 MPS。CPU 足够日常生成新词，MPS 需要另外验证算子支持和可复现性。

### 2. 依赖

- 一个 Kokoro 依赖组覆盖全部平台，由平台条件选择版本：Intel Mac 使用 PyTorch 2.2.2 与 numpy 1.26，其他平台使用 PyTorch 2.9.1。
- Windows 显卡主机的安装步骤和版本不变。

### 3. 启动

- 增加 macOS 与 Linux 的启动脚本，参数含义与现有 PowerShell 脚本一致。

### 4. 音色版本

- 设备与 PyTorch 版本不计入音色版本。音色、音标规则、引导句和语速不变，现有音频的版本号保持不变。
- 不同设备或 PyTorch 版本的输出不保证逐字节相同。可复现只在同一台主机、同一环境和同一设备内成立。

### 5. 边界不变

HTTP 请求格式、错误码含义、单请求串行、鉴权、`local` 与 `test` 环境限制和数据库都不变。业务端不区分音频由哪种设备生成。

## 后果

- 没有 NVIDIA 显卡的开发者可以在本机生成新词的音频；整库重做仍应使用显卡主机。
- CPU 合成更慢，并会占满多个核心。最长的合法文本必须在现有 240 秒推理期限内完成，否则需要在文档中写明该机器的文本上限。
- Intel Mac 停留在旧版 PyTorch，不再有后续更新；将来 Kokoro 或 transformers 要求更高版本时，需要重新决定是否保留该平台。
- 需要多维护一组平台依赖和一个启动脚本。Apple 芯片与 Linux 在有人实测前，文档标为未验证。
