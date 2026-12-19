# ADR 0007：采用 Contexta 服务端标识

- 状态：已接受
- 日期：2026-08-14

> 2026-09-14：管理端用户可见品牌与独立服务端产品名已由 [ADR 0037](0037-adopt-edition-loom-server-product-brand.md) 改为 `Edition Loom`。本 ADR 定义的 `contexta-*` 仓库、package、Cookie、数据库、日志与部署工程标识继续有效；Client 品牌仍为 `Contexta｜语境自修`。

> 2026-08-17：中文产品名由“语境自习”更名为“语境自修”（微信小程序注册名已审核通过）；英文品牌 `Contexta`、工程标识 `contexta-*` / `ctxa` 与“星光自习桌”设计隐喻不变。旧工程品牌 Toelix（托立思）仅作为迁移史出现，不得再用于现行文案、配置或代码。

## 背景

用户可见品牌已由旧工程名 Toelix（托立思）迁移为 `Contexta｜语境自修`，客户端仓库、package、UI 命名空间、本地存储键和远程资源也已完成对应迁移。服务端仍在页面、日志、认证 Cookie、工程名、PostgreSQL 数据库和角色中使用旧标识，会让管理端、部署配置和运行诊断继续依赖已废弃的产品标识。

产品尚未上线，可以一次性重建本地数据库与角色，并在完整验证新数据库后删除旧资源。业务表名没有品牌前缀，其领域语义和 Drizzle migration 历史不需要改变。

## 决策

- 正式品牌使用 `Contexta`，中文产品名使用“语境自修”；标准组合为 `Contexta｜语境自修`。
- 服务端仓库、package、日志 service 与部署单元使用 `contexta-server`；面向客户端的工程引用使用 `contexta-client`。
- 管理端 CSS 自定义属性使用 `--ctxa-*`，品牌标志使用客户端已选定的“语境透镜”图形。
- Better Auth `appName` 使用 `Contexta Admin`，Cookie 前缀使用 `contexta-admin`。旧 Cookie 不兼容，改名后管理员需要重新登录。
- PostgreSQL 使用 `contexta` 数据库、`contexta_migrator`、`contexta_app` 和 `contexta_mcp_reader` 角色；本地 bootstrap 环境变量统一使用 `CONTEXTA_*`。
- 迁移时先创建 Contexta 数据库与角色，复制旧库的完整 Schema 和数据，验证 migration、权限、应用读写与 MCP 只读边界，再删除旧数据库和旧角色。
- `admin_users`、`admin_sessions` 等业务表名、现有 Drizzle migrations、`/api/v1` 与 `/admin` 路径保持不变。
- 已接受 ADR 保留历史原文，并通过取代说明指向本文；旧名不得继续出现在现行代码、配置、页面和规范中。

## 后果

- 管理端、日志、部署和数据库基础设施与 Contexta 品牌一致，业务 Schema 与 API 契约不发生无关变化。
- 数据库重建后仍保留管理员账号、Session、审计和内容数据，但 Cookie 前缀变化会使浏览器现有登录状态失效。
- 旧本地数据库和角色只在迁移验证期间临时保留；删除后若需回退，必须依赖迁移前备份，而不能继续连接旧资源。
- 当前本地工作区目录可以暂时保留旧路径名称，它不是运行时、仓库或 package 标识。
