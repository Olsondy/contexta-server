# Agent 业务流程模拟入口

将历史真实 Provider 联调脚本中的会话、确认、执行、观察和重试能力整理为独立 CLI，直接复用**当前代码**的 Agent、业务 Service、数据库和 Worker processor。用于逐步模拟运营业务，运行数据持续保留；不使用测试 fixture，也不根据尚未实现的 ADR 补造功能。

```bash
pnpm agent:simulate --help
pnpm agent:simulate models
pnpm agent:simulate start
```

从仓库根目录运行，自动读取 `.env`，终端环境变量优先。仅支持 `APP_ENV=local`，使用已有数据库和 Provider 密钥配置，无需启动 Web。数据库准备见[数据库手册](../db/README.md)。默认使用唯一的未停用 `admin`；存在多名管理员时用 `--actor <adminUserId>` 明确选择，也可指定已有 `editor` / `publisher`，各业务 Service 继续执行原权限检查。这是持有本地环境凭证的命令行入口，不建立浏览器 Session。

每条命令输出 JSON 行，最后一条 `command_completed.data` 为结果，执行过程包含活动或逐词状态。`pnpm --silent agent:simulate ...` 可以省略 pnpm 的命令横幅。输入和输出可保存在本目录被 Git 忽略的 `local/` 中。退出码 `0` 表示命令完成，`1` 表示参数或执行失败，`2` 表示选定任务尚未全部成功或旧 Turn 尚未完整结束；命令完成不代表整个业务流程完成或内容质量通过。

命令启动时与 Web／Worker 使用同一入口，只从数据库读取业务时区并初始化进程缓存，不使用电脑时区，也不修改数据库配置或助手设置。旧 Run 的主题兼容由正式生成 Service 处理，脚本不自行补主题。

## 从需求走到 Draft

### 1. 选择模型，创建会话

`models` 只展示可用真实模型，选择 `supportsContentGeneration: true` 的 `modelVersionId`。`start` 返回新的 `conversationId`，每次执行都会创建新会话；继续已有会话直接使用其 ID。

```bash
mkdir -p scripts/agent-simulator/local
cp scripts/agent-simulator/scenarios/recommend-three.turn.json scripts/agent-simulator/local/turn.json
node -e 'console.log(crypto.randomUUID())'
```

编辑 `local/turn.json`，替换三个占位 ID，按需要修改 `text`。场景里的三个词和题目数量只是输入示例，执行代码不依赖它们。每条新消息使用新的 `messageId`。

```bash
pnpm agent:simulate turn --input scripts/agent-simulator/local/turn.json --validate-only
pnpm agent:simulate turn --input scripts/agent-simulator/local/turn.json
```

`--validate-only` 只验证命令输入格式，不连接数据库、不调用 Provider，也不表示业务条件满足。`turn` 使用当前正式 Provider Adapter，保存消息、Facts、活动和轨迹，不自动确认建议或执行方案。

已有一批确定的单词时，把它们存成文本文件（每行一个单词，Tab 之后的内容和以 `#` 开头的行会被忽略），在 `turn` 输入中用 `wordsFile` 指向它，示例见 `scenarios/word-list.turn.json`。脚本按规范化词形去重后把词表附在消息末尾，之后与手工输入的指定单词走同一流程：由 Agent 识别为指定单词、经澄清与 Proposal 确认，`approve` 时登记缺少的词条。单个用途最多 500 个单词，更多时拆成多个文件分次生成。`--validate-only` 会同时检查词表文件。

当前场景示例每词 10 题：阅读单选 3、词义单选 3、阅读判断 2、词义判断 2；题量来自输入需求，并非 CLI 硬编码。分批使用词表时，可把已尝试或已选入方案的词整行改为 `# attempted: apple` 或 `# selected: apple`，以便后续跳过，同时保留原词和顺序；同词重复出现时也应标记。仅在 Tab 后添加标记不会跳过该词。标记由操作者维护，不代表内容已生成或审核通过。

同一个 `messageId` 已有用户消息时，重复命令只返回已保存状态，不重新调用模型；输入或模型变化必须换新 ID。运行中断后先查看会话，再决定发送什么新消息。同一会话的命令应顺序执行，此脚本不增加另一套会话并发调度。

### 2. 查看会话，准备词条，继续澄清

把以下 JSON 保存为 `local/conversation.json`：

