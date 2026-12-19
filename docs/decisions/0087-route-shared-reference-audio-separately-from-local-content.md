# ADR 0087：通过全局存储配置和用途覆盖区分共享素材与本地内容

- 状态：已接受；实现与验证跟踪工单，不代表已部署
- 日期：2026-11-04
- 修订：2026-11-05，按用户最新确认统一全局变量与用途覆盖
- 修订：2026-11-06，允许所有环境由管理员配置全局 local/S3 后端
- 工单：[#99](https://github.com/Olsondy/contexta-server/issues/99)

> 2026-11-05 后续决策：[ADR 0088](0088-serve-preset-avatars-through-server-storage-routing.md) 显式新增 `avatar_preset` 用途，将版本化预设头像的读取纳入同一覆盖规则。本地在下述已有覆盖中增加 `"avatar_preset":"s3"`；工作区代码与本地参数已实施验证，不改变已上传业务对象按记录后端读取的规则。

> 2026-11-06 修订：`OBJECT_STORAGE_BACKEND` 仍是环境文件提供的初始默认值；在现有 `storage.resource_overrides` 参数中保存默认后端和用途例外，作为管理员可审计的单条持久化配置。所有环境都支持 local 和 S3，部署环境选择 local 时使用独立的持久化本机对象存储挂载。

## 背景

多台开发设备连接同一个开发数据库，需要共享管理端上传的 TTS 参考音频，但本地生成内容仍保存在开发设备磁盘，之后按 ADR 0080 导入 staging/production。不能为了共享参考音频，把所有本地内容先复制到 local S3 桶。

## 决策

`OBJECT_STORAGE_BACKEND` 是当前环境上传资源的全局初始默认后端。系统参数 `storage.resource_overrides` 作为一条完整配置保存 `{ defaultBackend, overrides }`，其中 `defaultBackend` 覆盖环境默认值，`overrides` 覆盖个别资源用途。旧版仅包含用途例外的对象仍可读取，其默认后端沿用环境值：

```text
实际写入后端 = storage.resource_overrides.overrides[用途] ?? storage.resource_overrides.defaultBackend ?? OBJECT_STORAGE_BACKEND
```

本地配置 `OBJECT_STORAGE_BACKEND=local`，系统参数只保存：

```json
{"defaultBackend":"local","overrides":{"tts_reference":"s3","learner_avatar":"s3"}}
```

因此内容音频及 TTS 交换文件沿用本地存储，应用上传的音色参考音频及学习者上传头像写同环境 S3。staging/production 可以配置 `OBJECT_STORAGE_BACKEND=local` 或 `s3`，也可以通过 `storage.resource_overrides.defaultBackend` 由管理员覆盖；不发布默认参数 seed。2026-11-04 曾采用代码固定默认 S3、本地 `content → local` 的方案；该方案由本次修订取代，不同时保留两种默认规则。

- 使用现有 Local/S3 Provider。用途注册为 `content`、`tts_reference`、`learner_avatar`；用途与 media/transfer Bucket 角色分开。
- Endpoint、Bucket、凭据、本机根目录与容量保护继续由环境配置维护，不保存到数据库参数。每个环境、每个 Bucket 角色只有一处 S3 位置，变更连接位置需要显式迁移。
- 新写入在操作边界读取用途覆盖，不做进程生命周期的策略缓存；Provider 连接可缓存。
- 现有文件按记录的后端读取、试听和删除，冻结任务按冻结后端执行。修改默认值或用途覆盖不搬运文件，也不改写任务目标。
- 参数工作台显示当前全局后端并允许管理员编辑，同时添加、编辑和删除用途例外。保存时去掉与当前全局后端相同的用途值；默认后端与环境值一致且没有用途例外时删除参数记录；否则整份配置在同一次保存中写入。不在上传界面增加存储选择。
- 参数表 value 从 integer 扩展为 JSONB，保留数字参数和权限、版本冲突、事务审计。数据库读取失败不冒充缺少参数，存储不可用不自动切换后端。
- 头像 storage_backend 必填，上传时记录实际后端。当前没有真实用户头像需要兼容，不添加后端猜测、旧头像回填或全局值回退逻辑。数据库结构使用工具生成的增量 migration。
- fake 仅用于测试环境，测试可显式注入 Fake Provider，或在 APP_ENV=test 配置 `OBJECT_STORAGE_BACKEND=fake`；local 和 S3 在所有业务环境均可作为全局后端或用途覆盖。

## 导入、导出和现有文件

- TTS 的应用内导入、批量导出和内容音频写入使用 content 用途；已经登记的上传、下载和执行按其记录后端。
- ADR 0080 的 content:export 仍是本地内容迁移包导出，但检查实际 content 路由是否为 local，不只检查全局变量；读取本地内容文件。
- content:import 经 SSH 读取目标环境配置，仍限定目标环境的全局 S3 配置并使用目标桶和凭据；页面切换不会改变该迁移工具的限制。
- 存储维护按对象记录后端定位，不用当前全局或用途配置猜文件位置。
- 参考音频迁移脚本只处理有文件且校验通过的资产：预览后上传 S3、重新下载核验、更新后端并审计，保留 ID、Key、音色引用和本地源文件。缺失文件跳过并报告，不重新生成音频，不搬动生成内容。

## 开发与环境边界

新增运行时上传资源时，在代码中声明用途，并将上传、读取和清理接入统一路由。无覆盖时沿用当前环境 OBJECT_STORAGE_BACKEND；需要例外的环境只维护用途覆盖，不再增加专用环境变量或复制 Provider。

共享仅限相同环境、同一个数据库；不跨 local/staging/production，也不自动同步开发设备的本地内容目录。静态词本封面、预设头像、勋章静态素材、源码和 GPU Provider 定版音色不自动进入此流程。GPU 音色仍遵循 ADR 0060/0068，内容迁移仍遵循 ADR 0080，环境隔离延续 ADR 0036。
