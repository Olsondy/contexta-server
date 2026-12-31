# PostgreSQL bootstrap

## 基础词条登记方式升级（ADR 0095）

已执行旧基线的本地开发库在备份后运行 `pnpm db:upgrade:word-registration`。入口只接受本机 `contexta`／`contexta_test`，使用 `.local/database.env` 的 migrator，独立执行 [`upgrade-word-registration.sql`](upgrade-word-registration.sql)，不重跑基线、不修改 `drizzle.__drizzle_migrations`，不新增迁移文件或日志项。

用户于 2026-11-14 确认全部历史词条均为 Agent 生成。首次补列以 `agent` 为临时默认值，使现有记录统一标记；随即将后续插入默认值改为 `manual`。字段非空且仅接受 `agent`／`manual`。重复执行不会改写已有登记方式、登记人、时间、归档状态、内容或审计。空库直接从 `0002_content.sql` 获得最终字段定义，Drizzle 快照由工具生成。

管理端手工登记为 `manual`；方案确认仅将 Agent 推荐的新词记为 `agent`，运营提供词表的新词记为 `manual`；复用词条不覆盖首次方式。此入口不处理远端环境，非空远端数据库升级须独立安排。

## 内容主题结构升级（ADR 0091）

已执行旧基线的本地开发库使用 `pnpm db:upgrade:content-themes` 补齐功能结构。入口只接受本机 `contexta`／`contexta_test`，使用 `.local/database.env` 的 migrator；执行前备份。它独立执行 [`upgrade-content-theme-structure.sql`](upgrade-content-theme-structure.sql)，不重跑七份基线、不修改 migration 账本，也不执行历史归属映射。

升级创建主题与场景范围修订表，补齐词本、Revision、用途执行组的归属列、外键、索引及不可变保护。历史记录的新列保留 NULL；`creation_method` 仅为后续插入设置默认值，不将旧内容猜测为人工录入。旧 `words.source_id` 保留历史值，仅解除必填，以允许新代码登记无来源的基础词条。额外 INSERT 触发器要求新词本／Revision／用途执行组遵守最终归属契约，不妨碍旧记录的非归属字段编辑。

这是供功能手动验收的临时结构，不是历史转换完成：旧内容、旧词本及任务组尚未关联主题，依赖主题关联的界面可能不显示这些旧记录，旧任务也不应继续生成。#107、#105、#111 的历史盘点、映射与转换仍等待用户通知。后续转换须受控处理归属不可变触发器，再核验并收紧 NOT NULL、移除旧来源列和本次 INSERT 过渡触发器／函数，与最终空库基线对齐；不能直接给旧行批量填入猜测主题。

2026-11-11：本地开发库 `contexta.public` 已执行结构升级。执行前备份及逐表摘要位于 Git 忽略的 `.local/database-backups/20261111-content-theme-structure/`。隔离 PostgreSQL 测试覆盖旧结构升级、重复执行、历史字段保留、新写入必填及外键校验；此记录不表示历史内容已转换或远端已部署。

### 已映射历史数据的最终切换

历史词本、Revision 和用途执行组先按已审查证据补齐确切主题。旧执行组还必须有 `generation_batch_purpose.ownership_migrated` 审计，记录方案、用途、词本、来源、主题和范围 ID；只有这些信息全部匹配，旧 Run 才能通过兼容路径继续。人工重试把归属冻结到新 Run 并记录映射审计 ID，原 Run／Scheme 及其 hash 不改写。未确认主题的旧提案保留历史记录，确认时要求在新需求中重新澄清，不能从同名或相似场景推测主题。

完成映射并获准转换后，停止 Web／Worker，等待在途工作结束，再使用本机 migrator：

```bash
pnpm db:finalize:content-themes preview .local/database-backups/<operation>
pnpm db:finalize:content-themes rehearse .local/database-backups/<operation>
# 将 before.dump 恢复到隔离库并核对；保存 restore-verification.json 后执行
pnpm db:finalize:content-themes apply .local/database-backups/<operation>
```

`preview` 不写数据库：保存备份、旧 Word→Source 登记证据、逐表摘要、归属与旧提案处置清单。`rehearse` 完整执行最终 DDL 和审计后回滚，保留演练记录。`apply` 校验备份、登记证据及演练的 hash，并要求 `restore-verification.json` 中的 `backupSha256` 与备份一致、`verified: true`；该文件只能在真实恢复并核对之后生成。恢复验证须覆盖备份全部表、迁移账本和序列，并比较最终转换结构与七份空库基线的列、约束、索引、枚举、函数、触发器及权限；不能只确认 `pg_restore` 命令退出成功。

