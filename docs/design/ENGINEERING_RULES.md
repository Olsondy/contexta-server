# Edition Loom 管理端 UI 工程规则

> 阅读顺序：[规范入口](README.md) → [UI 设计](UI_DESIGN.md) → **工程规则**

## 上游冻结

- 仓库：[`Kiranism/next-shadcn-dashboard-starter`](https://github.com/Kiranism/next-shadcn-dashboard-starter)
- Release：[`v2.0.0`](https://github.com/Kiranism/next-shadcn-dashboard-starter/releases/tag/v2.0.0)
- Commit：`06e83c0b0e937f98184b343b92756ae0cadd7c92`
- 基线范围：上游 `src/components/ui/` 与其 Base UI 组合方式。

从本规则生效起，升级上游必须作为独立任务：固定新 tag/commit、逐文件 diff、更新差异登记、运行完整验证。禁止跟随 `main`、复制未固定提交的片段或运行 `npx shadcn init/add` 覆盖本地组件。

## 采纳与排除边界

管理端只 vendor 上游的组件视觉层和 Base UI 组合方式，不移植模板的应用框架、身份体系、状态架构或构建工具。

Admin 参考 Vercel preset 的克制层级、紧凑节奏与投影尺度等非品牌结构纪律，但不采用 Vercel 品牌、Geist、原始色板或多主题机制；组件结构继续以冻结的 base-nova 基线为准。

已采纳：

- `@base-ui/react` 作为 Dialog、Menu、Select 等无头交互原语；
- `class-variance-authority`、`clsx`、`tailwind-merge` 作为 variant 与 class 合并工具；
- `tw-animate-css` 作为现有展开/收起动画基础，`sonner` 作为 Server Action 结果反馈；
- 冻结提交的 `ui/chart.tsx` 与 `recharts@2.15.4`，用于运营学习趋势和模型产出统计；本地适配见 UI-034，不移植模板 Dashboard 数据或页面；
- 紧凑桌面密度、语义边界和组件 variants；普通静止表面保持扁平；管理端主内容岛使用专用投影，其他投影用于真实浮层、瞬态控件指示面与已登记的卡片交互态；移动端与粗指针命中规则按已登记差异处理。

明确排除：

- Clerk；认证边界继续使用 Better Auth；
- Zustand、TanStack Query/Table/Form；状态分层继续遵守 ADR 0003，表单方向遵守 React Hook Form + Zod；
- Tabler 或通用图标聚合层；统一静态导入 `lucide-react`；
- Bun、oxlint、oxfmt；继续使用 pnpm、Biome 和 TypeScript；
- `next-themes`、kbar/cmdk、dnd-kit、Motion（含 Vue Motion）、nuqs、Sentry、Dashboard 模板附带的 AI SDK 集成，以及模板的多预设主题和 view-transition 波状切换。ADR 0011 允许内容方案对话单独引入经隔离的 Vercel AI SDK Core/UI；这不是采纳 Dashboard 模板的应用架构。

## 允许的五类差异

无需进入“视觉例外”登记的差异仅限以下五类：

1. **Contexta 令牌**：标准 shadcn 角色映射到 `globals.css` 中的 Contexta 语义令牌。
2. **Satoshi / System CJK / Mono**：Satoshi 300/400/500/700/900 承担界面、品牌、数字与英文学习内容中的拉丁字符，现代系统字体栈承担中文回退；带 `lang="en"` 的学习对象保留 `.ctxa-type-word` 语义角色；等宽字体仅用于技术标识、编号和音标。
3. **Lucide**：以 `lucide-react` 替换上游 Tabler/Icons 聚合层，保持同等语义、尺寸和笔画密度。
4. **中文文案**：界面标签、帮助、错误与可访问名称本地化为中文，不改变流程能力。
5. **服务端数据架构**：Better Auth、Server Components、Server Actions、URL 状态、PostgreSQL Service 和最小依赖边界；这类差异可以改变数据流，但不能借机改变基础组件视觉。

删除上游依赖型功能组件（Kanban、Command、TanStack Data Table 等；Chart 已按 UI-034 正式引入）属于第五类，不表示可以自建视觉替代。

## 字体资源与字重

- `globals.css` 是字体家族、字重和回退顺序的唯一事实源；页面和业务封装不得重新声明字体家族。
- UI 与中文按平台优先使用 `-apple-system / BlinkMacSystemFont / Segoe UI / Roboto / PingFang SC / Microsoft YaHei / Noto Sans SC`，不下载额外 UI Web 字体。
- Satoshi 300/400/500/700/900 使用 Client 已校验的 Fontshare / Indian Type Foundry 官方 WOFF2 原档，由公开资源入口 `assets.mycontexta.com/fonts/` 交付，`@font-face` 地址必须以 `publicAssetsOrigin` 开头（ADR 0119）；不得转码、子集化或修改字体文件。当前设计角色主要消费 400/500/700，300/900 作为正式预留。拉丁 UI 与学习内容共享 Satoshi，学习对象仍统一消费 `.ctxa-type-word` 并标注 `lang="en"`；中文回退系统字体。
- 字体文件与许可原文不进本仓库，保存在 contexta-resources。字体只用于 Contexta 自有网站与应用，不作为字体下载服务或可由第三方选择使用的字体能力。
- `font-synthesis` 全局关闭；技术标识、编号和音标使用 `--font-mono`。
- 服务端渲染字体：仓耳渔阳体 W05-700 与 Satoshi 500/700 由 `src/lib/render-fonts.ts` 从 `RENDER_FONTS_DIR` 读取，供 `src/modules/content/wordbook-cover-titles.ts`（词本封面书名）与 `src/modules/share-challenges/share-image.ts`（分享图）使用，不用于管理端 UI；本地用 `pnpm fonts:install` 安装，测试使用 `test/fixtures/fonts/` 的合成字体。仓耳 TTF 母版与授权说明归档在 [contexta-resources](https://github.com/Olsondy/contexta-resources/tree/main/assets/server/fonts/tsanger-yuyang)。

## 已登记视觉差异

| ID | 范围 | 与 v2.0.0 的差异 | 理由与约束 | 状态 |
| --- | --- | --- | --- | --- |
| UI-001 | `ui/heading.tsx` | 标题从固定 30px/700 调整为移动端 24px/600、`md` 起 30px/700；可选描述使用 16px | 已确认的响应式可读性规则；只允许由 Heading 内部维护；支持 as="h1"/"h2" 选择语义层级，默认 h2；描述只有增加当前任务所需信息时才提供 | 已批准 |
| UI-002 | `ui/sidebar.tsx` SidebarTrigger | 移动端可视 44px；桌面可视 32px并用伪元素扩展至 44px 命中区 | 解决桌面密度与粗指针可用性的冲突；页面不得覆盖 | 已批准 |
| UI-003 | `ui/sheet.tsx` | 保留当前较轻遮罩、backdrop blur、遮罩 200ms / 面板 240ms / 退出 140ms 过渡、Button Close 和分槽 padding，而非 v2.0.0 原始 Sheet 表现；2026-11-02 增加容器 `outline-none`，与本地 Dialog 一致，避免自动聚焦 Popup 时出现浏览器默认蓝框 | 已对照冻结提交的 Sheet：上游 Popup 未清除默认 outline。本次仅移除容器轮廓，保留焦点管理、内部控件焦点提示与关闭后的焦点恢复；全局默认焦点轮廓颜色使用 `ring` | 原浮层语言已批准；焦点轮廓修正已实现，待人工浏览器验收 |
| UI-004 | `ui/checkbox.tsx` | 移除 v2.0.0 的静止 shadow，增加组件内部命中区扩展 | 表单密度与可访问性；选中色本身属于 Contexta 令牌差异 | 已批准 |
| UI-005 | 当前 `src/components/ui` 既有快照 | 最初移植自上游 `5f42819faf6d797a768b1aa1a2cb8c579b77ab3b`，50 个同名组件尚未逐文件回归 v2.0.0 | 仅登记既有迁移债务，不授权新增差异；后续视觉编辑必须与 v2.0.0 隔离比较，并将本次新增差异精确登记，历史债务另行逐组件收敛 | 待收敛 |
| UI-006 | 本地新增基础组件 | `attachment`、`combobox`、`direction`、`empty`、`item`、`loading-button`、`marker` 不存在于 v2.0.0 顶层清单 | 来自后续上游模式或已形成真实业务需求；只能按当前正式 API 使用，视觉变化需单独登记 | 已登记 |
| UI-007 | `ui/button.tsx`、`input.tsx`、`input-group.tsx`、`select.tsx` | Button 在全部视口保持各 variant 的 24–36px 可视高度，并在 768px 以下或 `pointer: coarse` 环境通过伪元素扩展至至少 44px 命中区；Input、InputGroup、SelectTrigger 与 SelectItem 在相同环境使用至少 44px 高度 | 落实响应式命中区规则且不破坏紧凑按钮视觉；页面不得覆盖 | 已批准 |
| UI-008 | `ui/frame.tsx` | 移除上游 `FramePanel` 的静止投影与伪元素高光，改用标准 1px 边界 | FramePanel 保持扁平，不复制管理端主内容岛投影 | 已批准 |
| UI-009 | `ui/badge.tsx`、`status-badges.tsx` | 在上游 4 种基础变体之上，正式增补消费 Contexta 语义令牌的 `success`、`warning` 变体（原 `accent` 变体在 `secondary` 改用同一浅紫配对后重复，2026-10-10 移除）；保留 20px 胶囊与 `px-2`；中文通过 `BadgeLabel` 使用 12px 紧行盒并向下光学校准 1px，英文/技术标识保留原行盒；Lucide 图标固定 12px、图文间距 2px 且不使用 `!important`；状态必须依赖「图标 + 文字 + 边界」，不只靠颜色；Revision 三个状态各有图标（草稿 `PencilLine`、待审核 `Clock3`、已批准 `Check`），Release 使用纯文字，Job/Call 运行中/待审核增加动态时钟/Spinner 线索 | 系统中文回退与 Satoshi/等宽字体的字面中心不同，不能只依赖 flex 对行盒的几何居中；水平留白保持对称，Revision 图标按形状区分三个状态，颜色严格基于语义令牌，页面不得局部覆盖 | 待视觉验收 |
| UI-010 | Admin 路由内容、`ui/skeleton.tsx`、浮层与高频交互组件 | 页面根内容统一淡入上移，专用加载骨架只保留中性 shimmer；统一浮层进入/退出时序，降低 Sidebar/Table 高频反馈并为 Tooltip 建立共享延迟 | 对齐 Client 的内容到达逻辑但压缩为专业运营界面节奏；只动画 transform/opacity，并提供 reduced-motion 降级 | 待视觉验收 |
| UI-011 | 词本列表、`WordbookCoverCard`、`globals.css` 的 `wordbook-book*` 槽位 | 2026-10-06 用户确认 E 版：词本以书本加信息卡呈现，书立在卡片前方并突出卡片顶边，封面带英文书名签，书页厚度随词条数变化；静止无阴影，hover / 键盘 focus 时卡片与书上移 2px、`shadow-md`、箭头位移并打开封面；仅归档词本展示 Badge，审核数量使用 `success`、总数使用默认色；2026-12-01 用户确认 C 方案：付费词本在封面右上角显示“付费”角标，筛选区增加访问筛选；2026-12-11 用户确认列表按学习用途分组、组内按创建时间倒序、取消分页，卡片显示创建日期；组按组内最新词本的创建时间倒序 | 与任务批次卡片区分；书本材质只用语义令牌与中性明暗渐变，集中在 `globals.css` 的 `data-slot` 规则，不建立第二套主题；Card、Badge、Progress 与 `WordbookCoverImage` 复用既有组件；目录只展示已接通的审核与准备统计；组合规则见 UI_DESIGN 的“词本列表” | 已实现；待人工浏览器验收 |
| UI-012 | `ui/progress.tsx`、`WordbookCoverCard`、`BatchProgress` | Progress 正式 tone 扩充为 `default / accent / success / danger`；词本封面内容准备进度继续使用 `accent`；任务中心批次进度改为按词条任务状态分段的进度条（2026-10-20 用户要求，与原型 B 一致）：基于 `ProgressRoot` / `ProgressTrack`，已生成 `accent`、生成中 `accent/40`、失败 `destructive`、取消 `muted-foreground/50`，排队保留轨道底色；2026-11-21 按用户确认改为执行完成度，成功、最终失败与取消计入百分比与可访问值，仍有未结束任务时最高为 99%；条下以圆点加文字列出非零的成功及其他状态数量；2026-11-21 移除批次表独立状态列，原进度列改名“执行情况”，由完成数与结果数量共同表达状态，顶部执行状态筛选保留；`ProgressPie` 当前无业务使用；`ProgressValue` 百分比数字跟随相同语义色（父节点 `data-tone` 驱动，组件内部维护）。词本封面原有语义不变 | 组件集中维护可选 tone；批次处理结束率不通过颜色暗示生成成功，不把整行染色 | 待视觉验收 |
| UI-013 | 内容方案对话业务组件 | 以 AICSS `4556a918fd8c9358d42d2b24a3866301b8ea10a2` 为固定 MIT 源码参考，适配 `AgentComposer`、`AgentTurn`、`AgentResponse`、`AgentClarificationCard`、`AgentProposalCard`、`AgentTurnTracePanel`；不直接依赖 `@aicss/react` | 采纳其 Simple/Focused 对话视觉语言，同时删除自动批准、演示数据/定时器、硬编码模型/Skills、附件、Prompt Enhance 和隐藏推理；左侧只列 Conversation，新建动作只创建会话；Approved Scheme 作为会话产物在主对话顶部工具带单行横向展示，溢出可左右滚动且隐藏滚动条，点击后展开对应方案的产物面板；主区使用“对话 / 轨迹”页签；产物面板见 UI-016，不恢复常驻事实右栏。快捷建议只在空会话且无输入草稿时显示。当前 v5 澄清卡在输入区以单表面替换 Composer，回答后在会话历史显示只读确认值；公开 Activity 按轮次逐条显示，发送下一条后收起（见 UI-036），详细调用事实只进入轨迹页；模型和时间为无边框辅助文字，正文使用 16px；全面改用 Contexta DTO、令牌、字体、尺寸、Base UI、44px 粗指针命中区与 reduced-motion，并保留第三方通知 | 已实现；待人工浏览器验收 |
| UI-014 | 内容方案、任务中心与系统设置导航 | ADR 0019/0021/0022/0023 删除工作台模式切换：内容运营通过 Sidebar 分别进入“内容方案”和“任务中心”，管理员在“系统设置”分组进入“Agent 配置”和“模型厂商”；ADR 0046 起 Agent 结构归代码，Agent 配置只编辑按作用域版本化、保存即生效的文案，运营、发布者和管理员均可进入；模型厂商不提供 Prompt 或 Routing 入口，并以“语音服务”页内分区管理 TTS Provider、凭证、环境和音色目录；旧工作台路径只做重定向 | 运营任务与技术治理拥有不同受众和权限，首次生成只在内容方案中完成一次最终确认；任务中心按逐词单 `content` Stage 呈现执行事实；各页面继续使用标准页头（内容助手按 UI-026 隐藏重复标题）、至少 44px 粗指针命中区和 URL 深链 | 待人工浏览器验收 |
| UI-015 | `GenerationTaskCenter`、`BatchTaskList`、`BatchTaskDetails` 与任务中心导航 | 2026-10-20 用户选定原型 B取代批次卡片：文本／音频 URL 页签、统一工具栏、按最近活动分为今天／昨天／近 7 天／更早的可折叠分组，每组一张带边框的正式 Table（方案、学习用途、执行情况、最近活动、提交时间、操作六列按比例定宽），行可展开词条任务（版本、音频、失败原因与耗时），Run / Job 明细仍在 Sheet；每页 20 批，执行每页 20 条；搜索、状态与两级分页进入 URL；文本重试统一由顶部工具栏最右侧入口选择本页失败项、所选记录或全批失败项，模型与可选说明集中选择；2026-11-03 按重试原型 B 将主抽屉扩到桌面 80% 屏宽，执行记录与表格改为常驻 1:1 等宽双卡片，间距为 4、细边框和圆角、隐藏两侧滚动条；取消重复记录标题与行内查看列，点击行读取记录；头部筛选与底部分页共用，分页与词条页面相同；生成配置在独立 Dialog 展示，搜索和筛选不显示可见标题；音频摘要整体为常驻下划线链接；取消入口置于活跃状态下拉菜单 | 复用 Table、Sheet、Alert、Button/LoadingButton、InputGroup、Collapsible、Badge；分组沿用模型供应商与语音服务“组标题在上、独立带边框表格在下、各组列宽统一”的模式，组标题不加底色；行内查看为 `outline size="sm"` 纯文字、操作列居中；hover 与展开源行使用 Table 组件的交互配对，展开详情保留表面；行内进度为按状态分段的进度条（见 UI-012）；真实 Run 计数与去重词条分开，首次批次和重试口径独立；执行分页固定于 Sheet 底部；置顶动效见 UI-035 | 已实现；待人工浏览器验收 |
| UI-016 | `ConversationArtifactPanel`、`AgentWorkbench`、`AgentProposalCard` | 普通进入时面板关闭；顶部已确认方案索引、确认后的简短记录及方案深链打开对应产物，页头图标手动切换；确认前保持完整卡片；面板只展示所选方案的冻结要求、最终词条和唯一初始批次，桌面右栏与窄屏覆盖层，顶栏仅图标 | 复用 Button、Badge 与语义令牌；面板按需读取并轮询当前及终态批次，任务中心承担逐词执行、取消和重试；状态与布局见 UI_DESIGN 的“产物面板” | 已实现；待人工浏览器验收 |
| UI-017 | `WordbookCoverImage`、`WordbookCoverPicker`、词本列表与详情 | 标题旁增加 7:10 缩略图；词本 CrudSheet 使用全宽/最大 32rem，封面字段按需展开 2/3/5 列原生单选网格；边框、勾选、文字和焦点共同表达选择，图片失败保持占位 | 复用 Button、FieldSet、FieldError、CrudSheet 和语义令牌；静态预设资产只辅助识别，保存后生效；图片保持原色，未建立第二套主题 | 已实现；自动证据见封面工单 08，待人工浏览器验收 |
| UI-018 | 管理员登录页、`LoomAmbientBackdrop`、`BeianFooter` | 按登录原型在标准 Card 外增加 24px 点阵、完整六节点工作流路径与英文标签、主题色路径脉冲、低透明度环境光和备案元信息页脚 | 整组背景对辅助技术隐藏并只消费管理端语义令牌；reduced-motion 停止环境光呼吸并移除路径脉冲；表单继续复用正式组件视觉，页脚使用 12px Meta 规格并只呈现真实备案事实 | 已实现；待人工浏览器验收 |
| UI-019 | 词条列表与阅读式词条详情 | 列表去除重复栏目标题，批量配置按需打开；详情使用阅读、题目、记录分区，Lemma 为 36px / `sm` 起 48px，音频随文展示；草稿支持逐区域就地表单编辑 | 用户确认的阅读原型；复用现有基础组件与 Admin 令牌，不改变其他页面模板或 Client 视觉；编辑复用既有草稿事务与内容 hash 冲突保护，后置范围由 [工单 #69](https://github.com/Olsondy/contexta-server/issues/69) 承接 | 已实现；逐区域编辑已由用户浏览器验收 |
| UI-020 | 词条审核、`ReviewQueue`、`RevisionContent` | 用户确认 B 方案：批量选择并入当前页表格，待审内容在阅读式 Sheet 展示；去除重复栏目标题，中文检查结果、长备注展开、保留表头的空态与标准操作按钮；Lemma 使用 30px 对象标题 | 复用 Table、Checkbox、Sheet、AlertDialog、Badge 和 Button/LoadingButton；保留原有审核资格、批量事务和退回原因规则，无新增基础皮肤；组合规则见 UI_DESIGN 的“词条审核” | 已实现；UI 用户验收通过（2026-10-02） |
| UI-021 | 词本发布与 ReleaseWorkbench | 用户确认 B 方案：版本表格、按需草稿和版本详情 Sheet、发布与风险操作确认；去除重复标题、保留空表头和正式按钮变体 | 复用 CrudSheet、Table、Sheet、AlertDialog、Field 和 Select；有序成员编排保留候选之外的已有成员；#55 接入整本公开基线、四个数与移除确认（服务端事务校验），组合见 UI_DESIGN 的“词本发布” | 已实现；待人工浏览器验收 |
| UI-022 | 学习者管理、LearnerManagement、SheetTitle、TabsList、TabsContent | 用户确认 C 方案：列表保留在背景，账户详情使用宽版 Sheet，固定对象标题与账户操作，正文分为会话／近期记录；SheetTitle 新增 object variant（20px / sm 起 24px），TabsContent 新增按需启用的 fade 动效，默认分段 TabsList 新增 slide 动效（Base UI Indicator 的位移及宽高过渡，200ms，与主题切换一致） | 复用现有 Table、Sheet、Tabs、AlertConfirmButton；默认 SheetTitle、TabsList 与 TabsContent 行为不变；账户 Tab 本地切换并同步 URL，支持减少动态效果；URL 保留账户、Tab 与列表位置，旧详情链接兼容 | 原布局 UI 用户验收通过（2026-10-03）；最新版 B 布局已实现，待人工浏览器验收 |
| UI-023 | 助手配置与 AgentCopyWorkbench | 用户确认 B 方案：采用模型厂商左右工作台，范围分组下直接导航编辑内容；正文独立滚动，版本操作和保存栏固定；最新版 B 隐藏重复分区标题、统一紧凑边距并移除整体限宽，技术详情按需查看；Prompt 用途采用 Select，澄清表格提供 outline 操作 | 复用 Field、Select、Table、Sheet、Dialog、Button 和 Badge，无新增基础组件皮肤；URL 分区与本地草稿分层，保存仍按范围整份提交，Service 与权限不变；组合见 UI_DESIGN 的“助手配置” | 已实现；UI 用户验收通过（2026-10-03） |
| UI-024 | 模型厂商与 ProviderGovernanceWorkbench、ProviderModelCatalog、TtsProviderGovernancePanel | 用户确认 C 版概览与 B 版紧凑目录：五分区左右工作台（概览、模型供应商、语音服务、调用记录、配置记录，默认概览）、固定紧凑工具栏、独立正文滚动；隐藏重复分区标题，正文用足可用宽度，供应商信息与独立表格分组；2026-10-05 模型目录 B 版将连接设置收进 Sheet，供应商风险操作放入更多菜单，模型行提供独立检查、单价与删除，单价历史按需查看，空态不重复操作入口；语音接入与调用详情继续使用 Sheet | 复用 Table、Sheet、Tabs、DropdownMenu、Collapsible、AlertDialog、AlertConfirmButton 和 Button 变体；模型移除复用不可变供应商版本，保留冻结引用；调用详情查询与分页语义不变；无新增基础组件皮肤，组合见 UI_DESIGN 的“模型厂商” | 原五分区 UI 用户验收通过（2026-10-03）；当前五分区与统计概览已实现，待人工浏览器验收；统计图表见 UI-034 |
| UI-025 | 业务配置与 ParameterSettingsWorkbench、AccountLevelSettings | 用户确认最新版 B 方案：奖励规则和伙伴定义合并为左右工作台；奖励分为三页签，账户等级在一张卡片内以宽屏五列、窄屏自动减列的网格完整展示，限制输入框宽度，移除区间分页并整份保存；隐藏重复分区标题，奖励规则直接以页签开始，规则与伙伴表格使用独立边框，统一紧凑边距；规则和伙伴按需在 Sheet 编辑，旧链接兼容跳转 | 复用 Card、Tabs、Table、Select、Field、CrudSheet、AlertConfirmButton 与正式 Button 变体；等级上限与业务保存边界不变，无新增基础组件皮肤；组合见 UI_DESIGN 的“业务配置” | 已实现；最新版紧凑布局待人工浏览器验收 |
| UI-026 | 内容助手、AgentWorkbench、AgentResponse、AgentTurn、AgentComposer 与澄清卡 | 用户确认 2026-10-05 B 版：隐藏重复标题，保留强调浅底用户消息（现配色按 UI-027）；2026-10-07 用户确认 C 版内部布局，后续按用户要求接入统一内容岛：外围间距、圆角与内容岛专用阴影由管理端壳层提供，工作区不重复绘制外围边框或内层阅读面板；主对话与工具栏为连续 surface，会话列表保留浅中性底色，选中、hover 与按下状态按用户追加要求使用 `accent-muted` 背景和 `accent-muted-foreground` 配对文字，选中项保留字重；不显示会话栏分割线、选中侧线和工具栏底线；工具栏、消息及 Composer／澄清卡共用 880px 阅读列与响应式边距，并补偿滚动条占宽；Minimap 居中放在会话栏与正文之间的左侧留白，空间不足时隐藏，预览限于留白范围；对话／轨迹使用纯文字，图标操作统一 Tooltip，归档在前、面板展开在后；普通完成省略回执，介入徽章放在需要操作的卡片标题行、不挂在回复正文（2026-10-05 用户确认修订），同一轮回复先于推荐词表卡片；去除 Sparkles、旧默认空态头像和冗余建议图标（头像现由 UI-036 的状态角色取代）；执行过程按 UI-036 显示，Composer 焦点按 UI-028 统一跟随 `ring`；澄清候选的 hover／选中使用 `accent-muted` 配对，保留主题色描边及前景色单选标记，警告说明为灰底正文与警告色圆点 | 复用原有 Badge 尺寸、Button、Card、Collapsible、语义令牌及真实 DTO；保留发送／停止、模型选择、结构化确认、轨迹与产物面板，不改变 Agent 或生成协议；详细组合见 UI_DESIGN，原型仅为设计参考 | 原型用户定稿；已实现，待人工浏览器验收 |

| UI-027 | `globals.css`、Checkbox、Slider、Progress、强调 Badge 与相关业务消费者 | Light / Dark 分别集中维护可替换色板；强调色合并为直接定义的 `accent / accent-foreground`、`accent-strong`、`accent-muted / accent-muted-foreground`，组件、登录背景与 Tailwind 映射统一消费该组，删除旧强调变量；主操作、焦点保留独立角色，Composer 焦点统一跟随 `ring` | 用户确认统一强调色语义并采用当前紫色配对；菜单高亮与原强调色消费者共用色板，主按钮已按用户要求引用 `accent` 配对，中性色继续沿用原配置；不引入多预设或用户自定义配色入口；用途与换色步骤见 UI_DESIGN | 已实现；待人工视觉验收 |

| UI-028 | Radio、Switch、Slider、Toggle、Field、Table、链接变体、菜单高亮、澄清输入与文字选区 | 同类表单选中控件统一使用 `accent` 配对，区域选中、表格数据行 hover／展开源行、菜单高亮和普通 ghost／outline 按钮 hover／展开态使用 `accent-muted / accent-muted-foreground`，表头与跨列详情不高亮；普通正文链接统一使用 `accent-strong`；Switch 圆点按开关状态配对；澄清输入、Composer 和强调 Badge 使用标准 `ring`，当前统一引用 `accent`；Radio 选中报错保留错误边框；菜单快捷键继承高亮颜色；全局文字选区统一配色，系统错误使用危险色、403/404 使用辅助色 | 用户要求解决用色混乱；复用现有色板，不新增 HEX；主按钮和默认 Progress 保留 `primary` 角色并跟随 `accent`，导航保留已有角色。未使用的 NotificationCard 中性操作移回 secondary/muted，避免主题实色与辅助文字错误配对。规则见 UI_DESIGN 的颜色消费规则 | 已实现；待人工视觉验收 |

| UI-029 | Input、Textarea、InputGroup、SelectTrigger、ComboboxChips、Composer、澄清输入与顶部快捷键提示框 | 输入外框统一使用 `rounded-input`，当前为 8px；移除小号 Select 的 6px 例外，Composer 从 12px 统一为 8px；复合输入内部保留无圆角 | 用户要求统一输入框圆角；值与映射集中在 globals.css，其他组件圆角不变 | 已实现；按用户要求未运行测试或构建，待人工视觉验收 |


| UI-030 | 会话列表、设置工作台导航、方案/轨迹切换、题目索引、分页、Tabs 与 Toggle | hover / 选中 / 按下状态统一使用 `accent-muted / accent-muted-foreground`；新增 Button navigation variant 供按钮型切换入口复用；默认分段页签的指示面与选中底色一致；现有业务页签使用 UI-032 的透明下划线组合，轨迹步骤 hover 同样使用该配对 | 用户要求扩展 Sidebar 的浅紫交互配色至同类导航；Dark 浅底由引用 `accent-strong` 改为直接定义深紫 `#3a3450`、文字引用 `ink`（用户 2026-10-09 确认，原浅紫大面积过亮且实底状态 Badge 不可读；同日确认 `secondary` Badge 与轨迹轮次序号在两种模式均改用该配对，不再使用灰底），共用浅底的消息、表格及 Field 同步配对文字；会话栏底色和业务状态色保持独立 | 已实现；按用户要求未运行测试或构建，待人工视觉验收 |

| UI-031 | Tooltip、Kbd、ConversationTurnNavigator 与深色 Sidebar | Tooltip 背景及箭头、Minimap 预览气泡在 Light / Dark 均采用 accent-strong，文字统一为 accent-foreground；预览摘要为配对前景 80%，Tooltip 内快捷键采用配对前景；Dark Sidebar 独立定义用户给定 Lab 色值换算后的底色 | 用户要求主题化提示气泡并提高 Minimap 预览与内容表面的区分；Light Sidebar 及其他浮层表面不变 | 已实现；按用户要求未运行测试或构建，待人工视觉验收 |

| UI-032 | 管理端现有页签、TabsList 与 TabsContent | 为 `line + slide` 组合增补透明文字外观与 Base UI Indicator 滑动细线（200ms），面板新增按方向短移 0.5rem（当前 7px）、150ms 淡入的 slide 模式 | 用户 2026-10-08 要求修正对话／轨迹双底块并加入滑动切换，随后将同一组合应用于奖励规则三个页签与 Step 检查器的 Summary / Request / Response，并统一词条详情、任务中心、批次详情、模型单价与学习者详情；保留账户等级草稿挂载；现有业务页签均显式使用 line + slide，该组合覆盖浅紫页签背景约定，基础组件的默认分段与 fade 仍可用；复用令牌与 Base UI 方向状态，不新增动效依赖；旧面板立即退出布局，减少动态效果时保留静态选中反馈 | 已实现；待用户浏览器验收 |
| UI-033 | Calendar、DatePicker 与审计日期筛选 | 按固定 v2.0.0 提交移植 Calendar，保留 react-day-picker 9.14.0 与 date-fns 4.1.0；以现有 Base UI Popover 和 Button 组合 DatePicker，替换浏览器原生日期面板 | 使用 Lucide 与中文 locale；修正模板月份导航的定位范围；今天使用浅强调色、选中日期使用 primary 配对；桌面日期格 32px、窄屏及粗指针 44px，收回格内按钮的额外命中区以免遮挡相邻日期；触发器采用 rounded-input，浮层限制在可用宽度内并允许内部滚动；支持日期上下界与单独清除，按本地自然日序列化，不进行 UTC 换算 | 已实现；用户浏览器验收通过（2026-10-07，含审计筛选区布局） |
| UI-034 | 运营概览、模型厂商概览、`ui/chart.tsx` 与 `components/overview` | 按冻结提交 `06e83c0b0e937f98184b343b92756ae0cadd7c92` 正式引入 Chart 封装与 `recharts@2.15.4`；保留上游结构与语义色映射，清理 React 19 `useId` 中不适用于选择器的字符、将 resize debounce 设为 80ms、确保 Tooltip 的 0 值仍显示且可交给 formatter；首页 B 与模型 C 组合消费同一封装 | [ADR 0064](../decisions/0064-build-operational-overview-from-existing-business-facts.md) 与 [工单 #71](https://github.com/Olsondy/contexta-server/issues/71)；概览自定义日期双端校验后一次应用，快捷范围即时应用。数字以原生 requestAnimationFrame 在 350ms 内插值，服务端 HTML 与辅助技术始终取得最终值，页面隐藏时结束；图表动画 260ms，reduced-motion 下数字直接显示结果且图表禁用动画。不引入 Vue Motion 或其他动效库；学习双折线以实／虚线及文字图例区分，提供图表数据表，保持既有主题与基础组件职责 | 已实现；2026-10-14 用户确认已完成浏览器验收并要求收口；数据不全反馈留待后续单独处理，验收记录见 #71 / #73 |
| UI-035 | `BatchTaskList` 批次行置顶过渡 | 上游排除 Motion；任务中心按用户 2026-10-20 的明确要求使用已安装的 `motion@14`（此前仅用于 Persuade 落地页）：刷新后有新活动的批次以 layout spring（stiffness 420、damping 38、mass 0.8，无回弹）移到顶部，其他行顺移，跨分组表格通过共享 layoutId 过渡；该行 `td` 以 `accent-muted` 底色在 2.4 秒内淡出（`globals.css` 的 `ctxa-batch-arrive`） | 只表达“这一行因新活动改变了位置”这一状态，不做入场编排或装饰动效；只动画 transform 与背景色；`useReducedMotion` 为真时关闭 layout 位移直接换位；分页或筛选带来的新行不标记 | 已实现；待人工浏览器验收 |
| UI-036 | `AgentTurn`、`TurnMoon`、`ConversationAvatar`、`InputSwap` 与 `PendingProposalBar` | 用户确认 bloub 状态／主题原型；2026-12-28 用户确认月相方案 C，取代消息内头像与完成即收起的执行摘要：每轮一个月相标记，步骤逐条落定，整个会话一个头像并停在输入区左下，9 种形态；待确认方案滚出视野时提醒；深浅主题继承强调色与表面令牌 | 月亮状态、文案、步骤与头像形态统一由 `turn-progress.ts` 从公开事实推出；流式与已保存轮次共用一个 key；头像固定上游提交并保留 MIT 通知，仅改动轨道与流线三角的时间曲线，使其持续到阶段结束；月亮与头像由原生 requestAnimationFrame 更新，最高 30fps，静止、离屏、隐藏、卸载与 reduced-motion 均停止帧循环；不增加模型调用或后台状态 | 已实现；原型方案已确认，正式页面待人工浏览器验收，见 [#74](https://github.com/Olsondy/contexta-server/issues/74) |
| UI-037 | `AgentResponse`、`AgentInkBlock` 与 `globals.css` 的 `agent-ink` 槽位 | 2026-10-24 用户要求水墨晕染式打字机：新字素以 380ms 的透明度、局部模糊和当前文字色墨缘凝实，移除方块光标，保留既有逐字展示速度 | 仅当前轮次新增文字播放，已显示文字保持清晰；不逐字延迟请求或保存；按字素保持组合字符完整，代码不晕染；动画记录由工作台按 Turn 持有，跨实时／保存消息衔接，历史、停止／失败、隐藏页面及 reduced-motion 直接显示；不引入新依赖或更改 Agent 协议 | 已实现；待人工浏览器验收 |
| UI-038 | `ui/alert.tsx` 的 `AlertStatus`、`TaskOperationFeedback` | 2026-11-03 用户要求按文字与字重优先的参考样式展示状态：新增复用的 `AlertStatus`，以加粗状态词和单个柔和色点表达结果；任务提交反馈组合中性 `Alert`，说明使用常规字重与次要文字色，不铺整块状态色 | 沿用 Alert、Button 与现有语义令牌，不改变默认／destructive 变体、字段校验或危险确认；色点是 `aria-hidden` 的辅助线索，业务状态及播报由文字和 role 决定；已提交不暗示生成成功；部分提交合并成一条摘要，保留失败原因与重试记录入口 | 已实现；待人工浏览器验收 |
| UI-039 | `ui/dialog.tsx` 的 `DialogContent layer="nested"`、任务中心生成配置 | 2026-11-03 用户确认紧凑弹窗原型：为嵌套 Dialog 显式渲染较深的遮罩，并将整个 Portal 提升为独立层级；Popup 使用既有浮层投影，范围、模型与说明仍在约 520px 弹窗中，正文滚动、头尾固定，底部提供取消与提交 | Base UI 默认不渲染嵌套 Backdrop；本地选项只在明确请求独立遮罩时使用，普通 Dialog／Sheet 保留默认行为。提升整个 Portal 而非单个 Popup，保证内部 Select／Popover 继续在弹窗之上。焦点约束、Escape 与外部点击仍交由同一 Base UI 对话框树管理；初始聚焦容器并在关闭后恢复触发入口 | 已实现；待人工浏览器验收 |

UI-041：按 ADR 0095 已确认的单字段原型，`WordDialog` 在独立基础词条管理采用标准居中 Dialog 替代 CRUD Sheet，正文随内容高度，初始聚焦单词输入框，保留取消／保存与错误重试；仅限本页，不改变共享组件和其他表单。2026-11-14 验收反馈增加只读登记方式，正式表格保留五个数据列，有更新权限时另加选择列与本页批量归档，必须经标准二次确认；无归档状态列，操作居中，未归档直接显示 outline/sm 编辑与 destructive/sm 归档，已归档仅 outline/sm 恢复。加载骨架匹配筛选、表格及分页结构。原型已确认；正式页面视觉、键盘与焦点行为待人工验收。

UI-034 的 B / C 页面组合尺寸由 `components/overview/overview.module.css` 维护：连续综合数字组、任务状态卡、趋势区与模型双图沿用已定稿原型的层级。首页综合数字 32px（600px 以下 28px）、短标签下的元信息 11px、期间人数／版本摘要 23px、窄屏任务数字 22px、模型综合数字 27px，以及趋势区／状态卡 8px 圆角，是这两个概览内的局部组合规格；11px 仅限简短指标元信息，不用于正文或操作。它们不扩展全局字体尺度、不增加检测忽略规则，也不覆盖共享基础控件的皮肤；颜色继续全部消费既有语义令牌。具体排列、断点与图高见 UI_DESIGN 的“运营概览”和“模型厂商”。浏览器验收与剩余功能问题的范围以工单及阶段路线图中的用户收口记录为准。

UI-018 登录表单追加用户确认的舒展密度例外：桌面宽 26rem，Card 内边距 24px / 32px、标题 24px、说明与输入文字 16px、输入框和按钮高 48px、字段间距 24px。仅登录页覆盖对应尺寸，复用共享组件的颜色、边框、圆角和交互；其他页面与基础组件默认密度不变。

UI-040：2026-11-03 用户确认状态徽标采用中性底色、正常文字色与字重，柔和语义色只落在圆点上；实际执行中与排队等待执行的圆点按 2026-11-04 用户反馈改用中心常亮加同色外扩波纹（1.6 秒），reduced-motion 下隐藏波纹、保留静态圆点；需处理使用橙黄色静态圆点，明确失败保留红色静态圆点。正式契约为 `ui/badge.tsx` 的 `status` variant、`BadgeDot` 与 `BadgeLabel`，审核、任务、发布和账户状态复用 `status-badges.tsx`，不改变其他 variant。用户已授权从词条详情连续完成剩余页面，无需逐页等待；运营概览和全部词条的首版已获确认，待审核及后续颜色／动效调整、词条详情、词本、助手、任务中心、学习者、设置与落地页等本轮改动仍待人工浏览器验收。来源类型、审计领域及其余分类标签保留中性属性表现。状态内边距、映射、合并生成状态、无表头用途明细及数字链接规则见 UI_DESIGN 的“徽标与状态标识”“状态 Badge 映射”和“词条管理与阅读式详情”。

UI-005 是一次性的历史账本，不是永久豁免。新的评审不能以“当前文件本来就不同”为理由继续修改视觉。

UI-021 的 2026-11-05 页面组合收敛：词本标题、编辑与发布合并到同一页头，发布状态和 link“版本记录”紧随标题区；移除独立发布卡片，审计与归档／恢复收进 `WordbookMoreActions` 的正式 DropdownMenu，归档保留 AlertDialog 确认并显式恢复焦点。成员工具栏保持独立，搜索位于最右侧，加载骨架同步。只调整业务组合，复用现有 Button、Sheet、DropdownMenu、AlertDialog 和令牌；已完成源码、相关单元测试与静态检查，待人工浏览器验收。

UI-042：2026-11-28 用户确认动态入口页原型后，根路径按三栏流程与四状态演示落地，继续使用既有 React Motion 与中性状态徽标。共享 Button 增加 `touch`、`icon-touch`、`landing` 正式 size，仅供显式调用；默认尺寸不变。Badge 与 BeianFooter 增加显式 `landing` size，沿用中性状态外观并保证入口页元信息为 12px。`ThemeToggle` 增加 compact 单图标入口，复用既有主题持久化。布局与窄屏组合由 `landing.module.css` 维护，颜色、字体、基础圆角仍消费全局令牌；2026-12-09 起对外介绍页移到 `contexta-site`，根落地页删除，上述 Button／Badge／BeianFooter 的 `touch`、`icon-touch`、`landing` size 与 `ThemeToggle` compact 入口随之移除。

UI-043：2026-12-16 用户对照参考截图要求按钮更轻、更精致。共享 Button 的 `outline` variant 改用常规字重（400）与 `text-foreground/80`，未自带 `text-*` 类的图标使用 `muted-foreground`，hover／展开时文字与图标同步回到 `accent-muted-foreground` 配对；中文回退苹方时 500 显得偏粗，是本次调整的直接原因。尺寸、圆角、边框与其他 variant 不变；影响全部 outline 按钮，待人工浏览器验收。

UI-044：2026-12-16 用户验收 UI-043 后指出按钮底色与浅色主题内容岛不一致。outline variant 的底色由 `background`（canvas）改为 `card`，与内容岛、浮层同一表面，深色模式不再叠加 `input/30` 灰底；hover／展开仍用 `accent-muted` 配对。`RevisionAudioControl` 的播放入口按用户要求去掉按钮外框，改用 ghost 图标按钮：静止时只显示发音图标，hover 与焦点保留 Button 的交互反馈和 44px 命中区。待人工浏览器验收。

UI-045：2026-12-24 用户对照参考截图指出内容助手 Composer 过于简约、不明显。`AgentComposer` 改用专用令牌 `rounded-composer`（1.5rem）与 `shadow-composer`，取代 UI-029 对 Composer 的 8px 圆角约定；内部模型选择与排队为胶囊形，发送与停止为同尺寸圆形图标按钮（`ArrowUp`／`Square`），模型入口使用 `muted` 浅底；消息区在输入框上方渐隐。仅限该组件，功能、文案与其他输入框不变。待人工浏览器验收。

UI-046：2026-12-26 用户要求菜单 hover 增加滑动高亮过渡、背景色不变，并应用到其他并列可点击的卡片与表格数据行。新增 `ui/sliding-highlight.tsx`，以 CSS transition 移动单个指示面，不使用 Motion。接入方式：父容器加 `relative isolate` 并放入 `SlidingHighlight`，可点击项标注 `data-highlight-item` 并去掉自身的 hover 底色，圆角或底色不同时通过 `className` 传入；Base UI 浮层使用 `track="highlighted"`，无需标注。DropdownMenu、Select、Table 已内置，Table 通过 `items` 选择器识别数据行；Table 容器只横向滚动、纵向裁切，避免高亮的像素取整和行入场位移触发竖向滚动条；`combobox`、`context-menu`、`menubar` 尚无页面使用，保留原有高亮，启用时按同一方式接入。适用范围见 UI_DESIGN 的[动效与加载](UI_DESIGN.md#动效与加载)。待人工浏览器验收。

UI-047：2026-12-28 用户确认为共享组件补充细节动效。`CollapsibleContent` 以 `grid-template-rows` 过渡高度（不用 Base UI 测得的像素高度，避免扩大的命中区计入 `scrollHeight` 后收尾跳动），仅在移动期间裁切内容；`DialogContent` 新增 `motion="none"`，用于命令面板；新增 `ui/copy-status-icon.tsx`；`Tabs`、`Switch`、`Toggle`、`Progress` 以明确属性取代 `transition-all`；Sidebar 收展改用统一 `--ease-out`；`combobox` 对齐其他浮层的时长与位移；审核队列通过 `hooks/use-departing-rows.ts` 以 Web Animations API 补位。同日用户反馈首版幅度过小并要求深入改造任务中心：新增 `--duration-reveal`、`--duration-drawer`、`--ease-drawer` 等令牌，修正 `Sheet`、`Button`、`Card` 与词本卡片误用 `transform` 导致位移和缩放不过渡的问题；新增 `ui/reveal.tsx`、`ui/use-row-entrance.ts`、`task-progress.tsx`、`task-details-loading.tsx`。不新增依赖；Motion 仍只用于 UI-035 登记的批次行。适用范围见 UI_DESIGN 的[动效与加载](UI_DESIGN.md#动效与加载)。待人工浏览器验收。

## 本地组件清单

当前 `src/components/ui` 组件按职责列出。该清单描述本地事实，不表示与 v2.0.0 已逐文件等同：

- 基础与表单：`button`、`button-group`、`loading-button`、`calendar`、`date-picker`、`input`、`input-group`、`textarea`、`label`、`field`、`select`、`combobox`、`checkbox`、`radio-group`、`switch`、`toggle`、`toggle-group`、`slider`、`kbd`。
- 布局与导航：`card`、`separator`、`sidebar`、`breadcrumb`、`tabs`、`sliding-highlight`、`accordion`、`collapsible`、`aspect-ratio`、`scroll-area`。
- 浮层与反馈：`dialog`、`alert-dialog`、`alert`、`sheet`、`drawer`、`popover`、`dropdown-menu`、`context-menu`、`menubar`、`navigation-menu`、`hover-card`、`tooltip`、`sonner`、`progress`、`copy-status-icon`、`reveal`、`skeleton`、`spinner`、`empty`。
- 内容与展示：`chart`、`badge`、`table`、`avatar`、`pagination`、`heading`、`infobar`、`info-button`、`notification-card`、`file-preview`、`attachment`、`item`、`frame`、`direction`、`marker`。

## 未移植与禁止移植

| 组件或能力 | 结论 | 原因或正式替代 |
| --- | --- | --- |
| `command` / kbar | 禁止 | 引入 cmdk 类命令面板依赖，当前无业务需求 |
| `kanban` | 禁止 | 引入 dnd-kit，当前无看板场景 |
| `table/data-table-*` | 禁止 | 引入 TanStack Table，违反 ADR 0003 |
| `tanstack-form` | 禁止 | 表单方向固定为 React Hook Form + Zod |
| 上游 `message` / `bubble` / `message-scroller` | 不直接移植 | Agent 工作台存在受约束的运营对话场景，但应建立绑定结构化提案、权限和审计的业务封装，不能复制通用消费级聊天组件 |
| `@aicss/react` / AICSS CLI | 不直接依赖 | 只按 UI-013 固定提交选择性适配 MIT 源码；公开包包含演示状态、硬编码视觉和自动批准等不符合领域边界的行为 |
| `modal` | 不移植 | 使用正式 `Dialog` |
| `form-context` | 不移植 | 当前使用 `useActionState`，后续按 RHF + Zod 方向评估 |
| Base UI `toast` | 不移植 | 结果反馈统一使用 Sonner |
| `input-otp` / `resizable` / `carousel` | 暂缓 | 当前无验证码、可拖面板或轮播需求；不得只为目录一致引入依赖 |

模板组件只有同时满足“存在于冻结基线、当前有真实需求、依赖不违背仓库约束”时才允许移植。不得为了追求目录数量一致引入额外框架。

## 内容方案 Agent 组件边界

- `ai` 与 `@ai-sdk/react` 只允许进入 Agent 基础设施、受保护的流式 Route Handler 和叶子 Client Component；业务组件接收 Contexta DTO/事件，不向页面暴露 SDK `UIMessage`、Tool Part 或供应商类型。
- AICSS 源码适配必须保留原 MIT copyright/permission notice，记录固定提交，不通过 npm、shadcn registry 或 Pro CLI 自动更新。
- `streamdown` 与 `@streamdown/cjk` 仅用于 `AgentResponse` 的助手 Markdown 渲染；通过本地元素映射消费现有字体与语义令牌，不引入第二套消息外观或模型协议。格式与流式行为见 UI_DESIGN 的内容方案对话规范。当前轮次的文字展示缓冲由工作台持有，按 Turn ID 跨实时／持久化消息保留；不延迟业务保存，不从历史消息启动，不新增后端阶段。
- `AgentComposer` 必须是受控业务输入，提供正式 `value`、`onChange`、`onSubmit`、pending/cancel 和可访问标签；方案 Turn 的显式模型选择作为 Composer 内的紧凑控件提供，不得拆成常驻表单区，也不得保留只清空本地状态的演示发送逻辑。
- `AgentProposalCard` 不包含倒计时或自动批准。批准、拒绝、过期和冲突读取服务端 Proposal 状态，按钮等待 Server Action/Service 结果并防重复提交。
- 任务中心不拥有业务计时器；Batch/Run/Job DTO 是进度、失败与完成的唯一输入。
- `AgentTurn` 只展示真实公开 Activity 的高层摘要；同一调用的状态原位合并，失败与中断有明确文字提示，图标只表达真实状态，不使用独立卡片边框或演示计时；它不推断固定步骤、不补齐未执行 Tool，也不展示 Provider 技术明细。`AgentTurnTracePanel` 作为同一会话的“轨迹”页签，以 CONTEXT / USER / ASSISTANT 叙事折叠展示真实有序 Step，并在按需检查器中显示完整脱敏的模型可见 Request/Response 与 Tool payload。Provider/模型、Token、费用、延迟、版本 Hash 和调用链仍归模型厂商。二者均不得展示模型 chain-of-thought、密钥、认证字段或 Provider 原始 HTTP，也不得把模拟推理文案伪装为真实运行事实。
- `AgentClarificationCard` 必须保留已提取事实、只追问缺失项，并明确标记当前不支持请求；v5 使用一个外边界，候选选项的 hover／选中使用 `accent-muted / accent-muted-foreground` 配对，选中保留主题色描边与前景色单选标记；不支持请求使用灰底正文和警告色圆点，待回答时原位替换 Composer，不得用绝对定位或全屏遮罩覆盖聊天记录。结构化候选不自动选中；提交成功后恢复 Composer，已确认答案从持久化结构化消息回显为只读用户消息。历史 v1/v2 卡只读展示，v3 保留旧卡兼容。
- AI Elements 不移植视觉组件；如参考其 AI SDK 状态映射，最终代码仍必须进入上述 Contexta 业务封装并遵守本地 Base UI 契约。

## 页面代码边界

- 页面只允许控制布局宽度、排列、对齐、溢出和响应式。按钮尺寸、主次层级、动作名称与图标选择遵守 [按钮文案、层级与图标](UI_DESIGN.md#按钮文案层级与图标)，不得以页面 class 临时修补。
- 页面不得通过 `className` 修改基础组件的高度、字号、字重、圆角、边框、阴影或状态颜色。
- 组件视觉需要变化时，在 `src/components/ui` 增加正式 variant，并先检查是否属于五类允许差异；否则同步新增差异登记。
- 业务重复模式放在 `src/components/` 封装，不把 URL、Server Action 或领域状态塞进 `src/components/ui`。
- `className` 如果作为业务封装 API 暴露，只能落在无视觉皮肤的外层布局容器；内部 Trigger、Popup、Item 等不得透传页面样式。
- 页面禁止手写原生表单控件。唯一例外是 `AdminUserMenu` 内的 `ThemeToggle`：它封装视觉隐藏的原生 radio，以保留既有横向分段切换、方向键导航和滑动指示面；页面不得复制其内部结构。

## Tailwind 规范类名

- 正式源码必须使用当前安装的 Tailwind CSS 4 支持的规范类名（canonical classes）。修改样式前核对 `package.json`、`pnpm-lock.yaml` 与本地已安装版本；不得仅凭模型记忆、旧教程或复制的上游组件决定写法。版本不一致时先说明，不自行升级依赖。
- 旧类名仍能编译不代表允许继续新增。已有等价规范类名时，禁止引入旧别名或可被该规范类名替代的任意属性写法；响应式、状态和其他 variant 中同样适用。常见替换如下，列表不是全部规则：

  | 禁止新增的写法 | 使用的规范写法 |
  | --- | --- |
  | `break-words` | `wrap-break-word` |
  | `flex-shrink-0` | `shrink-0` |
  | `[overflow-wrap:anywhere]` | `wrap-anywhere` |

- 不确定某个类名是否规范时，优先检查本地安装包的定义与编译结果，再查与安装版本相符的 Tailwind 官方文档；不得照搬比当前安装版本更新的写法。IDE 的类名规范化建议是检查线索，替换前仍须确认生成的 CSS、variant、优先级和组合行为等价。
- 只有不存在等价标准 utility，或确实需要动态值、项目令牌、自定义选择器时，才使用任意值、任意属性或任意 variant；不得为了消除提示而把精确值替换成视觉近似值。
- 同一元素、同一 variant 下不得同时堆叠互相覆盖的 utility，例如 `wrap-break-word wrap-anywhere`；根据实际需求保留一种。`break-all` 控制 `word-break`，不是 `break-words` 的旧别名，不得机械替换。
- 从旧代码、设计原型或第三方组件移植样式时，必须先完成类名规范化。收尾时检查本次新增或修改的类名并处理已确认的规范化提示；不得关闭 IDE 提示来掩盖问题，也不得顺带批量改写任务范围外的文件。
- [源码护栏测试](../../test/source-guardrails.test.ts)只拦截上表与少量已确认的旧别名；发现新的已确认旧写法时加入该测试的清单，不在本文追加。测试通过不代表已覆盖全部 IDE Tailwind 提示。

## 五个稳定业务封装

| 封装 | 负责 | 页面/领域层可传入 |
| --- | --- | --- |
| `AdminHeader` | SidebarTrigger、装饰性竖分隔线、Breadcrumb 的 header variant、命令面板入口（`AdminCommandSearch`：输入框外观按钮、Kbd shortcut、⌘ K / Ctrl K）与 64px 页头高度；左右垂直居中，同画布底色，无下边框 | 无视觉参数 |
| `AdminUserMenu` | Sidebar Footer 用户入口、一级主题选择、退出登录 | 用户名、邮箱 |
| `FilterForm` / `FilterSelect` / `FilterChips` | 即时导航与回车查询、条件移除、窄屏排列与操作间距、URL 参数、可见标签、字段错误、全部项序列化、分页重置 | 筛选范围、清除链接、字段名、当前值、选项、文案、外层布局宽度 |
| `CheckboxFieldGroup` | FieldSet 语义、Checkbox/Label 关联、密度、错误位置 | legend、name、options、默认值、错误 |
| `CrudSheet` | Sheet 结构、正文 padding、action state、toast、关闭、刷新 | action、trigger、标题、描述、表单内容 |

新增页面不得复制上述内部结构。确有新模式时先证明意图不同，再决定扩展 variant 或新增业务封装。

## 上游同步流程

1. 记录目标 tag 与完整 commit SHA。
2. 只读 diff 目标组件与本地文件，先剔除五类允许差异。
3. 对其余视觉变化逐项决定：回归上游、保留并登记、或拒绝升级。
4. 保留 `globals.css` 令牌别名、Satoshi/System CJK/Mono 字体职责、Lucide、中文文案和服务端数据边界。
5. 更新本文件的上游基线、差异表和组件清单。
6. 运行验证并对受影响路径做真实浏览器检查；没有 E2E 时不得声称视觉验收完成。

## 日常维护

- 新增页面前先检查 `src/components/ui` 和五个稳定业务封装；已有正式模式不得建立临时替代。
- 同一业务组合重复出现时提炼到 `src/components/`；基础组件视觉变化进入 `src/components/ui` variant；只有颜色、字体、圆角和基础尺度进入 `globals.css`。
- 审查页签一致性时，同时检查横向互斥的表格分类筛选；不得以“这是筛选”为由用 Button 组绕开共享 Tabs。适用范围、URL／局部状态和链接激活方式见 [页签与分类切换](UI_DESIGN.md#页签与分类切换)。
- 不以“一次性页面样式”为理由绕过组件契约。页面 Tailwind 仅表达布局宽度、排列、对齐、溢出和响应式。
- 更新组件时保留五类允许差异；其他差异必须取得明确理由、登记 ID 和验证证据。

## 验证

提交前至少运行：

```bash
pnpm check
pnpm type-check
pnpm test
pnpm test:integration
pnpm build
pnpm db:check
```

仅文档变更可以按影响缩小验证；涉及管理端关键流程时，在 Playwright 基线建立后补对应 E2E。共享 UI 变更还必须检查 Light、Dark、键盘焦点、移动端/粗指针命中区和 reduced-motion。