```json
{ "conversationId": "填写会话 UUID" }
```

```bash
pnpm agent:simulate conversation --input scripts/agent-simulator/local/conversation.json
pnpm agent:simulate sources
```

`conversation` 返回消息、已确认 Facts、建议、澄清卡、Proposal 和 Turn 轨迹。推荐词尚未登记时可以直接确认方案：`approve` 在同一事务内登记缺少的词，按规范化 lemma 精确复用已有词条，遇到归档词条整个确认失败。基础词条不关联来源。确认请求每个用途必须携带方案卡中的 `theme`：已有主题使用 `mode: "existing"`、`themeId`、`expectedScopeRevisionId`；新主题使用 `mode: "new"`、`name`。主题、父来源、词本与任务只在正式确认事务内创建或绑定；新主题复用统一的 `Agent原创内容` 来源，不存在时才由正式事务创建。脚本只转交确认数据，不按词表、用途或场景自行替换主题，也不覆盖模型、题量或音频配置。下面的 `words` 是独立人工登记入口，只有明确要求提前建词时才执行；`turn` / `approve` 不会调用它：

```json
{
  "lemmas": ["填写已核对的推荐词"]
}
```

```bash
pnpm agent:simulate words --input scripts/agent-simulator/local/words.json
```

如需新建来源，使用 `source --input local/source.json`，输入为：

```json
{
  "name": "学术阅读模拟来源",
  "kind": "manual",
  "licenseNote": "内部手工整理的基础词条，后续训练内容原创生成。"
}
```

`source` 每次调用均尝试新建，先用 `sources` 查看已有来源。`words` 逐词调用现有 Service；中途失败时已完成词条会保留，重跑可复用。登记词条本身不会把模型建议变成 confirmed Facts；之后继续用 `turn` 明确确认完整词表与要求。

也可用 `answer` 回答当前结构化澄清卡：

```json
{
  "conversationId": "填写会话 UUID",
  "questionSetId": "填写当前澄清卡 UUID",
  "idempotencyKey": "本次回答的唯一标识",
  "answers": { "填写当前 question.id": "填写答案字符串" }
}
```

当前使用 `scheme-clarification.v5`：每次提交同一张卡 `questions[]` 的全部答案，键使用实际 `question.id`，不能只提交某一页或用 Fact 名称代替。用途归属取自卡片的 `purpose`，方案级问题与用途级问题由 Service 分别处理。答案格式由当前澄清卡和 Service 决定，不自动采用模型建议。

### 3. 核对并确认方案

从 `conversation` 返回的当前 Proposal 取得 `id`、`contentHash` 和 `expectedTargetVersion`，核对 `body.confirmedFacts` 与 `body.purposePlans` 中每个用途的精确词条及词本名称后创建 `local/approve.json`。`purposes` 必须为 Proposal 的每个学习用途各填写一项：

```json
{
  "proposalId": "填写 Proposal UUID",
  "expectedContentHash": "填写 Proposal contentHash",
  "expectedTargetVersion": "填写 Proposal expectedTargetVersion，若为 null 则删除此字段",
  "title": "学术阅读业务模拟",
  "purposes": [
    {
      "purposeCode": "填写 purposePlans[].purposeCode",
      "createPurpose": true,
      "name": "填写已确认词本名称",
      "titleEn": "填写已确认英文标题",
      "existingWordbookId": "填写 purposePlans[].existingWordbook.wordbookId，没有 existingWordbook 时删除此字段",
      "selection": { "mode": "explicit_words", "lemmas": ["按该用途确认的顺序填写单词"] },
      "theme": {
        "mode": "existing",
        "themeId": "填写 purposePlans[].theme.themeId",
        "expectedScopeRevisionId": "填写 purposePlans[].theme.themeScopeRevisionId"
      },
      "regenerateWordIds": []
    }
  ]
}
```

```bash
pnpm agent:simulate approve --input scripts/agent-simulator/local/approve.json
```

