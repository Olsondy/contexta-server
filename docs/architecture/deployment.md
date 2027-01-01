# Contexta Server 单机双环境部署流程

> 状态：部署资产已实现，目标主机验收进度见[路线图](../roadmap/README.md)
> 更新日期：2026-12-19
> 决策依据：[ADR 0036](../decisions/0036-adopt-single-host-staged-artifact-deployment.md)、[ADR 0074](../decisions/0074-compile-releases-on-the-developer-machine.md)、[ADR 0075](../decisions/0075-build-release-images-in-wsl-by-default.md)

本文覆盖 Server 从本地开发、Application Release 制作、staging 验收到 production Deployment 的完整主路径。它替换旧的“腾讯云 + GitHub Actions + 服务器 `git pull`”建议。仓库中的 Containerfile、Compose、Nginx、systemd 和部署脚本是可执行基线；完整编译已移出目标 4GB 主机，默认由 WSL 交付完整镜像；重启恢复和真实 Provider 验收仍需单独完成。

目标主机的公网接入状态、变更记录与验收记录保存在私有仓库的[主机操作记录](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/deployment-operations.md)。

## 快速部署

在一台新主机上首次部署的命令顺序如下。每一步的前提、取值和注意事项以所链接的章节为准；主机地址、密钥和账号不写在本文。主机上的命令除注明 `sudo` 外，都在 `sudo -iu contexta` 的 shell 中执行。

