# contexta-server Agent Instructions

## Project Overview
<!-- section:project intro -->
`contexta-server` 承载面向内部内容生产的垂直领域助手：当前唯一业务领域是单词练习内容，核心是一个内容运营 Agent，后台 Worker 执行已确认并冻结的生成任务。它面向 `contexta-client` 提供版本化 REST API，同时承载内部管理端（`/dashboard`）、共享领域服务、PostgreSQL 数据和独立 Worker。Agent 平台内核与内容领域分离，但 MVP 不是外部多租户 SaaS、任意 Schema/Workflow 或通用 Agent 平台。父目录只是工作区容器，**绝对禁止**向父目录写入源码、包元数据、构建产物或 Git 历史。

产品与范围硬边界（产品基线见 `PRODUCT.md` 与 ADR 0016）：

- 内容按“基础词条 → Agent Draft → 人工审核 → Wordbook Release → Client”流转。运营确认内容方案后才离线生成；Agent 只产出 Draft Revision，不能批准内容、激活 Release 或修改历史版本。
- Client（小程序、H5、正式 Client API）不触发任何模型调用，不提供 Prompt、实时生成或运行时 Agent 解释，只读取人工审核并随 Release 冻结的内容。
- Wordbook 是学习组织和发布集合，不绑定方案或 Generation Track；学习方向不构成生成合法性；每个 `(environment, wordbook)` 最多一个 Active Release，可只发布已准备成员子集。
- 学习必须登录微信正式账户，服务端**绝对禁止**匿名账户流程或把设备 ID 当授权身份。当前发布聚焦微信小程序；H5 入口暂缓，QQ OAuth 只是未完成真实 Provider 验收的历史能力。手机号绑定可选，已属于其他活动账户时拒绝，不转移、不合并（ADR 0033）。
- 公开内容只用合法可追溯的基础数据和原创内容，不复制、抓取或宣称拥有未经授权的第三方官方内容、评价标准或机构背书。
- 付费只用微信官方虚拟支付（[ADR 0104](docs/decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md)）。不引入微服务、向量数据库、RAG、用户 PDF、Tauri/Rust 或自建模型（依赖层面的排除由护栏测试检查）。
- 工程标识固定为 `contexta-server`；Client 品牌为 `Contexta｜语境自修`；服务端产品名 `Edition Loom`，描述 `Content Operations Studio`。
- 真实模型语言质量、真实微信/QQ Provider 联调、Client 跨仓联调、端到端验收、生产发布和媒体能力未完成时，**不得**暗示已上线；阶段完成度只在[路线图](docs/roadmap/README.md)维护。

## Working Rules

- 修改前读取目标文件、相邻模块、相关测试和对应文档；可运行代码与已接受 ADR 共同定义当前基线，冲突时显式说明，不静默改写决策。既有用户可见文案不构成文案范式。
- 保留用户已有改动，**禁止**回滚、覆盖或格式化当前任务之外的文件。
- 分支工作放在项目根 `.worktree/<完整分支名>` 的 worktree 中；分支前缀用 `feat/`、`fix/`、`refactor/`、`docs/`、`chore/`、`ci/`、`test/`、`perf/`，`codex/` 只在用户明确指定时使用。新 worktree 需要 `pnpm install` 并链接 Git 忽略的 `.env`、`.env.test.local` 与 `.local/database.env`。
- Agent 实现、协议版本与调用流程只在[内容生命周期与 Agent 边界](docs/architecture/content-lifecycle-and-agent.md)维护，不根据历史实现记录恢复已移除的流程。真实 LLM Agent 的 Prompt、工具、模型或编排框架变更必须先提交详细设计并获得确认。
- 优先沿用现有模块、响应形状、环境配置、设计令牌和脚本，不为局部需求平行创建第二套抽象。新增运行时资源上传必须声明存储用途并接入统一存储路由（[ADR 0087](docs/decisions/0087-route-shared-reference-audio-separately-from-local-content.md)）。
- `.next`、Drizzle migration metadata、`docs/api/openapi.v1.json` 和构建产物只能由对应工具生成。
- 能从仓库和 Client ADR 查证的先查证；只有会改变产品、数据、发布或安全语义的不确定项才问用户。
- 不虚构测试结果、迁移、Provider 响应、内容质量或生产能力；未实现的能力不得伪造模块或描述为已上线。
- 默认不启动任何浏览器自动化（含 ego-lite `ego-browser` 与 Codex 自带浏览器），只有用户明确要求时才调用。
- 复杂说明使用中文；代码标识符与 Git 内容使用英文。

## Before You Start

按任务主题查[任务阅读地图](docs/agents/reading-map.md)，读完对应文档与 ADR 再动手。最常用的入口：

