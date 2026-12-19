# ADR 0013：采用 Zinc 管理端色板与 Satoshi 拉丁字体

- 状态：已接受，基线已实现
- 日期：2026-08-28
- 部分取代：字体文件的存放与交付位置已由 [ADR 0119](0119-deliver-fonts-from-public-assets-and-host-mount.md) 取代，仓库不再包含 `public/fonts/` 与 `resources/fonts/`。

## 背景

管理端需要在桌面高密度运营场景中稳定呈现中文界面、英文学习内容、技术标识和 Light / Dark 两套主题。此前 Jaldi + 仓耳渔阳体承担 UI 字体，Andika 只覆盖部分 Lemma 与例句；运行时需要额外下载完整中文字体，英文内容在不同页面也混用了 UI 字体和 `font-display` 工具类。Client 已将全部拉丁 UI、英文正文和学习单词收敛到 Satoshi，管理端继续保留独占 Andika 会制造不必要的跨产品字体分叉。既有暖灰/青色基线同时与当前更克制的 Zinc 运营界面方向不一致。

本次调整不改变管理端的信息架构、组件密度、业务流程或 Client 视觉边界，只收敛颜色和字体事实源，并让英文学习内容具备明确的语言语义。

## 决策

### 字体职责

- Satoshi 负责界面、品牌、数字、英文正文和学习内容中的拉丁字符；动态中文回退现代系统字体栈，不加载额外中文 Web 字体。
- 英文学习对象统一消费 `.ctxa-type-word` 并标注 `lang="en"`；该角色保留学习对象语义、阅读宽度和排版审计边界，但不再独占字体家族。`font-display` 不作为业务组件的直接契约。
- 管理端注册与 Client 一致的 Satoshi 300/400/500/700/900 五个官方字重；当前正文与学习内容使用 400/700，控件标签使用 500，300/900 作为后续正式角色预留。技术标识、编号和音标继续使用等宽字体。
- Satoshi 复用 Client 已核验的 Fontshare / Indian Type Foundry 官方 WOFF2/WOFF 原档，不转码、不子集化、不修改元数据。许可原文保存在 `resources/fonts/satoshi/FFL.txt`，字体只用于 Contexta 自有网站与应用。
- 全局保持 `font-synthesis: none`。系统字体缺失时按 `globals.css` 的平台回退顺序解析。

### 色板职责

- Light / Dark 使用 Zinc 冷灰黑白作为 canvas、surface、ink 和 line 基线；不使用纯黑背景。
- 暖橙只用于品牌标志、链接、选择线索和低面积强调；主按钮继续使用 ink / surface 高对比组合。
- shadcn `accent` 交互面使用中性 muted，`accent-foreground` 承担暖橙文字/图标；焦点 ring 使用当前 ink，确保两种主题下清晰可见。
- success、danger 和 muted 文本令牌必须在实际浅色/深色组合上满足 WCAG AA；状态仍需文字、图标或形状等非颜色线索。

### 事实源与兼容

- `src/styles/globals.css` 继续是颜色与字体唯一事实源；`docs/design/` 记录消费规则，根 `DESIGN.md` 与 `.impeccable/design.json` 是派生镜像。
- Satoshi 官方 Webfont 原档位于 `public/fonts/satoshi/`，由 standalone 资产复制流程随应用交付；`resources/fonts/satoshi/FFL.txt` 保留完整许可文本。
- `resources/fonts/tsanger-yuyang/` 与 `public/fonts/tsanger-yuyang/` 暂作为历史授权资产保留，但当前运行时不加载。删除、归档或调整历史资产必须另行明确处理。
- 本 ADR 仅替代 ADR 0011 中关于管理端具体色板与字体职责的部分，不改变其 AI SDK、AICSS 适配、可访问性和业务组件边界。

## 后果

- 管理端 UI 首屏不再加载 Jaldi、Andika 或仓耳渔阳体；Satoshi 在拉丁 UI 与英文内容出现时参与字体匹配，中文自动回退系统字体。
- 业务组件继续把英文学习内容与中文 UI 文案分开标记，以保留语言语义、可访问性和内容审计边界，而不是为学习对象建立另一套字体。
- 新增英文学习字段时，审核 DTO 和对应组件必须同时检查 `.ctxa-type-word`、`lang="en"`、阅读宽度和 16px 正文层级。
- 新增五档之外的 Satoshi 字重或格式前必须证明管理端存在实际消费，并复用未经修改的官方分发文件与许可记录。
- 全局视觉变化仍需检查 Light、Dark、键盘焦点、移动端/粗指针和 reduced-motion；没有真实浏览器证据时不得声称视觉验收完成。
