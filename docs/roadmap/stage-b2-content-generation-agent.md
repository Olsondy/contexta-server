# 阶段 B2：离线内容生成 Agent 与 Provider 治理

> 状态：内部内容运营、正式 Client API 与离线生成工程链路已接通；Client 跨仓集成、真实登录 Provider、真实语言质量、全站端到端验收和正式发布仍待完成。
> 更新日期：2026-10-14

本文只记录完成度、验收证据与后续任务。Agent 当前行为与代码入口统一见[内容生命周期与 Agent 边界](../architecture/content-lifecycle-and-agent.md)；技术设计与历史纠偏见该入口的 ADR 索引，历史 Comet 产物不覆盖现行实现。

## 账户到期关闭与身份记录留存（2026-11-21）

- [#68](https://github.com/Olsondy/contexta-server/issues/68) 补齐复用既有 Learner Identity Service 的 Operations 入口、同 Application Release 构建及 staging／production 独立 timer／oneshot 模板；运行、周期、停启、排错和回滚步骤见[部署手册 9.3](../architecture/deployment.md#93-账户到期关闭与身份记录留存)，模块边界见[服务端架构](../architecture/server.md#learner-identity-operations)。不修改 Client API、取消语义、等待期或留存规则。
- 本地验收从运行入口覆盖到期关闭、未到期／取消安全、真实生产 Participant 学习匿名化与投影删除、重复／并发、失败退避／租约回收、单次 10 条及后续排空、仅清理过期身份记录并保留匿名证明和内容审计。证据入口：`test/learner-identity-maintenance.integration.test.ts`、`test/learner-identity-maintenance.test.ts`；验证命令与结果见下方。
- 验证环境为 Node.js 22.21.1、pnpm 10.18.0、本机 `127.0.0.1/contexta_test`；集成套件自动在隔离 Schema 应用现有 migrations，业务执行使用测试应用角色。`pnpm exec vitest run --config vitest.integration.config.ts test/learner-identity-maintenance.integration.test.ts test/learner-identity.integration.test.ts test/learning-facts.integration.test.ts --testTimeout 20000` 25 项通过；随后加强重复事实不变断言并新增批次排空用例，定向重跑 `pnpm exec vitest run --config vitest.integration.config.ts test/learner-identity-maintenance.integration.test.ts --testTimeout 20000`，最终入口 4 项通过（加既有回归共 26 项不同用例）。首轮默认 5 秒上限曾使既有 Learning Facts 一例超时并影响下一例；20 秒上限重跑全部通过，没有修改既有测试或全局配置。
- `pnpm exec vitest run test/learner-identity-maintenance.test.ts test/learner-identity.test.ts test/deployment-garage-config.test.ts` 56 项通过；随后补充临时容器失败清理和后续环境调用用例，`pnpm exec vitest run test/learner-identity-maintenance.test.ts` 最终 6 项通过。定向 Biome、`pnpm type-check`、`pnpm build:ops`、两个修改脚本的 `bash -n` 与 `git diff --check` 通过；Ruby YAML 解析并展开两个 Compose 继承，核对应用配置／镜像／命令／连接上限／挂载隔离。实际执行编译后的 CLI，非法命令及两个命令的非法配置场景均按预期退出 1，只输出脱敏的开始／失败事件；编译后生产 Service 与全部 Participant 模块加载成功，该加载探针不执行数据库查询或 Provider 调用。未执行无关 Web／Worker 构建，无 Schema、migration 或角色改动。
- 目标主机没有连接或变更。两个环境的实际定时触发、失败后恢复、启停、重启恢复、运行配置／镜像隔离与真实头像存储删除仍待人工验收；不得据此宣称自动注销已经上线，#68 保留此验收边界。

## 独立基础词条管理（2026-11-14）

- 按 [ADR 0095](../decisions/0095-separate-base-word-management-from-content-operations.md) 和已确认原型实现独立表格与单字段居中 Dialog，基础维护从内容页面移至词条管理；2026-11-14 验收反馈补充只读登记方式列及结构匹配的骨架屏，历史词条按用户确认统一登记为 Agent 生成，迁移记录保持不变；后续反馈增加本页多选及带二次确认的原子批量归档。实施与自动验证见 [#123](https://github.com/Olsondy/contexta-server/issues/123)；正式页面视觉、键盘／焦点人工验收待完成，父规格 #118 保持开放。

## 内容质量评分第 1 阶段（2026-11-13）

- 按 [ADR 0092](../decisions/0092-score-content-quality-with-deterministic-inspection-rules.md) 实现确定性质量规则 v1（约 50 条）、评分与 A–F 等级，以及只读命令 `pnpm content:quality-report`；不写数据库、不调用模型，未实施持久化、保存即算、界面和 L3 模型作答。
- 对本地 843 份当前候选（每个单词／用途／主题的最新草稿或审核中版本）运行约 25 秒：F 0、D 24、C 78、B 155、A 586（已含用户确认的规则清单调整）。D／C 级主要来自题目语境照搬词卡阅读（53 份，违反 ADR 0025）和音标含中文或非 IPA（PRON-CJK、PRON-NOT-IPA），B 级主要来自正确项普遍最长（106 份）和单选答案全在同一位置（79 份）；另有 78 份内容把同主题词误标为搭配。
- 按模型统计，`antigravity/gemini-3.8-flash`（343 份）的正确项位置分布为 51% / 26% / 19% / 4%，`codex/gpt-6-astra` 与 `codex/gpt-6.1-sol` 接近均匀；各模型的正确项最长比例均在 40% 左右，期望约 25%。这两类偏差适合由系统统一处理，是否处理待决策。
- 实测中词性标注库（`compromise`）规则对抽查的 24 条命中全部误判，已从规则集与依赖中移除；生成端安全规则把“通过……内容”误判为发布决定，导致 4 份内容被误判为 F，质量评分已降为 heuristic，生成端规则待修正。
- 验证：`test/content-quality.test.ts` 8 项用例，以及 Biome、TypeScript、全量单测与构建。报告文件在 Git 忽略的 `.local/content-quality/`；报告与界面只显示等级，分数仅作内部排序；阈值待用户确认规则清单后校准，等级不代表内容已通过语言质量验收。

## 内容质量：生成环节检查、等级持久化与版本号（2026-11-13）

- 版本号按用途与主题分别从 1 开始（[ADR 0093](../decisions/0093-number-revisions-within-each-content-scope.md)）：四个分配入口改为按内容归属取号，migration `0007` 重排本地 847 条历史编号（如 champagne 三个主题均为 v1），重排前编号备份在 Git 忽略的 `.local/database-backups/20261113-revision-renumber/`；TTS 导出目录在同词同号时追加序号。staging／production 尚无内容数据，无需重排。
- 生成环节检查（ADR 0092 第 7a 节）：音标判定改为共享的单一 IPA 检查（含中文、小写拼读、多个读音均拦截），题目语境照搬阅读、词汇题选项含目标词、搭配不含目标词并入唯一一次修正；只因质量问题的修正若返回结构不合格结果则保留原草稿；单选正确项位置由程序均衡分配；默认提示词要求只保留一个读音、题目语境独立。尚未用真实模型批量验证修正效果。
- 等级持久化（规则集 `quality-ruleset.v2`，migration `0008`；v3 见下条）：生成、人工新建、草稿编辑、复制后评级，Worker 每 10 分钟补算。本地补算 843 份：A 573、B 151、C 95、D 24；新增的“多个读音”规则命中 19 份，抽查均属实。内容管理子表新增“内容质量等级”列；任务中心执行记录表新增“内容质量等级”列、可按等级筛选，批次行显示低质量（D、F）数量。详情质量面板与问题处置未实施，页面待用户浏览器验收。
- 规则集 `quality-ruleset.v3`（2026-11-15）：首轮重试试跑的 5 份草稿中 24 道单选题的解析答案字母因选项重排而错位，新增 `AN-ANSWER-LETTER` 后这 5 份均评为 D（defer 第 4 题“支持 D，排除 A”也被识别），本地 843 份旧内容等级不变（A 573、B 151、C 95、D 24）。同时修正 TPO 与 replace 句子的生成校验误报。试跑证据在 Git 忽略的 `.local/content-quality/pilot-20261115/`。
- 学习者报告题目问题（[#112](https://github.com/Olsondy/contexta-server/issues/112)）：服务端 [ADR 0094](../decisions/0094-let-learners-report-question-problems.md) 已于 2026-11-14 实施，包括提交接口（Client API 11.2.0）、账户关闭清理、后台读取与处置、内容管理“学员反馈”筛选与详情反馈区、运营概览“内容质量”区；同日实施 ADR 0092 内容管理等级筛选。验证：`test/question-reports.integration.test.ts` 10 项真实 PostgreSQL 用例及相关渲染、契约测试。客户端 ADR 0035 接入、浏览器验收和部署未完成。
- 获客来源记录（[#195](https://github.com/Olsondy/contexta-server/issues/195)）：[ADR 0103](../decisions/0103-record-first-touch-acquisition-and-share-single-question-challenges.md) 第 1 节已于 2026-11-30 实施：微信登录可选 `acquisition`（Client API 12.2.0），新账户一次性写入场景值与渠道标识，运营概览可展开“按获客来源查看新增与留存”（次日／7 日留存按练习日计算）。验证：身份与运营概览真实 PostgreSQL 用例、登录 Handler 与概览服务单元测试、`api:check` 与 `api:compat`。部署、Client 上报（contexta-client#129）与真机验收未完成。
- 单题挑战（[#197](https://github.com/Olsondy/contexta-server/issues/197)）：[ADR 0103](../decisions/0103-record-first-touch-acquisition-and-share-single-question-challenges.md) 第 2 节服务端已于 2026-12-05 实施：为本人会话中的任意一道题签发分享令牌（作答前后均可，分享者不能作答自己的挑战），首次分享时按题懒生成并复用微信卡片图（版式待用户确认，当前为语境句卡）、按令牌读题（只在原 Release 仍为当前 Active Release 时返回题目，不要求权益）、挑战作答返回对错与解析且不写学习事实与奖励、每个令牌只累计打开／作答／答对次数，微信登录 `acquisition.shareToken` 把新账户归因到挑战（Client API 12.5.0，migration `0016`），运营概览的获客来源表区分单题挑战并汇总分享计数。验证：`test/share-challenges.integration.test.ts` 4 项真实 PostgreSQL 用例、`test/share-image.test.ts` 分享图渲染与时间预算、登录 Handler 与契约单元测试、`api:check` 与 `api:compat`。部署、Client 分享与挑战页（contexta-client#131）与真机验收未完成。
- 词本权益：访问控制、发放与兑换（[#196](https://github.com/Olsondy/contexta-server/issues/196)）：[ADR 0104](../decisions/0104-grant-wordbook-entitlements-through-codes-grants-and-virtual-payment.md) 第 1–3、5 节已于 2026-12-01 实施：词本访问等级（管理端“更多操作”切换）、试学词数系统参数（默认 12，只能取 4 的倍数）、开始练习与读取词卡全文的权益校验、管理员在学员详情中发放与撤销、兑换码批次生成与 CSV 导出、`/api/v1/me/entitlements` 与兑换接口（Client API 12.3.0），账户最终关闭时作废权益。验证：权益真实 PostgreSQL 用例（试学拦截、发放撤销与审计、兑换重放与幂等冲突、叠加顺延、已永久拥有不消耗码、过期码、失败限频、关闭作废）、领域单元测试、全量单元测试、相关集成测试、`api:check` 与 `api:compat`。部署、Client 接入（contexta-client#130）与真机验收未完成。
- 微信虚拟支付购买（[#198](https://github.com/Olsondy/contexta-server/issues/198)）：服务端实现及 Client API 12.4.0 已交付分支，包含续费、支付确认门禁与退款处理，协议见[购买契约](../api/store-contract.md)。验证命令与结果以工单评论及 PR 为准；真实沙箱支付、Client 购买页（contexta-client#132）联调、iOS 真实支付与生产发布尚未验收。
- 《用户服务协议》下发与同意记录（[#175](https://github.com/Olsondy/contexta-server/issues/175)）：服务端 [ADR 0102](../decisions/0102-serve-the-user-agreement-and-record-each-accounts-acceptance.md) 已于 2026-11-27 实施，包括仓库版本化协议文件与启动校验、公开读取接口、`/me` 同意状态、同意接口与微信登录随附同意（Client API 12.1.0）、`user_agreement_acceptances` 表和账户关闭清理。验证：`test/user-agreements.integration.test.ts` 3 项真实 PostgreSQL 用例、协议文件解析与 Client API Handler 单元测试及契约测试。部署、Client ADR 0041 接入与微信真机验收未完成。
- 词卡阅读点赞（[#135](https://github.com/Olsondy/contexta-server/issues/135)）：服务端 [ADR 0097](../decisions/0097-let-learners-like-a-card-reading.md) 已于 2026-11-17 实施，包括点赞读取、点赞与取消接口（Client API 11.4.0）、按“Word + 阅读指纹”计数、账户关闭清理和内容详情只读点赞数；不做点踩。验证：`test/card-reading-likes.integration.test.ts` 6 项真实 PostgreSQL 用例、阅读指纹单元测试及契约测试。客户端 ADR 0037 接入、浏览器验收和部署未完成。

## 内容主题本地切换与生成验证（2026-11-12）

- 按用户逐步授权完成本地开发库历史归属转换、598 条 Word 来源登记证据留档、`words.source_id` 解除及最终约束收紧。切换前备份实际恢复了 124 张业务表、59,733 行及迁移账本和序列；切换后除新增一条切换审计外，全部业务表指纹不变。实际结构、函数、触发器、权限及序列定义与七份领域基线一致，账本保留原 ID，普通迁移重复执行无新增操作。受控入口见[数据库操作说明](../../scripts/db/README.md#已映射历史数据的最终切换)，完整环境验收继续由 [#111](https://github.com/Olsondy/contexta-server/issues/111) 跟踪。
- 旧任务仅通过已审计的执行组归属映射重试；两个缺少主题确认的历史待确认方案保持不变，须重新澄清。真实验证中，托福 `imply` 的失败任务原模型重试成功，约 156 秒生成 Draft Revision 2；雅思 `abandon` 从新会话、澄清卡、自然语言指定已有词本到方案确认，约 364 秒生成 Draft Revision 2，一次自动修补解决重复题干。均绑定已有综合语境主题、当前范围修订与 Agent原创内容来源，旧版本和冻结快照保持不变；词条、来源、主题、词本及成员数量未增加。两条链路的单词发音与主阅读自动音频均成功，并绑定各自新 Revision 的确切主题。
- 收口复核统一了新主题方案和创建服务的来源名称，复用已有 `Agent原创内容`，避免再创建另一条“原创内容”来源；历史方案的旧名称仍可解析，不改写历史。最终 44 项真实 PostgreSQL 集成测试、33 项模拟器／生成处理器单测及 64 项内容呈现／导航单测通过；Biome、TypeScript、Drizzle 检查与 Worker 构建通过，收口前的 Web 构建已有通过记录。本轮未重启用户手动管理的服务，也未对业务库追加生成或改动配置。
- 用户要求同步文档并收口 ADR 0091 工单，本地实施／迁移结果按该范围结项；实际备份、清单和校验报告留在 Git 忽略的本地目录。这里只验证本地迁移和两条真实生成链路，不代表内容质量、全站浏览器、Client、其他环境或生产验收；六个新主题 Batch 尚未开始，后续范围见[六批模拟计划](../../scripts/agent-simulator/six-batch-theme-plan.md)。


## 语音预设与参考克隆（2026-11-03）

- [工单 #98](https://github.com/Olsondy/contexta-server/issues/98) 按 [ADR 0086](../decisions/0086-select-speech-execution-per-audio-job-and-separate-content-retries.md) 当前范围已按用户纠正收窄为新音频任务选择当前服务。此前扩展的内容失败音频记录、内容重试只恢复文本及历史补录已撤销；内容成功（含重试和重新生成）按原批次开关自动接续音频。隔离 PostgreSQL 17 的整组 37 项曾通过；最终相关回归单独记录于工单，较完整的回归出现一条既有并发来源方案校验的偶发失败（对话模型来源校验，与 TTS 路径无关），不据此宣称全套通过。相关 89 项单测、36 项集成回归（显式跳过该不稳定用例）及 3 项历史语音兼容测试通过，Web/Worker/operations 构建通过；新基线与旧基线加集中升级脚本的列、约束、索引对照一致，重复升级保留既有任务与账本。后续经用户授权已完成局域网开发库结构升级并核对原数据与账本保留；历史补录只预览出 62 项、未应用。2026-11-03 后续补充：音频主表按确切内容版本归为一行，右侧保留历次执行，重试和详情按版本限定；该补充通过 53 项单测、37 项真实 PostgreSQL 回归（仍显式跳过上述不稳定用例），无需新增迁移或改写业务数据。本轮纠偏通过 37 项集成回归（显式跳过 1 项既有不稳定来源校验）；相关单测 57 项通过（含窄抽屉双卡片及音频错误展示），另一个词条列表用例因当前工作区呈现差异失败，未修改其断言，限定回归显式跳过。类型、Worker 与 operations 构建通过。浏览器验收和部署未执行；最终检查证据见工单。

- [工单 #97](https://github.com/Olsondy/contexta-server/issues/97) 已发布并接入源码：预设连接与首个音色一次保存、后续新增与编辑音色、私有参考上传及试听、小米与 Qwen Adapter、Worker 云音色准备与结果不明恢复、v3 冻结及旧快照兼容；决策见 [ADR 0085](../decisions/0085-configure-speech-presets-and-reference-audio-voices.md)，代码入口见[内容生命周期](../architecture/content-lifecycle-and-agent.md#语音服务目录维护)。
- 本次不增加编号迁移；结构合入 `0005_tts.sql`，旧库升级集中在一份 SQL。隔离 PostgreSQL 17 对照全新基线与旧基线加升级的 Schema，忽略列顺序后相同；重复升级保留启用连接、默认音色、音色 ID 与账本，CLI 显式升级入口也已执行验证。
- 相关 67 项单测及 43 项 PostgreSQL 集成测试通过，Web／Worker／operations 构建通过。全量单测另有 3 项 Windows 文件权限／信号失败；本次没有改动这些模块。正式浏览器交互、真实云服务与听感未验收。
- 早先局域网升级曾被迁移连接目标与 migrator 访问限制阻塞；2026-11-03 用户授权后，已使用配置中的 `contexta_migrator` 在局域网开发库（`contexta`）完成集中结构升级与数据保留复核（#98）。历史补录仅预览未应用；staging／production 迁移与部署未执行。

## WSL 发布镜像验证（2026-10-18）

- 应用基线：远端 tag `v0.1.3`，commit `ef48db6d435f6fd5737a8102b8156d2c884f82c7`，未移动或重写 tag。发布工具另行修正 GNU tar 兼容性并增加镜像交付入口；不能表述为原 tag 的发布脚本原样通过。
- WSL2 Ubuntu 24.04、Node 22.20.0、pnpm 10.18.0、Podman 4.9.3。从该 tag 的干净源码编译 Web、Worker 和 operations，含 Next.js 类型检查；修正后的源码/编译打包约 84 秒，最大 RSS 约 3.29 GiB，编译包约 39 MiB。
- 使用与目标主机相同的固定 Node 镜像 `docker.io/library/node@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392`，实际 runtime Node 22.23.3；WSL 镜像组装使用 `https://registry.npmjs.org`。组装及导出约 83 秒，镜像包约 251 MiB。
- 镜像 ID：`sha256:870c1cf74f8aa27efbd70750d96520afc40fd35f77f78691542c571d4c70b1cc`；镜像包 SHA-256：`235b373c5c62a4735914fa7dd6cf5ab2962ff267aab9760a7b85522737c0e5e5`。源码、编译包与镜像包校验均通过；在另一套空的 rootless Podman 存储导入后 ID、版本/提交标签、`linux/amd64` 平台和 HEALTHCHECK 均保留。
- 隔离容器中验证 Web standalone、静态资源、Worker/operations 入口存在，原生 `sharp` 能生成 PNG，`/app` 未发现 `.env*`；Web `/health/live` 返回 `200 {"status":"ok"}`。未连接数据库、未运行迁移/Worker 任务、未验证 `/health/ready`，未上传镜像或改动目标主机应用。
- 发布工具回归覆盖完整镜像导入、损坏校验和、错误版本标签、错误平台、已有版本拒绝覆盖，以及显式组装/旧四制品格式兼容。`pnpm check`、`pnpm type-check`、Shell 语法检查与 diff 检查通过；最终单元测试 828 通过、2 跳过。
- 构建资产与原始日志保存在 WSL checkout 的 Git 忽略目录 `dist/releases/` 和 `dist/validation/v0.1.3/`，未覆盖 GitHub 上已发布的 `v0.1.3` assets。操作步骤见[部署流程](../architecture/deployment.md#71-可执行命令)，两种入口的边界见 [ADR 0075](../decisions/0075-build-release-images-in-wsl-by-default.md)。


## 三项目标与首次引导（2026-10-17）

- 2026-10-30：[ADR 0083](../decisions/0083-measure-practice-time-from-server-received-heartbeats.md) 已接受服务端心跳计时，替代依赖客户端设备时间的区间上报。Server 已实现心跳计时、迁移与 `11.0.0` 契约，范围与验收由 [#95](https://github.com/Olsondy/contexta-server/issues/95) 跟踪；Client 接入、协调部署及跨端／真机验收待完成，运行中的旧实例不因此自动修复。

- [ADR 0071](../decisions/0071-register-onboarding-goal-presets-and-daily-achievements.md) 的服务端实现与 UI 一致性修正随本次提交交付，实施与证据归属 [#78](https://github.com/Olsondy/contexta-server/issues/78)，父规格 [#77](https://github.com/Olsondy/contexta-server/issues/77) 保持开放。覆盖两题设置、套组和映射管理、时段并集、按日完成词、不可撤回的整体达成及旧模式兼容；当前接口以 [8.1.0 契约](../api/learning-rewards-contract.md#三项目标契约810adr-0071) 为准。
- 全量单元测试 817 项通过、2 项跳过；真实 PostgreSQL 集成测试 152 项通过、1 项跳过。工具生成的 0014、0015 已在 `contexta_test` 与本地开发库执行，开发库原有账户保持 `exempt`。Biome、类型、完整构建、migration 与契约生成物检查通过，相对 8.0.0 的兼容检查未发现破坏性变更；源文件 SHA-256 及最终命令结果见 [#78 实施记录](https://github.com/Olsondy/contexta-server/issues/78#issuecomment-6234128111)。
- UI 使用 Impeccable 并沿用现行工作台、Table、Tabs 与 CrudSheet；静态 detector 无发现，独立源码复核确认草稿保持和重复成功反馈修复，页面规范已同步。用户在 UI 一致性修正后确认提交到远端并关闭 #78；提交和关闭证据见工单。此确认不新增 Agent 浏览器、窄屏或明暗主题实测证据；未进行生产部署。
- 用户已确认 Client 领域／UI／Mock 完成；正式 remote adapter、契约来源锁定与微信联调由 [Client #55](https://github.com/Olsondy/contexta-client/issues/55) 接续，不以本次服务端测试替代跨端或真机证据。

## 运营概览与系统时区（2026-10-14）

- 首页 B、模型服务概览、统计读取与缓存，以及统一业务日历和专项迁移命令已实现；设计见 [ADR 0064](../decisions/0064-build-operational-overview-from-existing-business-facts.md)，验证与收口记录见 [#71](https://github.com/Olsondy/contexta-server/issues/71) 及子工单。2026-10-14 用户确认已完成浏览器验收并要求提交、关闭工单；同时反馈部分数据不全或不可见，明确留待后续问题单独处理，未宣称此问题已修复或数据完整性已验收。Client 跨仓适配、实际环境迁移及部署仍未完成，不表示已上线。

## 账户勋章扩展（2026-10-15，服务端交付，Client 已对接）

- 2026-10-15：实施规格已发布为 [#75](https://github.com/Olsondy/contexta-server/issues/75)，规格发布时标记 `ready-for-agent`；后续服务端交付与剩余验收见下项。
- 2026-10-15：[ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md) 初始六银一金、静默欢迎、受控欢迎补发及静态素材的工作区交付见 [#75](https://github.com/Olsondy/contexta-server/issues/75)。当时的 7.0.0 契约、790 项单元测试和 139 项真实 PostgreSQL 集成测试属于初始阶段证据；邀请授予、金色历史补发不在范围内。
- 2026-10-15：定稿原型对应的正式参数管理、有限动作／阈值授予、本地 PNG 上传及完整目录已按 [#76](https://github.com/Olsondy/contexta-server/issues/76) 实现并纳入本次源码提交，交付人工验收；UI 使用 Impeccable 并复用正式共享组件，设计工具镜像已按正式源码合并更新。当前 Server 契约为 8.0.0，Client 仍锁定 5.2.0；提交来源随后记入工单，不代表已经推送或部署。
- 本轮独立验证：807 项单元测试通过、2 项跳过；真实 PostgreSQL 集成测试 144 项通过、1 项跳过；Biome、类型、完整构建、API artifacts、素材和 migration 检查通过。Drizzle 生成的 0011、0012 已在本地测试库和开发库执行。实际 standalone HTTP 验证默认／上传新旧版本的彩色与灰度图片、缓存、CORS、未发布版本 404 和进程重启后读取；并非目标主机部署验收。兼容性检查如实报告响应标识开放及既有系统时区差异，详见 #76 实施记录。
- 2026-10-16：实现与设计文档已随提交 `06404d2` 推送至 `origin/main`；用户明确确认关闭本次服务端工单，[#76 关闭记录](https://github.com/Olsondy/contexta-server/issues/76#issuecomment-6196769740)保留实际验证及边界，#75 保持原状态。该确认不新增正式管理页浏览器或真机实测证据；Client 新目录接入、重新锁定与微信联调继续由 [Client #54](https://github.com/Olsondy/contexta-client/issues/54) 协调，目标主机挂载、重新部署／回滚、正式欢迎补发及生产部署仍属后续发布验收。
- 2026-10-16 后续确认：用户明确告知 Client 已对接实现并要求关闭 #75，已据此关闭，详见 [#75 关闭记录](https://github.com/Olsondy/contexta-server/issues/75#issuecomment-6197447833)。Client 完成的依据为用户确认，本次未新增跨仓、浏览器或微信真机实测证据；不改动关联 Client #54 状态，也不将工单关闭视为正式部署或欢迎补发已执行。
- 2026-10-16 管理补齐：用户确认按 [ADR 0067](../decisions/0067-grant-account-medals-and-report-new-awards.md#删除停用与恢复2026-10-16) 扩展删除、停用与恢复，正式页面、Server Actions／Service 与同目录交互原型已实现于工作区。未曾授予的新增勋章可删除，初始及已授予勋章保留；停用覆盖学习、新注册和欢迎补发，已有拥有者仍可取得展示定义与图片。原 #75／#76 的关闭记录保持历史状态，不用旧测试替代本轮验证。
- 本次验证：809 项单元测试通过、2 项跳过；147 项真实 PostgreSQL 集成测试通过、1 项跳过，覆盖管理权限、失败回滚、授予／删除竞争、停用后的拥有者与未拥有者目录、恢复不补发、欢迎补发跳过及账户关闭后的删除保护。类型、完整构建、API／素材／migration 检查通过；`0013` 已在本地测试库与开发库执行。原型重新构建、单独类型检查及静态渲染通过；Impeccable detector 无发现，独立源码复核的两项文档修正已评分解决，文档核对确认沿用既有设计体系。未执行浏览器或微信真机验证、正式补发和生产部署；本轮源码与验证记录随本次提交交付，远端状态以 Git 提交为准。

## 本地 GPU TTS Provider（2026-10-11）

- 按 [ADR 0059](../decisions/0059-co-locate-stateless-local-tts-provider.md) 新增可选 Python GPU 服务，安装与协议入口见 [TTS Provider 运行手册](../../services/tts-provider/README.md)。接口、鉴权、单请求子进程、超时终止/重载及内存 MP3/WAV 编码已实现；Python Ruff 和 22 项隔离测试通过，覆盖自定义模型目录与已有 FFmpeg 配置。
- 本轮 `pnpm type-check`、`pnpm build` 通过；`pnpm check` 受当前 Windows checkout 的既有 CRLF 格式差异阻断，关闭 formatter 后的 Biome 检查通过。`pnpm test` 为 729 通过、7 失败、2 跳过，失败涉及既有部署换行符匹配、伙伴素材路径/发布脚本的 `python3` 命令及生成的 OpenAPI 文本比较。本次不修改这些业务功能或批量格式化无关文件。
- 已在 Windows x64 / RTX 4070 Ti SUPER / Python 3.11.17 / PyTorch 2.9.1+cu128 / VoxCPM 2.0.3 完成实机基础验证：ModelScope 下载约 5GB VoxCPM2，清单摘要为 `9e9055b88ff324cd5c277d05b0951763643ba57a0c7910ea8aa63cd561ba4294`；`pip check` 无冲突，155 项依赖已锁定。权重随后迁移到用户指定的仓库外目录，摘要不变，下载命令复用现有权重通过；改用本机 FFmpeg 7.1.1 后完成重启、模型预热与鉴权 readiness。迁移后的 3 次回环合成覆盖两个登记音色与 MP3/WAV，响应在内存解码验证为有效单声道 48kHz 音频；两次短词请求耗时 1,156 / 1,360ms，双句请求耗时 3,797ms、音频时长 4,160ms。汇总证据仅保存在被 Git 忽略的 `services/tts-provider/verification.local.json`，不保存文本或音频；本次测量不代表吞吐量或长期稳定性基准。
- 本机服务当前只监听回环地址，未配置防火墙或开机启动。跨电脑联调、声音试听/口音/发音质量、持续批量稳定性和其他主机部署仍未验收。
- 按 [ADR 0060](../decisions/0060-use-designed-voice-references-and-serve-whole-passages.md) 修正 Provider 并接入业务端：每个音色改为引用本机用声音设计合成并安装的固定参考音频，长文本在服务内按句合成后拼接，括号按旁白朗读，模型进程故障记录异常类型；业务端新增 `contexta-tts-provider` Adapter、治理登记与管理端接入项，Provider 忙碌或重载时在 280 秒调用期限内等待。Python Ruff、隔离测试与业务端 Adapter 单元测试通过；这些修改在无 GPU 的开发机完成，参考音色模式下的真实合成、合成速度、长阅读耗时与跨机调用均未实测，上述实机数据只对应修正前的版本。
- 按 [ADR 0061](../decisions/0061-select-one-tts-engine-per-provider-process.md) 增加可切换引擎：同一套服务代码由 `TTS_ENGINE` 选择 VoxCPM2 或 Qwen3-TTS，各用独立 Conda 环境；Qwen3-TTS 美音使用预置音色，英音使用设计参考音频，自行下载的模型可用 `--adopt` 登记。隔离测试 34 项通过；Qwen3-TTS 引擎按 qwen-tts 0.1.1 的接口实现，未实机验证。
- 按 [ADR 0062](../decisions/0062-ship-american-english-audio-only-for-mvp.md) 确定 MVP 只交付美式英语音频：实机试听确认 Qwen3-TTS 设计不出英音，VoxCPM2 能得到英式腔调但单词仍按美式读法发音。两个引擎移除英音音色，管理端词条详情不再为未要求的音频位置显示标签。Qwen3-TTS 的声音设计命令已在实机运行通过；两个引擎带参考音色的服务启动与合成、跨机调用和美音质量仍未验收。Client 侧的展示与回退另行处理。
- Qwen3-TTS 引擎只保留三个 Aiden 预置音色，移除按参考音频合成的对比音色：实机试听确认 VoiceDesign 设计的候选与 Base 模仿这些候选的结果都是美音，Base 对所选的 Aiden 方案没有作用。运行时只加载 CustomVoice，启动不再要求任何参考音频；Base 仅在登记了按参考音频合成的 Qwen 音色时才加载。隔离测试 42 项通过，并以假模型模拟了无参考音频时的启动与合成；该引擎的 HTTP 服务仍未在实机启动验证。
- 本地 GPU Provider 已在实机启动并接入本地管理端，连接检查以三个 Aiden 音色各合成一段通过；试用发现并修正了两个问题：文本预处理丢弃换行导致词卡阅读的标题与正文连读（现在按段落分别合成，段落间停顿 0.6 秒），以及固定种子使读错的音频无法通过重新生成修正。为此新增按音频位置替换：管理端音频操作改为可多选的音频列表，支持单行、所选和全部替换；合成接口增加通用的 `take`，本地 Provider 据此换用种子。业务端单元测试与 Provider 隔离测试通过；段落停顿、`take` 的实际听感和单条替换的端到端流程尚未在实机验证。
- 实机试用确认单条替换与 `take` 的端到端流程可用，同时暴露出孤立单词的读法问题：Qwen3-TTS 的 Aiden 把 thank 读成 tank，换一个 `take` 仍然读错；业务端发送的文本经逐字节核对无误。两轮对比试听表明全小写的孤立单词偶尔读错或丢失词尾辅音，只加句号不够，写成首字母大写并加句号的一句话后读对，Provider 因此在合成前自动这样处理只含一个单词的段落。另外确认同形异音词（如 polish）在孤立状态下只有一种读法，没有自动的解决办法，需要审核时逐个试听。证据与处理见 [TTS Provider 运行手册的已知问题](../../services/tts-provider/README.md#已知问题)。这些结论来自少量样本，单词发音的批量质量仍未验收。
- 按 [ADR 0068](../decisions/0068-use-one-designed-local-voice-for-all-mvp-audio.md) 选定 MVP 音色：全部音频使用本地设计音色 `qwen-en-us-magnetic-v1`（管理端显示为“美式青年音”），不使用云端语音服务。实机对比了本地 Aiden、本地设计音色和腾讯云三档音色，逐项对照词典复核：设计音色的 24 个单词全部读对，真实的词卡阅读与题目语境试听无误；句子里的同形异音词有个别误读且换 `take` 无法修正，作为已知局限接受。Provider 新增 `TTS_VOICES` 以只加载所需模型，移除试验性的 Aiden 指令音色。批量质量仍只有小样本证据，管理端完整生成流程尚未用该音色走通。

## ADR 状态核对（2026-10-10）

已扫描全部 56 份 ADR，并对含“待确认 / 待实现 / 待实施”的状态核对当前代码、相关测试和工单收口记录。实现与工单已更新，但部分 ADR 头部未同步，且混用了决策是否接受、实现进度和投放验收，导致已交付功能继续显示待实现。本次修正的 ADR 状态记录决策及后续替代关系，实现与剩余验收由本页维护；本次未重新执行历史迁移、真实 Provider、浏览器或生产部署。

| ADR | 核对结果与证据 | 剩余范围 |
| --- | --- | --- |
| 0014 | 显式模型选择与冻结已实现；`execution-model-service.ts`、`governance-runtime.ts` 与 `test/provider-governance.integration.test.ts` 覆盖，内容模型来源后由 ADR 0042 修订 | 真实模型与最终交互验收 |
| 0016、0025 | 按词本 Release、词卡阅读与逐题语境分离已实现；入口见[内容生命周期](../architecture/content-lifecycle-and-agent.md)，回归见 `test/content-package-v2.test.ts`、`test/client-content-api.test.ts` 与 `test/configurable-agent.integration.test.ts` | 真实语言质量、Client 联调及正式发布 |
| 0026 | 关闭申请、取消、Finalizer、匿名化 Participant 与清理函数已实现；2026-11-21 补齐 Operations 调用、构建及分环境 timer／oneshot 模板，见[本页验证记录](#账户到期关闭与身份记录留存2026-11-21) | [#68](https://github.com/Olsondy/contexta-server/issues/68) 的代码与本地 PostgreSQL 入口验证已补齐；两个环境的实际定时触发、异常与主机重启恢复仍待人工验收，不代表自动关闭已上线 |
| 0030、0031、0032 | 取消注销不签发 Session、账户唯一新词统计、资源型幂等读取当前投影已实现；代码在 `learner-identity/service.ts` 与 `learning-facts/service.ts` / `repository.ts`，相关身份和学习事实测试覆盖 | 真实身份 Provider 与 Client 联调 |
| 0035 | S3-compatible 存储、上传 / 播放、容量保护、清理和备份恢复路径已实现；第三方 WebUI 由 ADR 0036 修订，音频审核由 ADR 0038 修订 | [部署流程](../architecture/deployment.md)仍要求目标主机、真实 Garage、异机恢复演练和 Client 联调；ADR 0036 的待实机验收状态正确 |
| 0043、0048 | 历史能力已分别由 ADR 0051 的学习用途、ADR 0049 的伙伴与形态取代；不应继续显示旧装扮“实施中” | 后续范围随取代它们的决策验收 |
| 0047、0050 | 奖励、XP 预告、题型规则、等级和每日统计的服务端实现已完成；父工单 [#10](https://github.com/Olsondy/contexta-server/issues/10) 与 [#33](https://github.com/Olsondy/contexta-server/issues/33) 已关闭，后者记录 #34–#41 及 PR #42–#49 全部合并。0050 的“提议，待确认”已过时 | 正式投放数值、各环境参数初始化与 Client / 人工验收；见[奖励契约](../api/learning-rewards-contract.md#按环境初始化-adr-0050-参数) |
| 0049 | 服务端伙伴目录、免费与积分获取、形态解锁 / 选择、素材清单均已实现。第二只免费伙伴可后续领取，等级配置由 ADR 0050、名称编辑由 ADR 0052 决定，已发布素材见[素材记录](../../resources/buddies/README.md) | 2026-11-06 用户真机确认全部伙伴（含进阶形态领取）与勋章图片正常显示，[#24](https://github.com/Olsondy/contexta-server/issues/24#issuecomment-6675786889) 与父规格 [#19](https://github.com/Olsondy/contexta-server/issues/19) 已关闭；下载域名、线上缓存／流量与勋章目录挂载随部署验收 |
| 0051 | 用途隔离、多用途方案、自动登记与整本替换保护已实现；父工单 [#50](https://github.com/Olsondy/contexta-server/issues/50) 及 #51–#56 已关闭。选词来源由 ADR 0055、发布交互由 ADR 0056 继续修订 | 工单收口保留的管理端人工检查、真实模型效果与微信词本页验收；0056 当前改动仍在工作区，不能视为已提交或已验收 |
| 0053 | 追溯、审计、ID 查找、首次响应耗时与决策视图已实现；父工单 [#57](https://github.com/Olsondy/contexta-server/issues/57) 记录 PR #65 合并、#58–#64 关闭。查找入口后由 ADR 0054 修订 | 工单明确保留浏览器视觉人工验收 |
| 0058 | 2026-10-11 新增：今日汇总 `GET /api/v1/me/today`、词本的开始学习时间与累计答题数、账户累计学完词数已实现，契约升至 `5.2.0`；工单 [#70](https://github.com/Olsondy/contexta-server/issues/70)，`test/today-summary.integration.test.ts` 覆盖归日、词本归属、兑换扣减与跨日累计 | 已吊销词本未单独写集成用例；Client 接入、契约锁定与真机联调 |

ADR 0033 中的 H5 短信登录暂缓仍是现行范围，不属于漏更新。账户关闭调度是本次发现的实现缺口；其余真实 Provider、真机、端到端和生产项属于未完成验收，不能因实现工单关闭而统一标成完成。

## 已完成范围

| 能力 | 当前完成度 |
| --- | --- |
| 内容运营助手 | 已实现生成要求澄清、业务查询、持续会话和内容方案确认 |
| 多方向词本生成 | 一份方案可确认多个训练方向；确认时按方向创建词本与执行组，Worker 生成独立草稿，审核和 Release 按词本方向隔离；真实 PostgreSQL 与 Mock Provider 闭环已验证，真实模型语言质量与人工交互仍待验收 |
| Agent 配置与模型服务 | 已按 ADR 0046 改为代码定义结构、运营直接编辑且即时生效的文案配置，另有显式模型选择、密钥管理与调用观察；TTS Recipe 槽位规则已作为 Recipe 音频要求接入，TTS Provider/音色已复用模型服务的版本、加密、诊断、环境和激活治理，讯飞 WebAPI 已具备两种官方鉴权，腾讯云 TTS 已通过官方 SDK 接入 TextToVoice；两者均支持逐音色技术连接检查 |
| 后台内容生成 | 已接通真实 Provider 与非生产 Mock、任务控制、完整草稿落库；Batch 可显式冻结自动 TTS 选择并在 Draft 事务内登记后续任务，同一 Worker 已接入自动/手动 TTS、筛选范围 TTS 批量导出、部分 MP3 导入、不可变 Audio Asset/Revision 槽位绑定和讯飞/腾讯云调用事实；少量已选内容实时生成相同签名 ZIP 且不建任务，统一 Object Storage Provider 支持非生产 Fake 和真实 S3-compatible Adapter，音频写入 `media`，异步交换包写入私有 `transfer`；Draft Release 激活前自动校验音频交付完整性并冻结到 v2 Snapshot，已认证 Client 可按 Release 或有效冻结 Session 语境换取短期播放地址；单机 Garage 已补容量写保护、精确保留清理及可配置异机备份/隔离恢复路径 |
| 可选音频发布 | [ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md) 已接入发布计划、激活、v2 Snapshot 与管理端；Client [ADR 0027](../../../contexta-client/docs/decisions/0027-treat-release-audio-as-optional-learning-content.md) 已保留可空引用并移除虚假播放入口。真实播放器、微信真机及两端真实 API 联调仍待验收 |
| 执行快照边界 | Revision 展示、审核、TTS 与 Release 已脱离完整 `generation-input.v1` 解析；任务中心展示 Batch 冻结摘要与 Run 诊断，重试来源和原始 Batch 归属使用正式关系字段 |
| 内容检查与审核 | 已实现生成内容展示、警告处置、单条送审和词本分页批量送审事务；通用模块编辑仍待完成 |
| 词本预设封面 | 已实现十张预设、创建随机分配、旧词本回填与手动更换；人工交互验收待补 |
| 学习奖励与账户等级 | [ADR 0050 工单 #33](https://github.com/Olsondy/contexta-server/issues/33) 的服务端代码、Admin 参数、按题预告与七日统计已实现；验证和合并顺序见各子工单关联 PR。Client 同步、人工 UI 验收及各环境初始配置仍待完成 |
| 对话轨迹 | 已完成验收，2026-09-08 经用户确认收口并原路径归档 |

真实 Provider 已完成工程接入；语言自然度、原创性、难度和教学价值的正式质量验收仍未完成。

## 验证证据与限制

- 2026-10-11 [ADR 0057](../decisions/0057-publish-approved-content-with-optional-frozen-audio.md) 的可选音频发布已完成。回归见 [`test/publish-plan.test.ts`](../../test/publish-plan.test.ts) 与 [`test/configurable-agent.integration.test.ts`](../../test/configurable-agent.integration.test.ts)，覆盖无音频、部分音频、损坏资产与存储不可用拒绝、同 Revision 音频换版及旧 Release/Session 不变。`pnpm check`、`pnpm type-check`、`pnpm test --maxWorkers=2`（736 项通过、2 项按原配置跳过）、`pnpm test:integration`（126 项通过）、`pnpm build`（含 standalone 资产复制、Worker 与运维工具）、`pnpm api:check`、`pnpm db:check` 与测试库迁移通过；migration 生成确认无 Schema 变化。初次同时运行构建与默认并发测试出现超时及后续连带失败，分开执行后全部通过。Client 已同步四个正式无音频/部分音频夹具，两端文件 hash 一致；本地只读发布计划确认「学术阅读词汇」的两个已批准词条均可发布，未实际激活该词本。未执行浏览器、微信真机、真实音频播放或两端真实 API 联调。

- 2026-10-04 任务中心最终 B 卡片方案已接入，页面组合见 [任务中心 UI](../design/UI_DESIGN.md#任务中心)，真实字段与统计口径见[任务中心批次的数据口径](../architecture/content-lifecycle-and-agent.md#任务中心批次的数据口径)。`pnpm check`、`pnpm type-check`、`pnpm test --maxWorkers=2` 和 `pnpm build` 通过；PostgreSQL 集成测试 104 项通过，`pnpm db:check` 与测试库迁移通过，migration 生成确认无 Schema 变化。默认并发全量检查出现导入与钩子超时，降低并发并分开执行后通过。零任务组件回归另行通过；清除 Webpack 缓存后重新构建，已核对产物包含四列网格、饼图尺寸和共享悬停样式。未执行浏览器自动化，正式界面待人工验收。原型选择记录保留在本地 `docs/task-center-card-prototype` 分支，正式页面不包含原型切换器或示例数据。

- 2026-10-03 助手配置 B 方案已接入；页面组合见 [UI 规范](../design/UI_DESIGN.md#助手配置)，回归见 [`test/agent-copy-workbench.test.tsx`](../../test/agent-copy-workbench.test.tsx)。`pnpm check`、`pnpm type-check`、`pnpm test --maxWorkers=2`（568 项通过、2 项跳过）和 `pnpm build` 通过。未修改配置 Service、数据库或权限；未执行浏览器自动化，用户已确认 UI 验收（2026-10-03）。

- 2026-10-03 学习者管理 C 方案已接入：列表与 URL 驱动的账户详情抽屉，旧详情链接兼容；界面组合见 [UI 规范](../design/UI_DESIGN.md#学习者管理)，回归见 [`test/learner-management-page.test.tsx`](../../test/learner-management-page.test.tsx)。`pnpm check`、`pnpm type-check`、`pnpm test --maxWorkers=2`（554 项通过、2 项跳过）和 `pnpm build` 通过；默认并发测试中既有 `operator-note` 测试导入超时，降低并发后完整套件通过。未修改账户 Service、数据库或 Client 契约；未执行浏览器自动化，用户已确认 UI 验收（含 Tab 内容淡入与标题滑动）。

- 2026-10-03 词本发布 B 方案已接入；页面组合与 #55 后续接入边界见 [UI 规范](../design/UI_DESIGN.md#词本发布)，回归见 [`test/release-workbench.test.tsx`](../../test/release-workbench.test.tsx)。格式、类型检查通过，单元测试 542 项通过、2 项按原配置跳过。环境权限恢复后，标准 `pnpm build` 全流程通过（Web standalone 资产、Worker 与运维工具）。未执行浏览器自动化，UI 待人工验收；未实施 ADR 0051 整本发布保护或更改候选读取逻辑。
- 2026-10-03 [#55](https://github.com/Olsondy/contexta-server/issues/55) 整本发布保护已接入：新草稿以当前公开版为基线，候选读取改为全量成员，缩减公开集合须确认并由激活事务重新校验。回归见 [`test/release-baseline.test.ts`](../../test/release-baseline.test.ts)、[`test/release-replacement.integration.test.ts`](../../test/release-replacement.integration.test.ts) 与 `test/configurable-agent.integration.test.ts` 的发布链路；UI 待人工浏览器验收。

- 2026-10-02 词条审核 B 方案已接入，菜单同步命名为“词条审核 / 词本发布”；回归覆盖见 [`test/review-page.test.tsx`](../../test/review-page.test.tsx)，界面组合见 [UI 规范](../design/UI_DESIGN.md#词条审核)。格式、类型、单元测试与构建通过，用户已确认 UI 验收；未执行浏览器自动化。

- [ADR 0050 发布工单 #41](https://github.com/Olsondy/contexta-server/issues/41)：汇总代码、迁移、API 制品与兼容性验证。管理端遵循 Impeccable 检查；未执行浏览器、Client 跨仓联调或生产配置。正式投放前仍须确认建议门槛，操作入口见[奖励契约](../api/learning-rewards-contract.md#按环境初始化-adr-0050-参数)。

- [ADR 0039](../decisions/0039-separate-generation-execution-snapshots-from-content-read-models.md) 纠偏分支已用真实历史 Revision 验证旧 Run 列表与关系化内容投影可读，并以真实 PostgreSQL 集成测试覆盖缺失 `targetDirections` 的旧快照不阻断内容读取、当前与历史内容契约隔离及重试关系字段；完整自动检查、迁移重建与构建证据记录在对应提交。未执行浏览器自动化。
- [词本预设封面工单 08](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/content-review-release/issues/08-deliver-wordbook-cover-library.md#verification)：本轮常规检查、真实 PostgreSQL 迁移/集成验证与 standalone 资产校验通过；人工浏览器验收、Client HTTPS URL 组装与正式 API 联调仍待后续完成。

- [词本批量提交审核记录](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/bulk-wordbook-review/spec.md)：词本成员固定每页 50 条，可跨页明确选择最多 100 个合格 Draft；真实 PostgreSQL 验证了整批回滚、题目状态同步及逐项/汇总审计。浏览器 E2E 继续随统一基线建立后补充。
- [会话任务摘要本轮记录](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/session-controls-and-progress/spec.md#2026-09-08-后续会话任务摘要)：已实现当前会话活动批次及重试摘要、批准后定位与面板局部轮询；自动验证结果由该记录维护，尚未执行人工浏览器验收。停止回复强化已接入取消检查及终态确认，验证见同一记录；历史公开过程恢复继续暂缓。

- [Agent 文案配置记录](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/agent-copy-configuration/spec.md)：2026-09-25 完成结构归代码、文案版本与即时生效、Conversation 冻结解析后配置、训练方向与学习目标纠偏，以及带补充说明重新生成；迁移基线已重建，本地库按保留范围逐表核对后切换。自动检查通过；未执行浏览器验收，配置页与任务中心的人工验收仍待完成。
- 任务中心重设计记录：[task-center-ux-review/spec.md](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/task-center-ux-review/spec.md)（2026-09-08 用户要求 UI 重构阶段收尾，设计镜像已刷新；自动检查通过，人工浏览器验收与局部字号/组件契约复核继续由工单 02 维护）。
- [对话轨迹重构任务](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/content-operations-agent-trace/spec.md)与[收口工单](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/content-operations-agent-trace/issues/06-complete-trace-rollout.md)：2026-09-08 用户确认轨迹重构全部完成验收，六个工单已收口；当次自动验证记录保留，未补造新的浏览器执行证据；[性能基线](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/content-operations-agent-trace/performance-baseline.md)保存本地 PostgreSQL 测量。
- [Agent 业务模拟入口](../../scripts/agent-simulator/README.md)：2026-10-01 按当前 Service/Worker 实现提取独立 CLI，支持逐步对话、确认方案、执行指定批次、查看 Draft 与显式重试；旧联调脚本及相关本地记录已移除。本次迁移完成自动检查与只读入口验证，未重新调用真实模型，不代表语言质量、审核或发布验收通过。
- 可重复 Playwright E2E 尚未建立；正式 Release、Client API 与生产部署仍需各自实现或验收。TTS 与对象存储的设计已由 ADR 0034/0035 接受，ADR 0038 确认音频不进入人工审核，ADR 0040 区分实时已选导出与后台筛选范围批量导出；Capability 冻结、Batch 自动衔接、手动 Fake TTS tracer、自包含签名 ZIP、部分 MP3 直传导入、Revision 音频一致性约束、Provider/音色治理、讯飞 WebAPI 与腾讯云 TTS Adapter/调用事实、S3-compatible Object Storage Adapter、Release 交付校验、v2 Snapshot 与已认证短期播放入口已接入。真实 PostgreSQL 已验证对象损坏/不可用、历史 v1 读取、新快照不受后续绑定替换影响、播放授权、限速与吊销边界；真实 Garage 浏览器直传/播放 smoke、讯飞/腾讯云账号调用限制、额度与商用条件及 Client 跨仓联调仍未验收。历史验证记录只证明当次范围，不替代后续提交检查。

## P0 实现完成与后续验收

P0 Server 的领域与 API 实现按当时规格于 2026-09-20 统一归档。2026-10-10 核对发现账户关闭与过期身份记录清理的常驻调度尚未接入，见上方 ADR 状态核对；该缺口仍需实现。其余工作从最终浏览器稳定化、真实 Provider、Client 跨仓联调和生产发布验收继续；这些验收边界不反向重开已完成的实现工单。提交与数据库检查触发条件统一遵守 [AGENTS.md](../../AGENTS.md#development-and-verification)。

### 1. 内容审核与 Release 闭环（已完成）

- 已按归档的[内容纠偏、审核与 Release 规格](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/content-review-release/spec.md)完成词卡阅读/逐题语境纠偏、学习优先级、统一 Readiness、批量批准、不可变 Release、紧急吊销和预设封面实现。
- 当前受影响 Draft 保持不可发布并重新生成；真实语言质量继续由人工验收，不以结构测试代替。
- 历史实现分支为 `feat/content-review-release`，并拥有第一批 migration 顺序。

### 2. 学习者身份与账户生命周期（领域与 API 已完成，后台调度待接入）

- 已按归档的[学习者身份规格](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/learner-identity/spec.md)完成独立 Learner Account、微信静默登录、既有 H5 QQ OAuth、Client Session、默认资料、微信手机号、管理端用户支持和注销领域协调。到期关闭与留存清理函数尚未接入常驻调度，不能将函数测试通过视为自动执行闭环。
- 微信与 QQ 在 P0 是两个独立账户，不绑定、不合并；H5 本地访客数据不导入服务端。自定义头像等待后续媒体上传范围。
- `feat/learner-identity` 已合并到 `main`：领域 Service、Provider Adapter 契约、管理端支持入口、注销协调 seam、正式 migration、真实 PostgreSQL 集成验证及关闭清理函数均已交付；手机号纠偏已补齐首次绑定 `phoneCode`、换绑 `loginCode`、响应幂等和账户锁内并发复核。正式 Provider Adapter 与 Client API 已进入 `feat/client-api`，真实 Provider 和浏览器验收仍单独处理。

### 3. 正式学习事实（已完成）

- 已按归档的[学习事实规格](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/learning-facts/spec.md)完成单词级 Session、追加事件、幂等与并发、完成/复习、进度、收藏、Current Wordbook、统计和吊销/注销联动。
- 不同单词允许同时进行；skip/defer 保持 pending 且不产生 needsReview；Revision 更新不展示旧题，紧急吊销阻断全部训练内容，同时为有学习历史的用户保留 Word、基础发音和 Sense 白名单只读浏览。
- `feat/learning-facts` 已完成领域实现和自动化验证：冻结 practice/review Session、追加事件与并发门禁、完成/复习投影、进度/收藏/Current Wordbook、账户级七日新词统计、Release 激活与吊销 participant、账户关闭匿名化及批量活动摘要 reader；后续纠偏补齐按账户恢复冻结 Session、聚合 learning-state 与单 Word 状态查询。正式 `/api/v1` 已进入 `feat/client-api`，Client 联调仍在其后。

### 4. Client Experience 与正式 API（Server P0 已完成）

- 正式 Client API 已实现 27 个 `/api/v1` Route Handler、Endpoint Registry、Client Experience Assembler、正式身份 Provider Adapter、确定性 OpenAPI 与契约夹具，并完成严格幂等、安全复核、生产构建及真实 PostgreSQL 验证；其中已认证音频播放入口由当前 TTS 工单补充，原始交接 commit/hash 见 [Client API 工单 06](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/client-api/issues/06-publish-contract-fixtures.md)。真实微信/QQ Provider、真实 Garage 与 Client 跨仓联调不以 Fake 测试代替。
- 前置内容查询已由 `ClientReleaseReader` 提供 available/吊销状态、绑定 Release 的分页和冻结 Item；API 分支必须继续通过 Assembler 做公开字段白名单映射，不能直接返回内部快照。
- Client 再按 [`server-api-integration` 规格](https://github.com/Olsondy/contexta-client/blob/fd419c52e4338feab22b1ee1c075f4fa6e8f78bd/.scratch/server-api-integration/spec.md)锁定 OpenAPI，接入微信/QQ、账户 UI、正式内容与学习事实、判断题、逐题语境和吊销体验。
- 历史分支依赖、共享文件所有权与实施顺序见已归档的 [P0 Worktree 交接](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/product-delivery-p0/worktree-handoff.md)。

### 5. 最终浏览器稳定化与交付验收

1. 在主要功能和关键页面形态稳定后，建立隔离真实 PostgreSQL、Mock Agent、固定管理员/业务夹具的 Playwright E2E 基线；CI 不调用真实 LLM、TTS 或对象存储服务。
2. 自动化覆盖管理员登录/RBAC、学习者支持入口、内容运营 Chat Tool Activity、Objective 暂停/恢复、`scheme-clarification.v4`、会话轨迹、查询 Direct Answer、Proposal、最终词条/模型确认、Approved Scheme 与任务原子创建、独立任务中心、Worker 收敛、取消/retry、内容审核、Release 和可在浏览器稳定运行的 Client 关键读取链路。
3. 最终统一执行 Light/Dark、键盘焦点、reduced-motion、390px、无页面横向滚动和可访问性检查，并为失败保存 trace、截图和必要日志；只有该波次通过后，最新交互和管理端关键流程才可标记浏览器验收完成。

### 后续独立范围

MVP 后已确定但尚未排期的能力统一见[MVP 后能力](post-mvp-capabilities.md)，不作为本阶段验收项。

- Revision 通用模块结构化编辑按已确认 Q81 后置，不作为当前 P0 主线前置。
- TTS 内容补全与单节点 Garage 私有对象存储的设计已接受，见 ADR 0034/0035；ADR 0038 取消音频人工审核和 Review 门禁，ADR 0040 将实时已选导出与后台筛选范围批量导出分离；实现与验证记录已归档于 [TTS 内容生成工单](https://github.com/Olsondy/contexta-resources/blob/main/archive/server/scratch/tts-content-generation/spec.md)。TTS Capability 冻结、Batch 自动衔接、自动/手动 TTS Job/Item、Audio Asset、Revision 槽位、stale 检测、条件绑定、并发去重、失败补全、显式替换、送审后补齐、自包含签名 TTS ZIP、部分 MP3 直传导入、Provider/音色治理、讯飞 WebAPI 与腾讯云 TTS Adapter/调用记录、私有 S3-compatible `media` / `transfer` 存储、Release 交付完整性门禁、v2 Snapshot 音频引用、已认证短期播放入口、70%/80% 容量门禁、对象保留及异机备份/恢复脚本已经实现；真实讯飞/腾讯云账号、Garage/CORS/播放 smoke、真实异机备份与恢复演练和跨仓联调仍待最终验收。自定义头像仍不在该媒体范围内。
- 2026-09-14 产品修订：当前发布与验收聚焦微信小程序，H5 正式入口和手机号短信登录暂缓；既有 QQ OAuth 实现保留但不作为当前上线目标。未来短信登录复用微信先行绑定的手机号账户；H5 手机号账户先存在时，另一微信账户绑定同号必须拒绝，不提供 QQ/微信/手机号账户合并、资产迁移、小程序码绑定、canonical account 或 H5 本地访客数据导入。详见 ADR 0033。
- 词条文件导入需要单独确认格式、来源追溯、版权和幂等边界，不与真实 Provider、Release 或 Client API 静默捆绑实现。
- Sentry、正式 CI/生产 PostgreSQL 17 演练和生产上线清单在功能与最终 E2E 稳定后单独完成；现有 Podman/发布运行手册不等于生产已经验收。

## 范围与验收边界

- 不提供面向公众的 Chat、实时生成或 Client Agent，不自动送审、批准或发布。
- 环境月预算、费用配额与通用工作流平台不在当前范围；产品与工程约束见 [PRODUCT.md](../../PRODUCT.md) 和 [AGENTS.md](../../AGENTS.md)。
- 学习者账户、微信/QQ独立登录、微信手机号、正式学习事实、发布和 Client API 按上述任务分别验收，不因内部生成链路完成而视为已上线；账户合并、本地导入与媒体能力不在本轮。
- 各任务的验收标准与执行证据记录在对应规格或工单，正式 API 契约由 Client 联调单独冻结；本页不复制测试清单或实现细节。
