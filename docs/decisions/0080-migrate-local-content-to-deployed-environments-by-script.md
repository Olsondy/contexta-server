# ADR 0080：用运维脚本把本地内容单向迁移到已部署环境

- 状态：已接受
- 日期：2026-10-21
- 工单：[#86](https://github.com/Olsondy/contexta-server/issues/86)

## 后续修订（2026-11-10）

[ADR 0091](0091-scope-content-by-purpose-and-source-owned-theme.md) 实施分支将交换包升级为 `content-migration-package.v2`，加入主题及范围修订；内容导出与复用分别限定 Word／用途／主题及确切范围。 导出范围澄清：`--wordbook` 按每个成员在所选词本中的用途／主题取并集，音频和主题随该范围导出且仅携带版本实际引用的范围修订；同时给出 `--word` 时仅筛选所选词本成员（交集），不扩大内容线，只给 `--word` 时仍导出该词的全部内容线；本地与服务器 Operations 共用此规则。Word 不带来源，导入记录 `import` 产生方式；同名不同 ID 主题不能自动合并。当前使用说明见[本地内容交换](../architecture/deployment.md#本地内容迁移)。此为既有交换工具适配，不是旧库转换工具；#107／#105／#111 仍暂停，以下 v1 行为及远端验证属于历史记录。

## 后续修订（2026-11-16）

[#86](https://github.com/Olsondy/contexta-server/issues/86) 补充的流程是：本地内容不带音频迁入 staging，在 staging 用克隆音色生成音频，再把 staging 的内容和音频迁入 production；各目标环境重新审核、重新发布。本次修订取代决策 3 中“审核状态原样携带”的规则，其余规则不变。

- **导入后重新审核**：导入时新插入的版本不论源状态，一律以 `in_review` 写入，题目同步；提交人记为导入管理员，批准人与批准时间清空。插入时执行与手动提交相同的送审检查，未通过的版本保持 `draft`，原因列入报告。复用的已有版本和目标环境原有版本状态不变。
- **导出参数**：`--skip-audio` 只导出文本；`--status` 可重复，选择导出哪些审核状态（`--include-drafts` 等同追加 `draft`）；`--source-env staging|production` 改为从已部署环境导出，与导入共用一条 SSH 连接（staging 与 production 共用主机上的 PostgreSQL 和 Garage，只是库、Bucket 与凭据不同）。导出在只读 `REPEATABLE READ` 快照中执行，音频按资产记录的存储后端读取，后端不符时直接失败。
- **只补音频**：`content:import --audio-only` 用于目标环境连不上语音厂商、而本地可以生成的情况。该模式只给目标环境已有且内容哈希一致的版本补空槽位，不新增来源、主题、用途、词条、词本、成员或版本；对不上的版本只在报告中列出。
- **源文本校验**：每次绑定前，用目标版本自己的内容计算槽位源文本哈希，与音频记录不一致时跳过并列入报告；普通导入也执行这一检查。
- **取消排队音频**：每补上一个槽位，就在同一事务中把该槽位上排队任务（含“等待语音服务恢复”）的待处理项改为 `cancelled`；任务没有剩余可执行项时一并关闭，有失败项时记为 `failed`，否则记为 `cancelled`。Worker 正在执行的任务不中断，它写入时会因槽位已补全而被拒绝，不会覆盖导入的音频。

## 后续修订（2026-11-30）：按音频槽位筛选导出

工单：[#188](https://github.com/Olsondy/contexta-server/issues/188)。题目音频在首次导入后分批补齐，原导出会把所选版本的全部音频一起打包，每批都重复上传已在目标环境的发音、朗读及前几批题目音频，再由目标逐个跳过。

- 导出新增可重复的 `--slot <slotKey>`（`word.pronunciation.us`、`word.pronunciation.uk`、`card.reading`、`question.context`），按槽位类型筛选音频绑定；`question.context` 覆盖版本内全部题目。省略时保持导出全部槽位。
- 只筛选音频：清单仍携带所选版本的完整文本，目标环境继续按内容哈希匹配；缺失检测和 `--skip-missing-audio` 只针对所选槽位；与 `--skip-audio` 同用直接拒绝。
- `content:import --slot` 转给本地导出，并经迁移请求传给 staging→production 的主机内导出，两条路径共用同一导出函数。
- 导入规则不变：只补空槽、不替换已有音频。

## 后续修订（2026-12-03）：只做快进更新

工单：[#217](https://github.com/Olsondy/contexta-server/issues/217)。本修订取代决策 3 中“没有相同哈希就插入为新的当前版本”的规则。原规则下，目标环境审核时改过的词再次导入，会被本地旧内容压在上面并重新送审。

- **导出携带内容线历史**：每个导出版本附带 `lineage`，内容包括同一内容线（Word／用途／主题）中编号不大于它的源版本 ID，以及这些版本此前持有过的内容哈希。哈希来源有两处：较早版本的当前哈希，和审计 `word_revision.content_updated` 记录的原地编辑哈希。包格式仍为 `content-migration-package.v2`，旧导入器会忽略该字段。
- **按目标最新版本逐线判断**：
  - 目标没有该内容线 → 新增。
  - 目标最新版本内容和范围都相同 → 复用。
  - 目标最新版本是源内容线经历过的状态 → 插入为新的当前版本并送审，报告为“更新”。判定条件是：它的哈希等于包内哈希或 `lineage` 中的某个哈希；或者它的 ID 在 `lineage` 中，且目标环境没有原地编辑过它。后一条用于覆盖“源环境退回后原地修改”，因为源端不保留修改前的哈希。
  - 其他情况视为目标环境已修改或已分叉 → 跳过文本和音频，报告词条和双方版本号。
- **点名强制**：`content:import --force-word <lemma>` 可以重复，只把点名且被跳过的词放到目标最新版本之上，不提供全局覆盖。点名词不在包内时直接失败；不能与 `--audio-only` 同用。
- **成员与其他实体不变**：缺少的成员照常追加，已有的不重复。被跳过的词仍会加入词本成员。
- **报告**：
  - `matching` 标明 `fast-forward` 或 `legacy`。
  - `revisions` 分为新增、更新、复用和因目标修改而跳过四项。
  - `wordbookRevisions` 按包内词本给出同样四项，不属于任何词本的内容线记在 `null` 下。
  - `changedInTarget` 列出被跳过或被强制的词。
  - 上述字段同时写入 `content.migration_imported` 审计。
- **旧包**：没有 `lineage` 的包保持原匹配规则（同范围任一版本哈希相同即复用，否则插入），并在报告中标为 `legacy`。
- **适用范围**：本地到 staging、本地到 production、主机内 staging→production 共用同一导出和导入函数，都按此规则执行。`--audio-only` 规则不变。
- **已知边界**：目标环境如果绕过应用直接改 SQL 修改内容（如一次性修复脚本），不会留下编辑审计；这时只能靠哈希判断，可能把它当作未修改。

## 后续修订（2026-12-12）：交换包不再携带来源

工单：[#291](https://github.com/Olsondy/contexta-server/issues/291)。[ADR 0113](0113-decouple-themes-from-sources-and-keep-sources-for-imported-content.md) 让主题脱离来源，环境迁移的内容也不引用来源，交换包随之升级：

- 导出写 `content-migration-package.v3`：不再携带 `contentSources`，主题不带 `sourceId`，导出时不读取 `content_themes.source_id`。
- 导入同时接受 v3 与此前的 v2 包；v2 包中的来源列表与主题 `sourceId` 一律忽略，不再在目标库新建或匹配来源。报告与 `content.migration_imported` 审计不再统计来源。
- 主题先按 ID 匹配：ID 相同即同一主题，即使目标库已改名也照常复用，并保留目标库的名称，不覆盖；ID 不同但规范化名称已被占用时仍拒绝（名称全局唯一，见 ADR 0113）。
- 新版本的包，旧版本的服务器无法读取。跨环境导出、导入前，两端都须部署包含本修订的版本。

## 后续修订（2026-12-30）：管理端导入导出与音频替换

[ADR 0126](0126-transfer-wordbook-content-from-the-dashboard.md) 把导出和导入放进管理端，并取代本文的三条规则：目标已有音频时改为用包内音频替换；导入改为每个词本一个事务；脚本改为备用入口。文本的快进规则、重新审核和审计要求不变。

## 背景

staging 与 production 目前没有可用的 TTS 服务，词条内容与音频只在本地生成，音频位于本地对象存储 `.local/object-storage`。运营需要在一段时间内反复把本地新增或更新的内容带到服务器环境。目标环境自己也会审核、退回、移除成员，并可能自行生成版本（再通过 TTS 导出包离线补音频），这些目标环境的数据不能被迁移覆盖。

## 决策

### 1. 运维脚本，不进入应用代码与发版

- `pnpm content:export` 在本地读取开发库与本地对象存储，生成迁移包目录：`manifest.json`（`content-migration-package.v1`）加 `objects/<objectKey>` 音频文件。
- `pnpm content:import --env <staging|production>` 在开发机运行：经 `ssh contexta-server` 读取目标环境 `/etc/contexta/<env>/runtime.env`（只在内存中使用），用 `ssh -L` 转发主机回环上的 PostgreSQL 与 Garage，以应用角色写入目标库，用应用的 S3 Provider 写入目标对象存储。非 dry-run 时读取主机容量状态并沿用应用的写入守卫。
- 脚本位于 `scripts/content-migration/`，只引用现有 Schema 与对象存储 Provider，不改应用代码，不打入 Release 镜像，不需要发版。`--dry-run` 在回滚的事务中完成全部规划并输出报告，不写对象。

### 2. 只新增、不覆盖、不删除

- 目标环境已存在的数据一律不修改；本地删除、归档和成员移除不传播；本地被清理不影响目标环境。
- 来源、学习用途、词条、词本先按 ID、再按自然键匹配（来源名称、学习用途 code／规范化名称、`normalized_lemma`、词本 code）。匹配到即复用目标行；词本学习用途不一致时跳过该词本成员并列入冲突。
- 词本成员在目标环境没有对应 `(词本, 词条)` 时追加；原位置被占用时排到末尾。
- 操作人字段一律写为导入时指定的目标环境管理员，新插入版本的创建时间记为导入时间，使版本号与时间顺序一致；`generation_run_id`、`approved_generation_scheme_id` 置空，`source_revision_id` 只在目标环境存在时保留。

### 3. 内容更新通过新版本，按内容哈希判断

- 导出每个 `(词条, 学习用途)` 在所选状态中最新的一个版本（默认 `in_review`、`approved`，`--include-drafts` 加入 `draft`）。
- 目标环境同一词条、同一用途下已有相同 `content_hash` 的版本即视为已导入并跳过；否则插入为新版本，编号为目标环境该词条最大编号加一，因此成为当前版本，目标环境自行生成的版本保留在历史中。原 UUID 未被占用时保留，否则版本及其子表重新生成 ID。
- ~~审核状态原样携带~~（已由 2026-11-16 修订取代：新插入版本一律进入 `in_review`），之后各环境独立；导入不推进或回退目标环境已有版本的状态。

### 4. 音频补空槽位，来源可追溯

- 只导出 active 绑定引用的音频；本地文件缺失时默认失败，`--skip-missing-audio` 跳过这些槽位并列出。
- 目标版本该槽位没有 active／stale 绑定时才新增绑定，已有音频不替换。相同 SHA-256 的资产复用，否则按原对象 Key（见[对象 Key 约定](../architecture/server.md#对象-key-约定)）写入 media bucket（带 SHA-256 元数据并写后校验），`storage_backend` 记为 `s3`。
- 每次导入若新增了绑定，创建一条已完成的 `tts_import_jobs`（迁移清单 ZIP 写入 transfer bucket，按既有存储维护清理）和每个音频一条 `tts_import_items`，绑定来源指向它，资产来源类型为 `external_import`。不需要 Schema 变更。
- 每次导入写一条 `content.migration_imported` 审计记录，元数据含来源环境、清单哈希、各类计数与冲突。

## 后果

- 导入脚本依赖开发机能 `ssh contexta-server` 并免密 `sudo` 读取运行配置；凭证不落盘。
- 目标环境已有音频的槽位不会被本地重新生成的音频替换；需要替换时另行设计显式开关。
- 不迁移 Release、生成链路记录、TTS 任务与学习者数据；目标环境需要自行审核和发布。
- 审计日志页面对 `content.migration_imported` 暂按原始代码显示，不归入现有领域筛选。


## 后续修订（2026-11-21）：在服务器 Operations 容器中迁移

本修订替代决策 1 的开发机隧道导入和“不进入 Release 镜像”，以及 2026-11-16 修订中 `--source-env` 经隧道读取的执行方式；内容匹配、单事务、送审、补空槽和审计规则保持有效。

- `content:export --out <archive.ctxa>` 在本地快照导出后产出一个归档及 `.sha256` 校验文件。归档使用版本化魔数、长度受限的 JSON 索引（内含 v2 manifest）及顺序音频字节；音频已有压缩，不重复压缩。Node 内置流逐个读取对象，内存不随整个音频包大小增长；读取端按偏移访问，不解压不创建归档路径。整包和对象分别校验 SHA-256。不新增依赖。
- 删除 SSH 隧道实现与读取远端 runtime.env 的开发机代码，不保留第二条导入路径。目录包读写函数保留为导出暂存及业务测试接口；公开命令只传归档。原来的 `content:export --source-env` 改由 `content:import --source-env staging --env production` 统一驱动，减少配置与执行路径。
- `build:ops` 构建 `content-migration/operations.js`，沿用 Application Release、rootless Podman、operations profile 和 `contexta` 用户。Compose 只加载环境自身 runtime.env 和 release.env，使用应用数据库角色，不加载 migration.env。输入 `/srv/contexta/incoming/<env>/` 只读挂载，报告与导出暂存写到环境自身 `content-migration` 持久化目录。存储按当前 content 用途路由选择并遵守容量保护。
- 开发机 `content:import` 可一条命令导出、`rsync --partial` 上传、主机校验并 `systemd-run --user` 启动独立任务。任务号先于上传输出；指定同一个 `--job` 可恢复尚未启动的上传。已启动任务禁止覆盖上传。完成、失败与中断状态可独立重连查询，报告可取回 JSON。无需全程保持 SSH；systemd 用户 lingering 沿用主机安装器。没有新队列或常驻 Worker。
- staging→production 在同一主机任务中，以 staging 的镜像和配置导出，复制归档到 production incoming，再以 production 镜像和配置导入；包和凭证均不经开发机。两环境必须部署兼容该包格式的 Release。
- 包装脚本按 #68 持有 deployment.lock 共享非阻塞锁到容器退出／清理完成；锁忙失败并记录状态，人工重新提交。部署、回滚等排他锁仍最多等待 120 秒；大型导入可能超过此等待，操作人员应避免同时部署，超时可稍后重试。迁移事务自身继续使用 PostgreSQL advisory lock。无远程执行权限或自动重试语义扩张。
- 批量预加载与分批 INSERT 只减少往返；事务及内容检查边界不变。对象写入仍在数据库提交前进行，数据库回滚可能留下未引用的不可变对象；JSON 报告写出失败或主机中断时，状态不能当作事务是否提交的唯一证据，先查审计再幂等重试。任务不是跨主机重启自动续跑；中断需人工核对并重提。归档、报告保留供排查，人工在任务结束后按部署手册清理。

本次仅本地验证；真实 rootless 挂载权限、SSH/rsync/sudo、systemd 生命周期、大包资源消耗及 staging／production 数据执行留待人工验收。
