# 资源存储配置与维护

`OBJECT_STORAGE_BACKEND` 提供当前环境的全局上传后端初始值；管理员在系统参数中保存的 `storage.resource_overrides.defaultBackend` 优先于这个环境值。同一记录的 `overrides` 再覆盖个别用途。实际选择为“用途覆盖 → 页面配置的全局后端 → `.env` 全局后端”，详见 [ADR 0087](../../docs/decisions/0087-route-shared-reference-audio-separately-from-local-content.md)。

本地 `.env` 设置 `OBJECT_STORAGE_BACKEND=local`，参数管理的系统参数只配置：

```json
{"tts_reference":"s3","learner_avatar":"s3","avatar_preset":"s3"}
```

内容音频和 TTS 交换文件因此留在本机；参考音频和上传头像使用同环境 S3。staging/production 可以设置 `OBJECT_STORAGE_BACKEND=local` 或 `s3`，无需用途参数或 seed。管理员可在 `/dashboard/settings/parameters?section=system` 编辑全局后端、添加和移除用途例外；删除页面配置后恢复 `.env` 默认，不搬运已有文件。

预设头像按 [ADR 0088](../../docs/decisions/0088-serve-preset-avatars-through-server-storage-routing.md) 使用 `avatar_preset` 读取策略：local 从随应用部署的 `public/avatars/v1/` 读取，S3 从既有独立公开资源入口读取，正式 API 与管理端始终返回服务端头像地址。此用途不使用私有 media/transfer 桶，不新增连接凭据。mock fixture 可直接使用公开资源 URL。

## 本地配置

1. 执行 `pnpm db:migrate`，应用保留参数数据的增量结构迁移。
2. 在 Web/Worker 的环境配置中提供全局后端、本机目录、同环境 S3 Endpoint/Region、media/transfer Bucket 及各自凭据。不要把凭据提交到 Git。
3. 本地开发如需将共享资源切到 S3，预览并应用用途覆盖，或在现有系统参数界面配置：

```bash
pnpm storage:configure --shared-assets-s3
pnpm storage:configure --shared-assets-s3 --apply --admin-id <existing-admin-id>
```

该选项只用于本地环境的批量初始化；staging/production 不需要运行该脚本，管理员可以直接在页面编辑。当前没有真实用户头像需要补齐，脚本不提供旧头像兼容或后端猜测。新上传资源保存实际后端，读取与清理按记录定位。

## 参考音频迁移

如需迁移已有参考音频，先预览再执行：

```bash
pnpm storage:configure --migrate-references
pnpm storage:configure --migrate-references --apply --admin-id <existing-admin-id>
```

可加 `--s3-env .local/s3.env` 加载独立的连接配置；它不改变全局后端、数据库或应用环境，也不会为 Web/Worker 安装配置。

脚本校验源文件类型、大小和 SHA-256，上传后重新下载核验，在资产事务锁内更新后端并审计。资产 ID、Key、音色和任务引用保持不变，本地源文件保留。已在 S3 的记录跳过；缺失、损坏或并发变化的记录输出 skipped 并返回非零状态，不标记成功。脚本不迁移生成内容、不切换 TTS 服务、不调用模型、不操作其他环境。

## 导入导出、维护和测试

- 应用内 TTS 导入导出按 content 用途选择新写入位置；已有文件和冻结任务按记录后端执行。
- `pnpm content:export` 检查实际 content 路由，限定 local 后导出本地迁移包；不会因参考音频或头像使用 S3 而误拦截。
- `pnpm content:import` 读取目标环境的配置，确认 staging/production 及全局 S3，使用目标桶和凭据；不采用本机的全局 local 设置。
- maintenance.ts 的 inventory、verify-live、cleanup 按对象记录后端，保留精确 Key、SHA-256、引用与保留期检查。
- 自动化测试可在 APP_ENV=test 使用 OBJECT_STORAGE_BACKEND=fake，或者显式注入 Fake/本地 Provider。fake 不可作为业务用途覆盖，也不允许在开发或部署环境启用；测试默认值不会覆盖显式用途选择。

同环境每个 Bucket 角色只有一个 S3 位置，更换位置需要显式迁移。GPU Provider 音色和 public 静态文件不由这些脚本自动迁移。
