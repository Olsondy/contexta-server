# Product

## Platform

web

## Users

MVP 管理端使用者是内部内容运营团队：教研老师与审核员。当前为小团队，成员可能一人承担多个角色；系统仍通过 `editor / publisher / admin` 三角色强制权限边界。管理端不向普通学习者开放。

客户端用户属于外部上下文，其学习闭环与产品定位记录在 `contexta-client` 的 PRODUCT.md：以单词及其语境题目训练为核心，支持多种训练方向。Client 定位不反向定义服务端助手的产品定位。

## Product Purpose

`contexta-server` 当前承载一个面向内部内容生产的垂直领域助手。核心能力是单个内容运营 Agent：在受控能力范围内查询业务事实、澄清要求、收集确认事实并形成可执行方案；独立 Worker 负责执行已经确认并冻结的生成任务。内部管理端继续承担内容检查、审核和发布，PostgreSQL 是唯一业务事实源，版本化 REST API 向当前 Client 交付已发布内容。

现阶段唯一接入的业务领域是单词练习内容。Agent 平台内核与 Domain Agent Package 分离，使具体词汇 Recipe、Schema、校验和生命周期可以在明确设计与验收后被替换或扩展为其他内容生成领域。这项可扩展性是产品与架构边界，不表示当前已经交付任意 Schema、任意 Workflow、动态代码、外部多租户或通用 Agent 平台。

`Edition Loom` 是独立服务端产品名称，品牌描述为 `Content Operations Studio`。`contexta-server` 继续是仓库、package 和部署单元的工程标识；两者不相互替换。

## Confirmed Server Product Baseline

1. **服务端职责（F1）。** Server 同时承载正式 Client REST API、内部管理端、独立 Worker 和 PostgreSQL 业务事实；页面、API 与 Worker 复用同一领域规则。
2. **管理端用户（F2）。** MVP 只面向内部内容运营人员，使用 `editor / publisher / admin` 三类权限，不向学习者开放。
3. **内容主流程（F3）。** 基础词条 → 离线生成候选 → Draft Revision → 人工审核 → Approved Revision → Release → Client 读取。
4. **Client 模型边界（F4）。** 小程序、H5 和正式 Client API 不触发模型，只读取人工审核并发布的固定内容。
5. **Revision 语义（F5）。** Revision 走 `draft → in_review → approved`；`approved` 不是发布，修改 approved 内容必须创建新 Revision。
6. **Wordbook 语义（F6）。** Wordbook 是学习组织和发布集合，固定一个学习用途与一个内容主题；同一基础词条可进入多本词本，同用途、同主题的词本共享内容。它不绑定单个方案，也不使用 Generation Track。
7. **学习用途与内容语境（F7）。** 基础词条和来源不带考试标签；雅思、托福、日常英语等名称在运营人员确认为学习用途时才组织词本，题目发生的场景属于内容语境，持久组织为来源下具有稳定身份的内容主题，由词本与内容共同引用，不把场景名称误建为用途。基础 Word 全局唯一且不绑定来源；内容按 Word／用途／确切主题形成独立 Revision，词本只采用相同用途和主题的已批准版本。方案可确认多个用途，同用途多个主题分开形成方案；详见 ADR 0051 及 ADR 0091。当前内置领域仍是单词练习内容，平台尚未交付非单词内容域、外部多租户 SaaS 或任意 Agent 平台。
8. **Release 粒度（F8）。** Release 属于一个 Wordbook；每个 `(environment, wordbook)` 同时最多一个 Active Release。Release 可以只包含当前已准备并通过发布检查的成员子集，计划成员不自动公开。

具体理由与对旧决策的纠偏见 [ADR 0016](docs/decisions/0016-confirm-server-product-and-wordbook-release-boundaries.md)。其中针对特定 Client 市场的历史描述只作为外部上下文，不再定义服务端助手的产品定位。F1–F8 未覆盖的内容结构、方案编辑、批次、审核、正式 API 和媒体细节由后续已接受 ADR、当前代码与路线图分别维护，不从本基线反向推导。

