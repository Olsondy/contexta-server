# ADR 0059：同仓维护可选、无业务状态的本地 TTS Provider

- 状态：已接受；音色来源、长文本与业务端接入由 [ADR 0060](0060-use-designed-voice-references-and-serve-whole-passages.md) 修正；可选引擎由 [ADR 0061](0061-select-one-tts-engine-per-provider-process.md) 修正
- 日期：2026-10-11

## 背景

内容位于另一台业务电脑，RTX 4070 Ti SUPER 主机仅负责局域网音频合成。用户确认同仓维护，便于符合环境的主机下载仓库后按文件夹内 README 部署；无 GPU 的业务环境不安装或启动该能力。

## 决策

- 在 `services/tts-provider/` 独立维护 Python、Conda、VoxCPM2 和 FastAPI。它是 Provider 运行边界，不拆分既有业务领域、数据库或 Worker。
- 模型权重优先通过 ModelScope 下载到仓库外的可配置目录。下载命令与服务共用 `TTS_MODEL_DIR`；未配置时使用用户缓存目录，下载参数可以覆盖单次位置。2026-10-11 用户进一步确认本机使用 `D:\Resources\MyWorkspace\ai\models\VoxCPM2`，替代最初的仓库内目录。清单保存下载来源、请求 revision 与逐文件 SHA-256；启动验证清单并只加载本地模型。浮动 `master` 不等于不可变版本，实际权重用内容摘要标识；更新使用新目录。
- Provider 无业务数据库、持久化任务队列、音频输出目录或文件下载地址。请求文本与生成音频只在进程内存、私有 IPC 和编码管道中短暂存在，响应直接返回字节。
- 仅开放内部鉴权接口、固定音色目录和健康检查；密钥不进入 URL，日志和错误不回显文本。使用代码登记的声音设计，不提供声音克隆、参考音频上传或可识别自然人仿声。
- 单模型、单推理请求。业务调用方负责排队、持久化、重试与幂等；超时终止推理子进程，重新加载期间返回不可用。请求方断连不允许同一 GPU 槽位提前复用。
- Python 依赖和模型不进入 pnpm、Next.js 构建或 Node 部署镜像，不成为其他电脑运行业务端的前置条件。
- 本轮只交付 Provider。业务端 HTTP Adapter、Provider 治理登记和跨机真实联调另行接入；已有外部交换清单、签名、源文本哈希和音频导入规则继续有效。仅新增 Provider 不表示已接入自动音频生成。

## 后果

配置命名更新（2026-10-11）：VoxCPM 的具体模型目录由 `TTS_VOXCPM_MODEL_DIR` 配置，替代本文最初的 `TTS_MODEL_DIR`；Qwen 模型父目录使用 `TTS_QWEN_MODEL_ROOT_DIR`，替代 `TTS_QWEN_MODEL_ROOT`。目录位置与可配置性决策不变，当前操作入口见运行手册。

同一仓库包含两套独立运行工具链。GPU 服务运行手册负责安装、接口、诊断和启动；服务端架构维护运行边界，内容生命周期维护业务交付边界，阶段路线图记录验证与待验收状态。发音、口音与音色稳定性需另行质量评估，技术 smoke 不构成质量保证。
