# contexta-server 架构

> 用途：服务端运行单元、目录与依赖边界；Agent 当前实现统一见[内容生命周期与 Agent 边界](content-lifecycle-and-agent.md)，音频与语音服务见[语音与音频](speech-audio.md)，阶段状态见[路线图](../roadmap/stage-b2-content-generation-agent.md)。
> 更新日期：2026-11-21

## 1. 职责

`contexta-server` 是当前仓库、package 和部署单元的工程标识；它承载独立服务端产品 `Edition Loom`（Content Operations Studio），面向内部内容生产，并向 `contexta-client` 提供已发布内容：

```text
Contexta Client
    └── /api/v1

contexta-server
    ├── Next.js 管理端 /dashboard
    ├── Next.js Route Handlers /api/v1
    ├── 共享领域模块 src/modules
    ├── PostgreSQL / Drizzle
    ├── 独立 Worker
    └── CLI Bridge Provider / services/cli-bridge
```

管理端不是独立 SPA，也不是单独的 CMS 服务。页面、Server Action、Route Handler 与 Worker 共同调用模块 Service，避免通过内部 HTTP 重复 DTO、鉴权和错误处理。

当前 MVP 管理端只面向内部内容运营人员，唯一接入的业务领域是单词练习内容。核心交互由单个内容运营 Agent 承担，后台 Worker 执行已经确认并冻结的生成任务。Agent 平台内核与 Domain Agent Package 分离，允许后续替换或扩展其他内容生成领域；当前不提供外部多租户、任意 Schema/Workflow 或自定义 Agent。独立服务端产品名称固定为 `Edition Loom`，稳定产品边界见 `PRODUCT.md`、ADR 0016 与 ADR 0037。

## 2. 运行单元

### Web

