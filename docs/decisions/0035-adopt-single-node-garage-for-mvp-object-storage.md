# ADR 0035：MVP 采用单节点 Garage 保存私有媒体对象

- 状态：已接受；第三方 WebUI 部分由 ADR 0036 修订；音频人工审核语义由 ADR 0038 修正
- 日期：2026-09-14
- 实现与验收：见[阶段 B2 路线图的 ADR 状态核对](../roadmap/stage-b2-content-generation-agent.md#adr-状态核对2026-10-10)（2026-10-10）

> 当前决策应与 [ADR 0038](0038-treat-tts-audio-as-derived-content-without-separate-review.md) 一起阅读：Garage 只参与音频技术校验与 Release 交付完整性，不参与 Word Revision 的人工审核。

## 背景

ADR 0009 和 ADR 0034 曾以腾讯云 COS/CDN 作为固定音频、导出文件与必要媒体的保存和分发目标。当前产品仍处于无收入的 MVP 阶段，云对象存储、CDN 与年度服务包会增加尚未被真实访问量证明的持续成本；现有腾讯云轻量服务器为 2 核 4GB、60GB SSD 系统盘、5Mbps 峰值带宽和每月 500GB 流量，具备承载早期小规模 MP3 与临时交换文件的基础条件。

自建对象存储候选包括 MinIO 与 Garage。维护中的 MinIO AIStor Free 可以用于单节点，但需要采用 MinIO 自有免费许可证；历史 Community MinIO 已停止维护。Garage 当前保持轻量、单二进制和 S3-compatible 核心能力，已覆盖 Contexta 所需的 Put/Get/Delete、Multipart、Presigned URL、CORS 和基础过期清理。Contexta 不依赖 Garage 尚未提供的 S3 ACL、Bucket Policy、对象版本或服务端复制 API。运营人员已有两种产品的使用经验，因此本次选择主要依据当前服务器资源、实际能力集合、许可证依赖和退出成本，而非界面熟悉度。

同机单节点不会带来高可用：应用、PostgreSQL 与对象数据共享服务器、系统盘和公网出口。公开可读 Bucket 还会使固定音频 URL 被外链或批量抓取，直接消耗有限的月流量。因此低成本自建只有在私有访问、容量保护、异机备份和可替换 Adapter 同时成立时才可接受。

## 决策

### Provider 与部署边界

- 业务模块只依赖稳定的 `ObjectStorageProvider` Adapter，不直接依赖 Garage SDK、管理 API、Bucket 名称或域名规则。首个实现使用通用 S3-compatible Adapter 连接 Garage；未来切换 COS、S3、MinIO 或其他兼容服务不改变 TTS、Revision、Review 或 Release 领域语义。
- MVP 在现有中国大陆服务器的 Podman 部署中增加一个单节点 Garage 服务，使用持久化 metadata 与 data volume，复制因子为 1。该拓扑明确没有节点、磁盘或地域冗余，不宣称生产高可用。
- Garage 镜像必须固定到经过测试的明确版本，禁止使用浮动 `latest`。不部署第三方 Garage Web UI；集群初始化、Bucket、Key 和运维检查由受控部署脚本或管理员 CLI 完成，不向内容运营人员开放基础设施界面。
- Garage S3、RPC、Admin 和 metrics 端口不直接暴露到公网。RPC 与 Admin 仅在内部网络可达；需要提供给 Client 或管理端浏览器的 S3 请求只能经过 nginx 的 HTTPS、方法限制、请求限速和连接限制。
- 公网 S3 Endpoint 使用一个由部署配置确定的固定域名和 Path-style URL。`s3_api.root_domain` 不作为依赖，SDK 强制 Path-style，不要求 `<bucket>.<root_domain>`、通配符 DNS 或通配符证书。
- 不启用 Garage `s3_web` 公开网站能力，不创建公开可读 Bucket。公网 Endpoint 可达不表示对象公开；每次读写仍必须具有有效签名。

### Bucket 与媒体资产

- 第一版使用两个逻辑私有存储空间：`media` 保存已经校验的不可变音频资产，`transfer` 保存 TTS 导出包、导入包和处理中的临时文件。实际 Bucket 名称由部署配置解析，不进入领域数据或 Client DTO。
- Word Revision 和 Release Content Snapshot 只保存稳定的 `audioAssetId`，不保存 Garage URL、Bucket 名称或 Presigned URL。Audio Asset 保存逻辑存储后端、对象 Key、SHA-256、MIME 类型、字节数、音频时长、来源任务以及 TTS Provider 或外部导入所需追溯事实。
- 永久对象 Key 使用不可变 ID 或内容哈希。重新生成不得覆盖旧对象；相同字节可以复用已验证资产，不同字节必须产生新资产。历史 Revision 或 Release 仍引用的资产不得删除。
- `transfer` 对象设置有限保留期；成功、失败或放弃的导入导出在审计所需期限后清理。永久媒体只有在数据库确认没有任何历史业务引用且经过保留期后才允许由受控清理任务删除，清理结果必须审计。

### 导入、播放与访问控制

- 运营人员继续只使用 Contexta 管理端。浏览器先从受保护的管理端入口取得短期 Presigned Upload URL，再把批量导入包直接上传到私有 `transfer` Bucket；不经过 Next.js 缓冲整个文件，也不向运营人员提供 Garage 凭证、CLI 或 Web UI。
- 上传完成只代表收到临时对象。Import Job 必须再次校验 manifest、允许成员、Revision 状态、源文本、文件类型、数量、大小、路径、SHA-256 和媒体元数据；合法音频写入 `media` 后才创建 Audio Asset 并关联 Draft。单项失败不污染其他合法项，临时对象按清理规则回收。
- Client DTO 只交付 Release 冻结的 `audioAssetId`。Client 需要播放时，通过已认证的版本化 Client API 请求播放地址；服务端验证该资产属于请求者当前可读取的 Release 或冻结学习语境后，签发短期 Presigned Get URL。音频字节由 nginx 转发到 Garage，不经过 Next.js 代理。
- Presigned URL 是短期 bearer credential。其完整 query string 不得进入 nginx、应用、分析或错误日志；Client 不持久化为长期内容 URL，过期后重新申请。播放地址签发入口同时按账户、Client Session 和网络来源实施基础速率限制，异常访问可以拒绝继续签发。
- Presigned URL 在有效期内仍可能被转发，因此短有效期和签发限速只降低滥用窗口，不构成 DDoS 防护。公网入口继续依赖云防火墙、nginx 限流、连接上限和流量监控；未来接入 CDN 时可以增加回源鉴权和边缘防盗链，但不能把公开可读对象作为默认迁移方式。

### Review、Release 与故障语义

- Draft 提交审核前必须补齐其冻结 Capability Set 要求的音频槽位，并验证 Audio Asset 元数据、源文本哈希和对象可读取性。Release 激活前再次验证冻结 `audioAssetId` 可以解析且对象哈希一致；缺失或损坏的成员不满足发布条件。
- Release 激活后 Garage 暂时不可用不自动吊销 Release。Client 继续读取文本内容，播放地址入口返回稳定的媒体暂不可用错误并允许稍后重试；不得静默调用 TTS 生成替代音频。确认对象永久丢失时进入运营告警和新 Revision 修复流程。
- 音频对象可用性不改变 ADR 0027 的 Release 回滚、吊销与不可变成员规则。吊销后的安全只读词汇仍遵守 ADR 0029 的字段白名单，不因对象仍在 Garage 中而额外暴露音频或完整内容。

### 容量、流量与灾难恢复

- Web、Worker 和 PostgreSQL 不把业务文件写入各自容器文件系统；Garage 独占受管理的持久化 volume。但当前 volume 仍位于同一块 60GB 系统盘，因此不是隔离的硬件故障域。
- 当前部署以系统盘 70% 使用率作为告警线，80% 作为停止新批量 TTS、导入和其他对象写入任务的保护线。媒体对象达到约 15–20GB 时必须评估独立数据盘或外部对象存储迁移，不能等待系统盘耗尽。
- 每月出站流量达到 300GB 时预警，达到 400GB 时准备接入 CDN、扩展媒体出口或迁移托管对象存储；媒体请求持续影响 API 延迟时立即启动拆分，不以尚未耗尽月配额为理由继续共用出口。
- 同机目录、Garage volume 和本机快照均不构成灾难备份。必须定期把 PostgreSQL 备份、永久媒体对象、Bucket/Key 配置和恢复所需密钥安全复制到另一台独立机器或存储服务。媒体优先通过 S3/rclone 做可迁移的对象级备份，不把 Garage 私有磁盘布局作为唯一恢复格式。
- 恢复验收必须覆盖从 PostgreSQL 备份、对象副本和受控配置重建服务，并验证数据库中的 Audio Asset 哈希与恢复对象一致。异机备份目标可以在 MVP 使用已有独立主机，后续根据真实恢复目标再选择托管备份。

## 对既有决策的影响

- 取代 ADR 0009 中“TTS 固化到 COS”的具体存储选择；保留固定音频、来源追溯、人工审核、禁止 Client 实时 TTS、声音克隆限制和商业使用权核验。
- 取代 ADR 0034 中“由 COS/CDN 直接分发”和长期播放地址的具体交付方式；保留 `audioAssetId`、不可变资产、内容哈希和音频字节不经过 Next.js 的边界。
- 不改变 ADR 0008 的中国大陆单一后端与数据地域边界。Garage 与当前应用、数据库共同位于大陆服务器，境外 CDN 仍只可能作为未来静态加速层。
- 不把对象存储提升为独立运营产品。Garage 是部署基础设施，Audio Asset 是 Word Revision 内容引用的内部技术事实，TTS 仍是内容生成的一部分。

## 后果与第一版范围

- 需要新增 Object Storage Provider Adapter、Audio Asset 持久化、私有 `media`/`transfer` 存储角色、导入直传、对象校验、短期播放地址、清理、监控和恢复验证。
- 自建省去当前阶段的 COS/CDN 固定成本，但把容量、补丁、备份、限流和恢复责任转移给项目自身；单节点或单盘故障会同时影响媒体服务，且可能与 API 争用 5Mbps 出口。
- Garage 缺少 ACL、Bucket Policy 和对象版本不是第一版阻塞项；若后续出现必须依赖这些能力的集成，先通过 Adapter 契约测试确认，再决定更换实现，而不是把供应商专属语义写入领域。
- CDN 不是第一版前置条件。稳定 `audioAssetId` 和 Provider Adapter 使后续迁移或增加边缘分发不改变 Revision 与 Release 快照；实际对象复制、校验和切换必须使用单独迁移计划。
- 当前工程实现已包含 S3-compatible Adapter、媒体表、上传与播放入口、容量保护、清理和备份恢复脚本；真实 Garage、异机备份恢复演练及 Client 联调仍待验收。当前边界见[单机双环境部署流程](../architecture/deployment.md)，验收证据见[阶段 B2 路线图](../roadmap/stage-b2-content-generation-agent.md)。

## 外部依据

- [Garage Quick Start](https://garagehq.deuxfleurs.fr/documentation/quick-start/)：当前单节点启动方式、持久化要求与无冗余警告。
- [Garage 配置参考](https://garagehq.deuxfleurs.fr/documentation/reference-manual/configuration/)：Path-style 始终可用，`root_domain` 可选，以及 S3、Web 和 Admin Endpoint 边界。
- [Garage S3 兼容性](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/)：Presigned URL、Multipart、CORS、Expiration 与未实现能力。
- [MinIO Community 仓库](https://github.com/minio/minio)：停止维护、源码分发和历史二进制状态。
- [MinIO AIStor Free](https://docs.min.io/aistor/operations/licenses/)：单节点免费许可证及功能限制。