## Confirmed Agent Operating Model

当前只提供一个面向运营人员的内容运营 Agent 根和 `content_operations` 工作模式。它通过 Chat 查询业务事实、澄清缺失项、收集确认事实并形成等待人工批准的 Scheme Proposal。内容生成 Worker 是受约束的后台执行组件，不是第二个对话助手或独立产品角色；它使用已批准 Scheme、冻结 Prompt 和由形成该方案的最后一轮模型对话确定并校验的模型生成 Draft Revision。

方案模型来源遵循 [ADR 0042](docs/decisions/0042-use-proposal-conversation-model-for-content-generation.md)：人工确认时复核历史 Turn 与内容生成可用性，再冻结独立执行快照。Worker 不读取 Chat 历史重新解释方案，也不查询中央默认模型。当前单词练习通过 `vocabulary-training.v1` Recipe 接入；未来内容领域通过新的或替换后的 Domain Agent Package 接入同一平台内核。其他职责边界见 [ADR 0017](docs/decisions/0017-separate-scheme-design-assistance-from-content-generation-execution.md)和 [ADR 0022](docs/decisions/0022-evolve-to-capability-driven-content-operations-agent.md)。

## Positioning

当前产品不是通用 CMS，也不只是某个 Client 的配套后台，而是内容生命周期严格分层的垂直领域助手：Agent 负责受控理解、查询、澄清和提案；确定性服务与 Worker 负责执行；人工负责审核与发布；审计与历史记录只追加。

长期产品方向是：**为企业生成、审核、版本化并发布可执行业务内容的垂直助手。** 这里的“可执行业务内容”强调内容会进入真实业务流程，因此需要明确来源、人工审核、不可变版本、受控发布、使用追溯和必要时的回滚或吊销。这一方向用于指导可复用能力的边界，不表示当前已经确定目标行业、独立产品名称、商业模式或多租户 SaaS 方案。

当前 MVP 只支持单词练习内容域。Revision 走 `draft → in_review → approved` 且 approved 只表示文本冻结；Release 是按 Wordbook 组织的不可变快照，激活与回滚只切换指针不覆盖内容。长期可以扩展为其他内容生成领域，但新的内容类型、Schema、Workflow、Agent 能力和交付格式必须分别设计和验收，不能把未来方向伪装成当前能力。

## Operating Context

- 日常工作流：导入或创建基础词条 → 触发离线 Content Generation Agent 生成候选 → 人工审核候选 → 激活 Release 供客户端读取。没有文档未覆盖的额外环节（无批量导入历史词库、无错题回收、无定时发布）。
- 管理端在桌面浏览器使用；Client API 与外部协议使用 Route Handler；Worker 与 Web 同仓但独立构建运行，任务基于 PostgreSQL 表。
- 生产数据与 API 只部署在中国大陆境内（ADR 0008）；数据库按 migrator / app / reader 最小权限角色分离。
- 公开注册关闭；管理员访问与账号管理遵守 [ADR 0006](docs/decisions/0006-adopt-better-auth-for-admin-access.md)。
- 文档与界面使用中文，代码标识符与 Git 提交信息使用英文。

## Capabilities and Constraints

本节记录内部产品边界，不是界面文案素材。实现完成度与验收证据只从[阶段路线图](docs/roadmap/README.md)和代码判断；不得把阶段说明、未上线清单或技术限制直接渲染为常驻界面文案。能力不可用时应隐藏或禁用对应入口；只有当前操作确实受阻时，才说明原因和可行的下一步。

