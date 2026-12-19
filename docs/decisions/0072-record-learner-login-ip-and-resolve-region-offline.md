# ADR 0072：记录学员登录 IP，并离线解析登录地

- 状态：已接受
- 日期：2026-10-17

## 背景

学员管理页面看不到学员从哪里登录。运营需要两类信息：排查账号问题时能查到某次登录的原始 IP；日常查看，以及以后排行榜、公开主页展示「IP 属地」时，只需要地区。

此前学员数据不保存任何 IP。Nginx 访问日志虽然记录客户端 IP，但为了不泄露凭证，日志里没有 `Authorization`、Cookie 和查询参数，因此无法把 IP 对应到具体账户，而且只保留 14 天。音频播放限速使用的网络来源也明确不保存原始 IP（[服务端架构](../architecture/server.md)）。

国内常见做法分两层：原始 IP 保存在受控的安全记录里，到期删除；前台和业务只使用解析出的省份。《网络安全法》第二十一条要求留存相关网络日志不少于六个月；《互联网用户账号信息管理规定》要求在账号信息页面展示 IP 属地，国内一般显示到省份。本项目当前没有公开的账号主页；以后的排行榜如需展示，复用本决策保存的地区。

## 决策

### 原始 IP 记在账户记录上

- `learner_identity_events` 新增可空的 `ip_address`（`inet`）。来自 Client 请求的登录与会话事件写入请求方 IP，包括：微信登录成功、受限与 Provider 失败，QQ 登录凭证交换，以及 QQ 会话刷新。管理员操作和系统事件不写 IP。
- IP 取自 Nginx 追加的 `X-Forwarded-For` 最后一段，其次是 `X-Real-IP`，与音频播放限速的取法相同；不是合法 IPv4/IPv6 时不写入。
- 账户记录本来就设置了 `retain_until` = 发生时间 + 180 天，IP 随记录一起到期删除，满足六个月的留存要求。到期清理函数 `prune_learner_identity_records` 已经存在，但还没接入定时任务（[#68](https://github.com/Olsondy/contexta-server/issues/68)）；接入之前，IP 不会自动删除。
- 账户注销完成时，Finalizer 会删除该账户的全部账户记录与会话（[ADR 0026](0026-adopt-reversible-waiting-period-and-irreversible-learner-account-closure.md)），IP 和登录地随之删除，不需要另外清理。
- 原始 IP 只在管理端学员详情的「近期记录」中展示。学员管理本来就只有 admin 可读，权限不变；Client API、普通日志与审计元数据都不输出 IP。

### 登录地存在会话上

- `learner_client_sessions` 新增可空的 `network_country`、`network_province`、`network_city`，只在会话签发（登录）时写入一次，刷新时不更新。只存解析结果，不存运营商，不存 IP。
- 解析使用 [ip2region](https://github.com/lionsoul2014/ip2region)（Apache-2.0 或 MIT 双许可）的官方 JavaScript 客户端 `ip2region.js` 与官方 xdb 数据。查询在本机完成，不调用外部服务，符合 [ADR 0008](0008-keep-data-and-api-in-mainland-china.md) 的境内边界。
- ip2region 中的 `0`、`Reserved` 和空值视为未知，存为 `NULL`。管理端显示规则：国内显示「省份 城市」，城市与省份相同时（如直辖市）只显示一次；境外显示国家；全部未知时显示「未知」。以后对外展示 IP 属地只使用省份（境外使用国家）。
- 解析失败或数据文件缺失时，登录照常完成，登录地留空；不会因此阻断登录，也不会影响 readiness。

### 数据文件随主机提供，不进 Git 和镜像

- IPv4 与 IPv6 两个 xdb 文件合计约 46 MB，并且会定期更新。它们不提交到 Git，也不打进应用镜像，而是由主机提供，以只读方式挂载给 staging 与 production（`/srv/contexta/state/ip2region` → `/var/lib/contexta/ip2region`）。两套环境共享同一份只读数据。
- 应用通过 `IP_REGION_DATA_DIR` 读取目录，本地开发默认使用 Git 忽略的 `.local/ip2region`。
- `scripts/deploy/install-ip-region-data.sh` 按脚本中固定的上游提交与 SHA-256 安装数据：可以直接下载，也可以从本机预先下载好的目录安装（服务器无法访问 GitHub 时使用）。更新数据时，在脚本里修改上游提交与校验值，提交评审，再到主机上重新安装并重启 Web。
- 进程第一次查询时加载向量索引并打开文件，之后每次查询只读少量字节；不把整个文件读入内存。

### 数据库迁移

系统尚未上线。按 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 2026-10-13 补充的做法，四个新增列直接并入 `0004_learner.sql`，`0004`–`0013` 快照中这两张表的定义取自 Drizzle Kit 生成的结果，不保留增量脚本。已有数据的本地开发库用同样的 DDL 原地补列，数据全部保留，迁移账本不变。新增列都可空，旧会话与旧记录留空，不回填。

## 影响

- 管理端学员详情：会话表新增「登录地」，近期记录新增「IP」。
- 部署：主机初始化时需安装 IP 数据并配置 `IP_REGION_DATA_DIR`；没有安装时只是登录地为空。
- 依赖：新增运行时依赖 `ip2region.js`。
- Nginx 访问日志的 14 天保留期不变；登录相关 IP 的留存由账户记录承担。普通接口请求是否也需要留存六个月，不在本决策范围内。