此命令即操作者确认，调用现有 `approveGenerationSchemeProposal`，由 Service 复核 hash、Facts、Selection、权限和模型并原子创建 Scheme、词本和 Batch/Run。每项 `purposes` 按对应 `purposePlans` 填写；只有该用途的 `purposeIsNew` 为 true 时才把 `createPurpose` 设为 true，表示操作者确认新建该学习用途。用途带 `existingWordbook` 时二选一：填 `existingWordbookId` 加入该词本，或填 `"declineExistingWordbook": true` 按 `name` 新建词本；两者都缺时确认失败。没有 `existingWordbook` 时两个字段都不填。`theme` 照抄方案卡：`theme.mode` 为 `new` 时改为 `{ "mode": "new", "name": "填写 purposePlans[].theme.name" }`。`regenerateWordIds` 列出该用途 `reusableWordIds` 中需要重新生成的词，其余已批准内容默认复用；复用只在同一用途内判断。内容生成模型默认沿用形成方案的对话模型；需要换用其他模型时，在顶层传 `contentModelVersionId`（须是当前允许内容生成的模型版本），规则见 [ADR 0042](../../docs/decisions/0042-use-proposal-conversation-model-for-content-generation.md)。

`approve` 返回 `groups[]`，每项包含用途执行组 `id`、`purposeCode` 与实际加入或新建的 `wordbookId`，便于在管理端继续查看词本。

确认请求可传 `audioSelection` 设置本批口音、音色和音频种类。兼容参数 `automaticTts: { enabled: true/false }` 只控制总开关。省略两者时沿用确认卡默认选择，由正式 Service 读取当前语音服务。缺少服务时本批只生成文本。`approve` 输出音频的请求值与批次实际启用值。常驻 Worker 在文本成功后接续音频，`process` 只推进文本任务。

### 4. 执行并查看结果

将返回的 Batch ID 保存到 `local/batch.json`：

```json
{ "batchId": "填写 Batch UUID" }
```

```bash
pnpm agent:simulate process --input scripts/agent-simulator/local/batch.json
pnpm agent:simulate batch --input scripts/agent-simulator/local/batch.json
```

`process` 顺序调用现有 Worker processor，每个选定 Run 最多尝试领取一次，使用冻结的真实 Provider 和正式 Draft 落库路径。它不启动全局 Worker，不处理其他批次，也不改变退避时间。遇到暂不可领取、失败或退避任务时返回当前状态；待 `availableAt` 到达后可再次执行。退出码 `2` 不触发自动重试或换模型。

`batch` 和 `process` 都返回按用途汇总的 `purposes[]`，包含成员数、复用数、生成成功数、进行中及未完成数；进度沿用正式查询服务，以同一用途和词条的最新尝试计算。`process` 另返回 `batchStatus` 与本次选定的 `runs`，退出码仍按选定 Run 判断。

全部成员复用已有 Approved 内容时，批次会零 Run 成功，`process` 返回空 `runs` 和退出码 `0`，不调用模型。零 Run 但尚未成功的批次返回退出码 `2`，应通过 `batch` 检查状态。复用内容可通过批准结果的 `groups[].wordbookId` 到对应词本查看。

从 `batch` 的 `runs[].revision.id` 获取 Revision ID，通过 `content` 读取生成内容：

```json
{ "revisionId": "填写 Revision UUID" }
```

```bash
pnpm agent:simulate content --input scripts/agent-simulator/local/content.json
```

### 5. 显式重试

失败或取消的 Run 可用 `retry` 创建独立重试，历史记录保留：

```json
{
  "sourceRunId": "填写失败或取消的 Run UUID",
  "idempotencyKey": "本次人工重试的唯一标识"
}
```

```bash
pnpm agent:simulate retry --input scripts/agent-simulator/local/retry.json
```

同一来源 Run 和同一幂等键沿用现有 Service 的去重语义。

用户明确要求换模型时，可在 `retry` 输入中增加 `modelVersionId`，值取当前 `models` 中允许内容生成的模型版本；`regenerate` 也接受同一可选字段。省略时保持原冻结模型，不自动选择其他模型。该字段直接交给正式 Service 校验并冻结，新 Run 通过审计记录原方案模型、来源 Run 模型、本次模型及是否变更；原 Batch／Scheme／Run 不改写。

要执行返回的新 Run，在 `process` 输入中明确加入它：

```json
{
  "batchId": "填写原 Batch UUID",
  "runIds": ["填写返回的重试 Run UUID"]
}
```

默认 `process` 只处理原始 Batch Runs；不会自行加入历史重试。`runIds` 可选择该批次及其重试中的成员，不允许混入其他批次。原批次失败与后来重试成功分别展示，不回写历史结果。

### 6. 取消与带说明重新生成

取消尚未结束的任务：

