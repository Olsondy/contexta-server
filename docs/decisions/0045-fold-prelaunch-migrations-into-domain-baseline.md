# ADR 0045：将预上线迁移合入领域基线

- 状态：已接受
- 日期：2026-09-25

## 背景

系统尚未上线，六段领域迁移基线之后又出现了 Client 实例元数据、考试标签移除和训练方向执行组的 `0006`–`0008` 三条增量脚本。运营人员要求保持迁移链简洁，允许重建尚未上线的数据库结构，但管理员和学习者数据必须保留。

## 决策

- 将考试标签移除及 `training_directions`、词本与 Revision 方向关联直接合入 `0002_content.sql`；将 `generation_batch_directions`、Run 方向关联及相应唯一索引直接合入 `0003_generation.sql`；将 Client 实例字段、类型和约束直接合入 `0004_learner.sql`。
- 删除 `0006`–`0008` SQL 及其快照，并用 Drizzle Kit 重新生成 `0002`–`0005` 快照与迁移日志。保留六段基线中的手写数据库函数、触发器和权限约束。
- 六段基线只用于空数据库。已应用旧增量链的数据库不能通过重跑基线升级；重建前必须先备份并验证所需账号和学习者数据的恢复。本地库先将全部业务数据备份并恢复到新基线空库，逐表比对后再切换数据库名称，保留管理员、学习者及现有内容记录。

## 验证

- Drizzle Kit 检查通过，重新生成迁移时报告无 Schema 变化；隔离空库完成六条迁移，得到 87 张业务表、7 个函数和 8 个触发器。
- 本地数据恢复后，87 张业务表共 18,722 行的数量和内容摘要与备份源逐表一致；管理员 1 人、学习者 1 人、现有词条 21 条均保留。切换后迁移账本为六条，应用数据库角色可读取，PostgreSQL 集成测试通过。

## 与既有决策的关系

本决策取代 ADR 0041 对预上线后续变更必须继续追加迁移的默认结论，以及 ADR 0043 第 4 节采用增量迁移的实施方式。ADR 0043 的训练方向、自动建本、方向执行组与 Revision 语义不变。正式发布后的数据库变更仍须使用新增版本化迁移，不重写已应用的发布基线。

## 补充：2026-10-05 再次合入预上线迁移

系统仍未上线，按本决策同样的方式，将学习奖励、伙伴与模型调用首次响应时间的 `0006`–`0019` 增量脚本合入基线：`learning_events` 的奖励结果列与已处理题目索引并入 `0004`，模型调用的首次响应时间列并入 `0003`，学习奖励与伙伴相关的 19 张表及其防篡改触发器形成新的领域基线 `0006_learning_rewards.sql`。快照由 Drizzle Kit 分阶段重新生成；为空库补录历史的 `0017` 数据插入不再需要，未保留。

验证：Drizzle Kit 报告无 Schema 变化；分别以旧迁移链与新基线建立空库，`pg_dump` 输出的表、约束、索引、函数、触发器与授权在忽略列顺序后逐条一致（836 条）。本地开发库按本决策的流程恢复除审计日志外的全部数据，审计日志按运营要求清空。

## 补充：2026-10-13 合入 Objective 配置快照列

系统仍未上线。[ADR 0066](0066-freeze-agent-configuration-per-objective.md) 为 `agent_conversation_objectives` 新增的 `agent_configuration`、`agent_configuration_hash` 两列及成对约束直接并入 `0003_generation.sql`，不保留增量脚本。`0003`–`0007` 快照中该表的定义取自 Drizzle Kit 为这次变更生成的快照，其余内容未改。

已有数据的库不重建：在本地开发库用同样的三条 DDL 原地补上两列和约束，数据全部保留，迁移账本不变。

验证：Drizzle Kit 报告无 Schema 变化；旧迁移链建立的库、新基线建立的空库与原地补列后的开发库，`pg_dump` 的表、约束、索引、函数、触发器与授权在忽略列顺序和角色名后一致。

## 补充：2026-10-18 合入学员自定义头像表

系统仍未上线，staging 与本地库都可以重建或原地补齐。[ADR 0076](0076-store-learner-uploaded-avatars-in-object-storage.md) 新增的 `learner_custom_avatars` 表、`learner_profiles.custom_avatar_id` 列及其约束和索引直接并入 `0004_learner.sql`，不保留增量脚本。`0004`–`0015` 快照中这两张表的定义取自 Drizzle Kit 为这次变更生成的快照，其余内容未改。复合外键 `learner_profiles_custom_avatar_fk` 依赖 `(account_id, id)` 唯一索引，因此放在头像表索引之后。

已有数据的库不重建：本地开发库用同样的 DDL 原地补表、补列，数据全部保留，迁移账本不变；测试库曾执行过临时的 `0016`，删除账本中该条记录。

旧基线已执行的 staging 在部署本版本之前必须二选一：清空 staging 数据库后由部署脚本重新执行全部 migration；或以 staging migrator 身份原地执行同样的 DDL，迁移账本不变。新基线不会对已执行过 `0004` 的库补表，跳过这一步时 Web 读取学员资料会失败。production 尚无业务数据时按同样方式处理。

验证：Drizzle Kit 报告无 Schema 变化；新基线建立的空库、执行过旧链与临时 `0016` 的测试库、原地补齐后的开发库，`pg_dump` 的表、约束、索引、函数与触发器在忽略列顺序后一致。

## 补充：2026-11-06 将零散变更归回七份领域基线

staging 与 production 尚未上线，继续保留 `0000`–`0006` 的领域拆分，将原 `0007`–`0021` 的新增表、字段、默认值、索引和约束折回所属领域，而不是拼成一份大脚本：

