---
name: Edition Loom｜Content Operations Studio
description: 中性、专业、高密度的内容运营设计系统，以 Zinc 冷灰黑白为基线，用低面积紫色提供功能强调。
colors:
  canvas: "#fcfcfc"
  canvas-outside: "#f4f4f5"
  surface: "#ffffff"
  surface-muted: "#f4f4f5"
  surface-strong: "#e4e4e7"
  ink: "#09090b"
  ink-muted: "#6b6b73"
  line: "#e4e4e7"
  line-strong: "#d4d4d8"
  accent: "#584e78"
  accent-foreground: "#ffffff"
  accent-strong: "#403859"
  accent-muted: "#eeebf4"
  accent-muted-foreground: "#403859"
  danger: "#be123c"
  success: "#047857"
  warning: "#b45309"
  control-thumb: "#ffffff"
  dark-canvas: "#09090b"
  dark-canvas-outside: "#040405"
  dark-surface: "#18181b"
  dark-sidebar: "#121212"
  dark-surface-muted: "#27272a"
  dark-surface-strong: "#3f3f46"
  dark-ink: "#f4f4f5"
  dark-ink-muted: "#a1a1aa"
  dark-line: "#27272a"
  dark-line-strong: "#3f3f46"
  dark-accent: "#9a90ba"
  dark-accent-foreground: "#09090b"
  dark-accent-strong: "#b8b0d4"
  dark-accent-muted: "#3a3450"
  dark-accent-muted-foreground: "#f4f4f5"
  dark-danger: "#fb7185"
  dark-success: "#34d399"
  dark-warning: "#f59e0b"
  dark-control-thumb: "#ffffff"
typography:
  heading-mobile:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: "2rem"
    letterSpacing: "-0.025em"
  heading-desktop:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    lineHeight: "2.25rem"
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  control:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
  body-compact:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "1.25rem"
  meta:
    fontFamily: "Satoshi, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans SC, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: "1rem"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, Liberation Mono, Courier New, monospace"
    fontSize: "0.75rem"
    lineHeight: "1.25rem"
rounded:
  sm: "3px"
  md: "5px"
  lg: "7px"
  input: "7px"
  xl: "11px"
  pill: "9999px"
  badge: "2rem"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
    height: "2rem"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "color-mix(in oklab, var(--foreground) 80%, transparent)"
    typography: "{typography.body-compact}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
    height: "2rem"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
    height: "2rem"
  badge:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
    typography: "{typography.meta}"
    rounded: "{rounded.badge}"
    padding: "0 0.5rem"
    height: "1.25rem"
  badge-success:
    backgroundColor: "color-mix(in oklab, var(--success) 10%, transparent)"
    textColor: "{colors.success}"
    typography: "{typography.meta}"
    rounded: "{rounded.badge}"
    padding: "0 0.5rem"
    height: "1.25rem"
  badge-warning:
    backgroundColor: "color-mix(in oklab, var(--warning) 10%, transparent)"
    textColor: "{colors.warning}"
    typography: "{typography.meta}"
    rounded: "{rounded.badge}"
    padding: "0 0.5rem"
    height: "1.25rem"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body-compact}"
    rounded: "{rounded.input}"
    padding: "0 0.625rem"
    height: "2rem"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-compact}"
    rounded: "{rounded.xl}"
    padding: "1rem"
  table:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body-compact}"
    padding: "0.5rem"
  sidebar-nav:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body-compact}"
    rounded: "{rounded.md}"
    padding: "0.5rem"
    height: "2rem"
  empty-state:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.xl}"
    padding: "1.5rem"
  agent-turn-stage:
    textColor: "{colors.ink-muted}"
    typography: "{typography.body-compact}"
    padding: "0.25rem 0"
  checkbox-checked:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
    rounded: "4px"
    size: "1rem"
  badge-outline:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.meta}"
    rounded: "{rounded.badge}"
    padding: "0 0.5rem"
    height: "1.25rem"
---

# Design System: Edition Loom｜Content Operations Studio

> 2026-10-15 合并勋章定义正式实现的目录与编辑模式；2026-10-20 补充根路径落地页（Persuade）的动效与文案规则。本文是设计工具的派生镜像；正式入口为 `docs/design/README.md`，运行时令牌以 `src/styles/globals.css` 为准，组件契约以 `src/components/ui` 为准。本文中的 rem 按项目 14px 根字号换算；未经浏览器验收的尺寸不标为实测值。

## Overview

**Creative North Star: "Edition Loom Content Operations / Edition Loom 内容运营界面"**

