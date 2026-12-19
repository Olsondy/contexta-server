# ADR 0019：确认内容方案时立即创建生成任务

- 状态：已接受并完成 Mock-backed 核心实现
- 日期：2026-08-31

> 2026-09-23：最终确认卡独立选择内容生成模型的结论由 [ADR 0042](0042-use-proposal-conversation-model-for-content-generation.md) 取代；一次确认与同事务创建任务的边界继续有效。

## 背景

ADR 0010 将生成控制面集中到一个 Agent 工作台，并把方案设计和词条生产拆成两个页内模式。ADR 0017、0018 随后明确方案设计 Agent、不可变 Approved Scheme、独立生产模型与 Worker 冻结快照，但实现仍要求运营人员先批准 Scheme，再进入“词条生产”重新选择 Scheme、词条和模型、形成 Batch Brief，并执行第二次批准。

这套两阶段 UI 保留了旧离线选方案生产的操作习惯，却不符合当前 Chat + Agent 产品形态：一次方案讨论已经收集目标词条或数量与选词方向、内容规则和执行边界。运营人员确认的对象应是“这份完整方案及其本次执行”，而不是先批准一个等待复用的方案，再到另一个页面重复组装任务。

同时，Agent、Profile、Prompt、Provider 等治理术语属于系统管理员；内容运营人员不应在统一技术工作台中理解或切换这些配置页面。

## 决策

### 内容方案是唯一首次生成入口

内容运营流程固定为：

```text
方案讨论
→ 补齐并确认 Facts
→ 形成方案草案
→ 确认最终词条范围与内容生成模型
→ 一次人工确认
→ 同一事务冻结 Approved Scheme、Selection Snapshot、Batch、Run、Stage、Job
→ Worker 后台执行
```

不再存在首次生成所需的独立“词条生产”页面、Batch Chat、Batch Brief Proposal 或第二次人工批准。方案确认成功即表示本次执行已获授权；任何冻结或任务物化步骤失败，整个事务回滚，不能留下“已确认但没有任务”的半完成 Scheme。

方案设计模型仍只辅助形成 Facts 和方案草案。内容生成模型仍与 Turn 模型相互独立，由运营人员在确认卡中从当前可执行模型池显式选择并冻结，不从方案对话模型继承，也不读取中央 Routing Policy。

### 最终词条范围在确认前变成精确事实

- 用户直接指定单词时，Conversation 已把 lemma 解析成基础词条实体；确认卡只能使用这组精确词条，不能替换成员。
- 用户只给数量和选词方向时，数量与方向仍是 confirmed Facts；确认卡必须在当前可用基础词条中形成恰好满足数量的精确成员集合，人工确认后再冻结 Selection Snapshot。
- 当前 MVP 在方案确认卡中提供搜索、逐项选择和“选择当前结果前 N 个”操作。未来可以增加受控词条检索/推荐 Tool，但模型建议不能绕过人工确认，也不能编造词条 ID。
- 单次 Selection Snapshot 继续最多 500 个成员；归档词条、归档来源、缺失许可依据和已有活动 Run 继续由服务端预检。

### 任务中心只观察和控制执行

独立 `/admin/tasks` 是所有内容生成任务的统一入口，负责：

- 展示 Batch 与逐词任务进度；
- 展示成功、失败、取消、跳过和未知数量；
- 允许有权限的管理员取消或重试；
- 对 `editor` 隐藏 Job、Stage、Provider Call、Prompt hash 和错误技术细节；
- 为 `publisher/admin` 提供现有全局权限允许的追溯信息。

任务中心不创建首次生成任务，也不重新配置 Scheme。未来“重新执行历史方案”必须作为明确的新执行能力单独设计；当前失败重试继续从冻结输入创建新 Run。

生成配置中的供应商连接和 Provider Call 异常改称“配置提醒”，不与内容任务中心形成第二个同名入口。

### 信息架构与权限

内容运营一级入口：

- `/admin/content-plans`：方案讨论、要求确认、方案确认与当前任务跳转；
- `/admin/tasks`：后台任务状态、取消和重试；
- 词条库、词本、审核和发布继续保持各自职责。

系统设置入口：

- `/admin/settings/agent`：Profile、Clarification Strategy、Interaction Prompt、组合评测与 Agent 根指针；
- `/admin/settings/generation`：Provider、模型、密钥、价格、预算、连接与调用事实。

内容方案读取使用 `content.read`，讨论和修改使用 `content.update`，最终确认并启动执行还必须具有 `content.approve`。系统设置继续使用 `generationConfig.read/write`。旧 `/admin/agent-workbench` 只做路由迁移，不再承担正式信息架构。

## 对既有 ADR 的影响

- **ADR 0010** 的“统一一级 Agent 工作台”“词条生产二次确认”和“任务中心只作为工作台 Sheet”被本 ADR 取代；其逐词 Run 隔离、批次聚合、人工控制和 Worker 边界继续有效。
- **ADR 0014** 的模型目录只治理可用性、使用方显式选择并冻结继续有效；生产模型的选择位置从词条生产预检移到方案确认卡。
- **ADR 0017** 的双角色和两类模型互不继承继续有效；其中“Scheme 批准后再进入词条生产选择模型”的时序被本 ADR 取代。
- **ADR 0018** 的 Facts、Strategy、Prompt Compiler、不可变 Approved Scheme 和执行快照继续有效；其中“Approved Scheme 批准本身不创建任务”的结论被本 ADR 取代。

## 后果

- 运营人员只进行一次最终确认，批准语义与后台执行授权一致。
- Scheme、Selection、Batch 和逐词任务共享一个事务边界，失败不会形成半完成业务事实。
- Approved Scheme 仍不可变且可追溯，但当前不是供首次生产页面反复挑选的离线模板。
- 管理员治理术语与运营文案分离，后端领域模型仍保留精确技术命名。
- 当前内容 Worker 仍是 Mock-backed；本 ADR 不代表真实内容 LLM、TTS、COS、Release、Client API 或生产语言质量已经完成。