- `0000_foundation`：业务日历状态与最终使用 JSONB 的系统参数表。
- `0003_generation`：模型调用诊断表和最终的批次音频快照约束。
- `0004_learner`：目标引导字段、必填头像存储后端和学习事件日期索引。
- `0005_tts`：默认音色、语音任务执行与恢复字段，以及服务和音色的最终默认状态。
- `0006_learning_rewards`：勋章目录与完成事实、三项目标配置与历史、练习区间和心跳时钟；历史序号及外键的最终删除行为在创建时一次定义。

原 `0013` 的勋章标记回填和 `0016` 的历史批次状态重算只服务旧数据，空库无对应记录，不保留。现有开发库不重做这些回填，也不重跑建表；先备份并验证恢复，再对照空库核对结构和权限，全部一致后只在事务中同步迁移账本。其余已有数据环境必须独立核对，不按环境尚未上线推定数据库为空。

七阶段快照和迁移日志均由 Drizzle Kit 重新生成；手写的 8 个函数、14 个触发器及其权限完整保留。原整数转 JSONB 的历史迁移测试随脚本移除，数字参数在 JSONB 中保持数字类型的服务集成测试继续保留。

验证：旧 22 条迁移链与新七份基线分别在隔离 PostgreSQL 14 空库执行，122 张业务表的列、类型、默认值、约束、索引、enum、序列、函数、触发器和权限一致（忽略列物理顺序）；重复迁移不追加账本。开发库与测试库也分别与新空库核对一致。开发库备份恢复后的 123 张表共 59,097 行、测试库 123 张表共 54,907 行及各自 3 条序列均与源快照一致；备份、摘要与旧迁移归档保存在 Git 忽略的 `.local/database-backups/20261106-migration-fold/`。以上是本地验证，不代表 PostgreSQL 17 或远端部署已验收。

两库的迁移账本均已由 22 条事务同步为 7 条，业务表内容和业务序列未变，普通迁移无待执行 SQL。Drizzle Kit 检查通过，生成器报告无 Schema 差异；类型检查、Biome 检查通过；真实 PostgreSQL 集成测试 31 个文件通过，219 项通过、1 项可选性能测试跳过。

## 补充：2026-11-10 内容主题结构沿用七份基线

[ADR 0091](0091-scope-content-by-purpose-and-source-owned-theme.md) 的实施分支继续保留 `0000`–`0006` 七份领域脚本：`content_themes`、追加式场景范围修订、Word 解除来源绑定及词本／Revision 的确切主题归属并入 `0002_content.sql`；用途执行组的主题、范围和词本一致性约束并入 `0003_generation.sql`。范围修订与内容归属的保护函数、触发器随对应领域保留，快照和日志由 Drizzle Kit 生成。

这些基线适用于隔离空库验证，不会升级已经执行过旧基线的业务库。本轮允许实现 Schema、服务、UI 和隔离测试；历史盘点 #107、迁移工具 #105 及已有库转换 #111 均按用户指令暂停，待代码手动验收后另行通知。此记录不表示既有环境完成迁移、旧数据对账或部署。

2026-11-11：用户进一步澄清，暂停的是历史数据转换，功能结构仍需升级。本地开发库已使用 `scripts/db/upgrade-content-theme-structure.sql` 原地补表与字段，保留全部旧数据及账本；未映射的旧归属暂可空，旧 Word 来源列暂留，新插入记录由过渡触发器强制必填。七份空库基线不变。历史映射与最终约束收紧仍暂停，不能将本次结构补齐视为最终结构及旧数据转换验收。

## 补充：2026-11-17 合入 Release 快照 v3 约束

系统仍未上线。[ADR 0096](0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md) 允许 `release-content-snapshot.v3` 的两条检查约束直接并入所属基线，不保留增量脚本：`wordbook_release_items_snapshot_shape` 并入 `0002_content.sql`，`learning_sessions_snapshot_shape` 并入 `0004_learner.sql`。临时的 `0011_release_snapshot_v3` 由 Drizzle Kit `drop` 删除；`0002`–`0010` 快照中这两条约束的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。同一轮新增的学习优先级表仍作为独立迁移 `0010_wonderful_electro` 保留。

已有数据的库不重建：
- 本地开发库此前已执行 `0011`，结构已是新约束；在事务中校验两条约束已含 v3 后，只删除账本中 `0011` 一行（备份在 Git 忽略的 `.local/database-backups/20261117-fold-0011/`），数据与结构未变，账本为 11 条，`db:migrate` 无待执行项。
- 测试库每次在隔离 schema 中从基线建库，无需处理。
- staging 与 production 已执行旧的 `0002`、`0004`，新基线不会重跑。部署本版本前以 migrator 身份原地执行下面的 DDL，迁移账本不变；随后部署脚本正常执行 `0010`。也可以在确认库内配置可丢弃后清空数据库，由部署脚本重新执行全部迁移。