- Next.js App Router；
- React Server Components 优先；
- Node Runtime；
- `/` 只重定向到 `/dashboard`。对外官网（Contexta 学习者页 `/` 与 Edition Loom 介绍页 `/studio/`）由独立 `contexta-site` 的静态文件经 Nginx 提供，Server 不包含介绍页或其资源，也不参与它的发布，见[官网独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md)。
- `output: "standalone"`；`pnpm build:web` 使用 Next.js Webpack 生产构建，并在构建后把 `.next/static` 和可选 `public/` 复制进 standalone 目录，确保 `pnpm start` 能提供 CSS 和其他静态资源；字体不随仓库与镜像分发（ADR 0119）：管理端从 `assets.mycontexta.com/fonts/` 加载 Satoshi 300/400/500/700/900 用于拉丁 UI 与英文内容，中文回退系统字体；词本封面书名与分享图在服务端合成时从 `RENDER_FONTS_DIR` 读取 Satoshi 500/700 与仓耳渔阳体 W05-700，主机上为只读挂载的 `/srv/contexta/state/fonts`；
- `/dashboard` 承载受保护管理端；未登录请求重定向到 `/login`；
- 管理端实际路由位于 `src/app/dashboard/`，页面、导航、内部交互与下载接口统一使用 `/dashboard` 前缀；不保留 `/admin` 别名。
- 管理端 Server Action 的业务错误转换必须透传 Next.js 控制流异常（`unstable_rethrow`），不能把 Session 失效的登录跳转吞成操作失败；同源管理端 `fetch` 通过 `adminFetch` 在收到 `401` 时跳转登录，`403` 与业务错误仍由原调用方处理。直接导航的批量音频下载入口在未登录时返回登录重定向；此行为不改变 `/api/v1` 的认证契约。
- Better Auth 挂载在 `/api/auth/[...all]`，仅用于管理端账号，不创建匿名用户；
- 管理端 Session 使用数据库记录和 HttpOnly、SameSite Cookie；登录接口启用数据库速率限制；
- `/dashboard/learners` 通过 Learner Identity Service 展示遮罩后的账户与会话摘要；只有 `admin` 角色可停用、恢复及撤销单个或全部 Client Session，且内部原因进入有期限的学习者操作记录；
- `/api/v1` 承载平台中立 REST API；
- `/dashboard/content-plans/stream` 是受保护的内部交互协议入口，负责身份、协议、流式响应和取消，并委托领域 Service；它不属于 `/api/v1` Client 契约；
- 管理端由 Web 启动独立的词本打包、推送、检查、确认计算和导入进程。进度保存在数据库，导入与脚本沿用同一把数据库锁。配置及运行方式见[本地内容迁移](deployment.md#本地内容迁移)。
- `/api/content-transfer/` 是运行在管理端域名上的服务间投递接口。目标用 `BETTER_AUTH_URL` 的 origin 验证签名，PostgreSQL 约束保证每把公钥的随机数只能使用一次。接口限于测试与部署环境，只接受有效登记密钥对所属投递的操作。签名规范见 [ADR 0126 §8](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md#8-推送密钥)。
- Web 与 Worker 通过统一对象存储保存业务媒体；自动化测试使用进程内 Fake Object Storage，本地开发和部署环境都可使用两进程共享的 `local` Adapter 持久化到各自的宿主机挂载目录，也可使用 S3-compatible Object Storage Provider。[ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md) 的 2026-10-15 修订接受少量勋章图片的本地持久化特例：管理员上传素材保存到按环境隔离的宿主机挂载目录；`BADGE_ASSETS_LOCAL_ROOT` 指定目录，staging／production Compose 已分别声明独立挂载，真实主机部署及跨重启／回滚验收仍待完成；不改变其他媒体的对象存储边界。

### Worker

- 与 Web 同仓构建，作为独立 Node.js 进程运行，入口为 `src/worker/index.ts`；
- 共享的 MP3 编码模块使用 `server-only` 边界标记。`pnpm dev:worker` 的源码子进程启用 `react-server` 条件，Worker／Operations 的 `tsup.config.ts` 将该标记解析为空模块；直接以 Node 执行引用编码器的 TypeScript 入口时，同样使用 `node --conditions=react-server --import tsx <入口>`。
- 从 PostgreSQL 领取后台文本生成、内容音频、配音包导出和导入任务，复用领域 Service 与 Provider Adapter。待配音文本不超过 500 条时由 Web 直接返回，超过 500 条由 Worker 后台打包。音频可通过非生产 Fake、讯飞流式 WebAPI、腾讯云 TextToVoice 或本地语音服务生成，并由统一 Object Storage Provider 写入 `media`。
- 无任务时按配置轮询，支持受控并发与信号优雅停止；
- 领取任务使用 `FOR UPDATE SKIP LOCKED` 或等价语义；Job 记录 `attempts`、`maxAttempts`、`availableAt`、`lockedAt`、`lockedBy` 与 `lastError`，超时任务可回收，重试有上限和退避；新增任务类型复用这套领取与重试机制；
- 同一 Worker 从独立的购买对账记录中领取微信虚拟支付查单与补确认发货工作；购买事务、重试与沙箱边界见[购买契约](../api/store-contract.md)，不调用内容 Agent。
- 任务执行、重试、调用限制与 Draft 持久化的当前实现统一见[内容生命周期与 Agent 边界](content-lifecycle-and-agent.md)。
- 账户到期关闭与身份记录留存由下述 Operations 定时入口处理，不依赖常驻 Worker 或管理端访问。

### Learner Identity Operations

- `scripts/learner-identity/maintenance.ts` 随 `pnpm build:ops` 编译为 `dist/ops/learner-identity/maintenance.js`，沿用同一 Application Release 镜像；`finalize-closures` 调用 `LearnerIdentityService.finalizeDueClosures()`，每次默认最多 10 个申请，`prune-records` 调用 `pruneExpiredLearnerIdentityRecords()`，截止时间由 Service 取当前时间，不开放期限覆盖参数。
- 独立进程先从数据库初始化业务时区，再使用 `createProductionLearnerIdentityService`，保留 Learning Facts、头像、题目反馈与阅读点赞的生产 Participant；不调用 LLM、TTS 或登录 Provider。身份释放、匿名化、参与者门禁、五分钟租约和一分钟失败退避均由既有 Service／Repository 负责，不改变七天等待期或 ADR 0030 的取消语义。
- 每个环境使用独立的 rootless Podman Operations 容器和两组 systemd timer／oneshot 实例。只读取本环境 `runtime.env` 的应用凭据和 `release.env` 的镜像；与部署／迁移共用发布锁。关闭每五分钟触发，留存清理每小时触发，周期集中在 `deploy/systemd/contexta-learner-{closures,retention}@.timer`，操作步骤见[部署手册](deployment.md#93-账户到期关闭与身份记录留存)。
- 每次记录 JSON 开始、结束、运行 ID、环境、耗时及完成／延后／删除数量；异常只记录稳定失败码，不输出异常正文、SQL、身份、Token 或凭据。存在延后或运行异常时退出码为 1，下个 timer 周期继续执行。代码与本地 PostgreSQL 验证不代表目标主机定时执行已经验收，剩余状态见[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md#账户到期关闭与身份记录留存2026-11-21)。

### 可选本地语音服务

`services/tts-provider/` 与业务代码同仓，以独立 Python 进程运行。它只接受受鉴权的文本与登记音色并返回音频字节，不连接业务数据库、不保存任务或生成音频，不随 Node Application Release 镜像构建。每个进程按 `TTS_ENGINE` 加载 Qwen3-TTS（默认）、VoxCPM2 或 Kokoro，各用独立 Conda 环境（[ADR 0061](../decisions/0061-select-one-tts-engine-per-provider-process.md)）。Qwen3-TTS 和 VoxCPM2 要求 CUDA，Kokoro 可用 CUDA 或 CPU，由 `TTS_DEVICE` 控制（[ADR 0125](../decisions/0125-run-kokoro-on-cpu-across-platforms.md)）。

模型从 ModelScope 下载到仓库外的可配置目录，启动时校验权重与登记音色所用文件的哈希，再从本地加载。设计音色的固定参考文件可在 `services/tts-provider/voices/<engine>/` 随仓库分发，并由 `TTS_VOICE_DIR` 读取。长文本在服务内分组后合成为一段完整音频，推理子进程串行处理，超时后终止并重载。业务 Worker 通过 `contexta-tts-provider` Adapter 调用该服务，在单次调用期限内等待忙碌或重载。HTTP 地址限本机或局域网，服务只开放给本地或测试环境。部署步骤和内部 HTTP 协议见[运行手册](../../services/tts-provider/README.md)，服务边界与音色文件约束见 [ADR 0059](../decisions/0059-co-locate-stateless-local-tts-provider.md) 和 [ADR 0060](../decisions/0060-use-designed-voice-references-and-serve-whole-passages.md)。跨机真实联调尚未完成。

### 可选 CLI Bridge Provider

`services/cli-bridge/` 是独立构建的 Go 运行单元，按 [ADR 0116](../decisions/0116-reach-client-only-models-through-a-cli-bridge.md) 为离线内容生成提供官方 CLI 调用。每个实例绑定一种引擎和一个上游账号，HTTP 监听限回环或私网地址，使用 Bearer 令牌鉴权。Codex 优先按并发数常驻 app-server 进程，每个进程一次处理一个调用并为其创建临时线程，启动不可用时回退到 `codex exec`。Antigravity 同样按并发数常驻 ACP 进程，每次调用开新会话。调用预算包含排队，常驻会话超时后先发协议取消，超出宽限期再终止 CLI 进程树。Bridge 不连接业务数据库、不保存生成内容，独立于 Web／Worker 构建及应用镜像。配置、开发启动和 HTTP 契约见 [CLI Bridge 运行手册](../../services/cli-bridge/README.md)。

### PostgreSQL

全部表的用途与主要关系见[数据库表速查](database-tables.md)。

- 业务事实来源；
- Drizzle Schema 定义模型；
- SQL migration 是生产数据库变更的唯一入口；
- 集成测试使用真实 PostgreSQL；
- 音频和大型媒体不保存为数据库二进制；TTS Provider 的加密凭证、不可变版本、音色能力、连接检查和环境开放属于模型厂商治理事实，不进入 Revision 或 Client DTO。

学习者身份模型位于 `src/db/schema/learner-identity.ts`，与管理员账号完全分离。外部 Provider Subject、Client Token 与手机号分别保存带密钥摘要或加密值，原始 Provider Credential 不离开 Adapter 调用；登录、安全、资料、手机号、Session 和注销操作写入最长六个月的追加式记录。账户关闭由七日等待期、单用途恢复凭证和 Closure Participant 协调，最终只保留不可反查身份的最小关闭证明。现行决策见 [ADR 0026](../decisions/0026-adopt-reversible-waiting-period-and-irreversible-learner-account-closure.md)与 [ADR 0033](../decisions/0033-reuse-unclaimed-phone-identities-without-cross-account-merge.md)。

本地和生产都按最小权限拆分连接角色：

- `contexta_migrator`：数据库和 `public` Schema 所有者，仅用于 migration；
- `contexta_app`：Web 与 Worker 运行账号，只拥有业务表数据读写权限；
- `contexta_mcp_reader`：数据库工具只读账号，角色默认事务为只读并设置短超时。

应用运行时不得加载 migration 凭证。`pnpm db:bootstrap` 通过 `scripts/db/` 下的可重复 SQL 初始化本地角色、数据库和默认权限；随机密码只保存在 Git 忽略的本地环境文件中。

## 3. 依赖方向

```text
app page / Route Handler / Server Action / Worker
                       ↓
                module service
                       ↓
          domain rules / repositories
                       ↓
        database / provider adapters / logger
```

内容方案页面额外使用一条受隔离的交互依赖：

```text
Agent UI leaf / protected stream Route Handler
                       ↓
       AI SDK adapter / Contexta Agent runtime
                       ↓
     proposal service / provider adapter
                       ↓
       PostgreSQL / independent Worker
```

AI SDK UI message 和 Tool Part 只能存在于交互适配层。领域 Service、Repository、Worker Job 和正式 Client DTO 只使用 Contexta 自有契约；刷新后的会话、Proposal、批准和任务状态从 PostgreSQL 重建。

禁止：

- Route Handler 内直接堆积业务规则；
- 管理端通过 HTTP 请求自己的 `/api/v1`；
- Client Component 导入数据库、密钥或供应商 SDK；
- Provider adapter 直接批准内容或激活 Release；
- AI SDK Tool 直接执行方案应用、批次入队、审核、发布、权限、SQL、Shell、文件系统或任意 Web 操作；
- 页面依赖数据库行结构。

内容领域当前约定（当前代码入口与生命周期见 [内容生命周期与 Agent 边界](content-lifecycle-and-agent.md)）：

- `content/service.ts` 提供基础词条、内容来源 CRUD 与审核服务；独立 `/dashboard/word-library` 通过同一模块的 `listBaseWords` 只读取基础 Word 与登记人，维护复用已有命令与审计（ADR 0095）；`theme-service.ts` 管理独立于来源的主题、追加场景范围修订与可用性门禁，`revision-content-service.ts` 管理人工录入及草稿编辑。基础 Word 全局唯一，词条与主题都不绑定来源（ADR 0113）。页面只消费 DTO，不复制领域规则；
- 权限在 Service 层再次校验（`hasAdminPermission`），不依赖页面隐藏按钮；
- 所有变更写 append-only 审计；Revision 状态变更与审计写入处于同一数据库事务（`appendAuditLog` 支持事务句柄），状态条件更新（`where status = 期望值`）防并发覆盖；
- 词条 lemma 归一化与 LIKE 转义等纯规则在 `word-rules.ts` 独立成模块，可直接单测。
- 词本元数据与成员管理由 `src/modules/content/generation/wordbook-service.ts` 提供；词本固定一个用途及主题，元数据编辑不改绑。内容查询、复用、编辑、审核、音频与发布按 `(Word, purposeId, themeId)` 定位，允许待生成成员，不用其他主题内容补位。Wordbook 不绑定单个方案；归属规则与尚未执行的旧数据转换边界见 [ADR 0091](../decisions/0091-scope-content-by-purpose-and-source-owned-theme.md)。
- 词本封面由 `src/modules/content/wordbook-cover-presets.ts` 注册不可变 key、名称和资源路径。所有创建路径（手动新建、方案确认自动建本、内容迁移导入）通过 `pickRandomWordbookCoverPresetKey()` 随机分配一次，后续元数据编辑、归档和读取均不重新分配；key 只由 Zod 校验，数据库不保存 key 列表（[ADR 0101](../decisions/0101-own-wordbook-cover-keys-and-titled-images-on-the-server.md)）。更换沿用 `content.update`，在词本锁内核对预期封面，与前后 key 审计一并提交；并发旧选择返回冲突。
- `public/wordbook-covers/` 是随版本部署的静态预设库，包含展示图、卡片图和缩略图，standalone 继续通过原有脚本复制。展示图与卡片图对外使用 `/wordbook-covers/titled/<wordbookId>/<cover|card>-<hash>.webp`：Route Handler 读取当前 key、中文名与 `titleEn`，用 `fontkit` 把仓耳渔阳体 W05 与 Satoshi 700 排成矢量路径，再由 sharp 合成到预设图上半部分的留白区，以不可变缓存返回，不落存储；书名、封面或渲染版本变化即产生新 URL。缩略图始终是无字预设图（ADR 0101 §4、§6）。词本中文名最多 12 个字、英文名最多 64 个字符，且必须能被两种字体显示（ADR 0101 §5）。原图追溯与输出校验见 `resources/wordbook-covers/`，不提供运行时上传、删除或任意 URL 输入。管理端 DTO 返回受控相对资源路径；Client Experience Assembler 将其解析为受控 `cover.url` 与 `cover.thumbnailUrl`。封面是 Wordbook 当前展示元数据，不冻结进 Release Item，也不修改学习事实；后续对象存储只替换服务端解析实现。
- 学员上传的自定义头像按 [ADR 0076](../decisions/0076-store-learner-uploaded-avatars-in-object-storage.md) 由 `POST /api/v1/me/avatar` 接收，`src/modules/learner-identity/avatar-*.ts` 重新编码为 256×256 WebP 后写入 `media` Bucket，再由 `GET /api/v1/learner-avatars/{avatarId}` 代理读取并长期缓存；上传只接受微信小程序会话，受 `LEARNER_AVATAR_UPLOAD_ENABLED` 控制。替换后的旧对象由每日存储维护按精确 Key 删除，账户关闭由 `learner-avatars` Closure Participant 删除。
- `public/avatars/v1/` 保存 20 张预设头像的发布源文件，副本发布到 Garage 独立 `public-assets` 桶。首次注册由服务端随机选择并保存头像 ID，正式 DTO 与管理端使用服务端 `/avatars/v1/<presetId>.webp` 地址；`beforeFiles` rewrite 优先交给读取路由，服务端按 `avatar_preset` 用途覆盖或全局默认读取本地文件或公开桶的 HTTPS 入口，再返回图片字节。成功响应一年不可变缓存，错误不缓存，不静默回退。fixture 可直接使用 `https://assets.mycontexta.com/avatars/v1/`，不与正式 DTO 共用 Origin。替换图片升级目录版本；见 [ADR 0088](../decisions/0088-serve-preset-avatars-through-server-storage-routing.md)。工作区与本地参数已验证，远端应用未部署。
- `public/buddy-assets/` 是随 Web 版本部署的九套基础形态，以及斑点狗、小牛各三套进阶形态素材包，源包与制作记录在 `resources/buddies/`。发布脚本校验内容并生成不可变公开路径与服务端注册索引；公开清单接口由服务端解析完整图层 URL，长期缓存图层文件，不使用 Garage 或签名 URL。协议见[伙伴素材包 Client API 契约](../api/buddy-assets-contract.md)。
- `ClientReleaseReader` 是正式 Client API 的内容查询 seam，读取 available 目录、已知吊销 metadata、绑定 Release 的成员分页和完整冻结 Item；分页读取与激活/吊销共享词本事务锁，避免单页混合版本。它返回供服务端 Assembler 使用的已校验快照源，不是可直接序列化的公开 DTO。
- `MediaPlaybackService` 是正式 Client 音频签发 seam；授权、限速与失败语义见[语音与音频](speech-audio.md#6-client-播放)。
- Agent、Provider 治理、执行与追溯的模块职责统一从[当前代码入口](content-lifecycle-and-agent.md#7-代码与测试入口)定位。

学习者身份领域（`src/modules/learner-identity`）当前约定：

- `LearnerIdentityService` 是 Client API、管理端与 Worker 的共同入口；协议层不得复制状态门禁、Token 轮换、手机号绑定或注销规则；
- 微信、QQ 与微信手机号只通过 Adapter 返回已解析的主体事实，数据库不保存 code、Provider Access Token、微信 `session_key` 或 QQ Credential；正式 Adapter 由 Client API 生产组合注入，真实 Provider 联调仍需使用已登记应用凭证单独验收。微信和 QQ 官方固定 HTTPS endpoint 要求查询参数时，Adapter 按官方协议发送，应用不得记录完整出站 URL；反向代理不得记录 QQ callback query。Contexta 自有跳转 URL 仍只允许一次性 handoff code 或稳定错误码；
- 当前上线与验收聚焦微信小程序；H5 正式入口和短信登录暂缓，既有 QQ OAuth 保留但不作为当前上线目标；
- 微信登录请求可附带匿名客户端上下文：随机安装实例 ID、真机或开发者工具、操作系统和公开应用版本。服务端不接收硬件标识或设备指纹；旧 Client 缺少上下文时仍可登录。相同账户、渠道和安装实例再次登录时，事务内撤销该实例的旧 Session 及 Access Token，再签发新 Session；不同安装实例分别保留，管理端以截断实例 ID 和客户端环境区分；
- 手机号是可选的受保护外部身份。手机号首次绑定消费新鲜 `phoneCode`；更换不同号码还需新鲜 `loginCode` 重新确认当前微信账户。命令强制使用幂等键并保存脱敏响应，账户锁内再次核对绑定前状态；原始 code 不持久化；
- 未占用手机号绑定到当前微信账户；手机号已属于另一活动账户时只返回不可枚举的 `PHONE_ALREADY_BOUND`，不得转移手机号、重新挂接 Provider、合并账户或迁移学习及资产数据。未来 H5 短信登录若命中微信先行绑定的手机号，必须恢复该手机号已经所属的账户；若 H5 手机号账户先存在，另一微信账户后续绑定同号仍拒绝；
- 微信关闭重新认证通过 `POST /api/v1/auth/wechat/login` 的 `purpose=account-closure` 消费新鲜 login code，只返回十分钟单用途 Closure Reauth Token，不创建普通 Session；微信与 QQ 随后共用 Provider-neutral 的关闭申请命令。关闭申请和取消均按账户、命令与 `Idempotency-Key` 保存脱敏请求摘要和资源身份，重放不再次消费 Provider 凭证或执行 mutation；
- 来自 Client 的登录与会话事件记录请求方 IP，随记录保留 180 天；会话签发时用 ip2region 离线解析登录地，只保存国家、省份、城市，不保存运营商或 IP。数据文件由主机只读挂载，缺失或解析失败时登录照常完成、登录地为空。IP 只在 admin 可读的学员详情展示，见 [ADR 0072](../decisions/0072-record-learner-login-ip-and-resolve-region-offline.md)；
- 管理端只读取遮罩 DTO。学习摘要通过 Learning Facts 实现的 `LearnerActivitySummaryReader` 按多个 `accountId` 批量读取，不使用估算、假数据或空壳摘要；
- Closure Participant 必须对同一关闭请求幂等。任何必需参与者未成功时，协调器都不会把账户标为已关闭。

Learning Facts 领域（`src/modules/learning-facts`）当前约定：

- `LearningFactsService` 是正式 Client API 的领域入口，提供冻结 Session、追加事件、学习状态、进度、收藏、Current Wordbook、账户级七日新词统计与吊销墓碑；`getTrainingSession` 按账户恢复仍有效的冻结会话，`getLearningState` 聚合当前词本、多个可恢复会话、相关词本进度/吊销状态和最近学习时间。有学习历史的吊销墓碑保留被吊销 Release 的 Word、基础发音和 Sense 白名单只读投影，但不提供词卡阅读或题目内容；
- 创建命令以 `wordbookId + releaseId + releaseItemId` 校验当前发布，Word 从 Release Item 派生；Session 冻结 `practice | review` purpose、Release、Revision、Snapshot Hash 和题目集合，不接受 Client 提交正确性、分数或完成状态；
- `Learning Event`、题目状态、Session Version、完成/复习和活动投影在一个事务内提交。每个 `(account, wordbook, word)` 最多一个 `inProgress` Session，不同单词可并行，skip 保持 pending；
- Release 激活与吊销通过事务 participant 原子 supersede/revoke 相关 Session；Learner Identity 生产组合使用真实活动摘要 reader 与关闭 participant，关闭时删除可恢复投影并将不可变事件和 Session 改为匿名主体引用。

学习奖励领域（`src/modules/learning-rewards`）在 Learning Facts 接受事件的事务内计算逐题 XP、首次 Word Completion 积分、每日题目计数与徽章；账本和兑换历史只追加，余额由账本读取。账户级 Service 提供每日目标、练习日、账本分页，以及 [ADR 0049](../decisions/0049-register-buddies-with-server-delivered-asset-bundles.md) 九只伙伴的目录、免费领取、积分兑换与切换，并从目录提供已发布的素材包地址；旧宠物账本只保留历史追溯。Client 契约见[学习奖励 API](../api/learning-rewards-contract.md)。`/dashboard/settings/parameters` 的奖励规则分区只允许管理员管理代码注册的全局 Reward Rule、题型覆盖与重复练习每日上限，保存或删除后影响随后接受的事件；同页伙伴定义分区管理伙伴与形态名称（`learning_buddy_names` / `learning_buddy_form_names`，只存与代码默认不同的覆盖）以及七只付费伙伴的价格和上架状态。同页勋章定义分区由 `admin-badge-service.ts` 管理初始默认值的运营覆盖及新增稳定定义，图片处理复用 `src/modules/badge-assets/local-store.ts`；目录、发布版本引用与审计在同一事务提交。配置排他锁与学习／账户创建事务共享锁保证目录快照一致，配置保存不触发授予。该服务还管理停用／恢复，以及仅未曾授予的新增定义的删除；授予与配置共享锁边界，曾经授予标记与首次获得同事务提交，账户关闭不清除此无身份标记。成长概览保留全部启用定义及该账户已获得的停用定义。管理变更均在同一事务记录审计。

账户等级最高 30 级和进阶形态身份由 `src/modules/learning-rewards/buddy-progression.ts` 注册；累计 XP 门槛与各形态所需等级保存于 `learning_account_levels` / `learning_buddy_form_levels`，由 `admin-progression-service.ts` 在 `/dashboard/settings/parameters?section=rewards&tab=levels` 管理，`progression-repository.ts` 按请求读取当前参数。保存要求 Lv 1 为 0、连续等级、整数且门槛严格递增；若会使任一活动账户降级则拒绝。配置排他锁与 XP / 解锁事务共享锁保证检查和保存不与入账交错，修改与审计原子提交。`buddy-form-repository.ts` 在 XP 事务与账户锁下补齐永久解锁；调高形态所需等级不撤回已有解锁，所有权记录保存每伙伴选择。API 与素材边界见[学习奖励契约](../api/learning-rewards-contract.md)和[伙伴素材包契约](../api/buddy-assets-contract.md)。进阶注册表当前登记斑点狗的 `detective`、`street-cool`、`gentleman`，每个形态须有已发布素材包。

[ADR 0071](../decisions/0071-register-onboarding-goal-presets-and-daily-achievements.md) 的账户目标由 `goal-plan-service.ts` / `goal-plan-repository.ts` 管理，管理配置由 `admin-goal-service.ts` 在参数工作台的每日目标分区维护。配置锁保护两题映射快照与引用删除，账户奖励锁串行化目标修改、时段接受和学习事件达成判定。完整完成事件记录按日完成词；ADR 0083 的 `practice-clock-service.ts` 按服务端接收心跳生成区间，状态按账户、Client Session 与 Training Session 隔离，旧绝对时间区间写入已停用，时间区间取账户并集；首次整体达成与题数勋章分开。账户注销清理新增个人记录，业务日历迁移重建日期投影而保留已授予事实。路径、边界与 Client 交接见[学习奖励契约](../api/learning-rewards-contract.md#三项目标契约810adr-0071)。

[ADR 0050](../decisions/0050-preview-question-xp-and-scope-rules-by-question-type.md) 的首次 XP 按账户与稳定题目的有效处理历史判定。`xp-rules.ts` 统一题型覆盖与默认回退，`repeat-xp.ts` 从既有事件和账本读取系统自然日重复额度，`xp-preview.ts` 在账户锁下读取逐题预告；预告不预占额度、不记账。`buddy-progression.ts` 从同一参数快照投影账户等级与 Session 升级结果，奖励概览在同一账户事务读取 XP 与等级。每日目标修改在 `learning_daily_goal_history` 追加历史，`daily-statistics.ts` 按日末有效目标及每日题目事实返回近七日统计；旧日期缺少目标历史时不回推。[ADR 0058](../decisions/0058-return-daily-reward-summary-by-wordbook-and-wordbook-learning-totals.md) 的今日汇总由 `today-summary.ts` 在单条语句内从每日题目事实、账本与 Word Completion 读取账户合计和分词本拆分，题目归属当天首个事件所在的词本；词本的开始学习时间与累计答题数由 Learning Facts 按账户一次聚合，均不新增存储。API 字段和按环境参数初始化步骤统一由[学习奖励契约](../api/learning-rewards-contract.md)维护。

## 4. Next.js 数据与交互

- 首屏查询放在 Server Components；
- 管理端变更优先使用 Server Actions；
- 内容运营交互使用受保护的内部流式 Route Handler，其余管理端写入由 Server Action 委托领域 Service；
- C 端、Webhook 和外部协议使用 Route Handlers；
- Client Components 只承担表格选择、表单交互、弹窗、预览和必要轮询；
- 修改成功后使用 Next.js revalidation 刷新服务端事实；
- 发布、回滚和权限变更不做乐观更新。

## 5. API 基线

账户勋章边界见 [ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md)。初始五银二金七枚由代码维护默认目录及固定判定，业务配置允许维护文案／图片并新增有限动作与阈值定义。`badge-definition.ts` 与 `badge-catalog-repository.ts` 合并默认值和数据库覆盖；学习授予复用既有事件事务，`badge-grants.ts` 保持账户内幂等。`learning_badge_wordbook_completions` 记录每个账户／词本的真实首次完整完成事实，不跟随发布成员变化重算。账户创建事务静默授予当前目录中的注册动作勋章；`welcome-backfill.ts` 仅受控补发初始欢迎勋章，日期取原始 `createdAt`，实际执行时间另行审计。登录响应不增加通知字段。

当前公开契约为 `8.0.0`，成长概览的 `badgeAssets` 返回包含服务端名称、说明、等级及完整图片 URL 的现行目录；标识支持后台新增项。协议字段及 Client 接入要求统一见[学习奖励 Client API 契约](../api/learning-rewards-contract.md)。`public/badge-assets/` 保留七组默认图片，运行时仅补齐到本地持久化目录；`/badge-assets/` 在静态文件匹配前改写到只读 Route Handler，校验初始或已提交发布版本后提供一年不可变缓存及公开 CORS。上传版本先完整写入彩色／灰度文件，再提交目录引用；历史版本保留，恢复默认清除覆盖。真实主机挂载、Client 来源锁定、微信加载与正式部署仍待验收。

- 前缀：`/api/v1`；
- JSON：`camelCase`；
- 数据库：`snake_case`；
- 输入和输出由 Zod 约束；
- 错误形状：`{ code, message, requestId, details? }`；
- 写操作按风险支持 `Idempotency-Key`；
- 日志和响应通过 `requestId` 串联；
- H5 正式入口当前暂缓；未来手机号短信登录也不得创建服务端匿名账户，未认证请求不获得学习写能力；
- 第一版作答同步计划使用 session events，服务端内部仍写入不可覆盖的 attempt 事实。

正式 Client API 在 Client 联调前生成并提交版本化 OpenAPI；Better Auth 的 `/api/auth` 是管理端内部认证入口，不替代 `/api/v1` 正式 Client 契约。

`/api/v1` 的路由入口统一记录 request/response 摘要，失败时补充脱敏错误响应、校验字段和异常链；正常响应内容与认证请求体不写入日志。字段白名单、日志级别和本地／线上查询方法见[Client API 请求与错误日志](client-api-logging.md)。

`src/modules/client-api` 是正式 Client 传输契约的唯一代码入口：Endpoint Contract Registry 同时声明鉴权、幂等、Zod 输入输出、状态码与稳定错误码，Client Experience Assembler 只映射领域 Service 和冻结 Release Snapshot。`docs/api/openapi.v1.json` 与 `docs/api/fixtures.v1.json` 由同一代码源确定性生成。使用 `pnpm api:generate` 更新产物、`pnpm api:check` 检查漂移，使用 `pnpm api:compat <baseline>` 检查锁定基线的破坏性差异；诊断路由 `/api/v1/status` 不进入正式契约。具体业务 Route Handler 按同一 Registry 接线，不能复制公开 DTO。 Release Item 的英美发音、词卡阅读和题目语境音频字段继续允许省略或 `null`；新 v2 Snapshot 对未交付音频明确冻结 `null`，不增加协议必填项，见 [ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md)。夹具包含无音频与部分音频的 Release Item 和 Training Session，Client 按实际文件 hash 同步锁定。

学习奖励 Client API 已进入 Registry 和生成的 OpenAPI，协议与未完成的跨仓联调见[学习奖励 Client API 契约](../api/learning-rewards-contract.md)。

## 6. 管理端状态分层

- PostgreSQL/Server Components：内容、任务、Release、权限等服务端事实；
- URL `searchParams`：筛选、排序、Tab 和分页游标；
- React Hook Form：编辑表单和字段错误；
- 局部 React state：弹窗、展开面板和当前页选择；
- Context/Cookie：主题和少量界面偏好。

第一阶段不默认引入 Redux 或 Zustand。当前认证状态由数据库 Session、Server Components 和受保护 Cookie 承载；任务轮询出现后可以评估 TanStack Query；复杂跨路由草稿、离线编辑或 Undo/Redo 出现后可以评估 Zustand。

## 7. 样式与可访问性

管理端是中性、专业、高密度的“Edition Loom 内容运营界面”。通用组件视觉语言采用冻结在 `next-shadcn-dashboard-starter` v2.0.0 的 shadcn base-nova 基线（`src/components/ui`，无头原语为 `@base-ui/react`），并参考 Vercel preset 的非品牌结构纪律；Agent 工作台按 ADR 0011 以固定 AICSS 源码作为对话内业务组件的视觉参考，但必须改用 Contexta DTO、令牌、字体与可访问性契约，不直接依赖其 React 包或演示状态。完整规范见 [管理端 UI 规范](../design/README.md)，要点：

- 当前色板为 Zinc 冷灰黑白 Light / Dark 与低面积紫色；`globals.css` 顶部集中维护可手动替换的两组色板，强调色统一为直接定义的 `accent` 系列，其他组件角色通过稳定别名消费；用途与换色步骤见管理端 UI 规范；
- 主题三档预设（跟随系统/浅/深）存 Cookie，beforeInteractive 内联脚本在 hydration 前解析，避免闪烁；
- 主操作与焦点具有独立色板角色，当前主操作引用 accent / accent-foreground，焦点引用 accent；全局默认 `:focus-visible` 轮廓颜色使用 `ring`，避免未单独定义颜色的焦点回退为浏览器蓝色；Sheet 容器与页面焦点回落容器不绘制整块轮廓，内部控件保留键盘焦点提示。强调角色用于链接、选择、进度与消息浅底，Composer 共用 ring 焦点；
- 普通静止表面使用边界和留白建立层级；管理端主内容岛使用专用投影，其他克制投影用于真实浮层、瞬态控件指示面与已登记的卡片交互态；
- 拉丁 UI、数字与英文学习内容统一使用 Satoshi；学习对象继续使用 `.ctxa-type-word` 并标注 `lang="en"`；运行时注册 300/400/500/700/900 五个官方字重，当前组件主要消费 400/500/700，300/900 作为正式预留；中文回退系统字体，技术标识使用等宽字体；
- 管理端通用界面图标统一使用 `lucide-react` 的具名静态导入；品牌标志等专有图形保留项目内 SVG（`src/components/brand-mark.tsx`），不与其他通用图标库混用；
- 有相邻文字的装饰图标对辅助技术隐藏，纯图标按钮必须有可访问名称；桌面可保持 32px 可视控件，768px 以下或粗指针环境的交互命中区至少 44×44px；
- 正文至少 16px；表格、控件和需要连续阅读的辅助说明使用 `text-sm`，徽章、时间、编号及其他短促密集的元信息可以使用 `text-xs`，但不得承载正文、表单内容、关键操作文案或长段说明；焦点使用可见的 3px ring，状态不只依赖颜色；
- 登录页提供字段级错误、提交中状态、键盘可达控件和恢复提示；
- 支持 `prefers-reduced-motion`；
- CSP 由 `src/proxy.ts` 在请求时读取运行配置生成，不在开发机编译时冻结环境域名；`media-src` 默认允许同源与浏览器生成的 `blob:` 音频地址（用于即时克隆试听），使用 S3 时额外允许已校验的 `OBJECT_STORAGE_ENDPOINT` 精确 Origin；`blob:` 不扩展到脚本、连接或其他来源规则；`font-src` 额外允许公开资源入口 `publicAssetsOrigin`，用于加载 Satoshi（ADR 0119）。staging/production 启用 `upgrade-insecure-requests`；本地 HTTP 开发允许同源 WebSocket，并仅在 `next dev` 中允许 Webpack React Refresh 需要的 `unsafe-eval`，避免静态资源被错误升级为 HTTPS 或客户端水合被 CSP 阻断；
- 本地开发默认 Origin 为 `http://127.0.0.1:3100`，不复用可能被其他 H5/PWA 项目注册 Service Worker 或缓存安全策略的 `localhost` Origin；Better Auth 本地 base URL 必须保持一致。通过公网域名访问本地开发服务时，将 `BETTER_AUTH_URL` 设置为该入口的完整 Origin；`next.config.ts` 自动将其 hostname 加入 `allowedDevOrigins`，同时保留 `127.0.0.1`，修改后重启开发进程。`pnpm dev` 监听所有网卡，局域网设备可通过本机 IP 访问；需要代理访问境外 Provider 时，在 `.env` 写入 `HTTPS_PROXY`／`NO_PROXY` 并改用 `pnpm dev:proxy`、`pnpm dev:worker:proxy`，Node 只在进程启动时读取代理开关，`.env` 中的 `NODE_USE_ENV_PROXY` 不会生效；
- 不使用 emoji、AI 紫色渐变、外发光或无语义装饰图表；
- 共享 UI 组件以上游 v2.0.0 固定 commit 手动 vendor 维护，禁止运行 `npx shadcn add`；除五类允许差异外，所有视觉差异必须在设计工程规则中登记。

## 8. 部署目标

当前 Deployment 使用中国大陆单台 Ubuntu Server 24.04 LTS，同时承载逻辑隔离的 staging 与 production。微信小程序是唯一发布验收基线，复用对应环境的 `/api/v1`；H5 与 QQ 保留的工程能力不再成为云环境配置或启动前置条件。staging 与 production 都强制真实 Provider 模式、微信身份所需密钥和 HTTPS Origin；未来恢复 H5 时，其五项 QQ/H5 配置必须整组出现，浏览器 Origin、API CORS、Host-only Refresh Cookie 与固定 Provider callback 仍按精确 HTTPS Origin 配置。

Application Release 由 tag、commit、源码制品和 SHA-256 标识。开发机按 [ADR 0074](../decisions/0074-compile-releases-on-the-developer-machine.md) 编译 tag 源码并随 GitHub Release asset 通过 SCP 上传，服务器在受限 Podman builder 中安装 Linux production 依赖并组装一次 OCI 镜像；staging 验收与 production Deployment 必须使用同一镜像 digest。Application Release 晋级不复制数据库、账户、内容或 Wordbook Release。

nginx 或其他入口代理的 access log 必须使用不含 query string 的 URI 字段，或至少对 `/api/v1/auth/qq/callback` 完全删除查询参数；不得把 QQ authorization code、state、Contexta handoff code、Cookie 或 Authorization 写入 access/error log。应用日志同样不得记录完整入站 callback URL 或 Provider Adapter 的完整出站 URL。

```text
中国大陆单机（2 CPU、4GB、60GB SSD、5Mbps）
├── host nginx + Certbot
├── contexta-infra
│   ├── PostgreSQL 17
│   ├── Garage
│   └── Garage WebUI（仅回环地址 + SSH 隧道）
├── contexta-production
│   ├── Web
│   └── Worker
└── contexta-staging
    ├── Web
    └── Worker（默认停止）
```

三个独立 Compose project 由专用 `contexta` 用户以 rootless Podman 运行，Nginx 仍由主机 systemd 管理。一个 PostgreSQL 进程承载 `contexta_staging` 与 `contexta_production` 两个独立数据库，每个数据库分别使用 app 和 migrator 角色；两环境密钥和全部业务数据不共享。

Garage 通过统一 S3-compatible Object Storage Provider Adapter 接入，当前固定 Garage v2.4.1、`/srv/contexta/infra/garage/` 下独立的 metadata/data 持久化目录和复制因子 1；这是低成本单节点选择，不提供磁盘或节点冗余。业务上传只使用 `media` / `transfer` 逻辑角色，真实 Bucket 与凭据只存在于环境配置。Adapter 固定使用 Signature V4 与 Path-style，不依赖 Bucket 子域、Garage SDK 或管理 API。S3 通过 `objects.mycontexta.com` 的 HTTPS Endpoint 提供短期签名访问，六个业务桶保持私有。预设头像另由 `public-assets` 桶与 `s3_web` 交付，`assets.mycontexta.com` 代理固定桶，公开 `/avatars/` 与 `/fonts/` 读取，不把公开入口用于业务媒体；预设头像正式交付按 ADR 0088，字体 MIME 规范与站点配置见[公开资源运维记录](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/deployment-operations.md#2026-11-05-补充公开字体与-content-type)。已认证 Client 播放入口只签发 URL，音频字节由 nginx 转发至 Garage，不经过 Next.js。RPC、Admin 与 metrics 只允许内部网络访问；完整签名 query string 不得进入 nginx 或应用日志。第三方 Garage WebUI 允许作为基础设施管理员工具部署，但必须固定镜像 digest、只监听回环地址并经 SSH 隧道访问；它不是配置事实来源。详细修订见 [ADR 0036](../decisions/0036-adopt-single-host-staged-artifact-deployment.md)。

- 运行时资源的新写入通过 `getResourceStorageProvider` 按用途选择后端，以数据库系统参数 `storage.resource_overrides.overrides` 为用途覆盖，以同一记录的 `defaultBackend` 为管理员配置的全局后端，再以 `OBJECT_STORAGE_BACKEND` 作为环境默认值。所有环境都支持 local 和 S3；部署环境使用 local 时，Compose 将 `/srv/contexta/<environment>/object-storage` 持久化挂载到容器。已有对象及冻结任务按记录的后端调用 `getObjectStorageProvider`，不重新读取新写入策略；清理、试听和发布核验也遵循这一规则。现有静态资产不自动进入此流程，具体约定与升级见 [ADR 0087](../decisions/0087-route-shared-reference-audio-separately-from-local-content.md) 和[存储运维脚本](../../scripts/storage/README.md)。

主机级容量探针通过只读状态文件控制 Object Storage Adapter 的写入能力，Web/Worker 不直接读取 Garage 数据目录或 Nginx 日志。每日 Operations 容器按数据库中的精确对象事实执行 transfer 保留与无引用媒体清理；数据库 migration、备份 inventory 和恢复哈希核验继续复用同一 Application Release 镜像。异机复制由宿主机 rclone/age 脚本承担，不把 Garage 私有磁盘目录当作可迁移备份格式；完整门禁和恢复步骤见[单机双环境部署流程](deployment.md#92-异机备份与恢复演练)。

当前系统盘使用率达到 70% 时人工检查，达到 80% 时暂停新的批量 TTS、导入和对象写入；媒体达到约 15–20GB 时评估独立数据盘或外部对象存储。月流量达到 300GB 时预警，达到 400GB 或媒体争用开始影响 API 时准备 CDN、独立出口或托管存储迁移。同机 volume 与快照不算灾难备份；外部备份目标与恢复演练已明确延后，当前 Deployment 不得宣称具备高可用或灾难恢复。详细存储取舍见 [ADR 0035](../decisions/0035-adopt-single-node-garage-for-mvp-object-storage.md)。

当前不依赖 CI 产品或镜像仓库。服务器不访问 GitHub；开发机下载或生成带 SHA-256 的 GitHub Release 源码 asset 并经 SCP 上传。宿主机不安装 Node.js/pnpm；`next build` 在开发机执行，Containerfile 只安装 production 依赖并组装镜像。未来引入 CI 时可以改为在 CI 构建并签名同一 OCI 制品，但不得退回到 staging/production 分别构建。

仓库已在 `deploy/compose/` 实现 infra、staging、production 三个独立 Compose project，并由 `scripts/deploy/` 提供双数据库角色初始化、一次性 migration、同一镜像晋级与应用回滚入口。Web/Worker 不加载 PostgreSQL 管理或 migration 凭证；这些资产仍须在目标 Ubuntu 主机完成 rootless Podman、资源压力、重启恢复与真实 Provider 验收。

完整端口、配置目录、初始资源值、首次初始化、staging 晋级、维护窗口、回滚边界与当前实现差距见[《Contexta Server 单机双环境部署流程》](deployment.md)。

### 对象 Key 约定

对象 Key 不承载业务归属：对象属于哪个词条、Revision、槽位或学员，只由数据库记录（音频为 `revision_audio_bindings → audio_assets.object_key`，自定义头像为 `learner_custom_avatars.object_key`）。Bucket 只区分 `media`（永久）与 `transfer`（可过期），前缀只表示对象类别和产生来源。对象通过 `putImmutable` 写入后不覆盖；替换时写入新 Key 并改数据库引用，旧对象由每日存储维护按精确 Key 清理。

| Bucket | 前缀 | 文件名 | 写入方 |
| --- | --- | --- | --- |
| `media` | `tts/<adapterKey>/` | 条目、文本哈希、口音与音色的稳定哈希，新生成固定 `.mp3`（历史 `.wav` 保留） | [Provider 合成](../../src/modules/content/tts/processor.ts) |
| `media` | `tts/import/` | 音频内容 SHA-256，`.mp3` | [TTS 导入包](../../src/modules/content/tts/import-processor.ts) |
| `media` | `learner-avatars/` | `<avatarId>.webp` | [学员头像上传](../../src/modules/learner-identity/avatar-service.ts) |
| `media` | `tts-references/` | `<referenceAssetId>.wav` / `.mp3` | [应用参考音频上传](../../src/modules/content/tts/reference-audio.ts) |
| `transfer` | `tts/imports/` | `<id>.zip` | [TTS 导入包上传](../../src/modules/content/tts/import-service.ts) |
| `transfer` | `tts/bulk-exports/` | `<id>.zip` | [TTS 批量导出](../../src/modules/content/tts/export-service.ts) |
| `transfer` | `content-migrations/` | `<id>.zip` | [内容迁移脚本](../../scripts/content-migration/import-package.ts) |

- 文件名不一定是内容哈希；音频内容的 SHA-256 统一记录在 `audio_assets.sha256`，去重与校验以该列为准。
- 迁移、备份与恢复必须按数据库记录的原 Key 写入对象；改动路径或平铺到 Bucket 根目录都会使引用失效。[ADR 0099](../decisions/0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md) 的迁移 WAV 转码生成新 MP3 对象，使用 `tts/import/<MP3 SHA-256>.mp3`，并同步包清单或目标资产及导入追溯记录；源记录与原对象 Key 不变。
- 新增对象类型时先确定 Bucket 是永久还是可过期，再使用按类别或来源命名的新前缀，不按词本、词条或学员 ID 建立层级；Key 必须满足 [`assertObjectKey`](../../src/modules/object-storage/provider.ts)，并登记到上表。

## 9. 内容生成架构入口

内容运营交互、后台生成、人工审核与后续发布继续位于本仓库的模块化单体边界内。当前流程与代码入口只维护在[内容生命周期与 Agent 边界](content-lifecycle-and-agent.md)，技术设计引用其中列出的 ADR；本页不重复 Agent 版本、字段、调用策略或实施进度。

## 10. 路由职责

本表只记录每个路由的职责与权限边界；页面组合、交互与文案以链接的 UI 规范章节为准，不在这里复述。新增或调整页面时更新本表对应行。

| 路由 | 职责 | 页面组合／决策 |
| --- | --- | --- |
| `/` | 重定向到 `/dashboard`；对外官网由独立 `contexta-site` 静态文件经 Nginx 提供，不属于 Next.js 路由或 Application Release | [官网独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md) |
| `/login` | 管理员登录 | ADR 0006 |
| `/dashboard` | 受保护运营概览：综合数字、管理员可见的学习与注册趋势、生成任务、词条与发布明细 | [运营概览](../design/UI_DESIGN.md#运营概览)；统计与时区见 ADR 0064 |
| `/dashboard/word-library` | 词条管理：基础 Word 的登记、编辑、归档／恢复与批量归档；按用途与主题维护学习优先级。单词为纯文本，不链接内容 | [基础词条管理](../design/UI_DESIGN.md#基础词条管理)；ADR 0095、ADR 0096 |
| `/dashboard/words` | 内容管理：“全部词条／审核队列”承载基础词条在各用途／主题下的内容，进入完整详情做阅读、草稿编辑、审核、音频、历史追溯与人工内容导入；基础词条 CRUD 不在此页 | [内容管理与阅读式详情](../design/UI_DESIGN.md#内容管理与阅读式详情)；ADR 0091 |
| `/dashboard/purposes-themes` | 学习用途（改名、归档、恢复）与内容主题（新建、改名、追加场景、归档、恢复）；旧 `/dashboard/sources` 跳转到主题页签 | [用途主题](../design/UI_DESIGN.md#用途主题) |
| `/dashboard/wordbooks` | 固定用途／主题的词本；成员、审核、音频与发布候选限确切归属；在词本详情一步发布并查看版本记录 | [词本详情与发布](../design/UI_DESIGN.md#词本详情与发布)；ADR 0056、ADR 0057、ADR 0106 |
| `/dashboard/wordbooks/export`、`/new`、`/[packageId]` | 本地管理员查看导出记录、选择词本与内容、查看打包进度 | [ADR 0126](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md) |
| `/dashboard/wordbooks/export/[packageId]/download` | 校验管理员权限和环境，流式下载已完成的词本内容包并写入审计 | [本地内容迁移](deployment.md#本地内容迁移) |
| `/dashboard/wordbooks/import`、`/new`、`/[packageId]` | staging／production 管理员上传内容包、查看逐词预览、选择词本和点名跳过的词条 | [管理端上传与预览](deployment.md#管理端上传与预览) |
| `/dashboard/wordbooks/import/[packageId]/run` | 查看导入进度、逐词本结果和差异，管理员可继续未完成的词本 | [管理端导入与恢复](deployment.md#管理端导入与恢复) |
| `/dashboard/wordbooks/import/[packageId]/audio/[clipId]` | 校验管理员权限和环境，按范围读取包内音频，或跳转到现有音频的短期地址 | [管理端上传与预览](deployment.md#管理端上传与预览) |
| `/dashboard/learners` | admin-only 学习者列表与 URL 驱动的账户详情 Sheet；可恢复学员默认头像，查看、发放与撤销词本权益（ADR 0104）。旧 `/dashboard/learners/[accountId]` 跳转到对应抽屉 | [学习者管理](../design/UI_DESIGN.md#学习者管理) |
| `/dashboard/redemption-codes` | admin-only 兑换码批次的生成、兑换进度与 CSV 导出（ADR 0104）；导出写审计 | — |
| `/dashboard/content-plans` | 内容运营助手，产物面板展示选中方案详情与对应批次 | [内容生命周期与 Agent 边界](content-lifecycle-and-agent.md) |
| `/dashboard/tasks` | 任务中心：批次表格与 Run／Job 执行明细，含取消、重试与带说明重新生成 | [任务中心](../design/UI_DESIGN.md#任务中心) |
| `/dashboard/settings/agent` | 助手配置：Agent 身份、Recipe 澄清文案、Prompt 模板的文案编辑 | [助手配置](../design/UI_DESIGN.md#助手配置)；ADR 0046、ADR 0066 |
| `/dashboard/settings/generation` | 模型厂商：模型产出、用量与费用、音频统计；管理文生模型（模型供应商）、语音模型（TTS 服务与音色）、调用与配置记录。同一时间只启用一个语音服务，新音频任务按系统参数「口音音色」选择音色 | [模型厂商](../design/UI_DESIGN.md#模型厂商)；ADR 0014、ADR 0118 |
| `/dashboard/settings/parameters` | admin-only 业务配置：奖励规则、每日目标、伙伴定义、勋章定义。旧 `/dashboard/settings/rewards`、`/dashboard/settings/buddies` 跳转到对应分区 | [业务配置](../design/UI_DESIGN.md#业务配置)；ADR 0047、ADR 0067、ADR 0071 |
| `/dashboard/settings/audit` | publisher 与 admin 可读的全局只读审计日志，详情展示脱敏元数据 | [审计日志](../design/UI_DESIGN.md#审计日志) |
| 顶栏命令面板（⌘K）／`/dashboard/lookup` | 搜索与侧栏共用注册表的页面与分区，按完整 ID 打开对象；无权或不存在时同样提示未找到。`/dashboard/lookup` 是按 ID 跳转的兼容路由 | [命令面板](../design/UI_DESIGN.md#命令面板)；ADR 0054 |
| `/dashboard/review`、`/dashboard/releases` | 兼容路由，分别跳转到内容管理“审核队列”和所属词本的版本记录或词本列表 | — |
| `/api/v1` | 正式 Client REST API：认证、学习者账户与头像、公开 Release 内容、训练 Session、收藏、当前词本、学习统计、题目问题报告、词卡点赞、学习奖励、伙伴与公开素材清单 | 契约入口 `src/modules/client-api` 与 `docs/api/` |
| `/local-object-storage` | 仅本地开发：为本地磁盘对象提供短时签名上传和下载；staging／production 业务媒体使用 S3 兼容存储（勋章图片例外见 §2 Web） | ADR 0067、ADR 0087 |
| `/wechat/messages` | 微信虚拟支付消息推送与入口验证；独立验签，按配置解密，委托购买 Service 发货及处理退款 | [购买契约](../api/store-contract.md)、ADR 0104 |

## 系统业务时区

[ADR 0082](../decisions/0082-manage-business-time-zone-as-a-system-parameter.md) 将业务时区固定为 `business_calendar_state` 中的值，Web 与 Worker 启动时读取并校验；系统时区和 `TZ` 不改变业务日期。管理员可在业务配置中只读查看，浏览器从服务端 HTML 接收同一值。统一日期工具位于 `src/lib/business-calendar.ts`，Temporal Polyfill 负责日历和夏令时运算；原始时间戳不变。健康检查与学习事务检查进程和数据库状态一致。时区切换不在当前管理端范围，历史切换与回退要求见[部署流程](deployment.md#业务时区切换)。Client 跨仓及生产验收尚待完成。


### 运营概览读取

`src/modules/operational-overview/` 为管理首页和模型厂商概览提供权限裁剪、日期范围、SQL 聚合及进程内缓存。RSC 直接调用 Service，筛选和分页使用 URL；学习数据只向 admin 查询与返回，模型数据只向 publisher/admin 开放。当前任务状态每次读取，存量与发布摘要复用 60 秒，累计与期间聚合复用 5 分钟；缓存失败不写入，手动刷新绕过已有结果并共享同一在途查询。没有 Redis、统计表或定时汇总任务。完整口径、缓存键及性能策略见 [ADR 0064](../decisions/0064-build-operational-overview-from-existing-business-facts.md)，当前验收见 [#71](https://github.com/Olsondy/contexta-server/issues/71)。
