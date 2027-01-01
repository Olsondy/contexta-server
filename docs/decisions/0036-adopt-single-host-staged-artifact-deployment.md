# ADR 0036：采用大陆单机双环境与源码制品晋级部署

- 状态：已接受，实现已提交、待目标主机部署验收；编译位置由 [ADR 0074](0074-compile-releases-on-the-developer-machine.md) 修订为开发机，服务器只组装镜像
- 日期：2026-09-15

> 2026-09-16 实施进展：本 ADR 当时延后的对象存储容量探针、异机备份与隔离恢复路径已由 TTS 工单 13 补充到[单机双环境部署流程](../architecture/deployment.md#9-启动健康与日常维护)。本注记修订下文“当前不部署主机定时探测”和“外部备份方案后续处理”的时间性结论；真实异机目标、外部通知渠道和恢复演练仍待目标主机验收，不把单节点升级为高可用。
>
> 同日配置纠正：目标腾讯云轻量服务器实际为 2 CPU、4GB RAM，而非本文最初记录的 4 CPU。当前部署文档和后续压力验收均以 2 CPU 为准；下文的 4 CPU 是原决策输入记录，不应再作为现行容量事实。
>
> 2027-01-01 修订：服务器只保留正在运行的版本和一个历史版本，取代下文“保留当前和前两个已部署镜像 digest”；安装包和发布目录按同一规则清理，更早版本从 GitHub Release 取回。执行方式见[日常维护](../architecture/deployment.md#9-启动健康与日常维护)。

## 背景

Contexta Server 需要支持本地开发、长期预发布验收和正式生产运行，但当前只有一台中国大陆 4 CPU、4GB RAM、5Mbps、60GB SSD 服务器，没有独立 CI 产品、容器镜像仓库或三套云主机。开发机是 macOS，不安装容器运行时；大陆服务器直接访问 GitHub 也不稳定。

旧部署文档假设腾讯云、GitHub Actions 通过 SSH 触发、服务器保留 Git checkout 并拉取 commit，同时把 staging、production、H5、QQ 与 production 配置混在一起。该假设与当前资源、发布范围及微信小程序优先边界不一致。

需要明确区分三个容易混淆的事实：Application Release 是代码版本，Deployment 是把版本安装到一个环境，Go-live 才是 production 对正式用户开放。staging 与 production 可以位于同一台主机，但仍必须隔离数据、凭据和发布状态。

## 决策

### 环境与主机

- `local` 只存在于开发机，`test` 只用于自动化验证；云服务器只长期运行 `staging` 与 `production` 两个 Deployment Environment。
- staging 与 production 共用一台 Ubuntu Server 24.04 LTS 主机、一个 PostgreSQL 17 进程和一个 Garage 进程，但业务数据库、数据库角色、运行密钥、Garage Access Key、管理员及全部业务数据互相独立。
- 数据不跨环境晋级。Application Release、数据库 migration 和配置结构可以按 staging → production 顺序验证；账户、Session、Learning Facts、内容与 Wordbook Release 不复制到 production。
- 主机 Nginx 负责公网入口和 TLS。应用与基础设施由专用 `contexta` 用户通过 rootless Podman 运行。

### 运行拓扑

- 使用三个独立 Compose project：`contexta-infra`、`contexta-staging`、`contexta-production`。
- `contexta-infra` 包含 PostgreSQL、Garage 和 Garage WebUI；每个应用环境包含 Web 与 Worker。
- production Web/Worker、staging Web 和全部基础设施常驻；staging Worker 默认停止并按需启动。共定义 7 个容器，常态运行 6 个。
- 两个 Worker 的任务并发均为 1。初始数据库池上限为 production Web 5、production Worker 2、staging Web 3、staging Worker 2。
- 构建时停止 staging Web/Worker，并限制 builder 的 CPU 与内存；production、PostgreSQL 和 Garage 继续运行。上线前必须在目标 4GB 主机做真实构建压力测试。

### Application Release 与晋级

- GitHub Release 提供带版本号的源码 tarball、SHA-256、tag 和完整 commit SHA。开发机取得并验证制品，再通过 SCP 上传服务器；服务器不依赖 GitHub 可用性。
- 服务器使用多阶段 Containerfile 构建 OCI 镜像。Node.js 22、`pnpm@10.18.0` 和构建依赖只存在于镜像构建阶段，宿主机不安装项目 Node 工具链。
- Web、Worker 与 migration 使用同一个镜像，通过不同 command 启动。镜像不得包含 `.env`、真实密钥或开发机平台原生产物。
- 每个 Application Release 只构建一次。staging 验收通过后，production 复用完全相同的 OCI digest，禁止重新构建。
- production 晋级由人工清单和显式版本号确认触发，不采用 staging 成功后自动发布。保留当前和前两个已部署镜像 digest。

### Migration 与回滚

- staging 和 production 分别使用独立 migrator 角色运行同一镜像的一次性 migration 容器。Web/Worker 不持有 migrator 凭据，应用启动不自动迁移。
- Migration 采用 expand/contract 与向前兼容原则。破坏性删除延后到独立版本，使旧应用能在新结构上短期运行。
- production 接受约 30–90 秒维护窗口：Nginx 返回维护响应，停止 Worker，执行 migration，替换 Web/Worker，readiness 通过后恢复流量。当前不采用蓝绿双 Web。
- 应用回滚只切换到前一 OCI digest；数据库不自动 down migration。数据库恢复不是日常发布回滚手段。

### 网络、配置与权限

- 云安全组与主机防火墙只开放自定义 SSH 端口、80 和 443；默认 22 在新端口经第二会话验证后关闭。SSH 只允许密钥登录，禁止密码和 root 直接登录。
- PostgreSQL、应用原始端口、Garage RPC/Admin 和 Garage WebUI 不暴露公网。PostgreSQL 与 WebUI 通过 SSH 隧道访问；Garage S3 只经 `objects.editionloom.com` 的 Nginx HTTPS 入口提供签名请求。
- production 使用 `admin.editionloom.com` 与 `api.editionloom.com`；staging 使用 `admin-staging.editionloom.com` 与 `api-staging.editionloom.com`。staging Admin 额外使用 Nginx Basic Auth，staging Client API 不使用 Basic Auth。
- staging 与 production 的 `runtime.env`、`migration.env` 位于 `/etc/contexta/<environment>/`，mode 为 `600`，不进入仓库、源码 Release 或镜像。
- production 当前只强制微信小程序身份配置。H5/QQ 配置保持整组可选；未启用时不得用伪造占位值满足启动校验。

### Garage 运维界面

- 修订 ADR 0035 中“不部署第三方 Garage Web UI”的决定：MVP 部署 `khairul169/garage-webui`，用于基础设施管理员查看对象、Bucket、Key 和集群状态。
- WebUI 必须固定经过验证的版本和 OCI digest，禁止使用 `latest`；只监听回环地址并经 SSH 隧道访问，不向内容运营人员或公网开放。
- WebUI 持有高权限能力但不是配置事实来源。Garage layout、六个 Bucket、Access Key、CORS、生命周期和探测继续由幂等脚本维护。若上游存在兼容或安全问题，可以维护受控 fork，但替换镜像仍需先经 staging 验证。

### 运行维护与延后项

- 主机重启后自动恢复基础设施、production Web/Worker 和 staging Web；staging Worker 保持停止。
- 每个容器定义自身 healthcheck，部署脚本必须以健康状态作为成功门禁。当前不部署主机定时探测、外部告警或通知渠道。
- 应用日志进入 journald 并限制总占用约 1GB；Nginx 日志每日轮转、压缩并保留 14 天。敏感 query string、Cookie、Authorization 与 Presigned URL 不进入日志。
- Ubuntu 系统更新与重启完全人工执行；容器镜像升级也必须先经过 staging。
- 外部备份目标、保留周期、恢复演练和告警由后续决策处理。该延后不阻止 Deployment，也不取消 ADR 0035 的异机备份要求；在后续决策完成前，它仍是未关闭的 Go-live 风险项，当前拓扑不得宣称具备高可用或灾难恢复。
- `editionloom.com` 当前未完成 ICP 备案，小程序备案已经完成。服务器和两个环境可以先完成 Deployment；production 正式 Go-live 仍以域名备案、DNS、HTTPS 和微信服务器域名配置为门禁。
- 2026-10-15 修订：`editionloom.com` 转回并备案前，上述域名改用已备案的 `mycontexta.com` 下同名子域名，见 [ADR 0070](0070-serve-from-mycontexta-com-until-editionloom-com-is-filed.md)。

## 对既有决策的影响

- 保留 ADR 0008 的中国大陆数据与 API 地域边界，但不绑定具体云厂商。
- 修订 ADR 0035 的第三方 Garage WebUI 禁止项；Garage 私有 Bucket、内部 Admin/RPC、单节点风险、容量保护和 Provider Adapter 边界保持不变。
- 取代旧部署文档中的 GitHub Actions 自动触发、服务器 `git pull`、宿主机 Node/pnpm 构建和腾讯云专属表述。
- 与当前微信小程序唯一发布验收基线保持一致；H5/QQ 保留工程能力但不成为 production 启动前置条件。
- 不改变 Wordbook Release 的内容发布语义。Application Release 晋级不携带内容或业务数据。

## 被否决的方案

- 开发机直接构建 Linux runtime 包：macOS 原生依赖与 Linux 不兼容，且开发机不安装容器运行时。
- 服务器直接从 GitHub 拉取源码：大陆网络不稳定会把外部代码托管可用性变成发布前置条件。
- staging 与 production 分别构建镜像：无法证明 production 使用的是 staging 已验收的同一制品。
- 全部容器放进一个 Compose project：日常应用发布容易误操作 PostgreSQL 或 Garage，环境回滚边界不清晰。
- 为 staging 和 production 共用数据库或运行密钥：会破坏测试隔离，并把预发布操作变成生产数据风险。
- 直接公开 PostgreSQL、Garage Admin 或 Garage WebUI 端口：没有必要，SSH 隧道已经覆盖管理员访问场景。
- 当前立即引入蓝绿、自动 CI/CD 和多机高可用：超出单机资源与人工发布阶段的实际需求。

## 后果

- 发布不再依赖服务器访问 GitHub，也不需要开发机或宿主机预装项目构建工具；代价是服务器构建会短时占用有限 CPU、内存和磁盘。
- 同一 digest 晋级、独立 migration 与兼容 schema 提供清晰的应用回滚路径，但不能解决破坏性数据变更。
- 同机双环境降低成本，却共享故障域和 5Mbps 出口；staging 活动与构建必须主动让位于 production。
- rootless Podman、回环端口和 SSH 隧道减少公网攻击面，但增加首次 systemd/user-lingering 和网络配置工作。
- 第三方 Garage WebUI 改善日常对象查看体验，同时引入额外的高权限供应链组件，必须固定 digest、隔离访问并保留自行修复能力。
- 备份、告警和自动系统更新被明确延后，因此 Deployment 完成不能等同于 production 已达到完整运维成熟度。

## 外部依据

- [Ubuntu release cycle](https://ubuntu.com/about/release-cycle)：Ubuntu LTS 的标准安全维护周期。
- [Podman installation](https://podman.io/docs/installation)：支持的 Linux 安装入口。
- [Garage 配置参考](https://garagehq.deuxfleurs.fr/documentation/reference-manual/configuration/)：S3、RPC、Admin 与 Web Endpoint 的独立配置边界。
- [Garage WebUI](https://github.com/khairul169/garage-webui)：第三方管理界面、认证与 Garage Admin/S3 连接配置。
- [非经营性互联网信息服务备案管理办法](https://www.miit.gov.cn/gyhxxhb/jgsj/cyzcyfgs/bmgz/xxtxl/art/2024/art_84a0cfa0ebd049bbbe751dca9a008e56.html)：中国大陆公网非经营性互联网信息服务备案要求。
