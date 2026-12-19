# ADR 0005：本地 PostgreSQL 按职责拆分数据库角色

- 状态：已接受
- 日期：2026-08-13

> 2026-08-14：本文中的 `toelix` 数据库和角色名已由 [ADR 0007](0007-adopt-contexta-server-identifiers.md) 取代；按 migration、运行时和 MCP 只读职责拆分角色的安全决策继续有效。

> 2026-12-18：决策不变。本地角色密码与 migration 连接已合并保存在 Git 忽略的 `.local/database.env`，取代下文的 `.env.database.local` 与 `.env.migration.local`；应用运行连接仍写入 `.env`，Web/Worker 不加载该文件。

## 背景

本地 PostgreSQL 需要同时支持 Drizzle migration、Next.js/Worker 运行和数据库工具查询。若所有用途共用超级用户，会让应用或 AI 工具拥有不必要的 DDL、角色管理和数据库创建权限。

## 决策

本地初始化创建三个角色：

- `toelix_migrator`：`toelix` 数据库和 `public` Schema 所有者，用于 `pnpm db:migrate`；
- `toelix_app`：Web/Worker 运行账号，拥有业务表和 sequence 的读写权限，不拥有 Schema DDL 权限；
- `toelix_mcp_reader`：数据库查询插件账号，只有表读取权限，默认事务只读、语句超时 15 秒、连接数限制为 3。

角色密码由初始化脚本生成，保存在 Git 忽略的 `.env.database.local`；应用运行连接写入 `.env`，migration 连接写入 `.env.migration.local`。实际生产环境需由部署密钥系统提供对应凭证，不复制本地密码。

## 后果

- 应用泄露时不能直接执行 Schema migration；
- MCP 工具默认不能写入 Toelix 数据库；
- migration 必须明确使用 `toelix_migrator`；
- 新表需要由 migration 角色创建，并通过默认权限自动授予应用和只读角色；
- 本地初始化脚本可以重复执行并刷新账号密码，密码轮换会使旧连接立即失效。

## 运行方式

```bash
brew services start postgresql@14
pnpm db:bootstrap
```

PostgreSQL 14 仅因当前 macOS 12 的 Homebrew 兼容性作为本地开发版本；正式环境仍按项目基线使用 PostgreSQL 17。