- 公开内容必须合法可追溯且为原创内容，不得复制、抓取、复刻或宣称拥有未经授权的第三方官方内容、评价标准或机构背书。
- Revision 状态机固定为 `draft → in_review → approved`，退回从 `in_review` 回 `draft`；`approved` 只表示人工审核通过与文本冻结，不表示客户端可读取。
- Job 状态机固定为 `pending → running → succeeded / failed / cancelled`；重试有上限与退避。
- Release 状态机固定为 `draft → active → inactive`；每个 `(environment, wordbook)` 同一时间最多一个 Active Release；可以发布已准备成员子集，已激活成员不可变，回滚通过重新激活该 Wordbook 的历史 Release。
- Agent 只能创建 Draft Revision，禁止审核、发布、修改历史版本或激活 Release。
- 当前发布与验收聚焦微信小程序，H5 正式入口暂缓；服务端禁止匿名账户流程。微信手机号绑定/换绑保持可选：手机号未被占用时绑定到当前微信账户，未来 H5 短信登录必须复用该既有账户；手机号已属于另一活动账户时拒绝绑定，不转移手机号、不合并账户，也不迁移学习或当前及未来的资产数据。既有 QQ OAuth 不是当前上线目标，详细规则见 ADR 0033。
- 当前不引入 Redis、微服务、GraphQL、tRPC、向量数据库、RAG、用户 PDF、Tauri/Rust 或自建模型。付费只使用微信官方虚拟支付，范围按 [ADR 0104](docs/decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md)，不接入其他支付方式。

## Brand Commitments

- 当前 Client 用户可见品牌为 `Contexta`，中文产品名为“语境自修”，完整品牌规则记录在客户端 PRODUCT.md。
- 独立服务端产品名称为 `Edition Loom`，品牌描述为 `Content Operations Studio`；它面向内容生成、人工审核、版本化与发布的运营工作。
- 服务端工程标识继续使用 `contexta-server`；数据库、角色与运行标识使用 `contexta-*`，管理端 Better Auth 的可见应用名使用 `Edition Loom`，Cookie 前缀继续使用 `contexta-admin`。品牌变更不重命名仓库、package、数据库或部署标识。
- 管理端正式定位为中性、专业的“Edition Loom 内容运营界面”；采用 Zinc 冷灰黑白 Light / Dark 基线、低面积暖橙强调色，Satoshi 负责拉丁 UI 与英文内容，中文回退现代系统字体。品牌标志使用 C2 内容收纳盒图形；颜色只按 canvas / surface / ink / accent / danger / success 功能角色解释，正式规则见服务端 `docs/design/README.md`。Client 视觉规范独立维护，Admin 不复用其界面隐喻。

## Evidence on Hand

- 仓库内规范与决策：AGENTS.md、README、docs/architecture、docs/decisions 与 docs/roadmap。
- 客户端产品与身份证据：`../contexta-client/PRODUCT.md`、`../contexta-client/docs/product/mvp-scope.md` 和客户端已接受 ADR。
- 当前没有可作为生产证明的真实题库接入、Agent 输出质量评估、用户研究或运营数据；该事实限制产品宣称，不作为常驻界面说明。

## Product Principles

1. **服务端是唯一事实源。** 客户端、管理端与 Worker 复用同一领域服务与数据库；管理端不通过内部 HTTP 调用自己的 `/api/v1`。
2. **生成与发布分离。** Agent 只产出 Draft Revision；批准、激活与回滚由具备权限的人完成，不可被程序代行。
3. **历史不可篡改。** Revision、Release 与审计记录只追加不覆盖；回滚是重新激活历史快照。
4. **最小权限与境内单源。** 数据库账号按职责拆分；业务数据与 API 只部署在中国大陆境内。
5. **契约诚实。** OpenAPI 冻结前不把占位 Route 描述成正式契约；未完成能力不得暗示已经上线。

## Accessibility & Inclusion

- 管理端正文至少 16px、交互目标至少 44×44px、必须有可见焦点与非颜色状态线索，并支持 `prefers-reduced-motion`；动态中文使用可靠系统字体栈。
- 当前未确认额外的产品专属无障碍标准或辅助技术目标。