- 领域术语 → [CONTEXT.md](CONTEXT.md)；产品基线 → [PRODUCT.md](PRODUCT.md)
- 架构、运行单元、依赖方向与路由职责 → [server.md](docs/architecture/server.md)
- 内容、Revision、Job、Release 与 Agent → [内容生命周期与 Agent 边界](docs/architecture/content-lifecycle-and-agent.md)
- 数据库表 → [database-tables.md](docs/architecture/database-tables.md)；部署与 migration → [deployment.md](docs/architecture/deployment.md)
- 管理端 UI → [管理端 UI 规范](docs/design/README.md)

## Development and Verification

- 命令以 `package.json` scripts 为准；数据库与管理员初始化见 [`scripts/db/README.md`](scripts/db/README.md)。本地开发固定 `http://127.0.0.1:3100`（不用 `localhost`，避免复用其他项目的 Service Worker），管理端 `/dashboard`，登录 `/login`；Web（`pnpm dev`）与 Worker（`pnpm dev:worker`）分终端运行。
- 集成测试只连接 `pnpm db:bootstrap:test` 创建的 `contexta_test`，**不得**写入开发库 `contexta`。部分单元测试调用 Python 3 标准库脚本，需 `python3`（Windows 为 `python`）在 PATH。
- CI（[check.yml](.github/workflows/check.yml)）在每个 PR 上跑 Biome、类型检查、单元测试、真实 PostgreSQL 集成测试、`api:check`、`db:check`、素材校验、完整构建和 gitleaks 密钥扫描（规则与已核实的占位值白名单见 [.gitleaks.toml](.gitleaks.toml)）；[源码护栏测试](test/source-guardrails.test.ts)和 Biome 规则覆盖分层、依赖与 UI 约束，失败信息写明改法。commit message 与提交身份（作者和提交者不得是 AI 工具）由 `commit-msg` 钩子和 CI 共同检查。
- 本地只跑与本次改动相称的最小检查，全套交给 CI；同一版本通过后，只有新改动、新失败或未解决的疑点才重跑：

| 本次变更 | 本地验证 |
| --- | --- |
| 仅文档、注释、Agent 规则 | 核对链接与规则一致性，`git diff --check -- <文件>` |
| 格式、静态文案、样式类 | `pnpm exec biome check <文件...>`；纯视觉效果由用户手动确认 |
| 类型、签名、导出或组件属性 | 定向 Biome + `pnpm type-check` |
| 业务规则、状态流转、缺陷修复、行为重构 | 再加受影响模块与直接调用方的 `pnpm exec vitest run <测试...>`；存在实际行为风险而无测试时补有意义的回归测试，不写复述实现的测试 |
| 查询、Repository、事务 | 再加相关集成测试 `pnpm exec vitest run --config vitest.integration.config.ts <测试...>` |
| Schema／migration | `pnpm db:generate` 生成（不制造空 migration）+ `pnpm db:check` + 在测试库验证真实迁移 |
| Client API 契约 | 相关协议测试 + `pnpm api:check`；契约变化用 `pnpm api:compat <baseline-openapi.json>` 查兼容性 |
| 构建配置、依赖、运行时入口、部署脚本 | 受影响构建（`build:web`／`build:worker`／`build:ops`） |
| 伙伴／勋章素材 | `pnpm buddy-assets:check`／`pnpm badge-assets:check` |

- 不对无关文件运行自动格式化或全仓 `pnpm check:write`。收尾说明实际执行的命令与结果和未验证的风险；失败时先判断是否本次引入，既有失败单独说明。

## Hard Rules

工具检查不到、违反后造成实际损害的约束。领域文档中的完整约束与本节同等效力。

### Code