```sql
ALTER TABLE "wordbook_release_items" DROP CONSTRAINT "wordbook_release_items_snapshot_shape";
ALTER TABLE "wordbook_release_items" ADD CONSTRAINT "wordbook_release_items_snapshot_shape" CHECK (("content_snapshot" is null and "snapshot_schema_version" is null and "snapshot_hash" is null and "frozen_at" is null) or ("content_snapshot" is not null and "snapshot_schema_version" in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and "snapshot_hash" is not null and "frozen_at" is not null));
ALTER TABLE "learning_training_sessions" DROP CONSTRAINT "learning_sessions_snapshot_shape";
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_sessions_snapshot_shape" CHECK ("snapshot_schema_version" in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and length(trim("snapshot_hash")) > 0);
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；真实 PostgreSQL 集成测试 37 个文件通过（含空库基线结构对照与 v3 快照激活），唯一失败项 #133 在未改动的 `HEAD` 上同样失败，与本次合并无关。staging 与 production 尚未执行上述 DDL。

## 补充：2026-11-22 移除存量 WAV 转码迁移

系统仍未上线。[ADR 0099 的决策修订](0099-store-tts-audio-as-mp3-and-reclaim-transcoded-wav.md#决策修订2026-11-22在内容迁移边界保证-mp3) 改为在内容迁移边界保证 MP3，staging 通过重建后重新导入 MP3 处理，不再保留存量 WAV 原地转码工具。`audio_assets.transcoded_from_asset_id`、其自引用外键和 `audio_assets_transcoded_from_idx` 索引全部移除，`0012_audio_asset_transcode_source` 的 SQL、快照与日志条目由 Drizzle Kit `drop` 删除。该字段已完全取消，因此不合入任何领域基线；迁移链结束于 `0011_card_reading_likes`。

已经应用 `0012` 的本地开发库由 host 在合并后原地对齐：先备份并验证可恢复，再在事务中移除该列、自引用外键与索引，核对结构后仅删除 migration 账本中对应 `0012` 的一行。保留其他资产、绑定、业务数据和账本记录，不重跑已应用的基线。本次实现不连接或修改开发库，也不操作任何服务器，不能将该安排视为已有环境已完成对齐。

验证使用 `contexta_test` 中的隔离 schema，从保留的迁移链创建全新结构；本地开发库对齐与 staging 重建／重新导入的实际证据由执行者另行记录。

## 补充：2026-12-01 合入账户获客来源列

系统仍未上线。[ADR 0103](0103-record-first-touch-acquisition-and-share-single-question-challenges.md) 为 `learner_accounts` 新增的 `acquisition_scene`、`acquisition_channel` 两列、两条格式检查和 `learner_accounts_created_idx` 索引直接并入 `0004_learner.sql`，不保留增量脚本。临时的 `0013_learner_acquisition_source` 的 SQL、快照与日志条目删除；`0004`–`0012` 快照中该表的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链结束于 `0012_user_agreement_acceptances`。

已有数据的库不重建，迁移账本不变：

- 本地开发库未执行过 `0013`，已用下面的 DDL 原地补齐。
- 测试库每次在隔离 schema 中从基线建库，无需处理。
- staging 与 production 已执行旧的 `0004`，新基线不会重跑。部署包含获客来源代码的版本之前，以 migrator 身份在事务中原地执行同样的 DDL；跳过这一步时新版本写入或读取账户会失败。

```sql
BEGIN;
ALTER TABLE "learner_accounts" ADD COLUMN "acquisition_scene" integer;
ALTER TABLE "learner_accounts" ADD COLUMN "acquisition_channel" text;
CREATE INDEX "learner_accounts_created_idx" ON "learner_accounts" USING btree ("created_at");
ALTER TABLE "learner_accounts" ADD CONSTRAINT "learner_accounts_acquisition_scene_range" CHECK ("learner_accounts"."acquisition_scene" is null or "learner_accounts"."acquisition_scene" between 1 and 99999);
ALTER TABLE "learner_accounts" ADD CONSTRAINT "learner_accounts_acquisition_channel_shape" CHECK ("learner_accounts"."acquisition_channel" is null or "learner_accounts"."acquisition_channel" ~ '^[a-z0-9-]{1,32}$');
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；旧链（含 `0013`）与新链分别在本地空库执行，`pg_dump -s` 输出在忽略行序后一致，账本由 14 条变为 13 条；身份与运营概览真实 PostgreSQL 集成测试通过。

2026-12-01 已在 staging 与 production 以各自 migrator 身份在事务中执行上述 DDL：执行前两库账本均为 13 条（止于 `0012`）且无获客来源列；执行后两列、两条检查与索引均存在，账本不变，两环境 `/health/ready` 均返回 200。当时两环境仍运行不含获客来源代码的旧版本。

## 补充：2026-12-01 合入练习计时开始时间列

系统仍未上线。[ADR 0105](0105-stop-practice-time-after-an-idle-limit.md) 为 `learning_practice_clocks` 新增的 `started_at` 列直接并入 `0006_learning_rewards.sql`，不保留增量脚本。临时的 `0013_practice_clock_started_at` 的 SQL、快照与日志条目删除；`0006`–`0012` 快照中该表的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0012_user_agreement_acceptances`。

已有数据的库不重建，迁移账本不变：

- 本地开发库未执行过 `0013`，已用下面的 DDL 原地补齐，账本仍为 13 条。
- 测试库每次在隔离 schema 中从基线建库，无需处理。
- staging 与 production 已执行旧的 `0006`，新基线不会重跑。部署包含空闲上限代码的版本之前，以 migrator 身份在事务中原地执行同样的 DDL；跳过这一步时新版本处理练习心跳会失败。该列带默认值，旧版本代码可继续写入，因此可在部署前任意时间执行。

```sql
BEGIN;
ALTER TABLE "learning_practice_clocks" ADD COLUMN "started_at" timestamp with time zone DEFAULT now() NOT NULL;
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；旧链（含 `0013`）与新链分别在本地空库执行，`pg_dump -s` 输出在忽略行序后一致，账本由 14 条变为 13 条；学习事实真实 PostgreSQL 集成测试通过。

2026-12-01 已在 staging 与 production 以各自 migrator 身份在事务中执行上述 DDL：执行前两库账本均为 13 条（止于 `0012`）且无 `started_at` 列；执行后该列为 `timestamp with time zone`、默认 `now()`、非空，账本不变，两环境 `/health/live` 与 `/health/ready` 均返回 200。当时两环境仍运行不含空闲上限代码的旧版本。

## 补充：2026-12-10 合入音色参考原文列

系统仍未上线。[ADR 0111](0111-clone-the-product-voice-through-fish-audio-with-local-qwen-fallback.md) 为 `tts_voice_versions` 新增的 `reference_text` 列及其检查直接并入 `0005_tts.sql`，不保留增量脚本。临时的 `0017` 的 SQL、快照与日志条目删除；`0005`–`0016` 快照中该表的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。