最终事务锁定业务表、拒绝未完成任务或过期清单，依次移除已留档的 `words.source_id`、收紧归属必填约束、删除过渡 INSERT 保护，再核对业务数据和写入审计。来源记录本身保留。实际结构与恢复演练中的新空库目录一致后，另一个事务复核结构与原账本，按 ADR 0045 同步既有七行的 hash／时间，保留账本行 ID；不会重跑建表。该阶段可在中断后重入，只有结构核验通过才会同步账本。账本同步只对齐七份领域基线；之后新增的 migration（如 ADR 0093 的 `0007_revision_numbers_per_content_scope`）在切换完成后由 `pnpm db:migrate` 正常执行。

操作幂等；同一操作 ID 的清单发生变化会拒绝。脚本不生成内容，也不处理远端环境。恢复失败、映射不明或对账失败时保留原库，先解决原因再执行；提交事务后的整库回退只可在恢复点之后没有新业务写入时使用。

## 本地 Homebrew PostgreSQL

`bootstrap-local.sh` 初始化 Contexta 本地 PostgreSQL，并且可以重复执行。脚本同时在 `.env` 中生成或保留 Better Auth secret，但不会创建管理员账号。

```bash
brew services start postgresql@14
pnpm db:bootstrap
```

数据库完成后，创建或轮换管理员：

```bash
cp deploy/host/admin-bootstrap.env.example .local/admin-bootstrap.env
# 编辑 .local/admin-bootstrap.env，填入真实邮箱与至少 12 位密码
pnpm admin:bootstrap
```

`pnpm admin:bootstrap` 在终端未同时提供 `ADMIN_BOOTSTRAP_EMAIL` 与 `ADMIN_BOOTSTRAP_PASSWORD` 时，读取 `ADMIN_BOOTSTRAP_ENV_FILE` 指定的文件；未指定时读取 Git 忽略的 `.local/admin-bootstrap.env`（文件存在才读取）。成功后会立即把文件中的密码清空，避免真实密码残留或误提交；示例占位值（`admin@example.com` 和 `change-me...`）会被拒绝。需要有意轮换该管理员密码并撤销旧 Session 时，把文件中的 `ADMIN_BOOTSTRAP_RESET_EXISTING` 设为 `1`；默认重复邮箱会拒绝。CI 或其他不便于写文件的场景仍可在终端直接传入环境变量，终端变量优先于文件，文件只补齐缺失项；把 `ADMIN_BOOTSTRAP_ENV_FILE` 设为空值时完全不读取、也不清空该文件。

脚本会：

1. 查找 Homebrew PostgreSQL；
2. 创建或复用 `contexta` 数据库；
3. 创建三个最小权限角色：
   - `contexta_migrator`：migration 和 Schema owner；
   - `contexta_app`：Web/Worker 表数据读写；
   - `contexta_mcp_reader`：表只读；
4. 配置角色超时、连接数和 MCP 只读事务；
5. 把本地随机角色密码和 migration 连接保存到 Git 忽略的 `.local/database.env`（目录 700、文件 600）；
6. 把应用连接、Better Auth URL 和随机 secret 写入 `.env`；
7. 执行 `pnpm db:migrate`；
8. 更新 PostgreSQL 本地 TCP 认证为 SCRAM。

`.local/database.env` 由脚本生成，不再提供模板。它包含 `CONTEXTA_DATABASE_NAME`／`HOST`／`PORT`、`CONTEXTA_MIGRATOR_ROLE`／`PASSWORD`、`CONTEXTA_APP_ROLE`／`PASSWORD`、`CONTEXTA_MCP_READER_ROLE`／`PASSWORD` 与 `MIGRATION_DATABASE_URL`（migrator 连接，供 `pnpm db:migrate`、`drizzle-kit` 和本地升级脚本使用）。Web/Worker 只加载 `.env`，不会读取该文件；不要把 `MIGRATION_DATABASE_URL` 或 migrator／reader 密码写入 `.env`（ADR 0005）。终端显式传入的 `MIGRATION_DATABASE_URL` 优先于文件。

品牌或工程标识迁移时，可以显式从现有本地数据库克隆一次：

