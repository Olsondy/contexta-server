# ADR 0006：管理端采用 Better Auth 作为管理员身份边界

- 状态：已接受
- 日期：2026-08-13

> 2026-08-14：本文中的旧品牌、数据库角色和 Cookie 工程标识已由 [ADR 0007](0007-adopt-contexta-server-identifiers.md) 取代；Better Auth、管理员表名、RBAC 与 Session 安全边界继续有效。

> 2026-11-04：管理端页面入口由 `/admin` 调整为 `/dashboard`，内部认证协议仍为 `/api/auth`，见 [ADR 0070 的路径修订](0070-serve-from-mycontexta-com-until-editionloom-com-is-filed.md#2026-11-04-修订管理端路径与官网整合规划)；下文保留原始决策记录。

## 背景

Contexta Server 需要先保护内部 `/admin`，并提供数据库 Session、密码登录、Cookie、登录限流和管理员账号 bootstrap。自建密码哈希、Session Cookie 和 CSRF/Origin 细节会把高风险基础设施散落到页面和 Route Handler 中，也不利于后续撤销 Session 与账号停用。

阶段 B1 暂不实现 Client 正式身份同步，也不创建匿名账户。认证范围仅限内部管理端。

## 决策

- 使用 Better Auth 1.6.27 与 `@better-auth/drizzle-adapter`；
- Better Auth 路由挂载于 `/api/auth/[...all]`，这是内部管理协议，不替代 `/api/v1` Client API；
- 核心表使用项目自有表名：`admin_users`、`admin_sessions`、`admin_accounts`、`admin_verifications` 和 `admin_rate_limits`；
- 认证事实写入 PostgreSQL，Session 使用 HttpOnly、SameSite Cookie；Cookie 不扩大到父域；
- 禁用公开 email/password sign-up；首个管理员通过 `pnpm admin:bootstrap` 创建；
- 登录使用数据库速率限制，默认每个 email sign-in 路径每分钟最多 5 次；
- 角色固定为 `editor`、`publisher`、`admin`：
  - `editor`：读取、创建、编辑内容并提交审核；
  - `publisher`：包含编辑权限，负责审核通过和发布相关操作；
  - `admin`：包含管理员账号、Session、审计和全部内容权限；
- Service 层必须再次执行角色和权限检查，页面隐藏导航不构成授权；
- Better Auth Admin Plugin 只作为账号/Session 基础能力，Contexta 的内容权限使用自定义 Access Control 和独立领域 Service 表达；
- 管理员停用通过 Better Auth 的 `banned` 字段和 Session 撤销实现，不物理删除审计历史。

## 后果

### 正面

- 密码哈希和 Session 生命周期使用经过维护的实现；
- 管理端页面、Server Action 和认证 Route 共享同一个身份事实；
- 后续可以在不改变内容 Service 的情况下增加账号管理、Session 撤销和密码轮换；
- PostgreSQL 权限继续由 `contexta_app` 运行账号和 `contexta_migrator` migration 账号隔离（旧 `toelix_*` 角色名已由 ADR 0007 取代）。

### 代价与边界

- Better Auth 核心表的领域语义需要通过项目自有表名映射维护；
- Better Auth 的内部 API 不得被 Client 直接当作正式平台身份协议；
- `admin` 角色的高风险操作仍必须在独立 Service 中写审计日志；
- 当前 bootstrap 脚本是运维入口，不是公开注册 API；生产环境必须通过部署密钥系统提供一次性输入。

## 未决事项

- Client 的 QQ OAuth 与微信账户边界按 Client ADR 0016 和正式 `/api/v1` 契约实施；P0 不提供小程序码绑定或账户合并；
- 是否增加 MFA、WebAuthn 或 SSO，待实际管理员规模和安全要求确认；
- 管理端 E2E 将在 Playwright 基线建立后补充。
