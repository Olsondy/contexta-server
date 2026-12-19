# ADR 0088：预设头像由服务端按资源用途配置读取并返回

- 状态：已接受；工作区代码与本地参数已实施验证，远端应用未部署
- 日期：2026-11-05
- 工单：[#100](https://github.com/Olsondy/contexta-server/issues/100)
- 关联：[ADR 0076](0076-store-learner-uploaded-avatars-in-object-storage.md)、[ADR 0087](0087-route-shared-reference-audio-separately-from-local-content.md)

## 背景

预设头像已发布到 Garage 的独立 `public-assets` 桶，供多台设备及不运行服务端的 Client mock 使用。ADR 0076 的同日修订将正式 API、管理端与 fixture 的头像 URL 统一为固定公开资源域名，绕过了既有存储参数。

用户确认：正式头像仍由 server 返回，server 根据参数决定从本地还是 S3 读取，Client 只展示返回的地址。预设头像应复用现有用途覆盖，不增加另一套默认规则或独立开关。

## 决策

### 保留服务端分配与交付边界

- 首次注册继续由 server 随机选择并保存 `avatar_preset_id`；后续登录和读取复用该 ID，Client 不承担随机选择。
- 正式 API 的 `avatar.url` 返回服务端头像读取地址，沿用 `/avatars/v1/<presetId>.webp`。请求图片时由服务端读取所选后端并返回图片字节，不重定向到 S3 或返回签名 URL。
- 管理端也使用服务端头像地址。切换存储参数不改变头像 ID、URL 路径或 DTO 结构，不向 Client 增加 backend、Bucket 或配置字段。
- 预设头像读取入口必须先于同路径的静态文件命中，确保配置为 S3 时实际读取 S3，而非继续由 `public/` 直接响应。

### 复用全局默认加用途覆盖

新增资源用途 `avatar_preset`（学习者预设头像），沿用系统参数 `storage.resource_overrides`：

```text
预设头像读取后端 = storage.resource_overrides.overrides.avatar_preset ?? storage.resource_overrides.defaultBackend ?? OBJECT_STORAGE_BACKEND
```

本地 `OBJECT_STORAGE_BACKEND=local`，在已有覆盖中增加一项即可：

```json
{
  "tts_reference": "s3",
  "learner_avatar": "s3",
  "avatar_preset": "s3"
}
```

staging/production 可以使用 `OBJECT_STORAGE_BACKEND=local` 或 `s3`，也可以通过现有参数工作台维护 `storage.resource_overrides.defaultBackend` 和用途覆盖；本次不新增数据库字段或 migration。

### 明确读取来源

- `local`：读取 Git 中随应用部署的 `public/avatars/v1/`。
- `s3`：通过服务端读取适配层获取独立 `public-assets` 桶中的 `avatars/v1/` 对象，复用已建立的公开资源入口；不把用途映射到业务 `media` 或 `transfer` 桶。
- 后端选择在读取边界解析，不使用进程启动时冻结的用途策略；S3 读取失败不自动回退本地。
- 两处保存同一版本的相同图片；沿用发布脚本的同版本校验和一年不可变缓存。更换图片使用新版本路径，切换参数不复制或覆盖素材。

这是对版本化固定素材的读取规则。ADR 0087 中已上传业务对象按记录的 `storage_backend` 读取、删除，以及冻结任务按冻结后端执行的规则继续有效。

### 保留公开资源与 mock 使用

独立公开桶、资源域名和发布脚本继续使用。mock fixture 不运行服务端，可以直接引用公开资源域名；正式 API 与 mock 的 URL 解析分开，Client 始终消费同一 `avatar.url` 字段，不根据存储后端分支。

自定义头像继续使用 `learner_avatar` 用途和原代理读取流程。本次仅处理预设头像，词本封面、勋章及伙伴素材不纳入改造。

## 替代关系与实施验收

本决策取代 ADR 0076 的 2026-11-05 修订中“正式 DTO、管理端与 fixture 统一固定公开 URL”和“不受存储参数控制”的条款，并将预设头像显式纳入 ADR 0087 的用途策略；公开桶的部署与发布约定保留。

实施验收要求：

- 无覆盖时遵循全局默认；本地增加 `avatar_preset: s3` 后读取公开桶。
- 相同账户切换参数前后保留相同头像 ID 与服务端 URL，且图片请求实际读取所选来源。
- 非法或不存在的预设头像返回 404；S3 不可用时不静默使用本地文件。
- 正式 API、管理端和 mock fixture 各自可读取头像，注册随机分配及自定义头像流程保持正常。

### 2026-11-05 实施记录

- 注册 `avatar_preset`，复用参数工作台和用途路由；本地通过带审计的参数保存流程补上 `avatar_preset: s3`，保留现有两项覆盖。
- 正式 DTO 和管理端使用服务端头像路径，`beforeFiles` rewrite 先于静态文件进入读取路由；只有成功响应带一年不可变缓存，错误响应不缓存。
- S3 分支由 server 请求既有公开资源 HTTPS 入口，不增加私有桶凭据或另一套连接参数，不进行客户端重定向。fixture 继续使用公开地址。
- 本地真实 S3 读取与 Git 源图片字节一致；本地 HTTP 入口返回 200，未注册头像返回 404。自动化验证及后续人工验收记录在工单中；未部署远端应用。