```bash
CONTEXTA_CLONE_DATABASE_FROM=toelix \
CONTEXTA_CLONE_OWNER_FROM=toelix_migrator \
CONTEXTA_CLONE_APP_ROLE_FROM=toelix_app \
CONTEXTA_CLONE_READER_ROLE_FROM=toelix_mcp_reader \
pnpm db:bootstrap
```

克隆参数默认关闭。脚本只在目标 `contexta` 数据库尚不存在时使用模板克隆，并只在新库内转移对象所有权、撤销继承的旧角色授权；它不会覆盖目标库，也不会删除源数据库或旧角色。删除旧资源必须在新库迁移、权限和数据验证全部通过后单独执行。

不要把 `.env`、`.env.test.local` 或 `.local/` 下的任何文件提交到 Git。需要轮换本地密码时执行：

```bash
ROTATE_PASSWORDS=1 pnpm db:bootstrap
```

这会让旧连接立即失效，并重新生成三个角色密码。

当前开发机是 macOS 12，Homebrew PostgreSQL 14 是为了兼容旧系统的临时本地版本；正式环境仍以 PostgreSQL 17 为目标。

### Upgrading an existing local setup

旧版本把本地凭证分散在仓库根目录：`.env.database.local`（角色密码）、`.env.migration.local`（migration 连接）与 `.env.admin.local`（管理员初始化输入）。现在根目录只保留 `.env.example`、`.env` 与 `.env.test.local`。每个已有本地文件的检出（包括共享同一 Docker 数据库的其他设备）执行一次：

```bash
mkdir -p .local && { cat .env.database.local; echo; cat .env.migration.local; } > .local/database.env && chmod 600 .local/database.env && rm .env.database.local .env.migration.local
# 管理员初始化输入（成功运行后密码已清空；不再需要时直接删除）
[ -f .env.admin.local ] && mv .env.admin.local .local/admin-bootstrap.env
# 无任何读取方的旧文件
rm -f .env.test.docker.local .env.tts.local
```

`.env` 与 `.env.test.local` 不变。完成前不要运行 `pnpm db:bootstrap`：检测到旧文件而没有 `.local/database.env` 时脚本会直接退出，避免重新生成密码并对共享数据库执行 `ALTER ROLE`。worktree 需要额外链接 `.local/database.env`。完成后运行 `pnpm db:migrate`，确认能用 `.local/database.env` 中的 migration 账户连接（已是最新时不做改动）。

## 集成测试数据库

集成测试会写入并清理真实数据，只能连接专用的 `contexta_test`，不能连接开发库 `contexta`：

```bash
pnpm db:bootstrap:test
pnpm test:integration
```

`bootstrap-test.sh` 复用 `bootstrap-local.sh` 的初始化流程，但使用独立的 `contexta_test_migrator`、`contexta_test_app`、`contexta_test_mcp_reader` 角色，并把凭证、应用与 migration 连接集中写入 Git 忽略的 `.env.test.local`；测试对象存储写入 `.local/test-object-storage`。脚本可重复执行，首次运行时创建测试专用管理员 `integration-admin@contexta.local`（随机密码，不用于登录）。

`vitest.integration.config.ts` 在测试文件加载前注入 `.env.test.local`；该文件缺失、不完整，或其数据库名与开发库（`.local/database.env` 的 `CONTEXTA_DATABASE_NAME`，缺失时取 `.env` 中 `DATABASE_URL` 的库名）相同时，测试直接失败而不会回退到开发库。测试库长期保留，迁移基线变化时用 `dropdb --force contexta_test && pnpm db:bootstrap:test` 重建。新建 worktree 时复制主工作区的 `.env.test.local`，不要在 worktree 中首次生成它，否则会轮换共享测试角色的密码。

### 全新 migration 基线

`drizzle/0000_foundation.sql` 至 `drizzle/0006_learning_rewards.sql` 是正式发布前按领域依赖拆分的 Schema 基线。基线中每张表都在 `CREATE TABLE` 中一次性定义完整，只在所有表创建后用 `ADD CONSTRAINT` 补外键，没有列级 ALTER。