已有数据的库不重建，迁移账本不变：

- 本地开发库未执行过 `0017`，已用下面的 DDL 原地补齐，账本仍为 17 条。
- 测试库每次在隔离 schema 中从基线建库，无需处理。
- staging 与 production 已执行旧的 `0005`，新基线不会重跑。部署包含 Fish Audio 接入的版本之前，以 migrator 身份在事务中原地执行同样的 DDL；跳过这一步时新版本读取或保存音色会失败。该列可空，旧版本代码不受影响，因此可在部署前任意时间执行。

```sql
BEGIN;
ALTER TABLE "tts_voice_versions" ADD COLUMN "reference_text" text;
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_reference_text" CHECK ("tts_voice_versions"."reference_text" is null or ("tts_voice_versions"."mode" = 'reference' and char_length("tts_voice_versions"."reference_text") between 1 and 500));
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；旧链加上述 DDL 与新链分别在本地空库执行，`pg_dump -s` 输出在忽略行序后一致；语音服务与语音治理真实 PostgreSQL 集成测试通过。

## 补充：2026-12-11 合入音频批次表

系统仍未上线。[#273](https://github.com/Olsondy/contexta-server/issues/273) 把一次批量音频操作在任务中心显示为一个批次，新增的 `tts_job_batches` 表、`tts_jobs.batch_id` 列及其外键和两个索引直接并入 `0005_tts.sql`，不保留增量脚本。临时的 `0017` 的 SQL、快照与日志条目删除；`0005`–`0016` 快照中 `tts_job_batches` 与 `tts_jobs` 的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。

已有数据的库不重建，迁移账本不变：

- 本地开发库未执行过 `0017`，已用下面的 DDL 在事务中原地补齐，账本仍为 17 条；应用角色对新表的读写权限与 `tts_jobs` 一致。
- 测试库每次在隔离 schema 中从基线建库，无需处理。
- staging 与 production 已执行旧的 `0005`，新基线不会重跑。部署包含音频批次的版本之前，以 migrator 身份在事务中原地执行同样的 DDL；跳过这一步时新版本读取音频任务会失败。新表与新列都可空、不改旧数据，旧版本代码不受影响，因此可在部署前任意时间执行。

```sql
BEGIN;
CREATE TABLE "tts_job_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"wordbook_id" uuid,
	"mode" text NOT NULL,
	"slot_keys" text[],
	"revision_count" integer NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_job_batches_scope" CHECK ("tts_job_batches"."scope" in ('wordbook', 'selection')),
	CONSTRAINT "tts_job_batches_wordbook_scope" CHECK ("tts_job_batches"."scope" = 'selection' or "tts_job_batches"."wordbook_id" is not null),
	CONSTRAINT "tts_job_batches_mode" CHECK ("tts_job_batches"."mode" in ('fill_missing', 'replace')),
	CONSTRAINT "tts_job_batches_slot_keys" CHECK ("tts_job_batches"."slot_keys" is null or ("tts_job_batches"."mode" = 'replace' and cardinality("tts_job_batches"."slot_keys") > 0)),
	CONSTRAINT "tts_job_batches_revision_count_positive" CHECK ("tts_job_batches"."revision_count" > 0)
);
ALTER TABLE "tts_jobs" ADD COLUMN "batch_id" uuid;
ALTER TABLE "tts_job_batches" ADD CONSTRAINT "tts_job_batches_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_job_batches" ADD CONSTRAINT "tts_job_batches_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "tts_job_batches_wordbook_idx" ON "tts_job_batches" USING btree ("wordbook_id");
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_batch_id_tts_job_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."tts_job_batches"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "tts_jobs_batch_idx" ON "tts_jobs" USING btree ("batch_id") WHERE "tts_jobs"."batch_id" is not null;
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；批次归组与计数、批次内重试和音频任务列表等价性的真实 PostgreSQL 集成测试在从新基线建立的隔离 schema 中通过。staging 与 production 尚未执行上述 DDL。

## 补充：2026-12-12 合入主题去来源前置变更与用途归档列