Edition Loom 是面向内容运营人员的高密度 Operate 界面。它像一张整理有序的专业工作台：信息可以快速扫描，操作位置稳定，状态反馈明确，品牌通过精确细节而不是装饰表达。

视觉采用冷静的 Zinc 黑白灰基线与功能性紫色。顶栏与画布连续，内容区形成有间距、圆角和阴影的内容岛；岛内主要依靠留白、边界与文字层级组织信息。完整紫灰主题仍在调整，以已实现且经用户确认的角色分配为基线。

**Key Characteristics:**

- Light / Dark 使用同一组语义角色；换色通过代码替换色板，不提供用户自定义主题色入口。
- 主操作、导航交互、正文链接与业务状态各自有明确角色，背景与前景成对使用。
- 内容岛负责主要空间层级，内部工作台填满可用高度，不重复堆叠外围容器。
- 状态徽标由文字、字重和语义圆点共同表达，执行、关注、失败与终态各有明确映射。
- 页面只呈现完成当前任务所需的信息与动作。

## Colors

### Primary

- **Functional Purple**：`accent / accent-foreground` 用于主按钮、勾选框、单选框、开启态 Switch、强调进度和文字选区。`primary` 与 `ring` 保留独立角色，当前引用 accent。
- **Strong Purple**：`accent-strong` 用于正文链接；Tooltip 和 Minimap 气泡以它为背景，文字采用 `accent-foreground`。
- **Interaction Pair**：`accent-muted / accent-muted-foreground` 用于菜单高亮、侧栏与设置导航、普通 ghost／outline 按钮 hover、表格高亮和候选选择。深色使用独立的深紫表面与 ink 前景，结构与浅色一致；不另造一组局部 HEX。
- 用户消息气泡直接使用完整 `accent-muted` 背景，不再附加背景透明度。正文在两种模式下都取配对前景。

### Neutral

- **Canvas / Surface**：浅色顶栏、Sidebar 与画布同底色，内容岛与浮层使用 surface；深色 Sidebar 使用独立 sidebar 色板项。
- **Muted Surface / Ink**：用于弱分组和辅助文字，不再作为所有交互的默认 hover。
- **Semantic Line**：普通边界使用 border，输入边界使用 input。图片、封面与品牌资产保留原色。

### Status and Exceptions

- 成功、警告、危险继续使用 success、warning、destructive，保留对应文字与图标。
- 轨迹步骤项 hover 在两种模式下都使用交互配对，不再保留深色灰底例外。
- 纯文字滑动页签使用透明背景与加强色下划线，不套用实色导航选中底。

**The Functional Role Rule.** 页面只消费语义颜色角色，不直接使用色板值建立局部视觉体系。

**The Paired Surface Rule.** 交互底色改变时，普通文字、辅助文字、箭头和描边 Badge 必须同步配对；成功、警告和失败图标保持各自含义。

## Typography

**UI Font:** Satoshi，中文回退系统无衬线字体；英文学习对象复用同一字体，保留 `.ctxa-type-word` 语义。技术编号使用系统等宽字体。

根字号固定为 14px；body 本身显式为 16px、行高 1.6。Tailwind 的 text-sm 为 0.875rem（12.25px）、text-xs 为 0.75rem（10.5px）；它们不能再按浏览器默认 16px 根字号描述。Heading 为 1.5rem／1.875rem（21px／26.25px），字重分别为 600／700。

**The Shared Satoshi Rule.** 拉丁 UI、数字和英文学习内容统一使用 Satoshi；中文回退系统字体，页面不得另建字体体系。

## Layout

Sidebar 展开、折叠、移动端宽度分别为 16rem、3rem、18rem。顶部共用一条对齐轴；面包屑保留原字号，通过分隔线、斜杠和间距组织路径。右侧命令面板入口支持 Cmd+K／Ctrl+K，搜索页面与分区，并按完整 ID 打开对象。

内容岛与周边保留 0.75rem 间距，md 起为 1rem；普通内容内边距为 1rem／1.5rem，工作台取消岛内填充并以 flex 填满可用高度。桌面默认按钮和输入视觉高度为 2rem（28px），紧凑按钮为 1.75rem（24.5px）。

CSS 间距以 0.25rem 为基础单位。媒体断点沿用 Tailwind 的 sm／md／lg／xl；媒体查询中的 rem 采用浏览器初始字号，不能按项目根字号缩小断点。输入显式 44px 与部分 min-h-11 控件并存，后者当前换算为 38.5px；这是当前实现差异，不能声称所有触控目标已达到 44px。详尽页面组合只在正式 UI 规范维护。

