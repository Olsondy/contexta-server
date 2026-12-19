# ADR 0084：用固定 IPA 词典脚本修复草稿发音并收紧 Agent 音标语义

- 状态：已接受
- 日期：2026-11-02
- 工单：[#96](https://github.com/Olsondy/contexta-server/issues/96)

## 背景

内容生成契约中的 `pronunciationText` 有三个字段：

- `ipa`：通用发音文本；
- `us`：美式发音；
- `uk`：英式发音。

三个字段都应保存国际音标（IPA），而不是面向初学者的英文易读拼写。现有 Agent Prompt 只要求“准确的发音文本”，没有明确 `us` / `uk` 的字段语义，也没有禁止 `MAT-er`、`MAT-uh`、`EL-uh-vay-ter` 这类 respelling。因此管理端目前把 `us` / `uk` 原样作为美式／英式发音旁的音标展示时，表现为数据错误，不是渲染错误。

2026-11-02 对本地库的盘点结果：517 个内容版本中有 515 个 Draft、2 个 Approved；约 44 个 Draft 的 `us` 或 `uk` 呈现明显 respelling 特征，另有约 28 个 Draft 的通用 `ipa` 包含多词性或多组读音说明，不能安全地用单个通用字段推导美式和英式读音。Approved 内容不能被本次修复改写。

本次目标是用一次性、可审计、可重复检查的脚本修复这几十个 Draft，不重新调用 Agent，不重新生成词条内容，也不重新生成 TTS 音频；同时让后续生成在结构校验和 Prompt 层都明确遵守 IPA 语义。

## 决策

### 1. 固定字段语义

- `pronunciationText.ipa`、`.us`、`.uk` 均必须是 IPA 文本。
- `us` 只保存 General American IPA，`uk` 只保存 Received Pronunciation IPA；字段名不代表 respelling。
- 允许同一字段包含多个合法读音，但不能用中文解释、英文字母拆音或“字母加连字符”的易读拼写替代 IPA。
- 管理端继续使用美式／英式音频按钮和对应文本槽位，但标签和辅助文案明确为“美式 IPA”“英式 IPA”，避免把字段误解为另一种拼写系统。

不新增 `usipa` / `ukipa` 字段，也不保留“旧 `us` / `uk` 是易读拼写、新字段才是 IPA”的双重语义。当前字段已经承担美式／英式 IPA 的正式契约；本次只修正错误数据。当前数据库中的发音内容存放在 JSONB 内容模块和 JSONB 管理端投影中，不是独立的 `us` / `uk` SQL 列，因此本次使用一次性数据修复 SQL，不创建表结构迁移。只有未来把发音拆成独立 SQL 列，才需要新增 Drizzle schema migration。

### 2. 只用固定版本的 `ipa-dict` 做一次性修复输入

修复脚本使用 `open-dict-data/ipa-dict` 的固定 commit：
`972cd67dd5f96bc5660e28070cde26e3928abcd7`，只读取：

- `data/en_US.txt`：美式 IPA；
- `data/en_UK.txt`：英式 IPA。

该数据采用每行 `ENTRY<TAB>IPA` 格式，适合在本地生成修复 SQL。脚本记录数据仓库 URL、commit、文件名和许可证说明；不抓取或复制剑桥词典网页，不把在线词典页面作为运行时依赖，也不把完整词典接入应用运行时。

`ipa-dict` 仓库整体声明 MIT，但 README 同时说明英语数据沿用了第三方数据：美式数据基于 MIT 许可的 `cmudict-ipa`，英式数据源自 GPL-3.0 许可的 `ipacards`。因此仓库只提交修复脚本和来源元数据，不提交完整词典或预生成全量词典表；生成的 SQL 是本地一次性运维产物，不作为应用资源发布。后续若要把修复结果作为对外可下载数据再分发，必须单独复核相应许可义务。

### 3. 修复脚本先盘点，再生成 SQL

新增一次性运维脚本，至少提供以下行为：

1. 读取当前 Draft 的 `lemma`、`revisionId`、状态、内容 hash 和 pronunciation module；只识别 `draft`，对 `in_review` / `approved` 只报告、不写入。
2. 用确定性规则标记疑似 respelling，并输出总数、可修复数、无匹配数、多匹配数、`ipa` 需人工复核数及每条原因。
3. 以规范化 lemma 精确匹配 `en_US.txt` 和 `en_UK.txt`。缺任一口音、存在多组无法确定的候选、词条形态不一致或来源字段异常时，不自动覆盖，进入人工复核清单。
4. 默认只生成 preview 报告，不写数据库。报告包含 revision ID、lemma、旧 `ipa/us/uk`、新 `us/uk`、源文件和固定 commit、变更原因、跳过原因以及旧内容 hash。
5. 通过明确的 apply 选项输出可审阅的 SQL 文件；脚本本身不直接连接生产数据库、不调用 Agent、不调用 TTS Provider。

### 4. SQL 必须维护 Revision 的完整一致性

生成的 SQL 在一个事务中执行，并使用 preview 时记录的旧值作为并发保护。每条可修复 Draft 同步更新：

- pronunciation `revision_content_modules` 的 payload 和模块 hash；
- `word_revision_generated_contents.pronunciation_text` 的关系化投影；
- `word_revisions.content_hash` 和更新时间；
- 一条包含旧值、新值、来源 commit、修复原因和脚本运行 ID 的系统审计日志。

SQL 不更新 `generated_content_packages` 中的生成证据，不改写 `in_review` / `approved`，不修改其他 lexical、reading、question、TTS 或 Release 数据。SQL 应在预期更新行数与旧 hash 不一致时失败，而不是静默覆盖后来变化；重复执行同一份 SQL 不得产生第二次内容变更。

### 5. 收紧 Agent 输出规则并增加确定性门禁

后续内容生成的执行 Prompt 必须明确写出：

- `ipa` 是通用 IPA；
- `us` 是美式 IPA；
- `uk` 是英式 IPA；
- 三个字段禁止 `MAT-er`、`MAT-uh`、`EL-uh-vay-ter` 等 respelling；
- 多词性或多读音应在合法 IPA 文本中表达，不能在音标字段中添加中文解释或字段说明。

输出校验在现有非空字符串校验之外增加确定性格式门禁：明显的大写英文 respelling、字母加连字符的易读拼写和解释性文本直接拒绝，进入既有校验失败／修复路径；不使用过度严格的单字符 IPA 白名单，以免误伤合法重音符号、连读符号、变音符号、斜杠／方括号和多个读音分隔形式。该门禁只保证字段形态，不替代人工对词典准确性和语言质量的审核。

## 后果

- 现有 Draft 可以通过词典回填完成低成本修复，不需要再次支付模型生成费用。
- 修复结果可先预览、再由人工检查 SQL，且保留旧值、新值、来源和内容 hash 的审计证据。
- 缺失、歧义、多词性和多读音无法安全映射的词会留在人工复核清单，不为了提高自动修复数量而猜测。
- 词典只作为一次性修复输入，不构成长期在线词典服务，也不代表第三方词典的官方背书。
- 后续模型输出即使通过 JSON Schema，也必须通过新的确定性 IPA 形态门禁；该门禁仍不能证明真实发音质量。

## 验证要求

- 盘点模式能复现当前 Draft 总数、疑似 respelling 数、可修复数和跳过清单，并且不产生数据库写入。
- SQL preview 与 apply 使用同一批 revision ID、旧内容 hash 和固定词典 commit。
- apply 后每个目标 Draft 的模块 hash、Revision content hash、关系化 pronunciation 投影和审计日志一致；音频绑定和其他模块不变。
- `in_review` / `approved` 在盘点和 apply 前后均不改变。
- 对 `matter` 等已知样例，美式和英式字段分别来自对应词典，不能把通用 IPA 或一种口音复制到另一字段。
- Prompt、输出校验和脚本报告测试覆盖合法 IPA、多读音 IPA、respelling、缺失匹配、多匹配及并发 hash 冲突。
- 完成 `pnpm check`、`pnpm type-check`、相关 Vitest 测试，以及在本地数据库上的 preview；apply 结果需记录实际影响行数和审计查询结果。

## 不在本 ADR 范围内

- 不重新生成已有内容，不调用 LLM，不重跑 TTS。
- 不自动修复 Approved 或 In Review 版本。
- 不把剑桥词典页面或完整 `ipa-dict` 数据复制进应用数据库和运行时资源。
- 不建立长期词典同步、在线发音查询、词典质量评分或自动批准流程。
- 不改变音频文本来源、Release、Client API 结构和学习事实。