1. **主机准备**（[6.1](#61-主机文件与配置)）：人工安装 Podman、Compose provider、Nginx、Certbot 等依赖，创建 `contexta` 用户。
2. **安装主机文件，生成目录与基础设施密钥**（[6.1](#61-主机文件与配置)），在已校验的源码目录执行：

   ```bash
   sudo bash scripts/deploy/install-host-files.sh
   sudo -iu contexta /opt/contexta/deploy/scripts/deploy/initialize-host.sh
   ```

3. **填写配置**：按 [6.1](#61-主机文件与配置) 的映射表，把 `deploy/` 下的模板复制到 `/etc/contexta/` 并逐项填写，mode `600`。
4. **安装登录地数据与渲染字体**（[登录地数据](#登录地数据)、[服务端渲染字体](#服务端渲染字体)）：

   ```bash
   /opt/contexta/deploy/scripts/deploy/install-ip-region-data.sh
   /opt/contexta/deploy/scripts/deploy/install-render-fonts.sh
   ```

5. **检查主机，初始化数据库与对象存储**（[6.1](#61-主机文件与配置)、[6.2](#62-nginx证书与自动启动)）：

   ```bash
   /opt/contexta/deploy/scripts/deploy/preflight.sh
   /opt/contexta/deploy/scripts/deploy/bootstrap-postgres.sh
   /opt/contexta/deploy/scripts/deploy/bootstrap-garage.sh
   /opt/contexta/deploy/scripts/deploy/bootstrap-public-assets.sh
   ```

6. **Nginx 与证书**（[6.2](#62-nginx证书与自动启动)）：先安装 bootstrap 站点并签发证书，再换成 `deploy/nginx/contexta.conf` 与 `deploy/nginx/contexta-assets.conf`，然后执行 `sudo nginx -t && sudo systemctl reload nginx`。
7. **在开发机制作并上传 Release**（[7.1](#71-可执行命令)）：从已打 tag 的干净 checkout 执行 `pnpm check && pnpm type-check && pnpm test`，再用 `scripts/release/create-source-release.sh` 与 `scripts/release/create-image-release.sh` 生成制品，经 `gh release create` 发布，并上传到主机的 `/srv/contexta/incoming/`。
8. **准备 Release 并部署 staging**（[7.1](#71-可执行命令)）：

   ```bash
   /opt/contexta/deploy/scripts/deploy/build-release.sh \
     /srv/contexta/incoming/contexta-server-vX.Y.Z.tar.gz \
     /srv/contexta/incoming/contexta-server-vX.Y.Z.sha256 \
     /srv/contexta/incoming/contexta-server-vX.Y.Z.manifest
   /opt/contexta/deploy/scripts/deploy/deploy-environment.sh staging vX.Y.Z
   /opt/contexta/deploy/scripts/deploy/bootstrap-admin.sh \
     staging /etc/contexta/staging/admin-bootstrap.env
   ```

9. **staging 验收**：确认 `/health/ready` 通过（[9](#9-启动健康与日常维护)），再按 [7.2](#72-初始化学习奖励参数) 初始化并核对学习奖励参数。
10. **晋级 production**（[7.1](#71-可执行命令)）：人工确认版本号后执行，然后同样按 7.2 初始化 production 的学习奖励参数：

    ```bash
    /opt/contexta/deploy/scripts/deploy/deploy-environment.sh \
      production vX.Y.Z --confirm vX.Y.Z
    /opt/contexta/deploy/scripts/deploy/bootstrap-admin.sh \
      production /etc/contexta/production/admin-bootstrap.env
    ```

11. **启用自动启动**（[6.2](#62-nginx证书与自动启动)）：先 `export XDG_RUNTIME_DIR=/run/user/$(id -u)`，再对 `contexta-infra`、`contexta-staging`、`contexta-production` 三个 user unit 执行 `systemctl --user enable --now`。

之后的版本发布从第 7 步开始；如果 Release 改动了 `scripts/deploy/` 或 `deploy/`，部署 staging 前先按 [7.1](#71-可执行命令) 重新安装主机文件。

## 1. 术语与范围

- `local`：开发机环境，运行时配置来自 Git 忽略的仓库根 `.env`；数据库和数据只属于开发者本机。
- `test`：自动化验证范围，不部署为长期服务器环境。
- `staging`：云服务器上的长期预发布环境，用于真实 Provider、迁移和微信真机验收。
- `production`：同一云服务器上的正式环境。
- `Application Release`：由版本 tag、完整 commit SHA、源码制品及其 SHA-256 共同标识的服务端代码版本。
- `Deployment`：把 Application Release 安装或切换到某个环境并启动，不等于正式对外上线。
- `Go-live`：production 完成域名、合规与运行门禁后开始服务正式用户。

staging 与 production 只共享物理主机、PostgreSQL 进程、Garage 进程和相同 Application Release 镜像。二者不共享数据库、数据库角色、密钥、Garage Access Key、业务数据、管理员、学习者、Session、Learning Facts 或 Wordbook Release。不存在把 staging 内容或数据“晋级”到 production 的流程。

本轮明确暂缓：自动 CI/CD、外部告警、自动系统更新、备份目标与恢复演练。暂缓项不能被写成已经具备的生产能力。

## 2. 主机与运行拓扑

目标主机为中国大陆单台 Ubuntu Server 24.04 LTS：2 CPU、4GB RAM、5Mbps 带宽、60GB SSD。Nginx 由主机 systemd 管理；应用与基础设施由专用 `contexta` Linux 用户以 rootless Podman 运行。

```text
Ubuntu Server 24.04 LTS
├── host nginx + Certbot
├── contexta-infra
│   ├── PostgreSQL 17
│   ├── Garage
│   └── Garage WebUI
├── contexta-production
│   ├── production Web
│   └── production Worker
└── contexta-staging
    ├── staging Web
    └── staging Worker（默认停止，按需启动）
```

三个独立 Compose project 允许分别启动、停止和回滚应用环境，不把数据库或对象存储重启混入日常应用发布。共定义 7 个容器；常态运行 6 个。构建时停止 staging Web/Worker，production 与基础设施继续运行，并增加一个受 CPU/内存约束的临时 builder；它只安装 production 依赖并组装镜像（[ADR 0074](../decisions/0074-compile-releases-on-the-developer-machine.md)），实测约 130 秒、主机内存峰值 1.27GB。

初始资源基线：

| 运行单元 | 数据库池上限 | 任务并发 | 默认状态 |
| --- | ---: | ---: | --- |
| production Web | 5 | - | 运行 |
| production Worker | 2 | 1 | 运行 |
| staging Web | 3 | - | 运行 |
| staging Worker | 2 | 1 | 停止 |

Compose 通过 service override 设置 Worker 的连接池，不为同一环境再拆分 runtime 文件。以上只是 4GB 主机的起始值，必须根据真实资源占用调整。

### 2.1 主机目录

主机文件按用途分三个根目录。所有容器持久化数据都以绝对路径绑定挂载到 `/srv/contexta/<应用>/` 下，不使用 Podman 命名卷，排查、容量检查和备份都从这里入手：

```text
/etc/contexta/                       配置与密钥，mode 600/700，不进入数据备份
├── infra/images.env                 digest 固定的上游镜像
├── infra/postgres/                  管理员与各环境 app/migrator 密码
├── infra/garage/                    garage.toml、RPC/Admin/metrics token、Bucket Key
├── staging/  production/            runtime.env、migration.env、release.env
└── backup/offsite.env
/opt/contexta/deploy/                由 install-host-files.sh 安装的 Compose、部署脚本与 systemd 模板
/srv/contexta/                       全部持久化数据
├── infra/
│   ├── postgres/data/               PostgreSQL 数据目录 → /var/lib/postgresql/data
│   └── garage/meta/  garage/data/   Garage 元数据与对象 → /var/lib/garage/{meta,data}
├── staging/badge-assets/            勋章图片 → /var/lib/contexta/badge-assets
├── staging/object-storage/          staging 选择 local 时的资源目录 → /var/lib/contexta/object-storage
├── production/object-storage/       production 选择 local 时的资源目录 → /var/lib/contexta/object-storage
├── production/badge-assets/         同上
├── state/storage/                   容量探针状态，Web/Worker 只读挂载
├── state/ip2region/                 登录地数据，Web/Worker 只读挂载
├── state/fonts/                     服务端渲染字体，Web/Worker 只读挂载
├── incoming/                        上传待校验的 Release asset
└── releases/                        已校验并解压的 Release 源码
```

Compose 文件位于 `/opt/contexta/deploy/compose/`，因此挂载使用绝对路径而不是 `./`。`initialize-host.sh` 以 `contexta` 用户创建 `infra/` 目录；rootless 容器内的 root 映射为 `contexta`，PostgreSQL 与 Garage 镜像首次启动时自行接管目录归属。PostgreSQL 数据目录随后在宿主机上显示为 `contexta` 的 subuid 且为 700，查看时使用 `sudo` 或 `podman unshare`。直接复制 `infra/` 下的运行中文件不是有效备份，备份与恢复仍按[异机备份与恢复演练](#92-异机备份与恢复演练)执行。

## 3. 网络、域名与 TLS

云安全组和主机防火墙只开放：自定义 SSH 端口、TCP 80、TCP 443。关闭默认 22 前必须保留旧会话，并从第二个终端验证新 SSH 端口和密钥登录成功。SSH 禁止密码登录和 root 直接登录。

| 入口 | 绑定与可见性 | 用途 |
| --- | --- | --- |
| 自定义 SSH 端口 | 公网 | 登录以及 PostgreSQL/Garage WebUI 隧道 |
| 80/443 | 公网 | Nginx、HTTPS 与证书续期 |
| production Web `3100` | `127.0.0.1` | Nginx upstream |
| staging Web `3200` | `127.0.0.1` | Nginx upstream |
| PostgreSQL `5432` | `127.0.0.1` 或内部网络 | 应用连接与 SSH 隧道 |
| Garage S3/Admin/RPC | 回环或内部网络 | S3 反代及内部运维 |
| Garage WebUI `3909` | `127.0.0.1` | SSH 隧道访问 |

Nginx + Certbot 管理以下入口，证书自动续期后 reload Nginx。`editionloom.com` 转回并完成备案前，公网入口使用已备案的 `mycontexta.com`，切回步骤见 [ADR 0070](../decisions/0070-serve-from-mycontexta-com-until-editionloom-com-is-filed.md)：

| 域名 | 目标 |
| --- | --- |
| `mycontexta.com` | `/`、`/learn/`、`/studio/` 与其资源直接读取 `contexta-site` 的独立静态目录；`/product` 308 到 `/`；不转发 Next.js |
| `www.mycontexta.com` | HTTPS 308 到根域名，保留路径和查询参数 |
| `admin.mycontexta.com` | production Admin/Web，入口 `/dashboard`，登录 `/login` |
| `api.mycontexta.com` | production Client API |
| `admin-staging.mycontexta.com` | staging Admin/Web，入口 `/dashboard`；额外启用 Nginx Basic Auth |
| `api-staging.mycontexta.com` | staging Client API；不加 Basic Auth，保留应用鉴权与限流 |
| `objects.mycontexta.com` | Garage S3 HTTPS Path-style Endpoint |

staging 登录页与 API 可从公网访问，但不代表绕过 Contexta 身份鉴权、RBAC 或速率限制。Basic Auth 只保护 staging 管理端，不能覆盖微信小程序请求的 API 域名。

production 与 staging 管理域名的 `/` 都跳转到 `/dashboard`。官网和管理域名的未匹配页面提供 404 页面；API 域名不提供首页，根路径返回 404。Nginx 关闭响应头和默认错误页中的版本信息。模板变更必须安装到主机并通过 `nginx -t`、reload 后才会生效。

production 维护期间，官网与管理端的页面请求由 Nginx 返回独立维护页，HTTP 状态为 503，包含 `Retry-After: 60` 和 `Cache-Control: no-store`；管理端认证及静态资源请求和 Client API 继续返回机器可读的维护 JSON。官网静态页不受维护标记影响。Nginx 的 404／503 页面及维护 JSON 由 `install-host-files.sh` 安装至 `/opt/contexta/deploy/nginx/`，不依赖应用容器或额外资源请求。**更新站点配置前必须先安装同版本主机文件**，确认三个文件可由 Nginx 读取后再检查并 reload；回退配置时同步核对这些文件。应用内未找到页面由 Next.js 提供对应 404 界面；已开始流式响应后 Next.js 可能无法将状态从 200 改为 404。

管理端源码使用 `/dashboard`，登录页为 `/login`，Better Auth 继续挂载在同域 `/api/auth`；Server 的 `/` 只重定向到 `/dashboard`，不提供对外介绍页。

官网（`/`、`/learn/` 与 `/studio/`）是 `contexta-site` 的静态文件，由 Nginx 直接提供，不属于 Application Release，也不受应用维护标记影响，见 [ADR 0089](../decisions/0089-migrate-contexta-site-into-server-web.md)；静态目录、上传与回退步骤见私有仓库的[官网独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md)。

入口 access log 使用 `$uri` 而不是 `$request_uri`，不得记录 query string、Cookie、Authorization、请求体、微信凭据、QQ code/state、Contexta handoff code 或 Presigned URL 的签名参数。原生 Nginx error log 无法自定义移除请求参数，因此 Contexta virtual host 只保留 `crit` 级错误；常规 upstream 排查以脱敏后的应用/容器日志为主，临时调高 error level 前必须先处理 query 脱敏问题。

## 4. 配置、密钥与数据库隔离

仓库示例文件只描述格式。服务器真实配置永远位于镜像和 Release 源码目录之外，文件 mode 为 `600`：

```text
/etc/contexta/
├── infra/
│   ├── postgres/
│   └── garage/
├── staging/
│   ├── runtime.env
│   └── migration.env
└── production/
    ├── runtime.env
    └── migration.env
```

对应模板为 `deploy/env/staging.runtime.env.example`、`deploy/env/production.runtime.env.example`、`deploy/env/staging.migration.env.example` 与 `deploy/env/production.migration.env.example`。Web/Worker 只加载 `runtime.env`；一次性 migration 容器只额外加载 `migration.env`。运行镜像和 `.next/standalone` 中出现任何 `.env` 文件都应使构建失败。

一个 PostgreSQL 17 实例承载两个独立数据库：

```text
contexta_staging
├── contexta_staging_app
└── contexta_staging_migrator

contexta_production
├── contexta_production_app
└── contexta_production_migrator
```

Web/Worker 不获得 migrator 或 PostgreSQL 管理凭据。staging 与 production 分别生成 `BETTER_AUTH_SECRET`、`PROVIDER_SECRET_ENCRYPTION_KEY`、`LEARNER_IDENTITY_SECRET_KEY`、数据库密码和 Garage Access Key。唯一允许共享的是同一个已登记微信小程序的 AppID/AppSecret；即使微信身份相同，也会在两个数据库形成互不相关的 Contexta 账户。

当前 production 只要求微信小程序登录。H5/QQ 五项配置必须完整成组出现，否则全部省略；禁止为了通过启动校验填写伪造凭据。

## 5. Application Release 与镜像交付

GitHub Release 是 Application Release 的发布入口。每个版本附带：

```text
contexta-server-vX.Y.Z.tar.gz
contexta-server-vX.Y.Z-build.tar.gz
contexta-server-vX.Y.Z-image.tar.gz  # 默认镜像交付路径；备用路径不需要
contexta-server-vX.Y.Z.sha256
contexta-server-vX.Y.Z.manifest
tag: vX.Y.Z
commit: <完整 SHA>
```

大陆服务器不访问 GitHub。默认在 WSL 从 tag 编译、组装完整 Linux/amd64 镜像，再经 SSH 上传五个 asset。服务器 `build-release.sh` 验证源码包、编译包、镜像包的 SHA-256，导入镜像，并核对 image ID、版本/提交标签和平台后登记不可变 Release。备用方式只上传四个源码/编译 asset，由服务器组装镜像；带镜像元数据时也可显式使用 `--assemble`。同一个实际发布版本选一条构建路径，不能在 staging 验收后再换另一条路径重建。

服务器宿主机不安装 Node.js、pnpm 或项目依赖；WSL 构建机需要 Linux Node.js 22 与 pnpm 10.18.0。4GB 主机无法运行 `next build`（实测在构建上限内 OOM），因此按 [ADR 0074](../decisions/0074-compile-releases-on-the-developer-machine.md) 由开发机编译：`create-source-release.sh` 从刚生成的源码 asset 解出干净源码，用 Node.js 22 与 `pnpm@10.18.0` 执行锁文件安装和 `pnpm build`（含类型检查），把 `.next/standalone` 与 `dist` 打包为 build asset。两个入口共用的 Containerfile 不再编译：deps stage 在 Linux 中按锁文件安装 production 依赖（`sharp` 等原生模块只来自这里），runtime stage 复制编译结果、migration 与这些依赖。Web、Worker、migration 与管理员 bootstrap 使用同一个镜像，通过不同 command 启动。编译时使用不要求真实运行密钥的 `APP_ENV=local`；CSP 由 `src/proxy.ts` 在运行时根据 `APP_ENV` 和 `OBJECT_STORAGE_ENDPOINT` 生成，不烘焙环境域名，也不再需要 `CONTEXTA_SECURE_BUILD`。同一镜像晋级后会使用目标环境的媒体白名单与 HTTPS 策略。

`.containerignore` 在构建上下文入口排除全部真实 `.env*`；`scripts/prepare-standalone.ts` 在 Next.js tracing 后递归删除并检查环境文件；源码 Release 只使用 `git archive` 打包已跟踪文件，编译也只在该源码的解压副本中进行，build asset 打包前与服务器解包前都再次拒绝 `.env*`。这三层门禁都不能替代 `/etc/contexta` 的权限控制，但可以阻止本地配置进入源码 asset、standalone 和最终镜像。

镜像以版本、commit 和不可变 image ID 记录（现有部署脚本的 `sha256:` 标识是 image ID，不是镜像仓库的 manifest digest）。使用 Docker 格式构建与导出，以保留 HEALTHCHECK。staging 验收后 production 必须复用完全相同的 digest，不重新构建。服务器只保留正在运行的版本和一个历史版本，由 [9 节的清理命令](#9-启动健康与日常维护)执行。构建失败不得覆盖当前部署指针或删除正在运行的镜像。

## 6. 首次初始化

1. 创建 `contexta` 专用用户，配置 rootless Podman、user lingering 和受控目录权限。
2. 安装并配置主机 Nginx、Certbot、云安全组、主机防火墙和自定义 SSH 端口。
3. 启动 `contexta-infra`，初始化 PostgreSQL 的两个数据库及四个最小权限角色。
4. 初始化单节点 Garage layout。
5. 幂等创建六个私有 Bucket：`local-media`、`local-transfer`、`staging-media`、`staging-transfer`、`production-media`、`production-transfer`。
6. 为各环境创建独立 Access Key；`media` 与 `transfer` 权限、生命周期和用途分开；Bucket 内的对象 Key 前缀见[服务端架构的对象 Key 约定](server.md#对象-key-约定)。
7. 各环境首次 migration 后分别运行一次 `admin:bootstrap`；可以使用相同邮箱，但密码必须不同。临时 bootstrap 密码文件成功后立即清空或删除。

Garage WebUI 使用第三方 `khairul169/garage-webui`，必须固定经过 staging 验证的版本与镜像 digest，禁止 `latest`。它只监听回环地址并通过 SSH 隧道访问，持有 Garage Admin 能力，因此不向内容运营人员开放。Bucket、Key、layout、CORS、生命周期和读写探测仍由幂等脚本定义；WebUI 只用于查看和排查。

### 6.1 主机文件与配置

主机先人工安装 Podman/Compose provider、Nginx、Certbot、`apache2-utils`、`uidmap`、`slirp4netns` 与 `fuse-overlayfs`，创建不可直接登录 root 的 `contexta` 用户。

Compose provider 不使用 Ubuntu 24.04 apt 的 `podman-compose` 1.0.6：它默认回显完整 `podman exec` 命令，`bootstrap-postgres.sh` 等脚本传入的 `PGPASSWORD` 会进入终端与 journald，`depends_on.condition` 支持也不完整。改为独立 venv 安装 1.6.0（服务器经国内 PyPI 镜像下载），并通过 containers.conf 固定 provider：

```bash
sudo apt-get install -y python3-venv
sudo python3 -m venv /opt/podman-compose
sudo /opt/podman-compose/bin/pip install -i https://mirrors.aliyun.com/pypi/simple/ podman-compose==1.6.0
printf '[engine]\ncompose_providers = ["/opt/podman-compose/bin/podman-compose"]\ncompose_warning_logs = false\n' \
  | sudo tee /etc/containers/containers.conf.d/50-compose-provider.conf
```

大陆主机无法直连 Docker Hub 与 GitHub。`docker.io` 镜像源写在 `/etc/containers/registries.conf.d/` 的单个 `[[registry]]` 下，以多个 `[[registry.mirror]]` 依次回退；`images.env` 按 digest 拉取，镜像源只影响可用性，不能替换内容。ip2region 数据用 `install-ip-region-data.sh --from` 从可访问 GitHub 的机器上传安装；渲染字体同理可用 `install-render-fonts.sh --from`。SSH 自定义端口和防火墙必须由管理员保留第二会话单独处理，安装脚本不会改动这些高风险设置。

从已校验的源码目录执行：

```bash
sudo bash scripts/deploy/install-host-files.sh
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/initialize-host.sh
```

第一条命令安装 Compose、部署脚本、rootless user unit、journald 和 logrotate 配置，并启用 user lingering；第二条只生成缺失的随机基础设施密钥、受控目录和 `contexta-backend` 网络，不覆盖已有值。

按以下映射复制模板并逐项填写，全部保持 mode `600`：

| 仓库模板 | 服务器路径 |
| --- | --- |
| `deploy/host/images.env.example` | `/etc/contexta/infra/images.env` |
| `deploy/garage/garage.toml.example` | `/etc/contexta/infra/garage/garage.toml` |
| `deploy/garage/webui.env.example` | `/etc/contexta/infra/garage/webui.env` |
| `deploy/env/staging.runtime.env.example` | `/etc/contexta/staging/runtime.env` |
| `deploy/env/staging.migration.env.example` | `/etc/contexta/staging/migration.env` |
| `deploy/env/production.runtime.env.example` | `/etc/contexta/production/runtime.env` |
| `deploy/env/production.migration.env.example` | `/etc/contexta/production/migration.env` |

Garage 已固定为官方 v2.4.1 的多架构 manifest digest；其余上游镜像先按人工选定版本拉取并做 staging 验证，再把 `RepoDigest` 写入 `images.env`。模板或 Compose 中不得保留未绑定 digest 的 tag、`latest` 或伪 digest。数据库 URL 密码必须分别对应 `/etc/contexta/infra/postgres/` 下生成的 app/migrator 密码文件，并进行 URL 编码。

配置完成后运行：

```bash
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/preflight.sh
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/bootstrap-postgres.sh
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/bootstrap-garage.sh
```

Garage 脚本幂等创建六个私有 Bucket 和六个按环境/用途隔离的 Key；首次生成的不可恢复 Secret 只写到 `/etc/contexta/infra/garage/keys/`。运行时分别把环境内 `media` / `transfer` Bucket 和最小权限 Key 映射到逻辑角色；业务代码固定 Path-style，`s3_api` 不配置 `root_domain`。预设头像与公开字体另用独立公开资源桶和 `s3_web`，见下文。对象 HTTPS 入口为 production、staging 的固定 Admin Origin 及本地管理端 `http://127.0.0.1:3100` 返回直传 CORS 响应，并把公网方法限制为签名读取、写入、受控删除和预检；本地凭据只授权 `local-*` Bucket，业务 Bucket 继续保持私有，CORS 不构成授权。真实 S3 写后读、匿名读写拒绝、签名到期、浏览器直传和受控删除由可选 Garage smoke 与 staging 人工验证验收，未执行时不得宣称真实链路已验收。

真实 Garage 就绪后，把 `GARAGE_SMOKE_ENDPOINT`、`GARAGE_SMOKE_MEDIA_BUCKET`、`GARAGE_SMOKE_MEDIA_ACCESS_KEY_ID`、`GARAGE_SMOKE_MEDIA_SECRET_ACCESS_KEY`、`GARAGE_SMOKE_TRANSFER_BUCKET`、`GARAGE_SMOKE_TRANSFER_ACCESS_KEY_ID` 与 `GARAGE_SMOKE_TRANSFER_SECRET_ACCESS_KEY` 写入 mode 600 的临时环境文件，再执行专项验证；凭据不得直接写入 shell history、仓库或普通日志：

```bash
set -a
source /etc/contexta/staging/garage-smoke.env
set +a
pnpm vitest run test/garage-object-storage.smoke.test.ts
```

### 6.2 Nginx、证书与自动启动

证书签发前先安装 `deploy/nginx/contexta-bootstrap.conf`，待五个 DNS 记录解析且 80/443 可达后使用 webroot 一次签发同一张证书：

```bash
sudo certbot certonly --webroot -w /var/www/certbot \
  --cert-name mycontexta.com \
  -d mycontexta.com -d admin.mycontexta.com -d api.mycontexta.com \
  -d admin-staging.mycontexta.com -d api-staging.mycontexta.com \
  -d objects.mycontexta.com
```

随后用 `deploy/nginx/contexta.conf` 替换 bootstrap 站点，并创建 staging 管理端 Basic Auth：

```bash
sudo htpasswd -cB /etc/nginx/contexta-staging.htpasswd <staging-admin-user>
sudo nginx -t
sudo systemctl reload nginx
```

Certbot renew timer 使用已安装的 deploy hook 先测试再 reload Nginx。域名或 DNS 尚未满足时只保留 bootstrap 配置，不伪造公网 HTTPS 完成状态。Admin upstream 关闭响应缓冲以支持内容运营流式响应；API 与对象存储仍保留各自的限流和请求边界。

之后修改 `deploy/nginx/contexta.conf` 时，先备份服务器上的当前站点文件，再用仓库版本替换并执行 `sudo nginx -t && sudo systemctl reload nginx`。服务器站点文件必须与仓库保持一致，不在服务器上单独改动。

预设头像与公开字体由独立入口 `assets.mycontexta.com` 交付：以 `contexta` 用户运行 `scripts/deploy/bootstrap-public-assets.sh`，创建 `public-assets` 桶和只对该桶读写的独立 Key，凭据写入 `/etc/contexta/infra/garage/keys/public-assets.txt`。Garage `s3_web` 只映射到 `127.0.0.1:3902`，Nginx 固定 Host 为 `public-assets.assets.internal`，资源路径不能选择其他 Bucket。站点先安装 `deploy/nginx/contexta-assets-bootstrap.conf`，签发证书后替换为 `deploy/nginx/contexta-assets.conf`，`nginx -t` 通过后 reload；它只公开 `/avatars/` 与 `/fonts/` 的 GET、HEAD、OPTIONS，不承载业务媒体。`/fonts/` 的跨域许可只给两个管理端、官网 `mycontexta.com`（含 `www`）、本地管理端 `http://127.0.0.1:3100`、本地官网 `http://127.0.0.1:5173` 和微信小程序（`https://servicewechat.com`），并带 `Vary: Origin`；其他网站不能引用这些字体（ADR 0119）。预设头像用 `scripts/deploy/publish-avatar-presets.py <源目录>` 上传，拒绝覆盖同版本对象。

首个应用环境部署成功、`release.env` 已存在后，在 `sudo -iu contexta` shell 中先 `export XDG_RUNTIME_DIR=/run/user/$(id -u)`，再执行：

```bash
systemctl --user enable --now contexta-infra.service
systemctl --user enable --now contexta-staging.service
systemctl --user enable --now contexta-production.service
```

staging unit 只启动 Web；staging Worker 必须用带 `manual-worker` profile 的 Compose 命令显式启动。

### 6.3 本地开发接入服务器对象存储

本地开发复用服务器已建立的 `local-media` 和 `local-transfer` 私有 Bucket，各用独立 Key，不复用 staging/production 凭据。开发电脑从 `/etc/contexta/infra/garage/keys/local-{media,transfer}.txt` 安全取得凭据，保存在 Git 忽略、权限为 `600` 的本机配置文件中，不提交密钥。

S3 连接配置如下；两组 Access Key 从上述凭据文件取得，不在文档中填写。资源后端由 [ADR 0087](../decisions/0087-route-shared-reference-audio-separately-from-local-content.md) 的 OBJECT_STORAGE_BACKEND 全局默认与数据库用途覆盖共同决定：

```dotenv
OBJECT_STORAGE_ENDPOINT=https://objects.mycontexta.com
OBJECT_STORAGE_REGION=garage
OBJECT_STORAGE_MEDIA_BUCKET=local-media
OBJECT_STORAGE_TRANSFER_BUCKET=local-transfer
```

本地设置 `OBJECT_STORAGE_BACKEND=local`，开发库可在系统参数中设置 `storage.resource_overrides = {"defaultBackend":"local","overrides":{"tts_reference":"s3","learner_avatar":"s3"}}`；内容音频和 TTS 交换文件继续落在本机，参考音频和上传头像使用同环境 S3。staging/production 的 `.env` 可以设置 `OBJECT_STORAGE_BACKEND=local` 或 `s3`，管理员也可以在系统参数页面覆盖该默认值。部署环境选择 local 时使用各自的持久化 `object-storage` 挂载目录。已有对象按记录的后端读取，不因覆盖值变化自动搬运；不要为共享参考素材而迁移全部本地内容。用途配置及参考音频迁移使用[存储运维脚本](../../scripts/storage/README.md)，先预览、校验再执行。待用连接可以保存在 Git 忽略的 `.local/s3.env`，该文件不由应用自动加载，启动 Web/Worker 前需要显式提供相同连接配置。

## 7. 一次 Application Release 的晋级流程

```text
开发机完成 check/type-check/test/build/db:check
  → 从 tag 创建源码/编译 asset，默认在 WSL 组装镜像并导出
  → 创建 GitHub Release，经 SSH 上传 asset 与 SHA-256
  → 服务器校验制品及镜像身份并导入
    （备用：上传源码/编译 asset，服务器停止 staging 后受限组装镜像）
  → staging 一次性 migration
  → staging Web 启动，staging Worker 按需启动
  → health check + 管理端/真实 Provider/微信真机人工检查
  → 人工输入相同版本号确认 production 晋级
  → production 进入短维护窗口并停止 Worker
  → production 一次性 migration
  → production Web/Worker 切换到同一镜像 digest
  → /health/live 与 /health/ready 通过
  → Nginx 恢复流量，记录 Deployment 结果
```

部署脚本必须在每个失败点停止，并保持尚未切换的环境继续使用旧镜像。staging 验收至少覆盖管理员登录、关键页面、微信真机登录、数据库 readiness、真实 Worker 任务和 Garage 读写。

### 7.1 可执行命令

开发机从干净、与 HEAD 一致的 tag 生成源码和编译 asset，脚本拒绝真实 `.env*`。WSL 使用 Linux 文件系统中的 checkout，例如 `~/projects/CONTEXTA/contexta-server`；SSH 密钥和主机别名只放 `~/.ssh`。构建工具不得落到 `/mnt/c` 或 `/mnt/d` 下的 Windows Node/pnpm。

```bash
. "$HOME/.nvm/nvm.sh"
nvm use 22
pnpm --version                         # 固定 10.18.0
version=vX.Y.Z                        # 替换为已创建的 tag
pnpm check && pnpm type-check && pnpm test
bash scripts/release/create-source-release.sh "$version"  # 内部执行完整 pnpm build
```

数据库相关变更按 AGENTS.md 追加数据库检查。macOS 仍可用 Node.js 22 生成源码/编译包，随后使用备用服务器组装路径。

**默认：WSL 完成镜像构建。** 在 Git 忽略的 `dist/build/images.env` 中填写已核对的 Node 22 Linux/amd64 镜像 digest 和 HTTPS npm registry；这里只需要 `CONTEXTA_NODE_IMAGE` 与 `CONTEXTA_NPM_REGISTRY` 两项非密钥配置。先拉取该固定 digest，构建脚本本身使用 `--pull=never`。

```bash
mkdir -p dist/build
# 按 deploy/host/images.env.example 的字段格式准备 dist/build/images.env。
node_image="$(sed -n 's/^CONTEXTA_NODE_IMAGE=//p' dist/build/images.env)"
podman pull "$node_image"
bash scripts/release/create-image-release.sh \
  "dist/releases/contexta-server-$version.tar.gz" \
  "dist/releases/contexta-server-$version.sha256" \
  "dist/releases/contexta-server-$version.manifest" \
  dist/build/images.env
assets=(dist/releases/contexta-server-"$version"{.tar.gz,-build.tar.gz,-image.tar.gz,.sha256,.manifest})
```

镜像脚本在临时本地目录调用共用的组装脚本，导出后补充 manifest 的 `IMAGE_*` 字段；不启动 Web、Worker 或数据库，不修改部署指针。已存在的镜像包拒绝覆盖。构建/打包失败时不上传部分制品；已发布版本不可重新生成覆盖，修复应创建新版本。

镜像包及其 SHA-256 写入并校验成功后，构建机自动清理旧的本地 Contexta 发布镜像，保留本次镜像和按创建时间最近的另一个版本。正在被容器使用的镜像和带其他仓库标签的镜像也会保留。发布包保留本次及按 manifest 修改时间最近的另一套完整制品；更早的完整制品仅在 GitHub Release 的五个已上传文件与本地 SHA-256 全部一致时删除。缺少文件、远端副本不完整或校验失败时保留，脚本通过已认证的 `gh`（WSL 也可使用 Windows `gh.exe`）查询，网络或认证不可用时保留并提示。清理失败不影响已生成的制品。此操作不清理其他项目的镜像、构建缓存或数据卷，也不影响服务器的镜像保留规则。WSL 内释放空间后，Windows 上的虚拟磁盘文件未必立即缩小。

**备用：服务器组装镜像。** 完成源码/编译打包后跳过 `create-image-release.sh`，上传以下四个文件即可。该路径仍在开发机执行 `next build`；目标 4GB 主机只安装 Linux production 依赖和组装镜像。

```bash
assets=(dist/releases/contexta-server-"$version"{.tar.gz,-build.tar.gz,.sha256,.manifest})
```

选择上述一组 asset 后发布和上传。运维账号与 rootless 容器用户 `contexta` 分开；`contexta` 不直接 SSH 登录。`contexta-server` 是本机 SSH 别名，须在本机配置地址、端口、运维用户和 IdentityFile；不把这些机器配置或私钥提交到 Git。

```bash
gh release create "$version" "${assets[@]}" --verify-tag
ssh contexta-server 'mkdir -p ~/contexta-incoming && chmod 700 ~/contexta-incoming'
scp "${assets[@]}" contexta-server:contexta-incoming/
```

在服务器运维会话中，将选定版本的文件安装到 `/srv/contexta/incoming/`，归属 `contexta`、mode `600`；例如默认路径：

```bash
version=vX.Y.Z
sudo install -m 600 -o contexta -g contexta \
  "$HOME"/contexta-incoming/contexta-server-"$version"{.tar.gz,-build.tar.gz,-image.tar.gz,.sha256,.manifest} \
  /srv/contexta/incoming/
rm "$HOME"/contexta-incoming/contexta-server-"$version"{.tar.gz,-build.tar.gz,-image.tar.gz,.sha256,.manifest}
```

备用路径从两个列表都省略 `-image.tar.gz`。首次使用镜像导入前，必须先安装包含 ADR 0075 实现的可信部署工具版本；旧 `build-release.sh` 不识别镜像导入，可能重新组装镜像。验证旧 tag 时可以使用单独审阅的新版发布工具，但不得修改旧 tag 或把新工具的行为写成旧 tag 自带能力；也不要用旧 tag 的 `install-host-files.sh` 把新部署工具降级。

以 `contexta` 用户运行共用入口；有 `IMAGE_ASSET` 元数据时默认导入，否则组装，`--assemble` 可显式选择备用路径。两个入口都只准备 Release，随后才单独执行 staging 部署：

```bash
/opt/contexta/deploy/scripts/deploy/build-release.sh \
  /srv/contexta/incoming/contexta-server-vX.Y.Z.tar.gz \
  /srv/contexta/incoming/contexta-server-vX.Y.Z.sha256 \
  /srv/contexta/incoming/contexta-server-vX.Y.Z.manifest

/opt/contexta/deploy/scripts/deploy/deploy-environment.sh staging vX.Y.Z
```

`/opt/contexta/deploy` 中的部署脚本、Compose 和 systemd 文件不会随 `build-release.sh` 自动更新。如果本次 Release 改动了 `scripts/deploy/` 或 `deploy/`，普通配置更新在 `build-release.sh` 之后、`deploy-environment.sh` 之前从刚解出的 Release 源码重新安装；若涉及制品格式或导入能力升级，则按上文先更新部署工具再接收新格式。是否有改动可以在开发机上确认，有输出就需要重装：

```bash
git diff --stat <上一个已部署的 tag> vX.Y.Z -- scripts/deploy deploy
```

```bash
sudo bash /srv/contexta/releases/vX.Y.Z-<commit>/scripts/deploy/install-host-files.sh
```

该脚本可以重复执行：它用 Release 中的版本覆盖 `/opt/contexta/deploy` 下的脚本、Compose 与 systemd 文件，只创建缺失的目录，不改 `/etc/contexta` 中已填写的配置。`<commit>` 是 `build-release.sh` 最后输出的 Release 目录名的一部分。

staging Web 验收后，可按需短时启动真实 Worker，完成一个受控任务后再停止：

```bash
podman compose --env-file /etc/contexta/staging/release.env \
  -f /opt/contexta/deploy/compose/staging.yml \
  --profile manual-worker up -d worker

podman compose --env-file /etc/contexta/staging/release.env \
  -f /opt/contexta/deploy/compose/staging.yml \
  --profile manual-worker stop worker
```

人工确认完全相同的版本号后晋级 production；脚本读取已记录的 `sha256:` image ID，不重新 build：

```bash
/opt/contexta/deploy/scripts/deploy/deploy-environment.sh \
  production vX.Y.Z --confirm vX.Y.Z
```

两个环境各自首次部署后，用临时 mode `600` 文件创建管理员。脚本成功后清空其中的密码值：

```bash
/opt/contexta/deploy/scripts/deploy/bootstrap-admin.sh \
  staging /etc/contexta/staging/admin-bootstrap.env
```

### 7.2 初始化学习奖励参数

学习奖励的规则、等级门槛和进阶形态等级，每个环境都要单独初始化一次，结构 migration 不会写入这些参数。没有参数时，学习者答题不得 XP，等级停在 Lv 1，进阶形态也不会出现。先在 staging 做完并核对，正式投放确认后再对 production 做同样的步骤。初始值和学习者侧核对口径见[学习奖励契约](../api/learning-rewards-contract.md#按环境初始化-adr-0050-参数)。

前提，逐项确认：

- [ ] 该环境已部署包含 `scripts/rewards/initialize-parameters.ts` 的版本（提交 `11f6240` 或之后），`deploy-environment.sh` 已执行该版本的 migration；
- [ ] 主机文件已从该版本重新安装（见 7.1），`/opt/contexta/deploy/scripts/deploy/initialize-reward-parameters.sh` 存在；
- [ ] 该环境已用 `bootstrap-admin.sh` 创建管理员，并记下其邮箱；审计会记在这个管理员名下。

步骤（以 staging 为例，production 把 `staging` 换成 `production`）：

1. 只看计划，不写入：

   ```bash
   /opt/contexta/deploy/scripts/deploy/initialize-reward-parameters.sh staging <管理员邮箱>
   ```

   输出中：
   - `rulesToSave`：将写入的规则；首次初始化应有 12 条。
   - `progressionToSave`：将写入的等级（首次为 30 级）与形态所需等级（斑点狗 `detective=Lv10`、`street-cool=Lv20`、`gentleman=Lv30`，小牛 `scholar=Lv12`、`gardener=Lv22`、`explorer=Lv30`）。
   - `kept`：与初始值不同、会被保留的已有配置。
   - `blocked`：不为空时脚本以失败退出，先在 `/dashboard/settings/parameters` 处理所列项再重试。

   计划与预期不符时停止，不要执行第 2 步。
2. 确认后写入：

   ```bash
   /opt/contexta/deploy/scripts/deploy/initialize-reward-parameters.sh staging <管理员邮箱> --apply
   ```

   输出 `"mode": "applied"`，记下 `requestId`（形如 `reward-parameter-init-…`）。
3. 再执行一次第 1 步，`rulesToSave` 应为空、`progressionToSave` 应为 `null`。
4. 用管理员登录 `/dashboard/settings/parameters`，在奖励规则的三个页签中核对数值已保存。
5. 用测试学习者按学习奖励契约的核对步骤验证 XP、每日上限和等级。
6. 把环境、应用版本、`requestId`、核对日期与结果记到发布工单。

以后再发布新的进阶形态或新的奖励规则时，先部署包含它们的应用版本，再对已初始化的环境重复第 1–3 步。脚本只补新增的缺失项，不改已有配置，第 1 步的计划应为：

- `rulesToSave`：只有新增的规则；只新增进阶形态时为空。
- `progressionToSave`：原样带上已配置的等级和已有形态的所需等级，另加新形态的初始所需等级（如小牛 `scholar=Lv12`、`gardener=Lv22`、`explorer=Lv30`）。等级与形态整份保存，所以已有项也会出现在这里，但取值不变。
- `kept`：列出与初始值不同、会被保留的已有配置。
- `blocked`：新形态的初始等级超出已配置的最高等级时出现，先在 `/dashboard/settings/parameters` 补齐等级或手动设定该形态的所需等级。

计划中出现已有项的取值变化时停止，不要执行 `--apply`。写入后第 3 步的结果与首次相同。也可以不运行脚本，由管理员在 `/dashboard/settings/parameters` 的账户等级页签直接设定新形态的所需等级；没有所需等级的形态不会给学习者看到。

## 8. Migration、维护窗口与回滚

Migration 只通过同一 Application Release 镜像的一次性容器执行；应用启动不自动迁移，production 禁止 `drizzle push`。结构演进采用 expand/contract：先增加兼容结构，再发布兼容代码并回填，破坏性删除放到后续版本。旧应用必须能在新 migration 后短期运行。

production 通常接受约 30–90 秒维护窗口；存在在途 Worker 任务时还需预留排空时间：Worker 默认 180 秒排空、10 秒中断收尾，容器停止宽限 200 秒，systemd `TimeoutStopSec` 为 240 秒。修改内部期限时必须同步调整外层期限，见 [ADR 0081](../decisions/0081-drain-workers-and-recover-interrupted-generation.md)。Nginx 暂时返回维护响应，停止 Worker，完成 migration 与容器替换，readiness 通过后恢复流量。当前不引入蓝绿双 Web 容器。

应用回滚切回前一 OCI digest并重启 Web/Worker；数据库不自动执行 down migration。Migration 失败时不得切换应用；已经成功执行的 migration 依赖向前兼容设计继续支持旧镜像。数据库恢复属于灾难恢复流程，不是日常应用回滚。

```bash
/opt/contexta/deploy/scripts/deploy/rollback-environment.sh \
  production --confirm-rollback
```

回滚脚本只交换当前/前一 `release.env` 并重建应用容器；如果旧镜像 readiness 失败，会恢复回滚前的指针。它绝不执行 down migration。

## 9. 启动、健康与日常维护

- 主机重启后自动恢复 PostgreSQL、Garage、Garage WebUI、production Web/Worker 和 staging Web；staging Worker继续保持停止。
- Web 使用 `/health/live` 与 `/health/ready`；PostgreSQL、Garage、Garage WebUI 和 Worker 各自定义容器 healthcheck。主机容量探针每五分钟把磁盘、媒体和当月对象出口状态原子写入 `/srv/contexta/state/storage/status.json` 并进入 journald；它提供本机信号和写保护，不等于已经接入外部通知平台。
- 应用与容器日志进入 journald，总占用约束为 1GB、最长保留 14 天（安装脚本重启 journald 使其生效）；rootless Podman healthcheck 每次运行触发的 overlay mount 日志降到 notice 以下不再记录；Nginx 日志每日轮转、压缩并保留 14 天。
- Ubuntu 系统更新完全由人工执行。容器镜像也不自动跟随上游，任何升级必须先通过 staging。
- 系统盘达到 70% 产生 `disk_warning`，达到 80% 产生 `disk_write_block` 并把对象写入门禁关闭。Web 与 Worker 以只读方式挂载该状态；状态缺失、格式错误或超过 15 分钟未更新时失败关闭。新手动/自动 TTS、导出、导入上传签名和 Adapter 写入停止，Worker 不领取新的 TTS/导入任务；既有读取、播放签名、状态查询和精确条件删除继续可用。降到 80% 以下且探针重新确认后自动开放。
- Garage data 达到 15GB 产生迁移评估信号，达到 20GB 产生必须规划迁移信号；对象出口按 Nginx 脱敏 access log 的响应字节维护月度账本，300GB 预警、400GB 要求准备 CDN、独立出口或托管存储迁移。探针停机跨过日志压缩窗口时标记 `egress_measurement_incomplete`，不得把不完整计数当成低流量证明。
- 每日存储维护默认保留 `transfer` 对象 7 天：只按 Export/Import Job 中的精确 Key 与 SHA-256 条件删除，过期且未完成上传的意图转为 `cancelled`，每次结果写审计。永久 `media` 采用 30 天候选期；只有关系表和 Release/Training Session 冻结快照都证明不存在历史引用时才按精确 Key/hash 删除，并在保留 Audio Asset 墓碑事实的同时追加系统审计。禁止生命周期或脚本按宽泛前缀删除永久媒体。

所有容器、镜像和 user unit 都属于 `contexta` 用户的 rootless Podman。每个 Linux 用户的镜像和容器库相互独立：以运维账号或 root 执行 `podman images`、`podman ps` 看到的是空列表，并不代表服务没有运行。运维账号登录后先切换到 `contexta` 再查看：

```bash
sudo -iu contexta          # 进入 contexta shell，之后直接执行 podman
podman ps                  # 容器与健康状态
podman images              # 镜像
podman logs --tail 100 contexta-postgres
exit
```

`sudo -iu` 不建立 systemd 用户会话，直接执行 `systemctl --user` 或 `journalctl --user` 会报 `Failed to connect to bus`；主机也未安装 `machinectl`。查看或操作 user unit 时显式指定 `XDG_RUNTIME_DIR`（user lingering 保证该目录存在）：

```bash
sudo -iu contexta env XDG_RUNTIME_DIR=/run/user/$(id -u contexta) \
  systemctl --user status contexta-infra.service
sudo -iu contexta env XDG_RUNTIME_DIR=/run/user/$(id -u contexta) \
  journalctl --user -u contexta-infra.service -n 100
```

已在 `sudo -iu contexta` shell 中时，先执行 `export XDG_RUNTIME_DIR=/run/user/$(id -u)`，之后可直接使用 `systemctl --user`。

确认 staging 与 production 都健康后，人工清理旧版本：

```bash
/opt/contexta/deploy/scripts/deploy/prune-application-images.sh --confirm-prune
```

该命令保留两个环境正在运行的版本、一个历史版本，以及比运行版本更新的版本（可能已构建、尚未部署），其余版本的应用镜像、`/srv/contexta/incoming/` 安装包和 `/srv/contexta/releases/` 目录一并删除。历史版本优先取 production 的 `previous.env`；两个环境的回滚目标不同时，staging 的回滚目标可能被删除，需要时从 GitHub Release 重新上传并导入。命令不清理内容导入目录、数据库备份、PostgreSQL、Garage 数据目录或其他镜像。

### 9.1 公网对象入口保护

云安全组和主机防火墙仍只开放 SSH、80 与 443；Garage S3、Admin、RPC、metrics 和 WebUI 不直接暴露。对象 virtual host 只允许 `GET`、`PUT`、`DELETE` 与 `OPTIONS`，按来源限制为 10 请求/秒、30 突发和 20 个并发连接，超限返回 429。Bucket 保持私有，每个请求仍需有效签名。access log 固定记录 `$uri`，不记录 `$request_uri`；error log 保持 `crit`，因此 Presigned query、Cookie 和 Authorization 不进入常规入口日志。真实云防火墙规则、Nginx 加载结果和恶意流量承受能力仍需目标主机验证，短期签名和 Nginx 限制不构成 DDoS 防护。

### 9.2 异机备份与恢复演练

备份目标使用可配置 rclone remote，必须位于另一台机器或存储服务，不能指向当前 60GB 系统盘、Garage 数据目录或同机目录。`/etc/contexta/backup/offsite.env` 从 `deploy/backup/offsite.env.example` 创建并保持 mode `600`；两个源 remote 使用只读、单 Bucket 凭据，目标 remote 使用独立写入凭据。配置完成后才启用每日 `contexta-offsite-backup.timer`：

```bash
sudo -iu contexta env XDG_RUNTIME_DIR=/run/user/$(id -u contexta) \
  systemctl --user enable --now contexta-offsite-backup.timer
sudo -iu contexta env XDG_RUNTIME_DIR=/run/user/$(id -u contexta) \
  systemctl --user start contexta-offsite-backup.service
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/verify-offsite-backup.sh \
  YYYYMMDDTHHMMSSZ
```

每个带 `COMPLETE` 标记的备份包含 staging/production PostgreSQL custom dump、永久媒体对象级副本、Audio Asset JSONL inventory，以及由离线 age 接收者加密的 `/etc/contexta`、Garage Bucket/Key/恢复密钥和 rclone 配置。`verify-offsite-backup.sh` 先验证控制制品 SHA-256，再从异机副本逐个读取媒体并与 inventory 的 Audio Asset SHA-256 比对；未出现 `COMPLETE` 或校验失败的目录不是可接受备份。备份脚本只复制 `media`，可过期 `transfer` 不属于灾难恢复数据。

恢复演练必须在独立恢复主机、空数据库和空媒体 Bucket 上执行，绝对不能把日常 production/staging 数据库作为目标。先准备恢复专用 runtime env 和 Application Release 镜像，再运行：

```bash
sudo -iu contexta /opt/contexta/deploy/scripts/deploy/restore-recovery-drill.sh \
  YYYYMMDDTHHMMSSZ production \
  --confirm=RESTORE_TO_EMPTY_RECOVERY_TARGET
```

脚本拒绝 `postgres`、`contexta_staging`、`contexta_production` 或已有 public table/对象的目标；随后使用离线 age 身份解密并检查恢复配置包、验证控制制品、用 `pg_restore` 重建数据库、复制对象到恢复 Bucket，并以恢复后的应用 Operations 镜像逐个下载对象核对数据库内 SHA-256。解密文件只存在于临时目录且退出时删除，不自动覆盖恢复主机配置。演练完成后还要人工检查冻结 Release 的文本读取与已认证播放入口，把日期、备份 ID、恢复目标、验证数量和清理结果记录到不含凭据的运维记录。仓库自动测试只验证脚本、门禁和故障注入；没有上述实机记录时，不得声称灾难恢复已验收。

### 9.3 账户到期关闭与身份记录留存

[#68](https://github.com/Olsondy/contexta-server/issues/68) 的两个 Operations 命令随 Application Release 构建；不是新的常驻 Worker。执行时只读对应环境的 `/etc/contexta/<environment>/release.env` 和 Compose 所引用的 `runtime.env`，使用应用数据库角色，不加载 `migration.env`。生产组合包含真实 Learning Facts 匿名化、头像删除、题目反馈与阅读点赞清理 Participant；没有模型、语音或登录 Provider 调用。

| timer 模板（唯一周期声明） | 周期 | 命令 | 单次边界 |
| --- | --- | --- | --- |
| `contexta-learner-closures@.timer` | UTC 每五分钟 | `finalize-closures` | Service 默认最多 10 个申请 |
| `contexta-learner-retention@.timer` | UTC 每小时第 17 分钟 | `prune-records` | Service 按当前时间清理已过期记录 |

两个 timer 都使用 `Persistent=true`；启用的实例会在用户管理器恢复后补触发错过的任务，而不是逐个重放停机周期。主机安装器启用 `contexta` user lingering，并安装四份模板；**须在各环境部署包含此入口的 Release 后分别启用实例**，安装模板本身不启用新 timer。只升级一个环境时，不要同时启用另一个仍运行旧 Release 的实例。

以下是目标主机待人工执行的步骤，本次实现没有连接或修改服务器。先按 7.1 重装本版本主机文件、部署对应环境，再以 `contexta` 用户操作：

```bash
sudo -iu contexta
export XDG_RUNTIME_DIR=/run/user/$(id -u)
systemctl --user daemon-reload

# staging 手动验收成功后启用；production 在自身 Release 验收后独立执行
systemctl --user start contexta-learner-closures@staging.service
systemctl --user start contexta-learner-retention@staging.service
systemctl --user enable --now contexta-learner-closures@staging.timer contexta-learner-retention@staging.timer

systemctl --user start contexta-learner-closures@production.service
systemctl --user start contexta-learner-retention@production.service
systemctl --user enable --now contexta-learner-closures@production.timer contexta-learner-retention@production.timer

systemctl --user list-timers 'contexta-learner-*'
journalctl --user -u contexta-learner-closures@staging.service -u contexta-learner-retention@staging.service -n 100
journalctl --user -u contexta-learner-closures@production.service -u contexta-learner-retention@production.service -n 100
```

不经过 systemd 的显式手动运行方式（同样使用本环境已部署的镜像和应用配置）：

```bash
/opt/contexta/deploy/scripts/deploy/run-learner-identity-maintenance.sh staging finalize-closures
/opt/contexta/deploy/scripts/deploy/run-learner-identity-maintenance.sh staging prune-records
/opt/contexta/deploy/scripts/deploy/run-learner-identity-maintenance.sh production finalize-closures
/opt/contexta/deploy/scripts/deploy/run-learner-identity-maintenance.sh production prune-records
```

脚本行为与锁约定：

- **参数范围**：只接受上述两个环境和命令，没有修改截止时间、等待期或批次数量的部署参数。
- **维护任务取共享锁**：对现有 `deployment.lock` 取共享非阻塞锁，避免与部署、migration、回滚或镜像清理并行；锁忙时返回失败，留待下个周期；无 Release 时跳过。
- **发布类脚本等待排他锁**：`deploy-environment.sh`、`rollback-environment.sh`、`build-release.sh` 与 `prune-application-images.sh` 使用 `flock --wait 120 9`，最多等待 120 秒取得排他锁，让短时维护容器先完成；超时仍输出原有冲突提示并以状态码 1 退出。
- **锁不被子进程继承**：
  - 发布锁 fd 9 只由包装脚本的 shell 持有；六个持锁脚本的 Podman 调用都在子进程入口关闭 fd 9，避免 rootlessport／conmon 在部署结束后继续占锁。
  - 内容迁移启动 systemd 用户任务时，同时关闭 fd 8（`start.lock`）和 fd 9。
  - 父 shell 仍按原有的等待与清理流程持锁，维护／迁移容器退出前不会提前释放。
- **关闭的一致性由 Service 负责**：重复／并发领取、Participant 幂等、退避和租约回收都在 Service 里处理；任何必需清理未成功时，账户保持关闭中。
- **留存清理范围**：继续使用受控 PostgreSQL 函数，只删除规则认定过期的身份记录；匿名关闭证明和内容审计不变。它不会每天截断日志，也不会删除全部账户记录。

任务日志、失败与排错：

- **日志格式**：任务日志为 JSON，`started` 之后出现 `finished`（含 `completed`／`deferred` 或 `deleted`）或 `failed`；每次运行有独立的 `runId`、环境和时间。
- **失败判定**：`deferred > 0` 或 `MAINTENANCE_FAILED` 时返回 1，systemd 将本次标记为失败；timer 不因单次失败永久停用。
- **排错顺序**：
  - 先检查 `systemctl --user status <service>` 与对应 journal，核对 Release 是否包含入口、runtime 应用配置及数据库连接。
  - Participant 故障使用受限的数据库诊断核对既有失败码，不把原始配置或身份复制进日志。
- **修复后重跑**：执行 `systemctl --user reset-failed <service>`，再 `start <service>`；默认一分钟退避与五分钟租约仍然有效，不手工绕过 Participant 完成标记。
- **超时与收尾**：oneshot 上限十分钟；脚本在正常退出、失败或收到终止信号时，只清理本次唯一命名的临时容器，清理完成后才释放发布锁。
- **无法收尾的情况**：SIGKILL 或主机断电时脚本无法收尾，恢复后须核对遗留容器并等待租约到期。

暂停某个环境的后续调度用 `systemctl --user disable --now contexta-learner-closures@staging.timer contexta-learner-retention@staging.timer`（production 使用自身实例名）；已经开始的 service 会继续完成。更新周期只改对应 timer 模板，重新安装、`daemon-reload` 后 `restart` 已启用的 timer。回滚到不含入口的旧 Release 前先停用该环境的两个 timer，恢复新 Release 后再启用。

人工验收必须分别保留 staging／production 的实际自动触发时间、已部署 Release、脱敏运行结果、失败后下一周期恢复、timer 停启及主机重启后恢复证据；同时检查两个环境的数据隔离。代码、构建、模板与本地 PostgreSQL 测试不能替代这些目标主机证据。

## 10. Deployment 与 Go-live 门禁

当前公网域名 `mycontexta.com` 已完成 ICP 备案，网站备案号为 `粤ICP备2026122136号-2`，页脚按广东展示规则使用主体备案号 `粤ICP备2026122136号`（[华为云备案指引](https://support.huaweicloud.com/icp_faq/icp_05_0205.html)）；小程序备案已经完成。production 正式公网 Go-live 仍需完成 DNS、HTTPS、微信小程序 `request`／`downloadFile` 合法域名（`api.mycontexta.com`、`objects.mycontexta.com`）与头像上传所需的 `uploadFile` 合法域名（`api.mycontexta.com`）配置与上线检查。学员头像上传默认关闭，Client 新版覆盖后才在 `runtime.env` 设置 `LEARNER_AVATAR_UPLOAD_ENABLED=true`（[ADR 0076](../decisions/0076-store-learner-uploaded-avatars-in-object-storage.md)）。`editionloom.com` 转回并备案后按 [ADR 0070](../decisions/0070-serve-from-mycontexta-com-until-editionloom-com-is-filed.md) 切换，不阻塞本次 Go-live。

仓库已经提供可配置的异机备份、逐对象校验和隔离恢复演练路径，但真实备份 remote、离线 age 私钥保管和首次恢复记录仍是 Go-live 门禁。当前单机、单 SSD、Garage replication factor 1 仍不具备高可用；即使备份验证通过，恢复也需要人工重建时间，不能描述为无中断容灾。

## 11. 当前实现状态

仓库现已具备多阶段 Containerfile、`.env` 三层泄漏门禁、三个 Compose project、rootless user systemd unit、Nginx/Basic Auth/Certbot 模板、journald/logrotate 规则、双数据库/角色与六 Bucket/Key 初始化，以及 Release 打包、服务器校验构建、staging/production 晋级、管理员 bootstrap、应用回滚和受控镜像清理脚本。

目标主机上的启动、Provider、备份恢复与 Go-live 验收进度见[路线图](../roadmap/README.md)，带日期的主机验收记录见私有仓库的[主机操作记录](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/deployment-operations.md#11-当前实现状态目标主机验收记录)。在这些验收完成前，部署实现不代表 production 已 Go-live，也不代表具备高可用或灾难恢复能力。

## 业务时区切换

按 [ADR 0082](../decisions/0082-manage-business-time-zone-as-a-system-parameter.md)，业务时区取数据库的 `business_calendar_state`，Web 和 Worker 启动时读取；操作系统和 `TZ` 不改变业务日期。PostgreSQL 仍可使用 UTC，业务查询显式传入业务时区。当前管理端只读展示，切换需单独设计并完成验证；以下保留历史迁移的必要约束，不代表已交付在线切换。

首次 Schema migration 初始化 `business_calendar_state`：已有状态保持原值，未初始化的环境使用 `Asia/Shanghai`。进程启动后数据库状态改变时 readiness 失败，学习事务拒绝使用旧进程时区读写每日投影。

切换步骤：

1. 先完成 Client `6.0.0` 的时区适配与契约锁定。备份目标数据库并验证可恢复，停止该环境 Web 与旧 Worker，避免旧应用绕过新门禁。
2. 在同一 Application Release 的 operations 容器运行 `dist/ops/calendar/migrate-calendar.js --from <旧 IANA 时区> --to <新 IANA 时区>` 预检。命令读取 migrator 凭证；本地等价为 `pnpm calendar:migrate --from ... --to ...`，测试库加 `--env-file .env.test.local`。
3. 预检的缺失事实数量必须为零。缺失原始事件时停止切换并恢复／核查原始数据，不人为补时间。确认备份后给同一命令增加 `--apply`，在排他锁与一个事务中重建每日题目及每日完成投影，记录源／目标时区和数量。原始事件、Session、Word Completion、XP、积分、勋章及幂等响应均不改写。失败自动回滚，可重复运行；重复执行的 `--from` 填当前记录的时区。
4. 重新启动 Web、Worker，使进程读取已迁移的业务时区并清空统计缓存。确认 readiness、当天／七日统计、XP 预告与结算一致后恢复入口。
5. 回退时先停服务，用相反的源／目标时区重建投影，恢复兼容的应用版本再启动。只回滚镜像可能导致时区不一致；无法重建时使用已验证备份恢复，不能修改时区状态行绕过检查。

本次自动验证仅在 `contexta_test` 执行；未运行 staging／production 迁移，也未完成 Client 真机验收。


## 勋章图片持久化

ADR 0067 的少量勋章 PNG 是本地存储特例，不接 Garage。两个环境的 `runtime.env` 均配置 `BADGE_ASSETS_LOCAL_ROOT=/var/lib/contexta/badge-assets`，Compose 分别挂载宿主机 `/srv/contexta/staging/badge-assets`、`/srv/contexta/production/badge-assets`。`initialize-host.sh` 通过 `podman unshare` 创建目录并设为容器 uid/gid 1000 可写；`preflight.sh` 检查环境配置和目录归属。部署前须将更新后的脚本、Compose、Nginx 配置及环境参数安装到目标主机，不能只换应用镜像。

业务配置首次读取或默认素材请求会将应用携带的七组初始彩色／灰度图补齐到挂载目录，只补缺失文件，不覆盖运营引用或已有版本。上传先生成完整不可变文件，再原子提交定义、当前引用及审计；数据库提交失败的文件不对外发布。配置保存于对应环境的 PostgreSQL。重新部署、重启和代码回滚均保留宿主机目录与数据库配置；不在清理应用镜像时删除该目录，也不将 staging 的图片或运营配置复制到 production。

API 域名的 Nginx 允许 `/badge-assets/`，以及随应用部署的 `/wordbook-covers/`、`/buddy-assets/`、`/avatars/` 静态资源代理至 Web，其余路径返回 404；Next.js 使用 `beforeFiles` 重写将此路径交给受控本地读取入口，避免初始 `public/` 文件遮蔽当前上传或旧版本。合法已发布版本的图片一年不可变缓存，成长概览仍为私有、不缓存。运营替换会产生新 URL，保留旧版本；恢复默认清除展示覆盖，不删除文件。standalone 仍复制默认 `public/` 资源。

自动测试验证了文件重开、目录隔离、默认补齐及数据库引用行为；目标 Podman 主机的挂载权限、重启／重新部署及回滚表现仍须实机验收。本次实现不执行远端安装或生产部署。

## 登录地数据

[ADR 0072](../decisions/0072-record-learner-login-ip-and-resolve-region-offline.md) 的 ip2region 数据（IPv4 与 IPv6 两个 xdb 文件，合计约 46 MB）不进 Git 和应用镜像。`initialize-host.sh` 创建 `/srv/contexta/state/ip2region`，staging 与 production 的 Compose 以只读方式挂载到 `/var/lib/contexta/ip2region`，两个环境的 `runtime.env` 配置 `IP_REGION_DATA_DIR=/var/lib/contexta/ip2region`。

以 `contexta` 用户执行 `scripts/deploy/install-ip-region-data.sh` 安装脚本中固定的上游版本，下载或复制后先校验 SHA-256 再替换。主机无法访问 GitHub 时，在可访问的机器上下载两个文件，上传到主机，用 `--from <目录>` 安装。安装或更新后重启两个环境的 Web 容器。`preflight.sh` 在目录缺失时失败，在数据未安装时只给出警告：此时登录照常进行，只是登录地为空。

本地开发执行 `pnpm ip-region:install`，数据安装到 Git 忽略的 `.local/ip2region`。目标主机上的安装与挂载尚未实机验收。

## 服务端渲染字体

[ADR 0119](../decisions/0119-deliver-fonts-from-public-assets-and-host-mount.md) 的三个渲染字体（Satoshi 500/700、仓耳渔阳体 W05-700）不进 Git 和应用镜像，供词本封面书名与分享图在服务端排版。`initialize-host.sh` 创建 `/srv/contexta/state/fonts`，staging 与 production 的 Compose 以只读方式挂载到 `/var/lib/contexta/fonts`，两个环境的 `runtime.env` 配置 `RENDER_FONTS_DIR=/var/lib/contexta/fonts`。

以 `contexta` 用户执行 `scripts/deploy/install-render-fonts.sh`，从 `assets.mycontexta.com/fonts/` 下载（或用 `--from <目录>` 复制）后按脚本中固定的 SHA-256 校验再原子替换。字体缺失时带书名的封面返回 503 且不缓存，分享不附图，书名写入校验报错；因此 `preflight.sh` 在目录、字体或 `RENDER_FONTS_DIR` 配置缺失时失败。包含本变更的首个版本上线前，必须先在主机上安装字体并更新两个环境的 `runtime.env`。

本地开发执行 `pnpm fonts:install`，字体安装到 Git 忽略的 `.local/fonts`。目标主机上的安装与挂载尚未实机验收。

## 本地内容迁移

本地管理员可从词本管理进入「导出」，选择词本、审核状态和音频。管理端显示词数、预估体积和缺失音频。单个包的文本清单上限为 128 MiB，选择超出时提示减少词本，不能开始打包。Web 启动独立进程打包，关闭页面后继续执行；60 秒未更新心跳的任务在 Web 启动及读取记录时标为中断。已完成的单个 `.ctxa` 文件保留在工作目录下的 `.local/content-migration/exports/local/`，可从导出记录重新下载。使用生产构建在本地运行时，也需要该目录可写并随实例保留。参见 [ADR 0126](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md)。

### 管理端上传与预览

staging 和 production 的管理员可从「词本管理 → 导入」上传本地导出的单个 `.ctxa`。浏览器把 16 MiB 分块 PUT 到本环境的私有 `transfer` Bucket。打开历史记录中的待续传包并重新选择同一文件，服务端列出已收到的分块。上传完成后，检查进程通过内网地址下载并校验归档，使用脚本 dry run 生成词本计划，回滚模拟写入。试听从现有媒体或已校验的归档范围读取。包在接收后保留七天，未完成上传自创建起保留七天。现有 `storage-ops` 会取消过期分块上传并删除到期归档，保留历史摘要。

1. 确认目标数据库已完成 [ADR 0124](../decisions/0124-share-word-audio-per-reading.md) 的发音升级，并按 [ADR 0045](../decisions/0045-fold-prelaunch-migrations-into-domain-baseline.md#补充2027-01-01-合入内容迁移与音频大包结构) 补齐音频大包结构。安装本版本的主机脚本和 Compose，运行正常部署流程以应用 `0017_content_transfer` 和发布包含检查进程的 Web 镜像。
2. 已有主机先用 `contexta` 账号准备 `/srv/contexta/<env>/content-migration`，例如 `podman unshare install -d -m 755 -o 1000 -g 1000 /srv/contexta/staging/content-migration`。新主机由 `initialize-host.sh` 创建。确保有容纳最大归档和预览暂存所需的磁盘空间。Web 和存储清理容器把该目录挂载到 `/migration-output`。
3. 确认环境的 `OBJECT_STORAGE_TRANSFER_*` 指向当前环境私有 Bucket 的读写凭据，并配置 `OBJECT_STORAGE_INTERNAL_ENDPOINT`。按 7.1 安装新版 nginx 配置，执行 `nginx -t` 后重载。签名 PUT 走公网 `objects` 域，保留原始 Host、路径和查询参数。公网以 nginx 统一响应允许的 Admin Origin 的 CORS 预检，Garage Bucket 保持私有，无需另配 Bucket CORS。若改用直接提供 CORS 的 S3 域名，在对应 transfer Bucket 只允许该环境的 Admin Origin 和 PUT，允许 `Content-Type`，保持私有，避免代理重复返回 CORS 响应。无需向浏览器暴露 ETag，也无需在公网开放 S3 POST。
4. 部署后在 staging 验收浏览器上传、续传和试听，并确认存储清理按计划运行。单个公网 PUT 上限仍为 256 MiB。Web 容器上限为 1280 MiB，容器内同时最多运行一个检查、确认计算或导入进程。以三个词本、720 条内容版本、1,794 个音频的 780 MiB 归档测量，检查进程峰值 RSS 约 794 MiB；上限同时留出 Web 进程余量。

### 管理端导入与恢复

部署包含独立导入进程的版本后，管理员在预览选择词本，可点名跳过的词条。打开确认弹窗时，只对已选范围执行脚本 dry run 并回滚，给出预计送审、跳过和音频替换数量。升级前已检查的包需要重新对比，生成逐词本的目标状态摘要。

执行时重新验证管理员、保留期和归档 SHA-256。每个词本在一个事务中对比目标状态、写入内容和审计，并保存可恢复的完成记录。事务只更新在本词本写入前仍匹配的后续摘要。外部变更触发重新对比；只有共用单词发音变化且导入不超出预览时，确认弹窗直接按最新状态计算。新版本须通过送审检查才可写入，否则所在词本不写入。只导入了部分词本的内容包，在保留期内可从结果页重新对比并导入其余词本。已激活的 Release 保持原样。

可以关闭页面后从导入记录查看结果。Web 重启会断开导入子进程，超过 60 秒且导入锁释放后标记中断。管理员从结果页继续剩余词本。管理端和脚本使用相同的导入锁。部署后在 staging 验收确认范围、逐词本恢复和冻结 Release 音频，参见 [ADR 0126](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md)。

### 管理端签名推送

1. 在源和目标环境执行常规部署流程，先应用 `0017_content_transfer`，再启用新版 Web 和 Operations。目标的 `BETTER_AUTH_URL` 须对应管理端 HTTPS 域名。两台服务器须同步时间。
2. 按 7.1 安装新版 nginx 配置，执行 `nginx -t` 后重载。`/api/content-transfer/` 只开放在两个管理端域名，staging 路径由 Ed25519 签名鉴权。继续使用上面的 transfer Bucket 和公网 PUT 路由。存储清理定时任务同时删除过期签名随机数。
3. 本地配置 `PROVIDER_SECRET_ENCRYPTION_KEY`，在「内容导出 → 推送设置」生成密钥，将公钥登记到目标「内容导入 → 接收密钥」。在本地添加目标管理端 HTTPS 地址并测试。更换密钥后重新登记新公钥，并撤销旧公钥。
4. 在 staging 验收打包后自动推送、传输中断后继续、从目标预览打开内容包。失败时可以从源端下载已打好的包，或者在目标修复问题后继续推送。

### 脚本迁移

按 [ADR 0080 的服务器执行修订](../decisions/0080-migrate-local-content-to-deployed-environments-by-script.md#后续修订2026-11-21在服务器-operations-容器中迁移)，开发机只上传归档和迁移选项，导入在目标环境已部署的 Operations 镜像内执行。旧 SSH 数据库／Garage 隧道路径已移除。包为 `content-migration-package.v5`（发音条目携带音标，每种读音有独立归档文件；v2、v3、v4 包仍可导入，旧发音归入目标词条的默认读音。见 [ADR 0124](../decisions/0124-share-word-audio-per-reading.md)），包含 manifest 和音频；脚本导出在 `.ctxa` 旁附 `.sha256` 文件。通过 `content:import --package` 导入时，已有校验文件照常验证；只收到管理端下载的归档时，本地先核对结构与清单，为本次上传补齐临时校验文件。默认导出每个 Word／用途／主题在 `in_review/approved` 中的最新版本；`--include-drafts` 加入草稿，`--status` 可重复指定。 指定 `--wordbook` 时，每个 Word 只导出它在所选词本中实际所属的 `(purposeId, themeId)` 内容线及对应音频；同一 Word 属于多本所选词本时取这些内容线的并集，主题仅来自所选词本和导出版本，范围修订只携带导出版本实际引用的记录。同时指定 `--word` 时取交集，仅筛选所选词本中的这些成员，不扩大内容线；存在但不在这些词本中的词条不导出，交集为空时产出空包。只指定 `--word`（或两者均不指定）保持原有行为，导出所选 Word 的所有用途／主题内容线及这些主题的范围修订。上述规则由本地与服务器 Operations 共用的导出函数执行，staging→production 同样生效。

源库、目标库与两环境镜像须采用兼容结构；交换不负责结构升级或历史主题推断。导入复用已有词条、用途和主题，保留主题 ID，ID 相同的主题即使目标已改名也复用并保留目标名称，同名不同 ID 的主题拒绝；词本用途／主题不符则报告冲突。目标最新版本内容和范围都相同才复用。按 [ADR 0080 的 2026-12-03 修订](../decisions/0080-migrate-local-content-to-deployed-environments-by-script.md#后续修订2026-12-03只做快进更新)，只在目标最新版本是源内容线经历过的状态时才快进：新版本按 Word／用途／主题编号追加并重新送审，未通过送审检查的留在草稿。目标环境自己改过的词跳过文本、词卡阅读和题目语境音频，词条发音仍按词条、口音和读音匹配。报告 `changedInTarget` 列出词条和双方版本号；`--force-word <lemma>` 可重复，只强制点名的词。报告的 `wordbookRevisions` 按词本列出新增／更新／复用／跳过，扩充导入后据此核对，不需要手工对比环境。旧包没有内容线历史，按原规则匹配并标为 `legacy`。Release、管理员、模型配置、学习数据不迁移；目标环境仍需人工审核发布。

按 [ADR 0126](../decisions/0126-transfer-wordbook-content-from-the-dashboard.md)，脚本按词本分别提交用途、主题、词条、版本、成员和音频。不归属任何词本的内容单独处理。一个词本失败即停止，已提交的词本保留；修正原因后可用同一包重跑。每个环境的数据库在整次运行期间只允许一个导入。每组写入审计，已有提交的部分失败也写汇总审计。总报告和汇总审计按包内条目保留首次处理结果，共用条目只计一次。`wordbookRevisions` 和 `wordbookAudio` 按词本记录各自的处理结果，共用条目计入每个涉及的词本。预演按同样顺序模拟各组，回滚所有数据库写入。

`content:export --audio-format original|mp3` 默认 `original`。选择 `mp3` 会把 WAV 和码率高于 48 kbps 的 MP3 转为单声道 CBR 48 kbps MP3，保留源采样率，更新清单的对象 Key、SHA-256、大小和时长。码率不高于 48 kbps 的 MP3 原样复制。导出先在只读快照中确定清单素材，再最多用四个 Node 工作线程处理音频，源库和源对象保持原样。输出 `audioConversion` 含 `transcoded`、`copied`、`bytesBefore`、`bytesAfter`（按成功导出的音频条目累计）。校验或转码失败会标明对象 Key，`--skip-missing-audio` 只跳过缺失文件。`--skip-audio` 产出纯文本包。

按 [ADR 0080 的 2026-11-30 修订](../decisions/0080-migrate-local-content-to-deployed-environments-by-script.md#后续修订2026-11-30按音频槽位筛选导出)，`--slot <slotKey>` 可重复，把导出的音频限定为 `word.pronunciation.us`、`word.pronunciation.uk`、`card.reading`、`question.context` 中的所选槽位（`question.context` 覆盖该版本全部题目）；文本内容和版本选择不变，缺失检测与 `--skip-missing-audio` 只看所选槽位，与 `--skip-audio` 同用直接拒绝。`content:import` 接受同名参数，转给本地导出或 `--source-env staging` 的主机内导出。典型用法：首次导入只带发音和朗读，之后分批生成题目音频时用 `--slot question.context --word ...` 配合 `--audio-only`，每批只传新音频。

导入在写入 `media` 前将旧包里的 WAV 转为 MP3，包内 MP3 原样使用。源文本与槽位匹配时，缺少音频则补齐，SHA-256 相同则复用，SHA-256 不同则追加当前绑定并保留旧绑定和文件。`--audio-only` 同样更新词条发音和内容相同的已有版本的音频。导入取消已更新槽位的排队工作；运行中的 Worker 写回时，预期绑定版本不符会被拒绝。已激活 Release 继续播放冻结的音频。预演执行转换与校验，无对象写入。详见[语音与音频](speech-audio.md#4-格式与内容迁移)。

首次使用前（以下均留待目标主机人工执行，本次未连接服务器）：

1. 按 7.1 安装本分支的主机脚本和 Compose；在要执行的每个环境部署包含 `dist/ops/content-migration/operations.js` 的 Application Release。staging→production 需要两环境都升级。
2. 主机安装器已启用 `contexta` lingering；确认 `sudo -iu contexta` 后设置 `XDG_RUNTIME_DIR=/run/user/$(id -u)`，`systemctl --user` 可用。开发机需要 SSH alias（默认 `contexta-server`）、rsync，SSH 登录用户须能非交互执行 `sudo -n -iu contexta <包装脚本>` 与 `sudo -n -u contexta rsync`。沿用既有管理访问，不自动扩大 sudo 权限。
3. `prepare` 自动创建 `/srv/contexta/incoming/<env>/<job>/`（主机用户拥有）及 `/srv/contexta/<env>/content-migration/<job>/`（`podman unshare` 映射容器 UID 1000）。挂载仅暴露环境自身输入和输出；incoming 只读，报告持久化。首次人工确认 rootless 容器能读归档、写报告，runtime.env 使用应用账号与正确存储路由，容量探针正常；不使用 migrator。
4. 先对少量词条 dry-run，断开 SSH 后再查任务与报告，确认目标数据未写入，再正式提交。大包先确认磁盘容纳上传、暂存导出、不可变对象及报告；不自动清理任务证据。

```bash
# 一条命令：本地快照打包 → rsync --partial 上传 → SHA 校验 → 服务器后台 dry-run
pnpm content:import --env staging --admin-email admin@example.com --word example --skip-audio --dry-run

# 也可先保留可复用的单归档，再提交（目录需已存在）
pnpm content:export --out .local/content.ctxa --wordbook my-book --skip-audio
# 携带音频时可在本地把包内音频限制为 48 kbps MP3，缩短上传时间
pnpm content:export --out .local/content-mp3.ctxa --wordbook my-book --audio-format mp3
pnpm content:import --env staging --package .local/content.ctxa --admin-email admin@example.com --dry-run
# 正式执行去掉 --dry-run；仅更新音频加 --audio-only
# 报告 changedInTarget 中确认要覆盖的词，点名后重新导入
pnpm content:import --env staging --wordbook my-book --force-word example --admin-email admin@example.com --dry-run
# 只更新一批题目音频：仅打包这些词的题目槽位
pnpm content:import --env staging --wordbook my-book --word example --slot question.context \
  --audio-only --admin-email admin@example.com --dry-run

# 命令输出 jobId；启动后无需保持 SSH，随时重连查询并取回 JSON
pnpm content:import --env staging --job <uuid> --action status
pnpm content:import --env staging --job <uuid> --action report --out .local/import-report.json
# 尚未启动的上传失败可携带原 --job <uuid> 重跑同一导入命令（rsync --partial）

# staging → production：主机内快照导出，再导入，不下载包到开发机
pnpm content:import --env production --source-env staging --status approved \
  --admin-email admin@example.com --dry-run
# 核对 production 报告后，用相同选择去掉 --dry-run 创建新任务
```

后台启动使用 `systemd-run --user --collect`，任务单元名为 `contexta-content-<env>-<uuid>.service`；日志可用 `journalctl --user -u <unit>` 查阅。状态包括 uploading、queued、running、succeeded、failed、interrupted；report 在成功时返回导入 JSON（新增、复用、送审、音频、冲突与 manifest hash），没有成功报告时，依次返回本环境 `import-failure.json`、同一提升任务在 staging 的 `export-failure.json`，最后回退到状态 JSON。Operations 失败报告按 `<command>-failure.json.partial` 写入后以 0644 权限原子重命名；迁移代码主动抛出的错误保留 message，Zod 校验只含 issues 的 path/code，PostgreSQL（含 Drizzle 包装）只含 SQLSTATE code 与 table/column/constraint 名称，其他错误只含 error.name，不保存 SQL、detail、参数或连接串。先用 `--action report` 取回脱敏诊断，按管理员、归档校验、清单字段或结构错误排查，再核对审计；journal 仍仅记录通用提示。输出目录不可写或磁盘满时可能无法保存 failure，journal 会提示检查目录权限和容量。主机重启不会自动续跑中断任务；状态查询会将失去活动单元的 running/queued 标记为 interrupted，核对审计后以新 job 重提。写报告失败可能发生在数据库提交之后；状态失败不等于未提交，幂等匹配和审计才是重试依据。

包装脚本使用共享非阻塞 `deployment.lock`，与 9.3 相同，持锁到自己的容器完成或清理。锁忙记录 failed，人工重新提交；部署／回滚／构建／镜像清理仍只等待排他锁最多 120 秒，大迁移期间可能超时，应错开执行。输入使用本环境 release.env/runtime.env 和应用角色，无 migration.env。导入与存储维护容器在 Compose 中设置 `OBJECT_STORAGE_INTERNAL_ENDPOINT=http://contexta-garage:3900`，经后端网络直连 Garage 读写，不经过对外限流的公网 objects 入口；预签名 URL 仍使用公网 `OBJECT_STORAGE_ENDPOINT`。新内容遵守 content 存储路由和容量写保护，数据库整体单事务；对象先写后提交，回滚可能留下未引用对象，沿用存储维护规则。

迁移包自带主题、用途、词本和成员（不携带内容来源），不要预先手建同名主题。环境管理员、奖励参数、业务时区、存储路由及语音服务／克隆音色各自初始化；staging 生成音频前应同步音频要求。任务结束并取回报告后，可由 `contexta` 人工删除 incoming 的对应 job 目录及环境 output 的同一 job（容器所有的输出使用 `podman unshare rm -rf <确切job目录>`）；提升任务还应清理 staging 下同一 job。禁止在任务活动时清理。包、报告不设自动保留期，容量由运维确认。

本次仅完成本地归档、脚本模拟、构建及真实 PostgreSQL 验证；目标主机真实执行、权限、断线、重启及大包耗时仍待人工验收。
