# ADR 0024：持久化内容运营助手的脱敏对话轨迹

- 状态：已接受
- 日期：2026-09-06

## 背景

内容运营助手原先从 Message、公开 Tool Activity、业务结果和 Provider Call 元数据临时重建“处理记录”。这些事实可以解释最终发生了什么，却不能证明某一次模型调用实际使用了哪些消息、工具定义和参数，也不能稳定还原 Tool Loop、Repair、失败或中断的先后顺序。早期真实 Provider 联调产生的历史会话因此只有不完整轨迹。

Provider Call 主表已经承担模型、Token、预估费用、延迟、版本和错误链等技术治理职责。把完整语义内容继续塞入该表会扩大列表查询、索引、WAL 和备份成本，也会让内容运营界面与模型服务重复。使用开发机本地文件则不适用于独立 Web/Worker、多实例部署和 PostgreSQL 业务事实源。

## 决策

### 1. 轨迹是 Conversation 的持久化语义事实

内容运营助手始终显示“对话 / 轨迹”两个页签。“轨迹”以一条被接受的 USER 消息到对应公开 ASSISTANT 结果为一个 Turn；展开后显示 CONTEXT、USER、ASSISTANT，ASSISTANT 下按服务端分配的稳定顺序记录模型请求、Tool Call、Tool Result、Repair、最终回复、失败和中断 Step。CONTEXT 是运行时上下文快照，不增加新的聊天消息角色。

新写入使用 `agent_conversation_turn_traces`、`agent_conversation_trace_steps` 和 `agent_conversation_trace_payloads`。Turn 与 Step 清单保存稳定身份、状态、摘要、时间和 Provider Call 关联；较大的 Request/Response 与 Tool payload 放在独立表，列表读取不选择 payload。历史记录不推测回填，没有新轨迹事实的 Turn 固定显示“历史轨迹不完整”。

### 2. 保存 Adapter 边界的完整脱敏语义快照

每次模型请求在进入 Provider Adapter 前保存 Contexta 构造的模型可见消息、工具定义和生成参数；返回后保存 Adapter 归一化的文本、结构化内容、Tool Call、Tool Result 和 finish reason。它们不是 Provider HTTP 原始报文，也不承诺与供应商内部 envelope 完全一致。

写库前统一递归脱敏 Authorization、Cookie、API Key、credential、密文、完整手机号、异常堆栈、供应商私有 metadata 和 reasoning/thinking。轨迹不保存、不展示也不推断隐藏 chain-of-thought。单侧快照上限固定为 512 KiB；超过上限时保存有界预览、完整输入 Hash、原始/存储字节数和 `truncated` 状态，并把 Turn 标记为不完整，不静默冒充完整记录。

模型 Request 与 Provider Call 开始事实必须先持久化，成功后才能发起模型调用。响应或后续事件持久化失败不得自动重放已经发生的调用；已有事实保留，并以失败或 `trace_incomplete` 表达不完整性。

### 3. 轨迹与模型服务各自拥有一种事实

轨迹拥有上下文、用户输入、模型可见 Request/Response、Tool 输入/结果和公开 Assistant 结果。模型服务继续拥有 Provider/Model、状态、Token、预估费用、延迟、供应商请求 ID、Prompt/Policy/Schema 版本与 Hash、重试/Repair/父子调用和规范化错误。两边通过 Conversation、Turn、Step 和 Provider Call ID 双向深链，不复制对方正文。

拥有既有 `content.read` 的内部角色可以读取 Conversation 的完整脱敏轨迹，不新增轨迹权限。模型服务继续执行自身的 `generationConfig.read` 权限；无权角色不会因为轨迹深链获得技术治理数据。

### 4. 活跃会话长期保留，归档后清理大字段

活跃 Conversation 的轨迹不自动过期。Conversation 自 `archivedAt` 起满 180 天后，维护任务可以按最多 500 行的小批次不可逆清理 Request/Response 和 Tool payload；归档前恢复会话会取消清理资格。清理永久保留 Turn、公开消息、Step 清单、摘要、Hash、字节数、Provider Call 关联和清理时间。页面用 `purged` 状态明确解释详情已按策略清理，不显示无原因空白。

维护入口为 `pnpm trace:purge`，可用 `--batch-size 1..500` 控制批次。调度频率由部署运维决定，不在应用请求路径内同步执行。

## 对既有决策的影响

- 扩展 ADR 0017/0018/0022 的 Conversation 与 Provider Call 可追溯性，不改变 Intent、Facts、Scheme Compiler、Approved Scheme 或 Tool 白名单。
- 保留 ADR 0021/0023 的 Prompt Pack 与 Provider 治理：Prompt 仍在 Agent 配置中治理，模型服务仍不展示完整 Prompt 正文。
- 取代“处理记录只由页面重建、完整 Prompt/响应永不进入运营页面”的旧实现说明；新的安全边界是只在有权读取 Conversation 的轨迹中展示完整脱敏语义快照。
- 不改变 Client 边界：小程序、H5 和正式 Client API 仍不提供 Prompt、轨迹或模型调用详情。

## 拒绝的替代方案

- **保存到本地文件**：无法为多进程、多实例和服务器部署提供一致、可授权、可备份的事实源。
- **把正文放进 Provider Call**：让高频技术列表携带大字段，并混淆语义追溯与模型治理职责。
- **只保留 90 天**：未归档的长期会话会出现对话仍在、轨迹正文已空的产品断裂。
- **反推历史 Prompt/Response**：当前配置、最终回复和调用元数据不能证明历史模型实际看到了什么，会制造不可审计的伪事实。
- **保存隐藏推理或原始 HTTP**：扩大凭证、隐私、供应商私有字段和 chain-of-thought 风险，且不是运营追溯所需事实。

## 后果

- 新 Turn 可以追溯到真实发生的模型与工具步骤，并能在语义轨迹和技术调用之间往返。
- PostgreSQL 会增加 TOAST、WAL 和备份容量；独立 payload 表、512 KiB 上限、按需详情读取及归档清理把影响隔离在可控边界内。
- 早期会话继续可读但明确不完整；系统不承诺补齐从未保存的证据。
- 清理后的 payload 无法恢复，因此归档与保留窗口必须作为运营生命周期的一部分管理。