## Elevation & Depth

内容岛明确使用专用三层阴影：`0 5px 15px 0` 的黑色 8%、`0 15px 35px -5px` 的黑色 20%，加一层 border 色 7% 的 1px 轮廓。不要在普通卡片和列表复制这层阴影。

菜单、Popover、Dialog、Sheet 使用既有浮层阴影；可点击卡片在 hover 或键盘聚焦时轻微抬升。普通静止卡片仍以细边界与留白组织内容。

**The Content Island Rule.** 主内容岛统一承担外围阴影；内部工作台不重复绘制外框或堆叠同级投影。

## Shapes

全局基准圆角为 0.5rem，当前换算为 7px。sm／md／lg／xl 分别为 3px／5px／7px／11px。输入、搜索、快捷键提示框和聊天输入区使用全局输入圆角；紧凑按钮仍保留组件尺寸变体的较小圆角。Badge 使用胶囊形，Checkbox 保留固定 4px 圆角。

## Components

### Buttons and Fields

- 主按钮使用 primary 配对，hover 降至 80% 背景不透明度。ghost／outline 使用交互紫色背景和配对前景；secondary 保留自身中性色表面。
- outline 按钮使用 card 表面、常规字重与 80% 前景文字，未自带颜色的图标使用辅助文字色，hover／展开时文字和图标同步回到配对前景。
- focus-visible 共用 ring；错误边界使用 destructive，普通禁用控件降低不透明度。按钮按下有轻微缩放，弹出触发器与链接例外。
- 输入在 Light 使用透明背景，Dark 使用 input 的 30% 混合底；统一输入圆角，保留紧邻字段的错误说明。

### Badges

- 状态 Badge 统一使用 `status`：中性表面、细中性边框、正常文字色和加重文字，颜色只落在柔和小圆点；内边距为 `px-2 py-1`，图文间距 `gap-1.5`，文字取消向下 1px 偏移。
- 执行中／生成中使用紫色呼吸圆点，排队等待执行使用灰色呼吸圆点；需处理／待审核／缺失／需更新使用橙黄色静态点，明确失败使用红色静态点，成功使用绿色静态点，未开始／已停用／已归档使用灰色静态点。2026-11-04 活动圆点改为中心常亮、同色波纹每 1.6 秒向外扩散并淡出；reduced-motion 下隐藏波纹、保留静态圆点。
- 分类、用途、词性、版本号和纯数量标签保持中性且不加圆点。审核计数列名为“草稿数／待审核数／已批准数”；非零数量使用静态 secondary Badge，沿用共享浅底色与胶囊轮廓，右侧提供与生成状态一致的独立“明细 ›”ghost 按钮，最小宽度统一，数字加粗且等宽，不加下划线、圆点或单位文案；展开只列对应状态的用途名称，不重复状态徽标。默认与旧彩色 variant 只保留基础组件兼容能力，业务状态不再使用。
- outline 在深色普通表面使用 accent-strong 边框。位于表格 hover／选中／展开源行、题目列表高亮、模型候选 hover 区域时，边框和文字使用完整 accent-muted-foreground，不再将描边降至 20%。secondary 与 accent Badge 在这些高亮区域内改用 card 表面，保留标签轮廓。
- 普通静态标签不额外制造 hover。ghost Badge 尚无业务页面使用。已登记模型行仍保留整行 60% 不透明度表达不可再选。

### Tables and Navigation

- 数据行 hover、选中和展开源行使用交互配对；表头、跨列空态和展开详情保留自身表面。表格只在自身容器横向滚动。
- Sidebar、会话列表、设置导航、分页及按钮型切换共用交互配对；选中保留字重、勾选或其他定位线索。
- line + slide 页签以加强色细线标记当前项，指示线 200ms 滑动，触发器自身的静态下划线隐藏；文字外观的页签列表不留上下内边距；面板按方向平移 0.5rem 并在 150ms 内淡入，旧面板立即退出布局。减少动态效果时移除位移和过渡。

### Content Assistant

- 消息、工具栏和输入区域共用阅读列；会话栏保留弱中性底色。用户气泡使用完整主题浅底。
- 澄清候选 hover／选中使用交互配对，圆点或勾选区分选中；自定义答案继续通过描边表示选择。
- 轨迹「全部步骤」下的步骤项只显示 hover 背景，无常驻选中底、上下边框或分割线，使用全局圆角。
- 运行指标表格汇总模型请求的耗时和 Token，点击请求可打开相同步骤详情。模型请求按钮不使用向左负边距，避免圆角被滚动容器裁切。
- Tooltip 与 Minimap 使用 strong 背景和配对前景，快捷键与摘要跟随前景色。活动过程入口仍保留原透明背景覆盖，尚未完成本轮配色调整；不要把未交付项写成全局已统一。

