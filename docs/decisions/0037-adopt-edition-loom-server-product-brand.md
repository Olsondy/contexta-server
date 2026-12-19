# ADR 0037：采用 Edition Loom 服务端产品品牌

- 状态：已接受
- 日期：2026-09-14

> 2026-09-15：品牌描述由 `The AI Loom` 调整为 `Content Operations Studio`；产品名称、标志与工程标识边界保持不变。

`contexta-server` 已经从 Client 配套后台演进为面向内容生成、人工审核、版本化与发布的独立垂直领域助手。继续使用 Client 品牌 `Contexta` 会把稳定的服务端产品边界误解为单一学习应用的附属管理台。

独立服务端产品名称采用 `Edition Loom`，品牌描述采用 `Content Operations Studio`。管理端外壳、登录、页面元信息、Better Auth 可见应用名与品牌标志统一使用该名称。标志使用“Edition Selvedge”：表示 Edition 与编辑的 `E` 被一根表示 Loom 的线上下穿过。

本次仅冻结产品品牌，不重命名 `contexta-server` 仓库与 package、`contexta-*` 数据库和角色、`contexta-admin` Cookie、`--ctxa-*` CSS 命名空间、API 协议标识、日志 service 或部署单元。Client 用户可见品牌继续为 `Contexta｜语境自修`。这个边界避免为纯视觉品牌更新引入 Cookie 失效、数据库迁移、API 不兼容或部署单元变更。
