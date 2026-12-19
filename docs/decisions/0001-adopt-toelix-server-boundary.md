# ADR 0001：采用 `toelix-server` 作为服务端模块边界

- 状态：已接受
- 日期：2026-08-13

> 2026-08-14：本文中的 `toelix-server`、`toelix-client` 与品牌命名已由 [ADR 0007](0007-adopt-contexta-server-identifiers.md) 取代；Web、Worker、管理端与 Client API 同仓的部署边界继续有效。

> 2026-11-04：管理端入口已由 `/admin` 调整为 `/dashboard`，见 [ADR 0070 的路径修订](0070-serve-from-mycontexta-com-until-editionloom-com-is-filed.md#2026-11-04-修订管理端路径与官网整合规划)；下文保留原始决策记录。

## 背景

项目最初工作目录名为 `toelix-admin`，但实际职责不仅是管理页面，还要面向 `toelix-client` 提供 REST API、领域服务、数据库和后台 Worker。仅使用 Admin 命名会隐藏主要服务端职责。

## 决策

- 仓库、目录和 package 名统一为 `toelix-server`；
- 同一仓库包含 Next.js `/admin`、`/api/v1`、共享领域模块和独立 Worker；
- Web 与 Worker 是两个运行产物；
- 内部业务模块按 `auth/content/review/release/training/tts/agent/audit` 命名，不创建无业务含义的 `server` 模块；
- 父目录继续只作为工作区容器，不建立根级 workspace 或 monorepo。

## 后果

管理端与 Client API 可以复用领域规则和校验，但必须保持传输层、业务层和基础设施层边界。未来出现真实扩容或可靠性证据前，不拆分微服务。