### Date Selection and Filters

审计日志使用共享 Calendar／DatePicker，基于已锁定的 react-day-picker，采用中文月份和日期导航，支持清除及起止日期约束。主要筛选常驻，ID、动作、对象类型放在更多条件内。筛选移除／清除、命令面板结果、题目列表和封面外框采用交互配色；封面图片保持自身颜色。

### Asset Catalogs and Editors

素材定义沿用设置工作台的紧凑目录：工具栏集中搜索、筛选、预览切换和新增，表格以缩略图与名称建立识别，再显示分类、条件、启用状态与行操作。辅助数量置于表格下方；无匹配结果保留列结构并提供清除筛选。使用正式 Table、Badge 与 Button，不因素材主题增加独立皮肤。

新增与编辑使用 CrudSheet／SheetForm，标题和操作底栏固定，正文独立滚动。信息按基本信息、图片、条件排列；恢复默认靠近对应内容，固定属性只读。保存与图片处理都有可见状态，字段错误就近关联，保存失败保留草稿；取消后的新编辑会话清除旧错误与临时预览。

图片保持自身原色与透明背景，彩色／灰度并排以文字标明用途；它们是业务素材，不属于应用主题色板。文件要求和上传错误紧邻图片入口，素材标识、版本及链接按需折叠。上传预览不等同已保存，保存成功后关闭抽屉、反馈并刷新目录。

停用和删除沿用共享确认弹窗，明确对后续授予与已有拥有者的影响；只在可删除的行显示删除，恢复使用普通操作反馈。状态同时通过 Badge 文字和语义颜色表达，筛选清除应包含状态。

该模式的正式源码为 `src/components/badge-settings.tsx`。具体勋章尺寸、列配置与流程由 [参数管理](docs/design/UI_DESIGN.md#参数管理)维护；本镜像记录源码事实，不代替浏览器视觉、键盘或焦点验收。

### Motion, Feedback and Copy

业务页面入场为 6px／260ms，中性骨架 shimmer 为 1.35s；reduced-motion 停止动画。保留 loading、empty、error、disabled 和非颜色状态线索。Tooltip、键盘焦点及必要的状态说明不能只依靠鼠标 hover。

Persuade 页面（当前仅根路径 `/`）不套用管理端外壳，入场更舒展：首屏元素以 18px／760ms、`cubic-bezier(0.16, 1, 0.3, 1)` 依次升起，间隔 90ms；作为最大内容元素的标题只位移、不从透明开始。滚动展开只写在 `@supports (animation-timeline: view())` 内，不支持的浏览器直接显示。自动播放的演示仅在进入视口且页面可见时运行，提供暂停按钮，reduced-motion 时为静态画面。文案口语、简短，标题一行放下，不使用 kicker 或区块编号。页面组合见[根路径落地页](docs/design/UI_DESIGN.md#根路径落地页)。

**The Current-Action Copy Rule.** 界面不解释系统如何实现，只帮助用户理解当前状态、完成当前动作或从错误中恢复。

**The Turn Truth Rule.** 对话阶段只表达已经发生且允许公开的事实；不展示隐藏推理，不虚构 Tool Activity，也不把失败、停止或等待用户介入写成成功完成。

## Do's and Don'ts

### Do:

- **Do** 从代码色板集中替换主题，并同步检查两种模式的背景和前景。
- **Do** 保留透明滑动页签及状态图标。
- **Do** 使用当前 14px 根字号换算 rem；记录实际尺寸与验收状态。
- **Do** 让浮层、列表和操作保留可见焦点及减少动态效果支持。
- **Do** 让空态与错误说明当前可执行的下一步。

### Don't:

- **Don't** 为局部组件新增未经确认的 HEX 或第二套主题角色。
- **Don't** 把旧 16px 根字号下的尺寸当作当前实测尺寸。
- **Don't** 把状态色统一涂成紫色，或在紫色高亮底上保留浅色字和同色边框。
- **Don't** 给普通静止卡片复制内容岛阴影，或增加装饰性外发光和 AI 紫色渐变。
- **Don't** 将原型、历史文档或未验收效果声明为当前正式实现。