```json
{ "runId": "填写待取消 Run UUID" }
```

```bash
pnpm agent:simulate cancel --input scripts/agent-simulator/local/cancel.json
```

对已结束的任务调整生成细节，使用 `regenerate`；与原条件重试不同，它保存补充说明并创建新 Run：

```json
{
  "sourceRunIds": ["填写已结束 Run UUID"],
  "note": "例句更口语化，保留原方案的题型与数量。",
  "idempotencyKey": "填写本次操作 UUID"
}
```

```bash
pnpm agent:simulate regenerate --input scripts/agent-simulator/local/regenerate.json
```

一次最多 20 个不同 Run，每项独立成功或失败。返回的 `runId` 用于原批次的 `process.runIds`；有失败项时退出码为 `2`，用原幂等键重放可避免重复创建。说明的内容门禁继续由 Service 检查，不能修改冻结方案或自动审核发布。收到中断信号时退出码为 `130`，可用 `conversation` / `batch` 查看已经保存的结果。

## 多用途场景

`scenarios/multiple-purposes.turn.json` 提供两个用途、不同难度及重叠词表的需求示例，替换占位 ID 后用 `turn` 执行。逐用途确认要求，按各自澄清卡填写完整答案，最终在 `approve.purposes` 中提交全部用途。第二次用相同用途和词表创建方案，可观察同用途 Approved 内容的默认复用；前次生成的 Draft 需先由人工审核，才满足复用条件。

## 维护范围

- `cli.ts`：输入、环境、身份选择、进程退出与 JSON 输出。
- `contracts.ts`：CLI 输入协议和执行目标范围；批准输入复用正式 `scheme-approval-contracts.ts`，允许省略音频选项以沿用冻结的 Agent 默认设置。
- `conversation.ts`：调用当前对话 Service，保存公开回复并完成 Turn 轨迹。
- `runtime.ts`：调用当前业务 Service 与 Worker processor；省略音频选项时读取所属 Objective 的冻结默认值。
- `scenarios/`：可编辑需求示例，后续增加业务场景放在这里。

当前流程与代码依据见[内容生命周期与 Agent 边界](../../docs/architecture/content-lifecycle-and-agent.md)。后续业务实现变更时更新这里的调用与输入示例，不在模拟入口复制业务规则或实现未落地 ADR。

## 脚本边界与配置优先级

- 不添加用户未要求的题量、难度、阅读长度、语境、解析深度、附加模块或音频开关。`scenarios/` 中的这些值仅是示例需求，不是默认配置；使用前按本次明确要求改写，未指定的项目交给 Agent 配置与正常澄清处理，不能直接复制为用户已确认的要求。
- `turn` 原样转交输入文本；指定 `wordsFile` 时仅追加有序词表说明。文件按规范化词形去重，保留首次出现的写法；跳过空行、`#` 注释和 Tab 后的说明，拒绝含逗号的条目，每词最多 120 字符。选择偏移、每次选多少词、跳过历史用词和标记文件由操作者维护，不是脚本自动规则。
- 单次词表最多 500 个词、对话文本含词表最多 40,000 字符、澄清答案最多 2,000 字符、带说明重新生成最多 20 个 Run 且说明最多 500 字符；这些与当前业务入口的范围保持一致，校验失败会报错，不会截断或改写需求。
- 仅支持 `APP_ENV=local`；默认选择唯一活动管理员，多人时必须显式指定。模型由每轮输入明确选择，只列出、调用真实 Provider；`process` 拒绝冻结为 mock 的 Run。脚本不会替换模型或注入 Prompt、温度、token、超时、音色和系统配置。
- `start` 才会新建会话，`source` / `words` 才会独立创建来源或登记词条。正常对话生成方案不需要执行这些命令；确认时由正式事务登记缺失词条与创建任务，词本及来源选择必须对应用户要求和方案卡片。
- `turn` 不自动确认方案；`approve` 是显式确认。`process` 只对指定批次按顺序尝试领取文本任务一次，不按 Worker 并发配置启动全局循环，不等待退避、不自动重试失败；默认不包含历史重试，需指定 `runIds`。常驻 Worker 继续按自身配置执行文本和音频任务。
- 方案确认、词条登记和任务创建共用正式事务；不会改写已有 Batch/Run 的冻结配置。修改脚本不会给历史批次自动补音频，也不会触发审核或发布。
