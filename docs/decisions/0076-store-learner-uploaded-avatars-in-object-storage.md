# ADR 0076：学员自定义头像存入对象存储，预设头像公开交付

- 状态：已接受；服务端已在 [#81](https://github.com/Olsondy/contexta-server/issues/81) 实现，上传开关默认关闭；Client 接入、真实 Garage 与微信真机验收尚未完成
- 日期：2026-10-18
- 对应 Client：[ADR 0032](../../../contexta-client/docs/decisions/0032-let-learners-upload-a-wechat-avatar.md)

> 2026-11-05：预设头像改为独立 Garage 公开资源桶交付，见文末修订；下文“随应用部署、不进 Garage”保留为原始决策记录。

> 2026-11-05 后续决策：[ADR 0088](0088-serve-preset-avatars-through-server-storage-routing.md) 取代文末修订中正式 API 与管理端固定返回公开资源 URL、不受存储参数控制的约定。预设头像改由服务端按 `avatar_preset` 用途读取并返回；工作区代码与本地参数已实施验证，远端应用未部署。公开桶与 mock 直接使用公开地址的约定保留。

## 背景

学员注册时由服务端随机分配 20 张预设头像之一，资料只保存 `avatar_preset_id`。预设头像已随 Web 版本部署在 `public/avatars/v1/`，`avatar.url` 由 `CLIENT_API_ORIGIN` 拼出（提交 `6fe233c`）。学员目前不能更换头像，也不能上传自己的图片。

运营希望学员可以上传自定义头像，图片存入服务器上已部署的 Garage；预设头像继续随应用部署，不进入对象存储。

现有条件与限制：

- Garage 的六个 Bucket 全部私有，读取只能凭短时签名 URL（音频播放为 300 秒）。签名 URL 会过期、每次不同，不适合作为头像这种反复展示、需要长期缓存的地址。
- `ObjectStorageMimeType` 目前只允许音频和 zip；Client 契约的 `avatarV1Schema` 只有 `type: 'preset'`；`PATCH /api/v1/me/profile` 只能修改昵称。
- 头像属于账户关闭时必须删除的个人资料（[ADR 0026](0026-adopt-reversible-waiting-period-and-irreversible-learner-account-closure.md)）。
- 当前只面向微信小程序上线，H5 正式入口暂缓。微信「头像昵称填写」能力（`<button open-type="chooseAvatar">`）从基础库 2.24.4 起会对用户选择的图片做安全检测，未通过时不触发 `bindchooseavatar`。服务端的 `media_check_async`（v2）需要学员 openid、两小时内访问过小程序，且结果通过消息推送在 5–30 分钟后异步返回。
- 目前没有公开的学员主页或排行榜，头像只有学员本人和管理员能看到。

## 决策

### 预设头像与自定义头像分开存放

- 预设头像保持现状：随应用版本部署在 `public/avatars/<version>/`，不进 Garage，不使用签名 URL。
- 自定义头像存入当前环境的 `media` Bucket，Key 为 `learner-avatars/<avatarId>.webp`。`avatarId` 是服务端生成的随机 UUID，Key 中不出现 Account ID。
- 预设头像只在首次注册时随机分配一次，`avatar_preset_id` 不变，仍是必填。学员另有一个可选的「当前自定义头像」，有自定义头像时展示自定义头像。
- 学员上传自定义头像后不能回到预设头像，只能再次上传替换；也不能从预设头像中重新选择。只有管理员重置（见「管理端」）会让学员回到原预设头像。

### 上传只接受微信小程序会话，依赖微信端检测

- 新增 `POST /api/v1/me/avatar`：`multipart/form-data`，字段 `file`，原始文件不超过 2 MB，接受 JPEG、PNG、WebP。使用 POST 是因为小程序 `uploadFile` 只能发 POST。请求带 `Idempotency-Key`，与修改昵称相同。成功后返回与 `GET /api/v1/me` 相同的账户资料。
- 不提供学员删除头像的接口。
- 小程序必须通过 `chooseAvatar` 取得图片，再用 `wx.uploadFile` 上传，由微信完成内容安全检测。本期服务端不调用 `media_check_async`，也不建立消息推送回调。
- 由于 H5 没有等价的检测，本期上传接口只接受微信小程序签发的会话，其他会话返回明确的错误码。H5 开放上传前，必须另行决定服务端检测方案。
- 每个账户在任意 24 小时内成功上传的次数默认上限为 10，管理员可在系统参数中调整；超过上限返回 `AVATAR_RATE_LIMITED`。2026-10-29 修订见 [ADR 0082](0082-manage-business-time-zone-as-a-system-parameter.md)。
- 上传由 `LEARNER_AVATAR_UPLOAD_ENABLED` 控制，默认关闭；关闭时上传返回 `AVATAR_UPLOAD_NOT_AVAILABLE`，已有头像照常读取。

### 服务端统一重新编码

- 使用已有依赖 `sharp` 解码，限制输入像素总数，拒绝动图与多帧图片；按 EXIF 方向旋转后，居中裁切为 256×256，输出 WebP，丢弃 EXIF、GPS 等全部元数据。
- 重新编码后的文件写入 Garage，记录 SHA-256 与字节数。原始上传文件不保存。
- 写入受现有对象存储写入门禁约束：磁盘达到写入阻断阈值时，上传返回暂时不可用，已有头像照常读取。

### 头像由服务端代理读取

- 新增 `GET /api/v1/learner-avatars/<avatarId>`：服务端从 Garage 读取对象后返回，带一年不可变缓存。路径在 `/api/v1` 下，现有 Nginx 配置无需改动。
- 该路由不要求登录，因为小程序 `<image>` 无法携带 Bearer 凭证。`avatarId` 是不可猜测的随机值，地址本身就是访问凭据；头像被替换、重置或账户关闭后，该地址返回 404。
- 不使用签名 URL 重定向，也不把 Bucket 改为公开读。

### 数据与清理

- 新增表 `learner_custom_avatars`，记录 `id`、`account_id`、`object_key`、`sha256`、`byte_size`、`created_at`、`superseded_at` 和 `object_deleted_at`；`learner_profiles` 新增可空的 `custom_avatar_id`。
- 头像不是内容历史，不适用 Revision/Release「不得物理删除」的规则。替换或被管理员重置后，旧记录先标记 `superseded_at`，对象由每日存储维护按精确 Key 与 SHA-256 删除，成功后写入 `object_deleted_at`。不按前缀批量删除。
- 账户关闭时，新增一个 Closure Participant：清除 `custom_avatar_id`，把该账户的全部头像记录标记为待删除，并在 Finalizer 中按精确 Key 删除对象。删除失败时 Finalizer 按现有机制重试，不宣告关闭完成。
- 异机备份会复制 `media` Bucket，已删除的头像会留在旧备份中，直到这些备份按轮换规则过期。

### 契约

- `avatarV1Schema` 改为按 `type` 区分的联合类型：`{ type: 'preset', presetId, url }` 或 `{ type: 'custom', avatarId, url }`。Client 只读取 `url` 展示，不需要按 `type` 区分界面。
- 这是新增枚举值，契约升级为 9.0.0。旧版 Client 只要不调用上传接口就不会遇到 `custom`；但同一账户在新版上传后再用旧版登录，旧版会解析失败。因此服务端须在 Client 新版发布并确认覆盖后，才开放上传接口。

### 管理端

- 学员详情展示当前头像。管理员可以「恢复默认头像」，学员回到注册时分配的预设头像；操作写入学员账户记录，只含动作与内部原因，不记录图片内容。
- 这是微信端检测漏过不当图片时的处理手段，本期不做批量审核队列。

## 不做的事

- 不允许学员从 20 张预设头像中重新选择，也不允许学员自行恢复预设头像。
- 不保留学员的历史头像，不提供头像历史查看。
- 不调用微信 `media_check_async`，不接入第三方图片审核服务。

## 影响

- 数据库：新增一张表、`learner_profiles` 新增一列。系统尚未上线，按 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 2026-10-18 的补充并入 `0004_learner.sql`，不保留增量脚本；已执行过旧基线的 staging 须在部署本版本前补齐，见该补充。
- 对象存储：`ObjectStorageMimeType` 增加 `image/webp`；每日存储维护清理被替换的头像对象；备份 inventory 与恢复演练的 `verify-live` 同时包含仍有对象的头像。
- Client：「我的档案」新增头像行，接入 `chooseAvatar` 与上传，并按 9.0.0 契约更新类型，见 Client [ADR 0032](../../../contexta-client/docs/decisions/0032-let-learners-upload-a-wechat-avatar.md)。
- 部署：不需要新的 Bucket、Key 或 Nginx 路径（API 域名已允许 10 MB 请求体）。微信小程序后台须把 `api.mycontexta.com` 加入 `uploadFile` 合法域名；`request`／`downloadFile` 已有该域名。Client 新版覆盖后，在两个环境的 `runtime.env` 设置 `LEARNER_AVATAR_UPLOAD_ENABLED=true` 并重启 Web。
- 账户关闭 Finalizer 与学员记录到期清理目前都没有定时任务（[#68](https://github.com/Olsondy/contexta-server/issues/68)），接入前关闭不会自动完成，头像也不会随之删除。

## 2026-11-05 修订：预设头像使用独立公开资源桶

本节保留当时决策；正式 API、管理端的交付方式与参数控制以 [ADR 0088](0088-serve-preset-avatars-through-server-storage-routing.md) 为准。

同日后续运维扩展：用户在独立资源入口增加 `/fonts/`，仍固定同一公开桶。字体类型修复与最终站点配置见[部署记录](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/deployment-operations.md#2026-11-05-补充公开字体与-content-type)；下述“只开放头像”是本节初次部署时的范围。

客户端使用 mock fixture 时不一定运行服务端，预设头像需要可直接访问的稳定地址。本次只迁移预设头像，词本封面、勋章和伙伴素材继续沿用各自交付方式。

- 新建共享的 `public-assets` Bucket，仅存允许公开的固定素材，不包含账户数据或用户上传图片。各环境共用同一套版本化头像文件。
- 域名 `https://assets.mycontexta.com` 通过独立 Nginx virtual host 访问 Garage S3 Web。代理固定上游 Host 为 `public-assets.assets.internal`，只开放 `/avatars/` 的 GET、HEAD 与 OPTIONS，不接受桶名参数或写入请求，不向公网发布目录列表。
- `s3_web` 监听容器 `3902`，宿主机仅映射 `127.0.0.1:3902`。仅 `public-assets` 启用 Website access，六个业务桶保持私有；原签名 S3 Endpoint 不变。
- 独立 `contexta-public-assets` Key 仅获得这个桶的读写权限。登录后的 Garage WebUI 自动使用桶关联的读写 Key 上传，不开放匿名写入；凭据只保存在服务器受限文件中。
- 首次注册仍由服务端随机选定并保存 `avatar_preset_id`，后续登录复用该 ID。服务端、管理端和 fixture 使用统一 URL 解析，客户端不负责随机或自行拼接路径。自定义头像仍由 Client API 代理读取。
- `public/avatars/v1/` 保留为 Git 中的发布源文件。脚本 `scripts/deploy/publish-avatar-presets.py` 上传至 `public-assets/avatars/v1/`，同版本内容不一致时拒绝覆盖，写入后逐个读取核对。替换素材使用新版本路径。
- 固定公开 Origin 在 `src/config/public-assets.ts` 注册，不受 `OBJECT_STORAGE_BACKEND` 或 `storage.resource_overrides` 控制，不新增数据库字段或 seed。
- API 响应字段不变，fixture 的预设头像 URL 改成真实可读地址。源码变化需要下次 Application Release 部署后才影响远端接口；不能把资源上传完成描述为远端应用已升级。

