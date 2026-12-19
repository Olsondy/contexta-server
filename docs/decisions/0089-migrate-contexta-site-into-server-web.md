# ADR 0089：将 Contexta 官网迁入服务端并按域名隔离 Web 入口

- 状态：部分被 2026-11-06、2026-12-09 修订取代；官网整站由 `contexta-site` 独立静态发布，登录路径和域名隔离继续有效
- 日期：2026-11-05
- 工单：[#101](https://github.com/Olsondy/contexta-server/issues/101)
- 范围：`contexta-site` 产品页迁入 `contexta-server`、管理端登录路径调整、官网／管理端／API 的 Nginx 入口隔离

## 背景

`contexta-site` 是不依赖 React 和构建步骤的纯静态单页，当前单独维护官网页面、样式、交互脚本、产品字体和宣传短片源码。`contexta-server` 已经是 Next.js standalone Web、管理端、Client API 和 Worker 的统一发布单元。继续单独部署官网会产生第二套 Web 发布工程，也会让官网、管理端和产品入口的域名规则分散在两个项目中。

此前管理端页面已从 `/admin` 迁至 `/dashboard`，但登录页仍位于 `/dashboard/login`。官网整合后的目标是让同一个 Next.js Web 进程承载页面，同时由 Nginx 按 Host 控制公网入口，而不是在应用中增加 Host 判断或为官网新建一个独立项目。

## 决策

### 页面与源码边界

- 将 `contexta-site` 的产品介绍页迁入 `contexta-server/src/app/product/page.tsx`，不使用 `(website)` 路由分组；最终路径为 `/product`。
- 将官网所需的 Logo、产品图片、字体和静态脚本迁入 `contexta-server/public/` 下的产品资源目录，按 Next.js 静态资源路径重写引用；宣传短片的 `promo/` 源码、渲染脚本和成片不进入 Web 发布内容。
- 保留产品页现有的深浅主题、移动端布局、首屏演示、试题反馈、复制小程序名称、小程序链接配置、字体和备案页脚，不套用管理端的 UI 视觉系统。
- 将管理端登录页从 `src/app/dashboard/login/` 调整到 `src/app/login/`，最终路径为 `/login`。登录表单和认证协议仍复用现有 Better Auth 与管理端 Server Action；登录成功进入 `/dashboard`，未登录的受保护管理端页面统一跳转 `/login`。
- 管理端业务页面继续位于 `src/app/dashboard/`，Client API 继续位于 `/api/v1`，Better Auth 内部协议继续位于 `/api/auth`。

### 公网入口

应用只负责 Next.js 路径路由；不增加 middleware 或业务代码中的 Host 分支。Nginx 使用明确的允许列表和兜底 404，将同一个 Web upstream 按域名划分为以下入口：

| 域名 | 允许入口 | 明确拒绝 |
| --- | --- | --- |
| `mycontexta.com` | `/`、`/product`、产品页所需静态资源与 Next.js 资源 | `/login`、`/dashboard`、`/api/auth`、`/api/v1` 及未列出的其他路径 |
| `admin.mycontexta.com` | `/login`、`/dashboard`、`/api/auth`、管理端所需静态资源与 Next.js 资源 | `/product`、`/api/v1` 及未列出的其他路径 |
| `api.mycontexta.com` | `/api/v1`、健康检查和现有公开素材读取路径 | `/login`、`/dashboard`、`/api/auth` 及未列出的其他路径 |
| `admin-staging.mycontexta.com` | staging 的 `/login`、`/dashboard`、`/api/auth` 和所需资源，并保留 Basic Auth | 产品页、`/api/v1` 及未列出的其他路径 |
| `api-staging.mycontexta.com` | staging 的 `/api/v1`、健康检查和现有公开素材读取路径 | `/login`、`/dashboard`、`/api/auth` 及未列出的其他路径 |

HTTP 继续重定向到 HTTPS；裸域名证书必须覆盖 `mycontexta.com`。本决策不执行 DNS、证书签发或目标主机部署。

### 文档与兼容边界

- 同步更新服务端架构、部署说明和 ADR 0070，使 `/product`、`/login` 和按 Host 隔离的入口成为当前目标。
- 不保留 `/admin` 或 `/dashboard/login` 兼容路由；正式应用尚未上线，路径迁移不需要旧路由重定向。
- 不改变 API 契约、Better Auth 的 `/api/auth` 协议、Cookie 的管理端域名边界、数据库、Worker 或对象存储规则。
- 后续 `editionloom.com` 启用时沿用同样的路径和 Host 隔离规则；`mycontexta.com/product` 作为 Contexta 产品页长期入口保留。

## 实施顺序

1. 建立两个仓库的干净基线，保留 `contexta-site` 当前未提交的备案页脚和字体改动，不覆盖用户文件。
2. 迁移产品页结构、资源、字体和交互到 `/product`，完成资源路径与 Next.js Metadata 适配。
3. 将管理端登录入口调整为 `/login`，同步认证跳转、表单引用、测试和文档。
4. 将评审后的 Nginx 规则纳入部署模板，验证官网域名不会转发管理端路径，管理域名不会转发产品页和 Client API。
5. 完成 Biome、TypeScript、相关测试和 standalone 构建，检查 `/`、`/product`、`/login`、`/dashboard`、`/api/v1`。
6. 完成人工桌面／移动端页面验收后，再单独提交代码；DNS、TLS 和生产部署另行执行。

## 验收标准

- `src/app/product/page.tsx` 提供完整产品页，产品页资源随 standalone 构建发布，`promo/` 未进入线上资源。
- `src/app/login/page.tsx` 提供管理端登录页；受保护管理端和认证失效流程使用 `/login`，登录成功进入 `/dashboard`。
- `mycontexta.com` 的 `/login`、`/dashboard`、`/api/auth`、`/api/v1` 在 Nginx 层返回 404，不到达 Next.js upstream。
- `admin.mycontexta.com` 的 `/login`、`/dashboard`、`/api/auth` 可到达生产 Web；`/product` 和 `/api/v1` 返回 404。
- `api.mycontexta.com/api/v1` 继续到达 API；其管理端页面和 `/api/auth` 返回 404。
- `pnpm check`、`pnpm type-check`、相关测试和 `pnpm build` 通过；Nginx 配置语法检查通过。
- 产品页深浅主题、移动端布局、首屏演示、试题互动、字体、备案页脚和 reduced-motion 行为保持可用。
- 文档、Nginx 模板和代码不再把 `/dashboard/login` 或 `(website)` 作为当前目标入口。

## 非目标

- 本次不迁移宣传短片制作工程，不改变 `contexta-site` 仓库的历史内容或提交状态。
- 本次不执行 DNS 修改、TLS 证书签发、服务器安装、Nginx reload、数据库迁移或生产发布。
- 本次不把官网页面改造成管理端风格，也不增加独立官网项目、独立 Web 服务或应用层 Host 鉴权。

## 2026-11-06 修订：产品页恢复独立静态发布

合并版本已提交并由用户部署到 staging。后续产品页需要频繁调整，随 Next.js 构建和 Application Release 一起发布会拖慢静态页面更新。用户确认恢复 `contexta-site` 的独立静态发布方式，保留既定访问地址：

- 删除 Server 中的 `src/app/product/`、`product-markup.ts`、`product.css` 和 `public/product-assets/` 副本，产品内容继续在原 `contexta-site` 维护；该项目没有 Node 构建步骤。
- `mycontexta.com/` 仍代理 Server 根首页，顶部与正文的产品入口均用普通链接指向 `https://mycontexta.com/product`，保留已验收文案和首页结构。
- Nginx 将 `/product` 重定向至 `/product/` 以兼容原页面的相对资源路径，页面与 `/product/assets/` 直接读取 `/srv/contexta/site/current/product/`。静态文件缺失时返回 404，不回落到 Next.js，也不把任意 `/product/*` 当成单页路由。
- 静态页面和资源使用 `Cache-Control: no-cache`，允许缓存并在使用前重新验证。产品页发布只需上传 `index.html` 和 `assets/`、切换目录链接，不重建应用镜像或重启 Web/Worker；更改中文时沿用 Site 字体子集流程。
- `/login`、`/dashboard`、`/api/auth`、`/api/v1` 和现有域名隔离规则继续有效；不撤销整个 `6defd5c` 提交，也不回退后续服务端变更。
- 日后 `editionloom.com` 启用，仍保留 `mycontexta.com/product` 的独立静态入口和所需资源。

本节取代上文产品页合入 Next.js、资源随 standalone 发布和相应构建验收项；历史工单 #101 保留当时的实现与验收记录。首次切换与后续独立发布以[产品页独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md)为准。本次修订只准备源码、Nginx 模板与文档，不执行远端发布或 Nginx reload。

同日后续实施：用户另行授权 GitHub 自动部署和目标主机 Nginx 调整，并配置根域名与 `www` 解析。现已完成首次静态发布、证书扩展和 Nginx 接入，`www` 保留路径及查询参数 308 到根域名；实测记录见上述部署文档。Server 的源码拆分及首页绝对链接待下一版 Application Release 部署，不改变 production 仍处于维护状态的事实。

## 2026-11-27 修订：恢复 staging 首页预览

`admin-staging.mycontexta.com/` 代理 staging Web 的根首页及首页所需资源，继续受 staging Basic Auth 保护，供上线前预览；首页的产品入口指向独立的 `https://mycontexta.com/product`，管理端按钮进入同域 `/dashboard`。这修订上表中 staging 管理域名的允许入口；`/product` 和 Client API 仍不在该域名开放。production 管理域名的根路径继续跳转 `/dashboard`。模板更改尚需安装到目标主机，首页实际内容取决于已部署版本。

## 2026-12-09 修订：官网根路径改由 contexta-site 提供

用户确认把 `mycontexta.com` 整站交给 `contexta-site`：`/` 是 Contexta 学习者页，`/studio/` 是 Edition Loom 介绍页（内容助手与人工审核流程）。两页在 `contexta-site` 中用 Vite + React 构建并预渲染成静态 HTML，与原产品页一样走独立静态发布。Server 不再提供任何对外介绍页：

- 删除根落地页实现（`src/components/landing/`、`public/landing/`），`src/app/page.tsx` 只重定向到 `/dashboard`。只为落地页增加的共享组件变体一并移除：Button 的 `touch`、`icon-touch`、`landing` size，Badge 与 BeianFooter 的 `landing` size，`ThemeToggle` 的 compact 入口。
- 官网 virtual host 的 `root` 改为 `/srv/contexta/site/current/site`，只允许 `/`、`/studio/`、`/assets/`、`/media/`、`/favicon.svg` 与 `/edition-loom.png`；`/studio` 补齐斜杠。`/product` 与 `/product/` 308 到 `/` 并保留查询参数，旧 `/product/assets/` 返回 404。`/assets/` 文件名带内容哈希，使用一年 `immutable` 缓存；页面、宣传片与图标使用 `no-cache`。官网域名不再把任何请求转发给 Next.js，因此不受 production 维护标志影响；`/login`、`/dashboard`、`/api/auth`、`/api/v1` 仍返回 404。
- staging 管理域名不再预览首页，`/` 与 production 一样 302 到 `/dashboard`，取代 2026-11-27 修订。
- 切换顺序：管理员先安装 `contexta-site` 新版接收与激活脚本 → `contexta-site` 合并到 `main` 并发布第一份 `site/` 布局 → 立即同步本仓库 `deploy/nginx/contexta.conf` 的官网与 staging 管理 virtual host，`nginx -t` 后 reload。第二、三步之间旧地址 `/product/` 会短暂 404。删除落地页的 Application Release 可在 Nginx 切换后的任意版本发布，官网已不依赖它。

本次只准备源码、Nginx 模板与文档，不执行远端发布或 Nginx reload。目录布局、切换与回退步骤见[官网独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md)。