系统仍未上线。[ADR 0113](0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md) 第一步（[#285](https://github.com/Olsondy/contexta-server/issues/285)）直接并入 `0002_content.sql`，不保留增量脚本：`content_themes.source_id` 改为可空（外键、`content_themes_source_archived_idx` 与来源不可变触发器暂留，由删列那一步移除）；主题名称唯一约束由 `content_themes_source_name_idx (source_id, normalized_name)` 改为全局的 `content_themes_normalized_name_idx (normalized_name)`；`learning_purposes` 新增 `archived_at` 与 `updated_at`。临时 `0017` 的 SQL、快照与日志条目删除；`0002`–`0016` 快照中这两张表的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。`scripts/db/upgrade-content-theme-structure.sql` 中的主题建表与唯一索引同步为新结构。

已有数据的库不重建，迁移账本不变：

- 测试库每次在隔离 schema 中从基线建库，无需处理。
- 开发库、staging 与 production 已执行旧的 `0002`，新基线不会重跑。执行前先运行只读核对，确认没有重名主题（有结果时先人工处理，不执行 DDL）。DDL 只放宽约束、新增可空或带默认值的列，旧版本代码不受影响；staging 与 production 待删列那一步把两步 DDL 合成一份脚本，部署新版本前一起执行。

```sql
SELECT normalized_name, count(*)::int AS theme_count,
       array_agg(id ORDER BY created_at, id) AS theme_ids,
       array_agg(name ORDER BY created_at, id) AS names
FROM content_themes GROUP BY normalized_name HAVING count(*) > 1;

BEGIN;
ALTER TABLE "content_themes" ALTER COLUMN "source_id" DROP NOT NULL;
DROP INDEX "content_themes_source_name_idx";
CREATE UNIQUE INDEX "content_themes_normalized_name_idx" ON "content_themes" USING btree ("normalized_name");
ALTER TABLE "learning_purposes" ADD COLUMN "archived_at" timestamp with time zone;
ALTER TABLE "learning_purposes" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；在 `contexta_test` 的两个隔离 schema 中分别执行“旧链＋上述 DDL”和新链，用 `captureCatalog` 比对列、约束、索引、函数、触发器、枚举、权限与序列，全部一致；不执行 DDL 时只差出预期的三处，比对有效。主题生命周期与跨来源重名、并发新建的真实 PostgreSQL 集成测试通过。`content-theme-structure-upgrade` 集成测试在未改动的 `main` 上已因后续迁移表未回退而失败（[#295](https://github.com/Olsondy/contexta-server/issues/295)），不能作为升级脚本的验证。

2026-12-12 已在开发库 `contexta` 以 migrator 身份在事务中执行上述 DDL：执行前核对无重名主题，并导出两张表到 Git 忽略的 `.local/database-backups/20261212-adr0113-285/`；执行后 `source_id` 可空、新唯一索引生效、用途两列存在，主题 9 行与用途 7 行不变，迁移账本仍为 17 条。staging 与 production 尚未执行。

## 补充：2026-12-12 合入生成输入 v2 版本约束

系统仍未上线。[ADR 0113](0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md) 第二步（[#286](https://github.com/Olsondy/contexta-server/issues/286)）新增不含来源的 `generation-input.v2`。`generation_runs_input_schema` 检查约束直接在 `0003_generation.sql` 中改为同时允许 `generation-input.v1` 与 `generation-input.v2`，不保留增量脚本。临时 `0017` 的 SQL、快照与日志条目删除；`0003`–`0016` 快照中 `generation_runs` 的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。

已有数据的库不重建，迁移账本不变：

- 测试库每次在隔离 schema 中从基线建库，无需处理。
- 开发库、staging 与 production 已执行旧的 `0003`，新基线不会重跑。部署包含 v2 生成输入的版本之前，以 migrator 身份在事务中原地执行下面的 DDL；跳过这一步时新版本创建生成任务会被约束拒绝。约束只放宽、不改数据，旧版本代码不受影响，可在部署前任意时间执行。

```sql
BEGIN;
ALTER TABLE "generation_runs" DROP CONSTRAINT "generation_runs_input_schema";
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_input_schema" CHECK ("generation_runs"."input_schema_version" in ('generation-input.v1', 'generation-input.v2'));
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过。

2026-12-12 已在开发库 `contexta` 以 migrator 身份在事务中执行上述 DDL：执行后约束同时允许两个版本，迁移账本仍为 17 条，既有 6004 条 `generation-input.v1` Run 不变。staging 与 production 尚未执行。

## 补充：2026-12-12 合入主题来源列删除

系统仍未上线。[ADR 0113](0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md) 最后一步（[#289](https://github.com/Olsondy/contexta-server/issues/289)）直接并入 `0002_content.sql`，不保留增量脚本：删除 `content_themes.source_id` 及其外键、`content_themes_source_archived_idx` 和 `content_themes_source_immutable` 触发器；`protect_content_theme_identity()` 只保留范围修订只追加的分支，函数权限不变。临时 `0017` 的 SQL、快照与日志条目删除；`0002`–`0016` 快照中 `content_themes` 的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。`scripts/db/upgrade-content-theme-structure.sql` 的主题建表、索引、外键与触发器同步为新结构，`finalize-content-theme-structure.sql` 不再按主题来源核对历史任务映射。

删列后旧版本代码新建主题会失败，所以 DDL 在部署窗口内、新版本启动前执行，不提前执行。已有数据的库不重建，迁移账本不变：

- 测试库每次在隔离 schema 中从基线建库，无需处理。
- 开发库已执行 #285 与 #286 的 DDL，只需执行下面第一段。
- staging 与 production 尚未执行 #285 与 #286 的 DDL，执行下面第二段：先跑只读的重名核对（有结果时先人工处理，不执行 DDL），再在一个事务中执行合并脚本；[#286 的生成输入约束](#补充2026-12-12-合入生成输入-v2-版本约束)同样需要执行，可在同一窗口内先后执行。

开发库（#285 之后）：

```sql
BEGIN;
DROP TRIGGER "content_themes_source_immutable" ON "content_themes";
CREATE OR REPLACE FUNCTION "public"."protect_content_theme_identity"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'content_theme_scope_revisions' THEN
    RAISE EXCEPTION 'theme scope revisions are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP INDEX "content_themes_source_archived_idx";
ALTER TABLE "content_themes" DROP CONSTRAINT "content_themes_source_id_content_sources_id_fk";
ALTER TABLE "content_themes" DROP COLUMN "source_id";
COMMIT;
```

staging 与 production（#285 与 #289 合并）：

```sql
SELECT normalized_name, count(*)::int AS theme_count,
       array_agg(id ORDER BY created_at, id) AS theme_ids,
       array_agg(name ORDER BY created_at, id) AS names
FROM content_themes GROUP BY normalized_name HAVING count(*) > 1;

BEGIN;
DROP TRIGGER "content_themes_source_immutable" ON "content_themes";
CREATE OR REPLACE FUNCTION "public"."protect_content_theme_identity"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'content_theme_scope_revisions' THEN
    RAISE EXCEPTION 'theme scope revisions are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
DROP INDEX "content_themes_source_name_idx";
DROP INDEX "content_themes_source_archived_idx";
ALTER TABLE "content_themes" DROP CONSTRAINT "content_themes_source_id_content_sources_id_fk";
ALTER TABLE "content_themes" DROP COLUMN "source_id";
CREATE UNIQUE INDEX "content_themes_normalized_name_idx" ON "content_themes" USING btree ("normalized_name");
ALTER TABLE "learning_purposes" ADD COLUMN "archived_at" timestamp with time zone;
ALTER TABLE "learning_purposes" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；在 `contexta_test` 的隔离 schema 中用 `captureCatalog` 比对列、约束、索引、函数、触发器、枚举、权限与序列：`#289` 之前的 `main` 链＋第一段与新链一致，`#285` 之前的链＋第二段＋#286 约束与新链一致；不执行 DDL 时只差出预期的对象，比对有效。

2026-12-12 已在开发库 `contexta` 以 migrator 身份在事务中执行第一段 DDL：执行前导出两张主题表与触发器函数定义到 Git 忽略的 `.local/database-backups/20261212-adr0113-289/`；执行后 `source_id` 不存在，`content_themes` 上不再有触发器，范围修订的只追加触发器保留，主题 9 行、范围修订 10 行不变，迁移账本仍为 17 条。staging 与 production 尚未执行。

## 补充：2026-12-13 合入单题挑战正确率索引

系统仍未上线。[ADR 0103 的 2026-12-13 修订](0103-record-first-touch-acquisition-and-share-single-question-challenges.md#2-单题挑战)（[#335](https://github.com/Olsondy/contexta-server/issues/335)）按 `(environment, question_id)` 汇总既有分享令牌的作答与答对计数。新增的 `share_challenges_environment_question_idx` 索引直接并入 `0016_share_challenges.sql`，不保留增量脚本，不新增表、列、约束或个人作答明细。临时 `0017` 由 `pnpm db:generate` 生成，其 SQL、快照与日志条目通过 Drizzle Kit `drop` 删除；`0016` 快照中 `share_challenges` 的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。

已有数据的库不重建，迁移账本不变：

- 测试只使用 `contexta_test` 的隔离 schema，从旧链与新链分别建库。
- 已执行旧 `0016` 的开发库、staging 与 production 不会重跑新基线；以各自 migrator 身份在事务中原地执行下面的 DDL，保留全部业务数据与原迁移账本。索引对旧代码是可选的，不影响旧版本运行，因此可在部署前任意时间执行。

```sql
BEGIN;
CREATE INDEX "share_challenges_environment_question_idx" ON "share_challenges" USING btree ("environment","question_id");
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；在 `contexta_test` 的隔离 schema 中用 `captureCatalog` 比对列、约束、索引、函数、触发器、枚举、权限与序列：变更前 `origin/main` 链加上述 DDL 与新链一致；执行 DDL 前仅缺目标索引，执行后原 17 条迁移账本逐行不变。

开发库 `contexta`、staging 与 production 均尚未执行上述 DDL。本次未连接或修改开发库，也未操作任何服务器。

## 补充：2026-12-16 合入 CLI Bridge 协议枚举值

系统仍未上线。[ADR 0116](0116-reach-client-only-models-through-a-cli-bridge.md)（[#366](https://github.com/Olsondy/contexta-server/issues/366)）为模型服务协议枚举 `generation_provider_protocol` 新增 `cli-bridge`，直接并入 `0001_generation_governance.sql` 的建类型语句，排在 `mock` 之前，不保留增量脚本。临时 `0017_add_cli_bridge_protocol` 的 SQL、快照与日志条目删除；`0001`–`0016` 快照中该枚举的取值取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0016_share_challenges`。

已有数据的库不重建，迁移账本不变：

- 测试库每次在隔离 schema 中从基线建库，无需处理。
- 开发库、staging 与 production 已执行旧的 `0001`，新基线不会重跑。以 migrator 身份原地执行下面的 DDL。枚举只增加取值、不改数据，旧版本代码不受影响，可在部署前任意时间执行；部署包含 CLI Bridge 的版本之前必须执行，否则登记 `cli-bridge` 模型服务会被数据库拒绝。`ADD VALUE` 新增的取值在同一事务内不可用，因此单独执行，不与其他语句放在同一事务中。

```sql
ALTER TYPE "public"."generation_provider_protocol" ADD VALUE IF NOT EXISTS 'cli-bridge' BEFORE 'mock';
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；`provider-governance` 集成测试在 `contexta_test` 隔离 schema 中按新链建库并登记 `cli-bridge` 模型服务，通过；在 `contexta_test` 中分别以旧枚举加上述 DDL 和新枚举建类型，`pg_enum` 按排序读出的取值一致。

2026-12-16 已在 Windows 开发库 `contexta` 以 migrator 身份执行上述 DDL：执行后枚举为 `openai-compatible, openai-responses, anthropic, cli-bridge, mock`，迁移账本仍为 17 条，既有 13 条模型服务版本不变。staging 与 production 尚未执行。

## 补充：2026-12-17 合入词条发音、批次音频选择与口音音色结构

[ADR 0117](0117-own-word-pronunciation-on-the-base-word-and-choose-audio-on-the-confirmation-card.md) 与 [ADR 0118](0118-keep-accents-in-business-parameters-and-voices-in-speech-services.md) 的结构按领域归并。批次的 `generation_batches.audio_selection` 并入 `0003_generation`。词条发音绑定、TTS 任务和导入条目的词条目标、任务条目的音色版本、音色口音列可空、批量导出约束并入 `0005_tts`。Drizzle Kit 删除临时 `0017`–`0019`，受影响的快照使用同一工具生成的表定义重新输出。迁移链止于 `0016_share_challenges`。空库基线仅创建结构，发音回填和口音音色初始化用于已有数据的库。

### 已应用旧基线且未执行临时迁移

用该环境的 migrator 角色在 `public` schema 上执行 [`scripts/db/upgrade-word-pronunciation.sql`](../../scripts/db/upgrade-word-pronunciation.sql)。脚本在一个事务中依次完成原地 DDL、发音回填和口音音色初始化，任一步失败整体回滚。初始化需要在 `tts_default_voices` 仍保存原设置时执行，已有的 `audio.accent_voices` 设置优先保留。新表沿用 migrator 的默认授权。此路径保留原迁移账本。脚本只执行一次，重复执行会因结构已存在而整体失败。

### 已执行全部三条临时迁移

先与折叠后的空库比对受影响结构，确认发音回填和口音音色初始化已执行，再核对账本中三条记录的时间戳和哈希。确认三条均匹配后，在同一事务中仅删除这三条。执行结果应为 `DELETE 3`，其余行保留。若只应用了部分临时迁移，先依据账本确认并补齐缺失的临时迁移，再走本路径。

#### 迁移账本清理

```sql
BEGIN;
DELETE FROM "drizzle"."__drizzle_migrations"
WHERE ("created_at", "hash") IN (
  (1797392627825, '447252be3c0c5435699c18a3a24a40f70092964082c435b6b9be7edeb640c791'),
  (1797460642351, '6a21464a127ba64e8d64aa15e6e4703d8b06200c9a43beafd8dd0c8172f80334'),
  (1797460940254, '6ea30b36768cfccb14525f5d9dfea3fb0d5f68ecfea8e17f6275198e32c5423c')
);
-- Confirm DELETE 3 before committing. Roll back if the count differs.
COMMIT;
```

两条路径均以 `0016_share_challenges` 对应的账本记录为最新记录，普通 `db:migrate` 无待执行迁移 SQL。测试库的隔离 schema 每次从折叠后的基线重建。开发库 `contexta`、staging 和 production 的迁移均未执行。

验证：在本地 PostgreSQL 14.23 的 `contexta_test` 隔离 schema 中，临时 20 条迁移、折叠后 17 条迁移、旧 `main` 加本补充的原地 SQL 得到相同的列、约束、索引、函数、触发器、枚举、授权和序列（忽略列物理顺序及 schema 名）。原地升级的 17 条账本记录逐条一致，已应用临时迁移的账本只移除对应的 3 条。两种路径随后执行 Drizzle migrator 均无待执行迁移。集成测试覆盖发音回填的哈希和新旧顺序，以及按启用服务初始化口音音色并保留已有设置。`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过。

## 补充：2026-12-23 合入思考等级与思考 Token 列

系统仍未上线。模型思考等级（[ADR 0116](0116-reach-client-only-models-through-a-cli-bridge.md) 2026-12-23 修订）的结构并入既有脚本，不保留增量脚本：`generation_provider_calls.reasoning_tokens` 并入 `0003_generation.sql` 的建表语句，`generation_model_versions_thinking_mode` 约束在 `0015_model_thinking_mode.sql` 中直接允许五个取值。临时 `0018` 的 SQL、快照与日志条目删除；`0003`–`0017` 快照中该列与约束的定义取自 Drizzle Kit 为该变更生成的快照，其余内容未改。迁移链仍结束于 `0017_provider_max_concurrent_calls`。

已有数据的库不重建，迁移账本不变：

- 测试库每次在隔离 schema 中从基线建库，无需处理。`contexta_test` 的 `public` 曾执行临时 `0018`，已删除账本中该条记录。
- 开发库、staging 与 production 已执行旧的 `0003`；已执行旧 `0015` 的库以 migrator 身份在事务中原地执行下面的 DDL。尚未执行到 `0015` 的库先正常运行 `pnpm db:migrate`，再只执行第一条 `ALTER TABLE`。新增列可空、约束只放宽，不改数据，旧版本代码不受影响，可在部署前任意时间执行；启动新版本之前必须执行，否则读写模型调用会因缺列失败。

```sql
BEGIN;
ALTER TABLE "generation_provider_calls" ADD COLUMN "reasoning_tokens" integer;
ALTER TABLE "generation_model_versions" DROP CONSTRAINT "generation_model_versions_thinking_mode";
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_thinking_mode" CHECK ("generation_model_versions"."thinking_mode" in ('default', 'disabled', 'low', 'medium', 'high'));
COMMIT;
```

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过；在 `contexta_test` 的隔离 schema 中用 `captureCatalog` 比对，`origin/main` 旧链加上述 DDL 与新链一致，执行 DDL 前不一致，原迁移账本逐行不变。

开发库 `contexta`、staging 与 production 均尚未执行上述 DDL。

## 补充：2026-12-26 合入模型服务并发上限列

系统仍未上线。`generation_provider_versions.max_concurrent_calls` 列及其 1–32 的检查约束（默认 4）直接并入 `0001_generation_governance.sql` 的建表语句，不保留增量脚本。`0017_provider_max_concurrent_calls` 的 SQL、快照与日志条目删除；`0001`–`0016` 快照中该列与约束的定义取自 Drizzle Kit 为该变更生成的 `0017` 快照，其余内容未改。迁移链恢复为结束于 `0016_share_challenges`，共 17 条。

已有数据的库不重建：

- 已执行 `0017` 的库（开发库）结构不变，只删除账本中该条记录。先核对它是最新一条，且 `created_at` 为 `1797945176284`；执行结果应为 `DELETE 1`。
- 未执行 `0017` 的库（staging，停在 v0.1.27 的 17 条）账本不变，以 migrator 身份在事务中补齐结构。它同样没有执行过 2026-12-23 补充中的 DDL，两次合并为：

```sql
BEGIN;
ALTER TABLE "generation_provider_versions" ADD COLUMN "max_concurrent_calls" integer DEFAULT 4 NOT NULL;
ALTER TABLE "generation_provider_versions" ADD CONSTRAINT "generation_provider_versions_max_concurrent_calls" CHECK ("generation_provider_versions"."max_concurrent_calls" between 1 and 32);
ALTER TABLE "generation_provider_calls" ADD COLUMN "reasoning_tokens" integer;
ALTER TABLE "generation_model_versions" DROP CONSTRAINT "generation_model_versions_thinking_mode";
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_thinking_mode" CHECK ("generation_model_versions"."thinking_mode" in ('default', 'disabled', 'low', 'medium', 'high'));
COMMIT;
```

新增列可空或带默认值，约束只放宽，旧版本代码不受影响；启动 v0.1.28 之前必须执行，否则读写模型服务和模型调用会因缺列失败。
- production 目前是空库，正常执行全部迁移即可。

## 补充：2026-12-30 合入按读音共用单词发音

[ADR 0124](0124-share-word-audio-per-reading.md) 的读音字段、唯一索引和交换包约束并入 `0005_tts.sql`。`0005`–`0016` 快照中的受影响定义取自 Drizzle Kit 生成的临时 `0017` 快照。Drizzle Kit 已删除临时迁移、快照和日志条目。迁移链仍以 `0016_share_challenges` 结束，共 17 条。

已应用 ADR 0117 结构的数据库，由对应环境的 migrator 在业务 schema 中执行一次 [`upgrade-word-pronunciation-readings.sql`](../../scripts/db/upgrade-word-pronunciation-readings.sql)。脚本在同一事务内新增字段，将现有绑定和任务条目回填到词条的默认读音，再更新约束和索引。既有资产、历史绑定和迁移账本保留。应用使用新字段前须完成升级。空库由基线直接建库。

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过。在 `contexta_test` 的隔离 schema 中，旧结构加升级脚本得到与新基线相同的目录定义，迁移账本逐条一致。测试还核对了回填前后的绑定历史，以及 SQL 和应用对示例音标生成的读音键。

Windows 开发库已于 2026-12-30 执行：4,228 条当前绑定和 208 条历史绑定全部回填读音，资产数量不变。Mac 开发库同日改用从该库导出的完整副本，不再单独执行。staging 和 production 尚未执行。

## 补充：2027-01-01 合入内容迁移与音频大包结构

系统仍未上线。内容迁移（[ADR 0126](0126-transfer-wordbook-content-from-the-dashboard.md)）随各 PR 陆续产生的 `0017`–`0020` 合成一份领域脚本 `0017_content_transfer.sql`，由 Drizzle Kit 重新生成，每张表一次性定义完整。音频大包（[ADR 0127](0127-let-operators-choose-and-exchange-large-audio-packages.md)）的 `0021_audio_package_scale` 并入 `0005_tts.sql`，`0005`–`0016` 快照中 `tts_import_jobs` 与 `tts_bulk_export_packages` 的定义取自原 `0021` 快照。原 `0018`–`0021` 的 SQL、快照与日志条目删除，迁移链结束于 `0017_content_transfer`，共 18 条。

新 `0017` 在日志中沿用原 `0017` 的时间戳 `1798647602727`。Drizzle 只执行时间戳晚于账本最新记录的迁移，因此已执行原 `0017`–`0021` 的库不会重跑，停在 `0016` 的库会正常执行。

### 停在 `0016` 的库

先完成 [ADR 0124](0124-share-word-audio-per-reading.md) 的发音升级，再由该环境的 migrator 在业务 schema 中执行一次 [`upgrade-audio-package-scale.sql`](../../scripts/db/upgrade-audio-package-scale.sql)，然后正常部署，由 `db:migrate` 执行新的 `0017`。必须部署包含本次合并的版本：v0.1.29–v0.1.32 的镜像仍带旧迁移链，会与补齐脚本重复建表而失败。

### 已执行原 `0017`–`0021` 的库

结构已是最新，只整理账本。先备份，在包含本次合并的版本部署之后，以 migrator 身份执行下面的语句。行数不符时整体回滚。整理后不要再用旧迁移链的版本执行 migration，否则会重跑 `0018`–`0021` 并失败。

```sql
BEGIN;
DO $$
DECLARE
  affected integer;
BEGIN
  DELETE FROM "drizzle"."__drizzle_migrations"
  WHERE ("created_at", "hash") IN (
    (1798654115504, '4604990c831137755e991bbbb454f82687adf0374da4946e8b57077d32bed358'),
    (1798654462259, 'f82e3d241357ec7acd93150e75d381f6b62bea9cdc7a773a2313505bedf018bc'),
    (1798656459401, 'a9f9d98b5676422c90b7bad4f911db63a3469671eb90116d802380d56aed02a0'),
    (1798663520096, '095e16020c34bbb7248ded322bc7e4fb0efab901345d87cfd7a91745a92118c7')
  );
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 4 THEN RAISE EXCEPTION 'Expected 4 folded rows, found %', affected; END IF;
  UPDATE "drizzle"."__drizzle_migrations"
  SET "hash" = 'bd4919b060d2cec4539f47f565a20d7b5dfa1bccf106d97985919ad2a434a638'
  WHERE "created_at" = 1798647602727
    AND "hash" = '24ae646445c8f51d621d1facfd80084c2761a10b3cc0ab70d10b05cbc73cbbe5';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'Expected 1 original 0017 row, found %', affected; END IF;
END $$;
COMMIT;
```

只执行了其中一部分的库，先用旧迁移链补齐到 `0021`，再走本路径。

验证：`pnpm db:generate` 报告无 Schema 变化，`pnpm db:check` 通过。在 `contexta_test` 的隔离 schema 中用 `captureCatalog` 比对，原 22 条链、新 18 条链，以及停在 `0016` 后执行补齐脚本和新 `0017` 的库，三者一致。已执行旧链的账本在整理前后运行新链均无待执行迁移；整理后为 18 条，前 17 条逐行不变。

开发库、staging 与 production 均尚未执行上述操作。