- 内容、学习用途和用途执行组直接定义在 `0002`、`0003` 中。
- Agent 文案版本表（`agent_copy_versions`、`agent_copy_scopes`）定义在 `0001` 中。
- Conversation 与 Objective 的解析后配置快照和 Run 的补充说明列定义在 `0003` 中。
- 基线不再包含旧 Agent 组件表。
- Client 实例元数据、学习事件的奖励结果列与已处理题目索引直接定义在 `0004` 中。
- 模型调用的首次响应时间列直接定义在 `0003` 中。
- 学习奖励、积分兑换、伙伴、账户等级、每日目标历史与名称表及其防篡改触发器定义在 `0006` 中。
- 语音服务软删除列 `tts_provider_versions.archived_at` 直接定义在 `0005_tts.sql` 的建表语句中，不保留单列增量迁移。
- TTS 交换包 v2 的批量导出字段（`tts_bulk_export_items.revision_number`、`accent`、新的音频路径约束，以及 `tts_bulk_export_jobs.schema_version` 的取值）直接定义在 `0005_tts.sql` 的建表语句中，不保留增量迁移。
- 语音服务全表最多一个启用版本的唯一索引、音色的单一口音列 `tts_voice_versions.accent`、按 `(provider_code, accent)` 记录的默认音色，以及任务执行和恢复字段均直接定义在 `0005_tts.sql` 中。
- 业务日历状态与 JSONB 系统参数表归入 `0000`；模型调用诊断表归入 `0003`；学员目标引导、头像存储后端与学习事件日期索引归入 `0004`；勋章目录、三项目标与练习心跳表归入 `0006`。
- `0000`–`0006` 共七份领域基线，之后的迁移由 `0007` 起追加。2026-11-06 将原 `0007`–`0021` 折回对应领域，列、默认值、CHECK、主键和外键删除行为采用最终定义；旧勋章标记和批次状态重算仅服务已有数据，不进入空库基线。

这些基线只面向空数据库，不能在已应用旧基线或旧增量脚本的数据库中重跑。决策与验证边界见 [ADR 0041](../../docs/decisions/0041-rebase-pre-release-database-migrations.md)、[ADR 0045](../../docs/decisions/0045-fold-prelaunch-migrations-into-domain-baseline.md) 和 [ADR 0046](../../docs/decisions/0046-own-agent-structure-in-code-and-open-copy-editing-to-operators.md)。

需要保留本地数据时，应先自行完成备份。确认可以清空本地 `contexta` 后，使用明确数据库名重建：

```bash
dropdb --force contexta
pnpm db:bootstrap
dropdb --force contexta_test
pnpm db:bootstrap:test
pnpm test:integration
pnpm db:check
```

只需保留用户与环境配置时，按 ADR 0046 的范围在重建前后逐表导出、导入并核对：

- **保留**：
  - 管理员身份：`admin_users`、`admin_accounts`、`admin_sessions`、`admin_verifications`（不含限流记录）。
  - 全部 `learner_*` 表。
  - LLM Provider、模型、价格目录与连接检查。
  - TTS Provider、音色与连接检查（含已加密的 API Key）。
- **清理**：基础词条、来源、词本、Revision、生成与对话、Prompt 版本、Release、学习事实、TTS 任务与音频、审计日志等业务数据。

保留表导入新库后，逐表比对行数和有序内容摘要，全部一致后再切换数据库名；旧库改名保留到确认不再需要回退为止。

本地数据库备份存放在 Git 忽略的 `.local/database-backups/`，不提交数据库导出或凭证。合并已应用的预上线迁移时，先验证备份可以恢复，再对照空库基线核对结构、约束与权限；数据和结构验证通过后才同步本地迁移账本，不能仅删除账本记录后重跑建表语句。

2026-11-06 本次合并的开发库与测试库备份、逐表摘要和旧迁移脚本保存在 `.local/database-backups/20261106-migration-fold/`。两份备份均已实际恢复到隔离库，并比对全部表内容及序列状态。本次保留现有数据库，仅在结构与新基线一致后事务同步迁移账本；不重跑建表、不执行历史数据回填。其他设备的旧开发库也必须独立完成备份、恢复验证和结构核对，不能直接复制该账本。

不得对 staging 或 production 套用本地删除命令。任何非空远端环境都必须先单独形成数据迁移与回退方案；当前基线本身不包含历史字段变更、兼容回填或业务数据搬运。

## 服务器 PostgreSQL 17

旧的单数据库 `podman-compose.yml` 与 production 专用 bootstrap 脚本已由 ADR 0036 的双环境拓扑取代。服务器只使用 [`deploy/compose/infra.yml`](../../deploy/compose/infra.yml) 中的共享 PostgreSQL 进程；`scripts/deploy/bootstrap-postgres.sh` 幂等创建 `contexta_staging`、`contexta_production` 以及各自的 app/migrator 角色。

