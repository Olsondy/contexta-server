# Edition Loom 管理端 UI 规范

> 状态：已采纳
> 更新日期：2026-10-15
> 范围：`/dashboard`、`src/components/` 与 `src/components/ui/`

## 阅读顺序

1. [`src/styles/globals.css`](../../src/styles/globals.css)：颜色、字体、圆角和基础尺度的唯一事实源。
2. [`src/components/ui/`](../../src/components/ui)：基础组件的视觉契约与正式 variant。
3. [UI_DESIGN.md](UI_DESIGN.md)：管理端页面、状态、密度和稳定业务模式。
4. [ENGINEERING_RULES.md](ENGINEERING_RULES.md)：上游冻结、允许差异、页面边界、差异登记和验收。

根目录 [`DESIGN.md`](../../DESIGN.md) 是供设计工具和 AI 消费的派生镜像，不参与上述权威层级。发生冲突时必须修正派生镜像，不能反向覆盖事实源。

## 唯一权威层级

| 层级 | 唯一职责 | 禁止承担 |
| --- | --- | --- |
| `src/styles/globals.css` | 颜色、字体、圆角、基础尺度、主题别名 | 页面模式、业务状态、组件专属变体 |
| `src/components/ui` | 基础组件高度、字号、圆角、边框、状态和正式 variant | 业务数据、Server Action、页面级 URL 语义 |
| `docs/design/` | 上游治理、页面组合、业务封装、差异登记、验收 | 重复定义令牌值或覆盖组件源码契约 |

同一事实只能有一个所有者。文档可以引用事实源，不得复制出第二套可独立修改的值。

## 稳定业务封装

页面与领域表单必须优先使用以下五个封装，不再自行拼装相同模式：

- `AdminHeader`：侧边栏触发器 + 管理端面包屑 + 命令面板入口；与画布同底色，无下边框。
- `AdminUserMenu`：Sidebar 底部用户入口、主题选择和退出登录。
- `FilterForm` / `FilterSelect` / `FilterChips`：即时筛选、回车搜索与条件移除、URL 参数、字段标签与错误、全部项序列化、分页重置和 Select 完整组合。
- `CheckboxFieldGroup`：多选字段的 fieldset、legend、标签关联、密度和错误位置。
- `CrudSheet`：CRUD Sheet 的标题、描述、独立滚动正文与固定底栏、成功关闭、toast 和刷新；表单使用 `SheetForm`，详情复用 `SheetBody` / `SheetActions`，顺序见 [UI_DESIGN.md](UI_DESIGN.md#操作顺序与固定抽屉底栏)。

新增或修改规范只写入本入口、`UI_DESIGN.md` 或 `ENGINEERING_RULES.md`。

## 设计原型

原型存放在私有仓库 contexta-resources 的 `assets/server/prototypes/`，仅供设计探索和历史参考，不代表正式功能，不放回本仓库；原型不得存放密钥或内部业务数据。

原型按管理端区域分目录，目录、状态与关联记录见[原型索引](https://github.com/Olsondy/contexta-resources/blob/main/assets/server/prototypes/README.md)；正式页面规范仍以 [UI_DESIGN.md](UI_DESIGN.md) 为准。已删除的旧原型可从 Git 历史追溯，已接受的决策仍以对应 ADR 为准。

## 内容方案对话视觉来源

内容方案对话按 [ADR 0011](../decisions/0011-adopt-ai-sdk-runtime-and-aicss-visual-language.md) 以 AICSS 提交 `4556a918fd8c9358d42d2b24a3866301b8ea10a2` 为固定视觉参考，选择性移植 MIT 源码并改造成 Contexta 内部业务组件。AICSS 不改变本规范的权威层级：颜色、字体、圆角和基础尺度仍由 `globals.css` 管理，通用交互原语仍复用本地 Base UI 组件。

只采纳其简洁、聚焦的对话内信息层级、细边界、紧凑 Proposal/Task 组合和克制状态动效；不直接安装 `@aicss/react`，不运行其 CLI，不使用 Pro Token，也不保留自动批准、演示定时器、硬编码模型/Skills、附件、Prompt Enhance、Inter 字体、过小正文、静止投影或隐藏推理展示。AI Elements 只可用于理解 AI SDK 状态映射，不建立第二套视觉系统。
