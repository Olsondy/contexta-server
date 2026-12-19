# ADR 0119：字体不随仓库分发，浏览器读公开资源入口，服务端读主机挂载

- 状态：已接受
- 日期：2026-12-19
- 取代范围：[ADR 0013](0013-adopt-zinc-system-ui-and-satoshi-type.md)“事实源与兼容”中 Satoshi 原档位于 `public/fonts/satoshi/`、许可原文位于 `resources/fonts/` 的两条；[ADR 0101](0101-own-wordbook-cover-keys-and-titled-images-on-the-server.md)“字体与渲染方式”中读取 `public/fonts/` 的部分。字体选择、字重、排版和渲染方式不变。
- 关联：[ADR 0072](0072-record-learner-login-ip-and-resolve-region-offline.md)（ip2region 数据的主机挂载方式）、[ADR 0103](0103-record-first-touch-acquisition-and-share-single-question-challenges.md)（分享图）

## 背景

仓库要公开。Satoshi 与仓耳渔阳体是第三方字体，授权针对的是在 Contexta 自有网站与应用中使用；把字体文件放进公开仓库，等于让任何人单独下载这些文件，超出了使用字体的需要，也增加了授权风险。

字体有两种用法：

- 浏览器：管理端用 `@font-face` 加载 Satoshi 300/400/500/700/900。
- 服务端：词本封面书名（`wordbook-cover-titles.ts`）和分享图（`share-image.ts`）用 `fontkit` 同步读取 Satoshi 500/700 与仓耳渔阳体 W05-700，把文字排成矢量路径；书名写入前还要用同一份字体检查字形覆盖（ADR 0101 §5）。

`assets.mycontexta.com/fonts/` 已经在交付这些 WOFF2 文件（`font/woff2`、CORS `*`、一年不可变缓存），文件与原仓库中的字节一致。

## 决策

### 1. 仓库不再包含字体文件

`public/fonts/` 与 `resources/fonts/` 不进仓库。许可原文和母版保存在私有的 contexta-resources。护栏测试拒绝任何被跟踪的字体文件，测试用的合成字体除外。

### 2. 浏览器从公开资源入口加载

`globals.css` 的五条 Satoshi `@font-face` 只引用 `https://assets.mycontexta.com/fonts/satoshi-latin-<字重>-normal.woff2`，不再提供 WOFF 回退。CSP `font-src` 加入 `publicAssetsOrigin`。护栏要求 `globals.css` 中的字体地址都以该 Origin 开头。资源站 `/fonts/` 的跨域许可只给管理端、官网（`mycontexta.com`，同样不在仓库里放字体）、本地开发端与微信小程序（`servicewechat.com`），不再是 `*`，避免成为其他网站可引用的字体服务。

### 3. 服务端从主机目录读取，照搬 ip2region 的方式

- `src/lib/render-fonts.ts` 统一同步打开并缓存三个渲染字体，目录取 `RENDER_FONTS_DIR`（默认 `.local/fonts`，相对路径按工作目录解析）。字体缺失时抛 `RenderFontUnavailableError`，不缓存失败，装好字体后无需重启。
- `scripts/deploy/install-render-fonts.sh` 从公开资源入口下载（或用 `--from <目录>` 复制），按脚本里固定的 SHA-256 校验后原子替换。本地执行 `pnpm fonts:install`。
- 主机：`initialize-host.sh` 创建 `/srv/contexta/state/fonts`，Compose 只读挂载到 `/var/lib/contexta/fonts`，两个环境的 `runtime.env` 配置 `RENDER_FONTS_DIR=/var/lib/contexta/fonts`。`preflight.sh` 在目录、字体或该配置缺失时失败。
- 更换字体时用新文件名发布，并在安装脚本和 `render-fonts.ts` 里同时更新文件名与校验和。

### 4. 缺字体时的行为

- 带书名的封面接口返回 `503`，`Cache-Control: no-store`，避免把错误结果当作不可变内容缓存。
- 分享图：渲染失败沿用现有处理，记录警告，分享照常返回，只是不附图。
- 书名写入校验直接抛错，不跳过字形检查，避免无法显示的书名进入数据库。

### 5. 测试用项目自制的合成字体

`scripts/fonts/generate-test-fonts.mjs` 生成 `test/fixtures/fonts/` 下的两个合成 TTF（拉丁一个、CJK 一个，约 1 KB，MIT）。所有覆盖字符共用一个方框字形；CJK 字体覆盖 BMP 汉字与常用标点，故意不含扩展 B 等 BMP 以外的字符，以保留“无法显示”的测试用例。`test/setup-render-fonts.ts` 在未设置 `RENDER_FONTS_DIR` 时让测试使用这两个字体，CI 不联网。设置 `RENDER_FONTS_DIR=.local/fonts` 可以用真实字体跑同一批测试。

## 后果

- 公开仓库不再分发字体，克隆后无需任何私有资源即可构建和测试。
- 管理端首屏的 Satoshi 依赖 `assets.mycontexta.com`；该入口不可用时回退到 `globals.css` 中的系统字体栈。
- 部署多了一步：包含本变更的版本上线前，主机必须先运行 `install-render-fonts.sh`，并在两个环境的 `runtime.env` 中加入 `RENDER_FONTS_DIR`，否则 `preflight.sh` 失败。
- 测试中的封面与分享图排版用的是方框字形，只能验证尺寸、换行和区域约束，不能验证真实字形外观；真实外观靠 `RENDER_FONTS_DIR=.local/fonts` 本地测试和 staging 验收。