- 业务代码使用 TypeScript；独立 Provider 可使用 `services/tts-provider/` 的 Python 与 `services/cli-bridge/` 的 Go。两个 Provider 均不得访问业务数据库。Web/Worker 的安装、构建和启动不得依赖 CUDA、Python、模型权重、Go 或模型 CLI。
- 不通过批量禁用规则、扩散 `biome-ignore` 或放宽 strict 掩盖问题。
- 默认 Server Components；首屏数据不在 Client Component `useEffect` 中拉取。Server Action 与 Route Handler 只做身份、协议和事务入口，业务规则在 module service。页面和组件不依赖数据库行结构，DTO 与领域模型通过明确 mapping 隔离；敏感模块使用 `server-only`。
- 发布、回滚、权限和审核批准不得乐观更新（[server.md §6](docs/architecture/server.md#6-管理端状态分层)）。
- 历史设计原型、`docs/comet/` 与 `.scratch/` 已归档到私有仓库 [contexta-resources](https://github.com/Olsondy/contexta-resources)，不作现行依据；新原型放在 `contexta-resources/assets/server/prototypes/`，不放回本仓库。动手前先读该仓库根目录 `AGENTS.md` 的“管理端原型”：同步并核对正式版的令牌与组件，不以旧原型为样式依据。

### Data, API and Auth

- PostgreSQL 是唯一数据库；字段 `snake_case`，TS/JSON `camelCase`；时间 UTC，主键由服务端生成。Schema 变更只走版本化 migration，生产**绝对禁止** `drizzle push`，migration 不在应用启动时执行，结构演进用 expand/contract（[deployment.md](docs/architecture/deployment.md)）。
- 历史 attempt、Revision、Release 和审计记录不得原地覆盖或物理删除，归档用可用性字段。数据库账户和事务遵守最小权限；Route Handler 不拼接裸 SQL 实现业务规则。
- Client API 输入输出 Zod 校验，错误形状、幂等与契约见 [server.md §5](docs/architecture/server.md#5-api-基线) 与 `docs/api/`。
- 平台 code、access/refresh credential、Cookie、完整手机号和供应商密钥不得进入 Contexta 自有 URL、普通日志、埋点或可复制错误；微信/QQ 官方 endpoint 强制要求的查询参数必须从应用和反向代理日志中脱敏。
- 权限在 Service 层再次验证，不只隐藏按钮；管理端 Cookie 不扩大到不必要的父域。

### Content, Release and Agent

- 状态机与冻结语义见[内容生命周期](docs/architecture/content-lifecycle-and-agent.md)：`approved` 只表示人工审核通过和文本冻结，不表示 Client 可读；已激活 Release 成员不可变，修正内容创建新 Revision 与新 Release，回滚是重新激活历史 Release。
- 发布、回滚、批量批准、任务重试和权限变更必须写审计日志。
- Agent **绝对禁止**审核、发布、激活 Release、修改正确答案历史或执行任意 SQL；输出必须通过版本化 Zod Schema。Agent 结构（Intent、工具白名单、Fact、Schema、Workflow）只在代码 Recipe Definition 中声明，数据库和管理端只编辑文案。
- LLM、TTS、对象存储、微信和 QQ 通过 Provider interface 隔离；真实服务未验收前使用明确标识的 mock。完整护栏见[内容生命周期 §6](docs/architecture/content-lifecycle-and-agent.md#6-agent-与-provider-护栏)。

### Admin UI

- 遵守[管理端 UI 规范](docs/design/README.md)与[界面文案规则](docs/design/UI_DESIGN.md#界面文案)：界面只保留完成当前操作所需的信息，不渲染阶段状态、内部组件或技术说明。

## Documentation Ownership

每类信息只在一处维护，其他地方链接；新增文档前先确认现有文档是否已承担该职责。

| 信息 | 位置 |
| --- | --- |
| 项目简介、快速开始 | `README.md`（不列文档目录、ADR 清单或开发约束） |
| 跨任务通用、工具检查不到的约束 | 本文 |
| 可机械检查的规则 | Biome 配置、[源码护栏测试](test/source-guardrails.test.ts)、git 钩子与 CI |
| 主题 → 必读文档 | [reading-map.md](docs/agents/reading-map.md) |
| 运行单元、目录、依赖方向、路由职责、API 基线 | [server.md](docs/architecture/server.md) |
| 数据库表 | [database-tables.md](docs/architecture/database-tables.md) |
| 内容生命周期、Agent 流程与护栏 | [content-lifecycle-and-agent.md](docs/architecture/content-lifecycle-and-agent.md) |
| 音频归属、生成、导入导出、播放与语音服务 | [speech-audio.md](docs/architecture/speech-audio.md) |
| 管理端页面、视觉与组件 | [docs/design/](docs/design/README.md) |
| API 路径、DTO、错误码、鉴权、幂等、OpenAPI | `docs/api/`，并同步 Client 侧协议边界 |
| 全局视觉令牌、字体 | `src/styles/globals.css` 与 [server.md §7](docs/architecture/server.md#7-样式与可访问性) |
| 阶段进度、验收证据、部署状态 | [docs/roadmap/](docs/roadmap/README.md) |
| 影响面广、难以逆转的决策 | `docs/decisions/` 连续编号 ADR |

本文不追加功能说明、页面或 ADR 状态；新 ADR 只在阅读地图对应主题下加链接。能写成检查的规则写成检查，不写成文字。

## Agent skills

### Issue tracker

New specs and tickets are tracked in this repository's GitHub Issues, with parent/sub-issue and blocking relationships; do not create local ticket directories. Historical `.scratch/` records are archived in [contexta-resources `archive/server/scratch/`](https://github.com/Olsondy/contexta-resources/tree/main/archive/server/scratch). See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default five-role triage vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repository using `CONTEXT.md` and ADRs under `docs/decisions/`. See `docs/agents/domain.md`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
