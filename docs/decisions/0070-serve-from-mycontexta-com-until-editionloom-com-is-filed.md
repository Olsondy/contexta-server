# ADR 0070：editionloom.com 完成备案前使用 mycontexta.com 对外服务

- 状态：已接受
- 日期：2026-10-15

## 背景

[ADR 0036](0036-adopt-single-host-staged-artifact-deployment.md) 把 production 与 staging 的公网入口定在 `editionloom.com` 下。该域名目前由 Google Workspace 托管，需要先转回可自行管理的注册商才能办理 ICP 备案；按 [ADR 0008](0008-keep-data-and-api-in-mainland-china.md)，微信小程序的 `request` 和 `downloadFile` 合法域名都必须备案，因此 `editionloom.com` 在转回并备案之前无法用于上线。

`mycontexta.com` 已经完成备案，可以立即使用。

## 决策

- 在 `editionloom.com` 转回并完成备案之前，所有公网入口使用 `mycontexta.com`，子域名划分与 ADR 0036 相同：

  | 域名 | 目标 |
  | --- | --- |
  | `admin.mycontexta.com` | production Admin/Web |
  | `api.mycontexta.com` | production Client API |
  | `admin-staging.mycontexta.com` | staging Admin/Web，额外启用 Nginx Basic Auth |
  | `api-staging.mycontexta.com` | staging Client API |
  | `objects.mycontexta.com` | Garage S3 HTTPS Path-style Endpoint |

- 产品名 `Edition Loom` 和 `contexta-*` 工程标识不变；更换的只有公网域名。
- 应用代码不硬编码域名，数据库也不保存自有域名的绝对 URL：Better Auth、Client API、素材与勋章 URL、对象存储签名都从环境配置读取。因此后续换回 `editionloom.com` 只需改配置和 Nginx，不需要数据迁移。
- `editionloom.com` 备案通过后，再按下文步骤切回；切换前本 ADR 一直有效。

## 切回 editionloom.com 的步骤

1. 将 `editionloom.com` 从 Google Workspace 转出到国内可备案的注册商，完成 ICP 备案；`mycontexta.com` 备案保持有效，不注销。
2. 为五个 `editionloom.com` 子域名配置 DNS，签发新证书；Nginx 在一段时间内同时服务两套域名，对象入口的管理端 CORS 来源同时加入新管理端域名。
3. 修改 `/etc/contexta/{staging,production}/` 中的 `BETTER_AUTH_URL`、`CLIENT_API_ORIGIN`、`OBJECT_STORAGE_ENDPOINT`（启用 H5/QQ 时还有对应回调），然后重新部署。
4. 在微信小程序后台把新域名加入 `request`、`downloadFile` 合法域名，发布使用新 API 域名的小程序版本。
5. 旧版小程序还在使用期间保留 `mycontexta.com` 的 API 与对象入口；确认旧版本不再有请求后，再移除旧域名的 Nginx 站点和小程序合法域名。

切换的影响：管理端 Cookie 绑定域名，切换后管理员需要重新登录；学习者 Client Session 不受影响；已签发的对象存储签名 URL 在过期前仍指向旧域名，因此旧域名的对象入口要与 API 一起保留到过渡期结束。

## 对既有决策的影响

- 修订 ADR 0036 中 production 与 staging 的具体域名，部署拓扑、Basic Auth 与日志规则不变。
- ADR 0008 的备案与境内部署边界不变。

## 2026-11-04 修订：管理端路径与官网整合规划

管理端页面与内部交互协议统一从 `/admin` 迁至 `/dashboard`，对应 Next.js 路由目录为 `src/app/dashboard/`。登录页使用 `/login`，受保护运营概览使用 `/dashboard`；导航、权限跳转、流式交互、音频试听与交换包下载同步迁移。正式应用尚未部署，本次不保留旧 `/admin` 路由或重定向。

Better Auth 继续使用管理端域名作为 `BETTER_AUTH_URL`，其内部认证协议仍挂载在 `/api/auth`，Cookie 不扩大到父域；Client API 继续使用 `/api/v1`。官网进入管理端的按钮根据 `BETTER_AUTH_URL` 生成 `/dashboard` 的完整地址，不依赖当前官网域名。

后续官网整合与域名启用按以下映射推进：

| 用途 | 当前域名下的目标地址 | `editionloom.com` 转入、备案并启用后 |
| --- | --- | --- |
| Edition Loom 官网 | `mycontexta.com/` | `editionloom.com/` |
| Contexta 产品页 | `mycontexta.com/product` | 长期保留 `mycontexta.com/product` |
| 管理端 | `admin.mycontexta.com/dashboard` | `admin.editionloom.com/dashboard` |
| Client API | `api.mycontexta.com/api/v1` | `api.editionloom.com/api/v1` |
| 对象存储 | `objects.mycontexta.com` | `objects.editionloom.com` |

官网与管理端共用 `contexta-server` 的 Web 发布产物；`/product` 先承载小程序产品介绍与入口，未来可增加原生 App 介绍与下载。主官网迁移后，`mycontexta.com/` 可重定向到同域 `/product`。staging 沿用独立的管理端与 API 子域名，管理端路径同样使用 `/dashboard`。

2026-11-05 修订：Contexta 产品页路径由 `/app` 调整为 `/product`，源码目录为 `src/app/product/`。官网产品页已开始迁入 `contexta-server`，根落地页的 Contexta 产品入口已改为同项目 `/product`；正式 DNS、证书、目标主机 Nginx reload 与 production 部署仍未执行，不得据此描述为官网已上线。日后切换域名仍保留 `mycontexta.com/product` 及其所需的备案、接入和证书；API 与对象入口的过渡保留时间以实际已发布 Client 版本为准。

## 2026-11-06 修订：保留同域入口，产品页独立发布

上文官网与产品页共用 Server Web 发布产物的规划，由 [ADR 0089 的修订](0089-migrate-contexta-site-into-server-web.md#2026-11-06-修订产品页恢复独立静态发布)取代：`mycontexta.com/` 仍由 Server 提供 Edition Loom 根首页，`mycontexta.com/product/` 及其 `assets/` 由 Nginx 直接提供原 `contexta-site` 的静态文件，不再进入 Next.js。根首页的产品链接固定为 `https://mycontexta.com/product`，Nginx 补齐末尾斜杠；管理端登录仍为 `/login`。

产品页更新不需要构建或发布 Application Release。首次接入步骤与实测记录见[产品页独立部署](https://github.com/Olsondy/contexta-resources/blob/main/ops/server/runbooks/product-site-deployment.md)：同日用户配置根域名 A 与 `www` CNAME，扩展原证书覆盖两个域名，完成独立静态上传和 Nginx 接入；`www` 以 308 跳转根域名并保留路径和查询参数。Server 源码拆分和首页绝对链接仍需下一版部署，production 应用仍处于维护状态。未来切到 `editionloom.com` 时继续保留 `mycontexta.com/product/` 与资源目录，原 API、对象入口的过渡规则不变。

## 2026-12-09 修订：根路径改由官网静态站提供

`mycontexta.com/` 与 `/studio/` 改由 `contexta-site` 的静态文件提供，Server 不再有根首页，见 [ADR 0089 的 2026-12-09 修订](0089-migrate-contexta-site-into-server-web.md#2026-12-09-修订官网根路径改由-contexta-site-提供)。上文“长期保留 `mycontexta.com/product`”改为：旧地址 `/product` 与 `/product/` 只保留 308 到 `/` 的跳转。管理端、API 与对象入口不变。