实际目录、密码文件、首次初始化、独立 migration、staging 晋级和回滚命令统一维护在[单机双环境部署流程](../../docs/architecture/deployment.md)。不要在服务器使用本节上方的 Homebrew 本地脚本，也不要在应用启动时自动 migration 或运行 `drizzle push`。

## 日期投影迁移

Schema migration 会保留已有业务时区，新环境初始化为 `Asia/Shanghai`。业务时区不随电脑时区变化；历史预检与重建命令需要显式指定 `--to`。切换约束见[业务时区切换](../../docs/architecture/deployment.md#业务时区切换)，不要手动更新状态表绕过门禁。


### 运营概览查询性能复核

初始化 `contexta_test` 后执行 `OVERVIEW_BENCHMARK=1 pnpm exec vitest run --config vitest.integration.config.ts test/today-summary.integration.test.ts`。该可选检查在真实 PostgreSQL 的连接级临时表中生成 2,000／250,000 条事件与 5,000 个历史 Session，使用生产查询比较现有索引与日期范围索引，并记录 1／7／30／90 天、冷／热应用缓存、刷新及 8 个并发请求的耗时和执行计划；高事件量下同时测量真实今日汇总读取与每日目标写入，写入仅影响本次测试账户并随夹具清理。结果在 `.tmp/overview/benchmark-results.log`（JSON 内容）；断开连接删除临时事实，测试清理持久夹具。它不是生产压测，不代表更大内容库、模型调用库或网络往返表现；避免与构建等重 CPU 工作同时运行。

## 语音预设与参考文件原地升级（ADR 0085）

当前尚未上线，本次结构合入 `drizzle/0005_tts.sql`，不增加编号迁移。空库正常执行 `pnpm db:migrate`；已经执行过旧 `0005` 的开发库只执行普通迁移不会补字段，需要先原地升级。全部补表、补字段、约束与旧连接备注回填集中在 [`upgrade-speech-presets.sql`](upgrade-speech-presets.sql)，事务执行、可重复执行，不清空数据、不更改迁移账本。

先备份目标开发库，核对 `.local/database.env` 中 `MIGRATION_DATABASE_URL` 的主机、端口与数据库。应用连接使用 `.env`，迁移连接独立，二者不会自动互相覆盖：应用连接局域网服务器不意味着迁移账号也已切到同一台服务器。以该库 migrator 身份运行：

```powershell
pnpm db:migrate --upgrade-speech-presets
```

该显式参数只用于已有开发基线；普通 `db:migrate` 不会偷偷执行升级，staging/production 不允许通过此参数升级。已部署环境如需原地补齐，应在该环境的备份与发布窗口内审核后执行同一份 SQL，不重跑已应用基线。升级后 Web 与 Worker 一起更新；升级前不要使用新增的语音管理入口。

旧音色默认回填为直接使用，原音色 ID、启用状态、各口音默认值、凭证、任务和音频均保留；旧连接名称保留为备注。语音服务状态只保留已启用／已停用，遗留的 `draft` 服务与音色会在这份升级 SQL 中统一改为已停用，新版本默认也是已停用。若 PostgreSQL 返回 `no pg_hba.conf entry`，需要在数据库主机为开发机地址及 migrator 配置允许的连接方式，并 reload；应用账号连接成功不能替代迁移账号的访问授权。

验证应在独立 PostgreSQL 中分别执行全新基线与旧基线加升级 SQL，对照结构、约束、函数、触发器及旧数据。真实开发库和云 Provider 的验收状态由 [工单 #97](https://github.com/Olsondy/contexta-server/issues/97) 维护。


### 音频任务服务选择（ADR 0086）

[ADR 0086](../../docs/decisions/0086-select-speech-execution-per-audio-job-and-separate-content-retries.md) 仅决定新音频任务使用当前启用服务。内容失败不创建音频记录，内容成功（包括重试和重新生成）按原批次开关自动接续音频。

既有结构升级仍集中在上述 SQL；内容已成功但语音服务或存储不可用时可保留具体版本的音频失败。已升级字段和历史记录保留兼容，本次纠偏不增加迁移编号、不回退结构，也不需要再次改库。

历史内容失败的音频补录已取消，CLI 不再接受旧的 preview/apply 音频补录参数，升级 SQL 也不再登记此类记录。旧可执行任务继续按自身快照执行，人工重试新建任务才重选服务。

2026-11-03 曾以 contexta_migrator 完成局域网开发库结构升级并核对原数据与账本保留。此前预览的 62 项历史补录没有应用，现已取消该补录需求。备份保存在 .local/database-backups/，staging/production 升级与部署未执行。
