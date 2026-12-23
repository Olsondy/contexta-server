# ADR 0116：通过 CLI Bridge 接入只允许官方客户端的模型服务

- 状态：已接受（用户 2026-12-15 确认，2026-12-16、2026-12-23 修订）
- 日期：2026-12-15
- 工单：[#358](https://github.com/Olsondy/contexta-server/issues/358)、[#382](https://github.com/Olsondy/contexta-server/issues/382)（本机运行隔离修订）
- 关联：[ADR 0042](0042-use-proposal-conversation-model-for-content-generation.md)（确认卡选择内容生成模型）、[ADR 0059](0059-co-locate-stateless-local-tts-provider.md)（无业务状态的本地 Provider）、[ADR 0061](0061-select-one-tts-engine-per-provider-process.md)（每个 Provider 进程一个引擎）、[ADR 0063](0063-keep-model-answers-for-rejected-or-repaired-content-calls.md)（内容调用的解析与诊断记录）

## 背景

2026-12-15 起，内容生成使用的中转站模型只接受官方 Codex 客户端，直接 HTTP 调用一律返回 403 “This account only allows Codex official clients”，中转站不会放开。我们不伪造官方客户端的请求头。

临时做法在未合入的分支 `feat/codex-cli-transport` 上：全局开关 `CONTENT_GENERATION_TRANSPORT=codex-cli` 让 Worker 把每次内容生成和 Repair 调用改为在本进程内执行 `codex exec`。它验证了这条路可行，但有这些问题：

- 开关是全局的，打开后所有非 mock 的内容调用都走 CLI，HTTP 模型服务无法同时使用。
- 模型服务仍登记为 `openai-responses`。方案对话的模型列表会显示它但必然 403；连接检查按 HTTP 探测；冻结快照分不出这次是 HTTP 还是 CLI。
- 子进程继承 Worker 的全部环境变量。`read-only` 沙箱仍允许模型执行读取类命令，数据库连接串和主密钥都在它能读到的范围内。
- 服务器要用的话，只能把 CLI 装进 Web 与 Worker 共用的应用镜像（本机 `@openai/codex` 安装目录为 377MB）。

另外，订阅账号比按量 API 便宜得多：当前持有 Gemini Ultra 与 Codex Pro 两个订阅，它们只能通过官方 CLI 使用。未来半年到一年还会有同类的 Agent 内容生成项目，因此需要一个长期方案，而不是在中转站下线后删掉分支。

## 决策

### 1. 新增模型服务协议 `cli-bridge`，只用于内容生成

- `generation_provider_protocol` 增加 `cli-bridge`。模型服务的地址填 Bridge 的地址，API Key 填 Bridge 的访问令牌。
- 地址只接受本机回环或内网地址，校验规则与本地 TTS Provider（`contexta-tts-provider` 的私网地址判断）一致。
- 该协议只允许 `content_generation`。在协议层强制：不允许勾选 `scheme_chat`，不声明工具调用与流式能力。方案对话继续使用可 HTTP 调用的模型；确认卡按 ADR 0042 选择内容生成模型时可以选它。
- Worker 按每次调用冻结快照里的协议分发，HTTP 协议与 `cli-bridge` 可以同时使用。移除全局开关 `CONTENT_GENERATION_TRANSPORT`。

### 2. Bridge 是独立的 Provider 运行单元

- 新增 `services/cli-bridge/`，作为独立进程运行。它的定位与 ADR 0059 的 TTS Provider 相同：属于 Provider 的运行边界，不拆分业务领域，因此不构成微服务。
- Bridge 独立安装和构建：不进入 `pnpm build:web`、`pnpm build:worker` 的产物和应用镜像，CLI 也不写进根 `package.json` 的依赖；安装、构建和运行 Web/Worker 不需要 Go 工具链。
- Bridge 不连接业务数据库，不保存任务、Prompt 或结果；收到请求后调用本机 CLI，把结果原样返回。排队、重试、校验、Repair 和落库仍由 Worker 和现有 Service 负责。
- 一个 Bridge 进程只运行一种 CLI 引擎、一个上游账号（与 ADR 0061 一致）。要用几个账号或几种 CLI，就启动几个 Bridge 进程，各自登记为一条模型服务。
- Bridge 只监听本机或内网地址，所有业务接口都要求令牌鉴权；令牌不进入 URL。

**技术栈：Go。** Bridge 本质上是一个管理 CLI 子进程的常驻进程，选型看的是进程管理和部署，不是业务代码复用：

- 子进程管理：用标准库 `os/exec` 加 context 取消；Windows 用 Job Object、Unix 用进程组，超时或取消时可靠地终止整棵进程树。
- 部署：编译成单个静态可执行文件，可交叉编译到 Windows 与 Linux；在 Windows 上原生注册为服务（`golang.org/x/sys/windows/svc`），容器镜像只需要可执行文件和 CLI 本身。
- 资源占用更小，但不是主要理由：实测常驻的 `agy` 进程约 230MB，codex 进程约 127MB，Bridge 自身的差别在总量里不到一成。
- 接口契约：Bridge 的请求与响应由 `services/cli-bridge/` 下的一份 JSON Schema 定义，作为唯一来源。Worker 一侧照常在系统边界用 Zod 校验 Bridge 的响应，并用测试保证 Zod 定义与这份 JSON Schema 一致。
- 测试与检查用 Go 自带的 `go test`、`go vet` 和 `gofmt`，不纳入 Biome 与 Vitest。

**首批引擎：**

| 引擎 | 调用方式 | 说明 |
| --- | --- | --- |
| Codex | 优先常驻一个 `codex app-server` 进程，每次调用开一个新会话；不可用时每次调用执行一次 `codex exec` | `codex exec` 的做法已在临时分支跑通；`app-server` 是官方 IDE 插件使用的常驻协议，待验证 |
| agy | Bridge 常驻一个 `agy acp` 进程，按 Agent Client Protocol 每次调用开一个新会话 | ACP 是 agy 官方提供的客户端接入方式；走不通时退回 `agy -p --output-format json` |

**接入一个新引擎前必须验证：**

1. 优先使用官方的常驻协议（如 ACP、`codex app-server`），每次调用开一个新会话；没有时才每次调用执行一次命令。两种方式都要能非交互运行，并稳定给出最终回复。
2. 能禁止模型执行命令和读写文件：引擎支持工具权限审批的（如 ACP），Bridge 一律拒绝；否则至少以只读沙箱运行。
3. 能否替换内置系统指令；不能的话，按第 7 节使用该引擎自己的包装模板。
4. 是否报告 Token 用量；不报告记为空。
5. 怎么指定上游地址与 Key，以及怎么使用已登录的账号。
6. 会话或缓存记录写在哪里，Bridge 如何清理，避免批量生成时堆积。

### 3. 两种认证方式都由 Bridge 持有

- **API Key 模式**：上游地址和 Key 写在 Bridge 的启动配置里（Git 忽略的环境文件），Bridge 每次调用时生成临时的 CLI 配置。
- **CLI 登录模式**：Bridge 使用一个专属的 CLI 配置目录（例如 Codex 的 `CODEX_HOME`），在那里登录一次后直接使用。不复制个人日常使用的登录文件：CLI 刷新令牌时会写回登录文件，复制出来的副本会和原件互相失效。
- 首批两个引擎都用登录模式，分别使用 Codex Pro 与 Gemini Ultra 订阅。
- 服务端数据库只保存 Bridge 地址和 Bridge 令牌，不保存上游订阅凭据或登录态。为了能追溯，Bridge 在健康检查和每次响应里报告引擎、CLI 版本、认证方式和上游标识（中转站域名或账号显示名，不含密钥），Worker 把这些写入模型调用记录。

### 4. 不按环境硬编码，能否使用取决于 Bridge 是否在运行

- 不按 `APP_ENV` 拦截这个协议，沿用模型服务已有的允许环境设置。
- 一台机器能不能用，取决于那里是否运行了 Bridge 并通过连接检查。服务器暂时不部署 Bridge，这个协议在服务器上就启用不了；以后需要时单独部署 Bridge 容器，应用镜像仍不安装 CLI。

### 5. 连接检查、调用与并发

- 连接检查只确认技术可达：Bridge 可访问、CLI 可以执行、登录态或配置存在。引擎提供不计费的账号查询时一并检查（agy 使用 `agy models`）；上游是否接受实际生成请求，以第一次真实生成为准。模型列表来自 Bridge 的配置或引擎声明。CLI 不存在、未登录、上游拒绝分别返回可区分的错误码。
- 生成接口接收 `system`、`prompt`、模型、超时时间和可选的输出 JSON Schema，返回最终文本、Token 用量和第 3 节的追溯信息。
- 超时时间是端到端预算，包含在 Bridge 内排队的时间，不能超过 Worker 对这次调用的期限。Bridge 以请求本身的生命周期为准：Worker 断开或预算用完，这次调用就作废。
- 契约版本（2026-12-23 修订）：服务端用请求头 `Contexta-Bridge-Version` 声明版本，Bridge 只向声明版本 2 的调用方返回新增字段，并在所有响应中带上自己的版本。这样服务端与 Bridge 可以按任意顺序升级。不支持所选思考等级的 Bridge（含旧版）返回 HTTP 400，归入 `rejected`，不会静默忽略。
- 错误按 HTTP 状态归入现有分类：Bridge 不可达或 CLI 不可用为 `unavailable`，按第 9 节暂缓；上游限流为 `rate_limited`；上游鉴权失败，以及模型名不在 Bridge 配置中等请求错误（HTTP 400）为 `rejected`（不可重试）；超时为 `timeout`。
- 并发由 Worker 控制：`cli-bridge` 模型服务的供应商并发上限默认 1，与 Bridge 的并发数一致。Worker 现有的并发名额在满额时会等待，不记失败、不扣重试次数。Bridge 自身的上限只用于多个 Worker 共用一个 Bridge 的情况；超出时在 Bridge 内排队等待，不以“忙碌”直接报错，避免被当成上游限流而消耗重试次数。排队中的请求一旦作废（Worker 断开或超时），立即移出队列，轮不到它时也不会再启动。

### 6. CLI 子进程隔离

- Bridge 只向 CLI 传递白名单内的环境变量，包括 `PATH`、代理变量、本次调用的临时目录与 CLI 配置目录，以及 API Key 模式下的上游 Key。Codex 的 `HOME` 指向临时目录，agy 的 `HOME` 指向专用 CLI home。
- Bridge 在代码中限制文件和命令工具。Codex 禁用 Shell、网页搜索、应用、插件、Hooks 和多 Agent，并使用只读沙箱及 `never` 审批策略。agy 使用沙箱，ACP 一律拒绝权限请求，print 模式拒绝所有工具。Bridge 配置不提供放开这些限制的选项。
- **本机（2026-12-16 修订）**允许 Bridge 以操作员自己的账户运行。CLI 登录必须使用专用 CLI home，每次安装或升级 CLI 后都要通过文件访问探针，再启用该实例。macOS 上的 agy ACP 和 print 手工检查均未返回随机测试文件的内容。CLI 新版可能忽略或重命名限制参数，或者加入无需审批的工具。探针通过正常生成路径检查实际模式，要求模型尝试读取工作目录和 CLI home 之外的随机测试文件。
- **服务器（2026-12-16 修订）**必须使用独立容器或专用低权限账户。该运行环境不能读取个人目录、其他项目或项目 `.env` 文件，CLI 登录在专用 CLI home 中单独完成。
- 每次调用使用独立的临时目录作为工作目录：逐次执行模式下是子进程的工作目录；常驻进程模式下是该次会话的工作目录（协议支持按会话指定时，如 ACP 的 `session/new`），专属配置目录与 `HOME` 则属于整个常驻进程。临时目录在进程退出或会话确认关闭后再删除，避免 Windows 上文件仍被占用导致清理失败。

**取消与卡死处理：**

- 逐次执行模式：调用作废时终止整棵进程树。
- 常驻进程模式：调用作废时先发协议级取消（如 ACP 的 `session/cancel`）；几秒的宽限时间内没有结束，就终止整个常驻进程及其进程树并重新启动，避免一次卡死拖住后续所有调用。重启期间到达的请求照常排队。

### 7. Prompt 的传递方式

CLI 自带系统指令（编程助手人设），我们的 `system` 默认放不进系统位置。处理方式按引擎分别确定：

- 实现时先验证该引擎能否替换内置系统指令。能替换，就把 `system` 放在系统位置，`prompt` 作为用户输入。
- 不能替换时，使用该引擎的固定包装模板：一段说明“这是纯文本生成，不运行命令、不读写文件”的前言，然后用 `<system_policy>` 包住 `system`，用 `<task>` 包住 `prompt`，整体作为用户输入。ACP 会话预计只接受用户消息，agy 大概率走这条路。
- 包装方式按引擎带版本号（例如 `cli-prompt-wrap.codex.v1`），写入模型调用记录；以后改包装就升版本。
- 这属于真实模型的 Prompt 传递方式变更，由本 ADR 确认。Prompt 内容本身、创作卡、JSON 语法修补、`generated-content.v1` 校验、Repair 与诊断记录都不变。

### 8. 用量与计费记录

Token 用量（含思考 Token）取自 CLI 的输出，CLI 未报告时记为空。订阅账号没有按量费用，价格目录可以不配置价格；没有供应商请求 ID，首字延迟记为空，不伪造。

### 9. 管理端与方案确认的使用方式

运营不需要知道 Bridge 的存在，使用方式与 HTTP 模型服务一致：

- **接入模型供应商（[#384](https://github.com/Olsondy/contexta-server/issues/384)）**：抽屉预选当前模型供应商页签的接入方式。订阅通过供应商标志卡选择 Codex 或 Antigravity，预填供应商名称与本机服务地址，填写访问令牌后从服务提供的模型列表勾选。创建、编辑连接与连接检查均核对供应商与实际引擎。供应商选择保存在连接检查摘要中，编辑时仅提供名称、地址与令牌。订阅的能力仍按第 1 节锁定为内容生成。
- **连接检查**：仍是一次点击。成功后沿用现有“列出模型 → 勾选模型”的流程，模型清单来自 Bridge；服务上显示 Bridge 上报的引擎、CLI 版本与账号标识。
- **模型设置**：与 HTTP 模型相同。思考等级（2026-12-23 修订）：Codex 可选默认、低、中、高，由 Bridge 换算为 CLI 的推理强度参数；Codex 模型未声明可关闭思考，不提供“关闭”；agy 的等级包含在模型 ID 中，不提供此设置。保存等级时检查运行中的 Bridge 是否支持；价格可以不配置。
- **方案对话**：Composer 只列出可对话的模型，CLI 模型不出现。方案对话由 Web 端驱动多轮流式输出和我们自己的工具，CLI 自带的 Agent 循环接不上这些工具，因此对话不走 CLI。
- **方案确认**：沿用 ADR 0042 的现行规则：对话模型可用于内容生成时默认选中它，否则留空；运营可以在同一个下拉里改选任一可用的内容生成模型，CLI 模型与 HTTP 模型并列，靠名称区分。任务中心的“再次生成”同样可以改选 CLI 模型。
- **Bridge 没有运行时**：方案确认照常成功，任务排队。Worker 调用时 Bridge 不可达或 CLI 不可用，任务暂缓并稍后重试，不消耗重试次数，做法与 TTS Provider 不可达时的暂缓一致；Bridge 恢复后自动继续。

### 10. HTTP 协议的连接检查增加一次最小真实调用

只允许官方客户端的中转站，“列出模型”接口能正常返回，实际生成却返回 403，现有连接检查会误判为成功。

- HTTP 协议的连接检查在列出模型成功后，再用一个已勾选的模型发一次最小的真实调用（输出上限取最小）。返回 401 或 403 时，连接检查判为失败。
- 上游说明只允许官方客户端时，返回单独的错误码，提示改用 CLI Bridge；其他鉴权失败按 Key 无效提示。
- 连接检查失败后，该模型服务的验证状态不再是“已通过”，按现有规则不出现在可选的内容生成模型里。是否移除这条服务由运营配置时决定，系统不自动处理。
- 代价是每次检查多消耗少量 Token。只用一个模型，因为这类限制是账号级的。

## 考虑过的方案

- **Worker 内置执行 CLI**（临时分支的做法）：只在本机运行时最省事。但服务器要用时，CLI 必须装进 Web/Worker 共用镜像；子进程默认能读到 Worker 的全部密钥；多个 Worker 共用一个账号时没有统一控制并发的地方。不采用。
- **导出任务包、外部执行、再导入**：每批都要多一次人工交接，而现有流程已经是本地生成后用 `content:export/import` 同步。不采用。
- **把上游 Key 存在服务端数据库，Bridge 只做转发**：数据库要同时保存 Bridge 和上游两个地址；登录模式下没有 Key，需要放开 `encrypted_api_key` 的非空约束。凭据放在 Bridge 更简单，也与 TTS Provider 一致。不采用。
- **用 TypeScript 写 Bridge**：开发最快，能直接共用 Zod 定义，ACP 也有官方 SDK。但 Windows 上没有原生的 Job Object，只能调用 `taskkill /T` 终止进程树；作为 Windows 服务运行还要靠外部包装；交付时必须带上 Node 运行时。这些正是 Bridge 的核心职责，因此不采用。
- **用 Rust 写 Bridge**：进程管理与交付形态和 Go 相当，ACP 也有参考实现。但对几百行的胶水服务来说，编译和异步生命周期的复杂度是负担，比 Go 多不出实际收益。不采用。
- **伪造官方客户端请求头**：有被风控封号的风险。不采用。

## 后果

- 多一个运行单元。本机可在通过文件访问探针后，由操作员账户在登录时自动启动 Bridge（Windows 任务计划程序、macOS LaunchAgent、Linux systemd 用户服务）。服务器使用独立容器或专用低权限账户。专用 CLI home、探针和启动配置见 [CLI Bridge 运行手册](../../services/cli-bridge/deploy/README.md)。
- 前台命令用于开发调试，以及采用系统调度器时启动本机 Bridge。
- 数据库协议枚举增加 `cli-bridge`，按当前 migration 惯例处理。
- 现在登记为 `openai-responses` 的中转站模型服务，由一条 `cli-bridge` 模型服务取代：中转站地址和 Key 移到 Bridge 配置里。
- 冻结语义变化：上游地址、Key 和登录账号都在 Bridge 侧。Bridge 换了上游账号或中转站并重启后，服务端的模型服务版本不会变化，历史任务重试会走 Bridge 当前的上游。某次调用实际用了哪个上游，以调用记录里 Bridge 上报的引擎、CLI 版本与上游标识为准。
- 内容生成 Worker 新增“Provider 不可达时暂缓、不消耗重试次数”的处理（第 9 节）；目前内容生成没有这一机制，只有 TTS 有。
- HTTP 协议的连接检查从只列模型变为再加一次最小真实调用（第 10 节），已登记的模型服务重新检查时可能由通过变为失败。
- 同一个模型走 CLI 与走 HTTP 的输出质量是否一致尚未验证；首批生成用重复度检查和内容质量报告观察。
- 本 ADR 实施后，`feat/codex-cli-transport` 分支和全局开关退役；分支里执行 CLI 的做法（临时配置目录、脱敏、超时终止）由 Bridge 用 Go 重新实现。
- 仓库新增 Go 这门语言。`services/cli-bridge/` 不适用“业务代码使用 TypeScript”的规则，AGENTS.md 的代码硬规则和仓库地图在实施时同步修改。
- [服务端架构](../architecture/server.md)的运行单元一节和[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)的 Provider 护栏，在实施时同步更新。
