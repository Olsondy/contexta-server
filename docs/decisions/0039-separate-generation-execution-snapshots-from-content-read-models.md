# ADR 0039：分离内容生成执行快照与 Revision 读取模型

- 状态：已接受
- 日期：2026-09-15

## 背景

ADR 0023 决定让 Worker 只消费任务创建时冻结的执行输入，以避免排队、并发、配置停用或后续配置更新改变已确认 Batch 的实际执行条件。当前 `generation-input.v1` 因而同时保存当前词条、Approved Scheme、Selection、批次说明、渲染 Prompt、Provider/模型和执行限制，并通过 hash 形成可审计的 Run 输入。

现有实现随后把同一个快照扩展为普通管理端展示和 Revision 重建的必需输入。词条详情、内容读取、审核、Release 与 TTS 会间接解析完整的最新 Generation Input Schema；当历史快照缺少后来成为必填的字段时，即使对应 Revision 和内容模块仍然完整，页面和后续内容流程也可能失败。这把“是否还能按原条件执行任务”和“是否还能读取已经生成的内容”错误地绑定在一起。

同时，`generation-input.v1` 的版本含义容易与 Agent 配置版本混淆。运营人员修改 Prompt、模型、内容规则或 TTS 规则会产生新的不可变配置、Approved Scheme 和输入 hash，但不应因此自动改变执行协议版本；只有执行输入的结构或既有字段语义发生不兼容变化时，才需要新的 `generation-input.vN`。

## 决策

### 1. Execution Snapshot 是内部执行协议

Content Generation Execution Snapshot 是 Web 任务生产者与 Worker 之间按 Generation Run 持久化的不可变内部协议。它只服务于：

- 创建 Run 时冻结并校验实际执行输入；
- Worker 领取、恢复和执行尚未完成的 Run；
- Provider Adapter 构造实际请求；
- 对同一冻结条件执行明确的 Retry；
- 管理员进行执行诊断和历史审计。

它不是数据库表的一一映射、Word Revision 的内容载体、管理端通用 DTO、Client API DTO 或 Release Content Snapshot。普通内容读取不得以完整 Execution Snapshot 能否通过当前解析器作为前置条件。

### 2. Revision 必须独立可读

已经物化的 Word Revision 以自身身份、内容模块、内容 hash、生成 metadata 及其明确关联的不可变业务事实作为展示、编辑、Review Readiness、TTS 和 Release 输入。读取这些内容不得重新构造包含完整 Generation Input 的旧式内容包，也不得因原始执行快照缺少当前字段而隐藏或否定 Revision。

Revision 可以保留 `generationRunId`、`inputHash`、Provider Call ID 或 Approved Scheme 引用用于追溯，但这些关联只提供 provenance；执行技术记录不可成为读取内容值的唯一来源。Revision 后续所需的内容一致性和交付要求必须来自 Revision 自身内容、稳定关系或专门冻结的内容事实，而不是隐式依赖完整 LLM 执行输入。

若一个已完成 Run 的快照损坏或当前代码已不支持其协议版本：

- 已保存的 Revision 仍可展示、审核和发布，只要 Revision 自身校验通过；
- 对该快照的技术详情可以显示部分信息或“无法解析”；
- 需要完整旧输入的恢复或原条件 Retry 必须拒绝，不得补造历史事实；
- 按当前方案重新生成应创建新的 Run，并使用当前受支持的执行协议。

### 3. Batch 与 Run 分层冻结和展示

Generation Batch 通过 Approved Scheme、Selection Snapshot、Batch Brief、显式模型选择及各自 hash 表达一批任务共享的冻结事实。每个 Generation Run 再把共享事实与当前目标词条、合法来源和本次执行参数解析为自己的 Execution Snapshot；同一 Batch 的各个 Run 不要求拥有相同 `inputHash`，但其共享事实必须与 Batch 记录一致。

管理端在现有任务中心内提供两级只读追溯，不新增独立工作台：

- Batch 详情展示共享冻结配置，包括 Approved Scheme、Selection、Brief、Agent/Prompt 版本、Provider/模型及执行策略；
- Run 诊断展示当前词条的输入协议版本、`inputHash`、来源、Retry 关系、实际参数、Prompt hash 和 Provider Call；
- Word Revision 页面只展示与审核内容，并提供到对应 Batch/Run 的追溯入口，不默认嵌入完整原始快照；
- 完整原始 JSON 如需提供，只允许拥有生成配置读取权限的管理员按需查看，且不得包含凭证、密钥、供应商原始敏感正文或隐藏推理。

快照详情解析失败只能影响该技术详情，不得让 Batch 列表、Run 状态、Revision 内容或其他无关记录整体不可读。

### 4. 明确执行协议版本语义

`generation-input.vN` 只标识执行输入的数据结构和字段语义。具体配置实例分别通过不可变版本 ID、Approved Scheme/hash、模型版本、Prompt hash 与 `inputHash` 追踪。

- 修改现有 Prompt 正文、模型选择、temperature、学习方向取值或 TTS 配置值，不自动升级 `generation-input.vN`；
- 新增、删除、重命名字段，改变字段类型、必填性或既有含义，只要旧消费者不能正确解释新输入，就创建新的协议版本；
- 当前使用严格对象解析，因此即使新增 optional 字段，只要旧 Worker 可能读取新输入，也必须按不兼容变更处理，除非部署协议和自动化验证已经证明前后兼容；
- 每个已持久化版本保留独立 Schema，并通过 `schemaVersion` 分发解析；禁止根据某个字段是否存在猜测历史版本；
- 数据库约束和 Worker 部署必须允许已登记版本在过渡期并存，版本收缩使用 expand/contract，不原地重写历史 Run。

### 5. 业务关系不得藏在 JSON 查询中

Retry 来源、原始 Batch 归属及其他需要筛选、关联或权限判断的稳定关系必须由正式关系字段表达。JSON Snapshot 可以重复保存这些值用于完整性校验，但普通查询不得通过 JSON 路径恢复核心关系，也不得把 TypeScript 的 JSONB `$type` 标注视为数据库级运行时校验。

## 对既有决策的影响

- 保留 ADR 0023 关于冻结执行输入、受控 Worker、配置更新不影响既有 Run、精确 Retry 和调用审计的决定；收窄 Execution Snapshot 的消费者边界。
- 保留 ADR 0002/0016 的 Revision、Job 与 Release 生命周期；进一步明确 Revision 内容与生成执行证据相互关联但独立可读。
- 保留 ADR 0034/0038 中 TTS 规则随内容方案冻结的产品语义；实现必须通过 Approved Scheme、Revision 关系或专门内容事实取得规则，不再要求解析完整 LLM Execution Snapshot。
- 当前历史快照兼容补丁和 Revision 读取耦合只是待替换实现，不构成长期兼容策略。

## 后果

- Worker 和原条件 Retry 继续获得严格、可验证、可追溯的冻结输入，不重新引入停机同步配置或读取当前配置的时间窗口。
- 普通内容页面和发布流程不再因执行协议演进而失效，历史 Revision 的可读性由自身内容契约决定。
- 需要新增稳定的 Revision 内容读取 DTO，并将 Batch/Run 快照详情放入任务中心；现有从快照恢复 Retry/Batch 关系的 JSON 查询需要迁移为关系字段。
- 后续 Execution Snapshot 结构变更需要显式版本注册、数据库 expand/contract 和跨 Web/Worker 版本验证，不能继续原地扩充同一个严格 Schema。
