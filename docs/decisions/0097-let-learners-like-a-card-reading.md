# ADR 0097：学习者为词卡阅读点赞

- 状态：已接受（用户 2026-11-17 确认：词卡背面阅读加点赞并显示点赞数，入口为小胶囊（真机验收后为 24px，浮在阅读区底部渐隐区右侧，见 Client ADR 0037），数字用 K／M；计数跟随阅读内容，改了阅读从 0 重新算；可以取消；管理端只展示点赞数，不做点踩）；服务端已实施（2026-11-17：Client API 11.4.0、`card_reading_likes`、三个端点、账户关闭参与方、内容详情只读点赞数），客户端接入未实施；工单见 [#135](https://github.com/Olsondy/contexta-server/issues/135)
- 日期：2026-11-17
- 对应客户端：[Client ADR 0037](../../../contexta-client/docs/decisions/0037-like-the-card-reading-from-a-floating-pill.md)
- 关联：[ADR 0025](0025-separate-card-reading-from-question-contexts.md)（词卡阅读与题目语境分离）、[ADR 0094](0094-let-learners-report-question-problems.md)（报告题目问题）、[ADR 0026](0026-adopt-reversible-waiting-period-and-irreversible-learner-account-closure.md)（账户关闭）、[ADR 0028](0028-scope-learning-facts-and-invalidate-content-atomically.md)（学习事实边界）、[ADR 0027](0027-adopt-safety-first-wordbook-release-rollback-and-revocation.md)（吊销）

## 背景

词卡背面的阅读（ADR 0025 的 `cardReading`）是每个词唯一一份经审核的双语阅读。学习者希望对写得好的阅读表示认可，并看到其他人的认可数量。

ADR 0094 对练习题不做点赞，理由是点赞对“哪道题错在哪”几乎没有信息。那条决定针对题目纠错，本文不改变它。词卡阅读点赞的目的不同：给学习者一个轻量的正向反馈和他人认可的参考，不承担纠错。

## 决策

### 点赞对象：一份阅读内容

- 点赞针对“某个词的某一份词卡阅读内容”，不针对 Release、Release Item 或 Word Revision。
- 阅读内容由 **阅读指纹** 标识：对 Release Snapshot 中 `card.reading` 的标题、各段英文与中文译文、目标词出现位置做规范化 JSON 后的 SHA-256。不含音频引用：只重新配音不算改了阅读。
- 计数键为 `(word_id, card_reading_hash)`：
  - 重新发布、回滚，或新 Revision 只改了题目而阅读未变时，指纹不变，点赞数延续。
  - 运营修改了阅读（含错字修正），指纹改变，点赞数从 0 重新算；旧指纹的点赞保留为历史，不再展示。
  - 不同用途或主题下碰巧是同一份阅读时共享计数，这与“为同一份内容点赞”一致。
- 客户端只提交 `releaseItemId`；服务端从该 Release Item 的冻结快照解析 `word_id` 并计算指纹，客户端不上传、也不需要知道指纹。

### 规则

- 只接受正式账户的有效 Learner Session；没有匿名点赞。
- 每个账户对每个计数键至多一个赞，可以取消；计数是当前点赞的账户数，反复点不会刷数。
- 点赞不是学习事实：不影响进度、XP、积分、每日目标、勋章或奖励，也不改变内容质量等级或审核状态。
- 内容已吊销（ADR 0027）时不能点赞或取消，也不返回计数。

### 接口（待写入正式契约，API 11.4.0）

三个端点共用资源 `/api/v1/release-items/{releaseItemId}/card-reading/like`，都要求 Bearer：

- `GET`：返回 `200 { like: { count, likedByMe }, requestId }`。
- `PUT`：点赞；`DELETE`：取消。与收藏一致，要求 `Idempotency-Key`；已是目标状态时直接返回当前状态。成功均返回 `200 { like: { count, likedByMe }, requestId }`，`count` 包含本次操作。
- 错误沿用 `getReleaseItem` 的语义与 `{ code, message, requestId, details? }` 形状：Release Item 不存在或当前账户不可见返回 `404 RELEASE_ITEM_NOT_FOUND`；所在 Release 已不是当前发布返回 `409 RELEASE_CHANGED`（`details.currentReleaseId`）；所在 Release 已吊销返回 `410 RELEASE_REVOKED`；未登录返回 `401`；幂等键冲突返回 `409 IDEMPOTENCY_CONFLICT`；畸形请求返回 `422 INVALID_REQUEST`。
- 计数不进入 `GET /api/v1/release-items/{releaseItemId}`：该响应是可长期缓存的冻结内容，点赞数是实时数据，分开读取。
- 契约升级次版本到 11.4.0，同步 OpenAPI、fixtures、`docs/api/content-contract.md` 与 Client 的 `contracts/server/`。

### 存储

- 新增 `card_reading_likes`：账户 ID、`word_id`、`card_reading_hash`、创建时间，`(account_id, word_id, card_reading_hash)` 唯一。取消即删除该行。
- 计数按 `(word_id, card_reading_hash)` 聚合；首期直接 `count(*)` 配合索引即可，数据量增大后再引入计数表，不改变接口。
- 指纹不落库：每次请求从该 Release Item 已冻结的快照计算（实施时调整，原计划写入快照元数据）。快照本身不可变，计算结果稳定；v1–v3 快照都适用，不需要重新发布或回填。
- 管理端从 Revision 的词卡阅读投影计算指纹，与 Release 冻结使用同一个投影函数，保证运营看到的数字与学习者一致。

### 隐私与账户关闭

- 点赞只记录账户 ID，不进入日志或埋点；管理端只显示数量，不显示点赞账户。
- 账户关闭进入不可逆阶段时（ADR 0026）删除该账户的全部点赞，计数随之减少。实现为注销参与方 `card-reading-likes`，可重复执行；本功能上线前已发起、尚未完成的注销不包含它。

### 管理端展示（只读）

- 内容详情的词卡阅读区显示当前查看 Revision 那份阅读的点赞数（按同一指纹规则计算）；没有赞时显示 0。切换历史 Revision 时显示对应阅读的点赞数。
- 只显示数量，不显示点赞账户，不提供任何操作。读取需要 `content.read`。

## 不做

- 点踩：学习者端与管理端都不做。
- 评论、按点赞排序或推荐内容、管理端处置点赞。
- 练习题点赞（ADR 0094 不变）。

## 实施顺序

1. 写正式 API 契约 11.4.0（OpenAPI、fixtures、内容契约文档），同步给 Client。
2. 服务端：表与 migration、指纹计算（快照冻结与历史快照读取）、三个端点、账户关闭参与方、内容详情的只读点赞数，含真实 PostgreSQL 集成测试。
3. Client 按 Client ADR 0037 接入，微信小程序真机验收。

## 取舍

- **按 Release Item 计数**：每次重新发布都会清零，同一份阅读的认可无法累计。不采用。
- **按 Word Revision 计数**：只改题目的新 Revision 也会清零，与“改了阅读才重新算”不符。不采用。
- **按词累计、不随内容变化**：改写后的阅读继承旧阅读的认可，计数不再代表当前内容。用户选择随内容重新计算。
- **把计数放进 Release Item 内容**：破坏冻结内容的缓存与 ETag。不采用。
